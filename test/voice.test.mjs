import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { localServer } from "../dist/server/http.js";
import { voiceRoutes } from "../dist/server/voice.js";
import { VoiceService, voiceSettings } from "../dist/voice/index.js";
import {
  maxAudioTokens,
  maxInputTokens,
  readVoiceStream,
  VoiceProviderError,
} from "../dist/voice/vertex.js";

const flash = "gemini-3.8-flash-tts";
const lite = "gemini-3.8-flash-lite-tts";
const settings = { project: "visuai-test", narrator: lite, budgetUsd: 1 };
const audio = Buffer.from("recorded audio");
const result = { audio, inputTokens: 12, audioTokens: 100 };
const world = "a".repeat(64);
const line = {
  speaker: "Вера",
  text: "Стой. Ты слышал?",
  speech: {
    style: "whispered, tense",
    cues: [{ before: "Ты слышал?", tag: "short pause" }],
  },
};

test("Vertex SSE publishes PCM before STOP and writes a WAV with final usage counts", async () => {
  const first = Promise.withResolvers();
  const pcm = Buffer.from([175, 1, 200, 2]);
  const audioFrame = `: start of speech\r\ndata: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: pcm.toString("base64"), mimeType: "audio/l16; rate=24000; channels=1" } }] } }] })}\r\n\r\n`;
  const terminal = `data: ${JSON.stringify({ candidates: [{ finishReason: "STOP" }], usageMetadata: { promptTokenCount: 19, candidatesTokenCount: 1 } })}\n\n`;
  let stream;
  const response = new Response(
    new ReadableStream({
      start(controller) {
        stream = controller;
      },
    }),
  );
  let completed = false;
  const result = readVoiceStream(response, first.resolve).then((value) => {
    completed = true;
    return value;
  });
  const bytes = Buffer.from(audioFrame);
  stream.enqueue(bytes.subarray(0, 37));
  stream.enqueue(bytes.subarray(37, -2));
  stream.enqueue(bytes.subarray(-2));
  assert.deepEqual(await first.promise, pcm);
  assert.equal(completed, false);
  stream.enqueue(Buffer.from(terminal));
  stream.close();
  const clip = await result;
  assert.equal(clip.inputTokens, 19);
  assert.equal(clip.audioTokens, 1);
  assert.equal(clip.audio.toString("ascii", 0, 4), "RIFF");
  assert.equal(clip.audio.readUInt32LE(24), 24_000);
  assert.deepEqual(clip.audio.subarray(44), pcm);
  await assert.rejects(readVoiceStream(new Response(audioFrame), undefined), {
    mayHaveUsage: true,
  });
});

// Value: protects=Vertex audio format validation and conservative billing when usage is omitted;
// fails_when=unsupported PCM is emitted or omitted usage defaults below its reservation;
// why_new=the existing SSE case supplies supported PCM and exact usage; seam=none;
// no_claim=provider responses are simulated.
test("Vertex SSE rejects unsupported MIME and uses full token counts for missing usage", async () => {
  const pcm = Buffer.from([17, 1, 29, 2]);
  const response = (mimeType) =>
    new Response(
      `data: ${JSON.stringify({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                { inlineData: { data: pcm.toString("base64"), mimeType } },
              ],
            },
          },
        ],
      })}\n\n`,
    );
  const emitted = [];
  await assert.rejects(
    readVoiceStream(response("audio/l16; rate=16000; channels=1"), (chunk) =>
      emitted.push(chunk),
    ),
    { mayHaveUsage: true },
  );
  assert.deepEqual(emitted, []);
  const clip = await readVoiceStream(response("audio/l16"));
  assert.deepEqual(clip.audio.subarray(44), pcm);
  assert.equal(clip.inputTokens, maxInputTokens);
  assert.equal(clip.audioTokens, maxAudioTokens);
});

async function voiceRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), "vn-voice-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("saved voice requests coalesce, keep the delivery and reuse audio after restart", async (t) => {
  assert.equal(voiceSettings({}), undefined);
  assert.deepEqual(voiceSettings({ VN_VOICE_PROJECT: "visuai-test" }), {
    project: "visuai-test",
    narrator: flash,
    budgetUsd: 3,
  });
  const dir = await voiceRoot(t);
  const calls = [];
  const voice = new VoiceService(dir, settings, async (request) => {
    calls.push(request);
    await new Promise((done) => setImmediate(done));
    return result;
  });
  const [first, duplicate] = await Promise.all([
    voice.render(world, line),
    voice.render(world, line),
  ]);
  assert.deepEqual(first, { audio, spentUsd: 0.001812 });
  assert.deepEqual(duplicate, first);
  assert.deepEqual(calls, [
    {
      model: flash,
      voice: "Kore",
      text: "Стой. <short pause> Ты слышал?",
      style: "whispered, tense",
    },
  ]);
  await voice.render(world, {
    speaker: "Рассказчик",
    text: "Скрипнула дверь.",
  });
  assert.deepEqual(calls[1], {
    model: lite,
    voice: "Charon",
    text: "Скрипнула дверь.",
  });
  assert.equal(voice.state().spentUsd, 0.003024);
  const reopened = new VoiceService(dir, { ...settings, budgetUsd: 0 }, () =>
    assert.fail("would bill again"),
  );
  assert.deepEqual(await reopened.render(world, line), {
    audio,
    spentUsd: 0.003024,
  });
  await assert.rejects(
    reopened.render(world, { ...line, text: "Другая реплика." }),
    { status: 429 },
  );
});

// Value: protects=playback cache distinguishes delivery and narrator model for the same line;
// fails_when=style, inline cue text, or model is omitted from the cached clip identity;
// why_new=existing cache tests change the cast or replay identical synthesis input; seam=none;
// no_claim=the synthesized audio comes from a stub.
test("cached narration follows changes to delivery and model", async (t) => {
  const dir = await voiceRoot(t);
  let calls = 0;
  const synthesize = async () => {
    calls += 1;
    return { ...result, audio: Buffer.from(`clip ${calls}`) };
  };
  const narration = { ...line, speaker: "Рассказчик" };
  const styled = {
    ...narration,
    speech: { ...narration.speech, style: "soft, relieved" },
  };
  const recued = {
    ...styled,
    speech: {
      ...styled.speech,
      cues: [{ before: "Ты слышал?", tag: "long pause" }],
    },
  };
  const original = new VoiceService(dir, settings, synthesize);
  assert.equal(
    (await original.render(world, narration)).audio.toString(),
    "clip 1",
  );
  assert.equal(
    (await original.render(world, styled)).audio.toString(),
    "clip 2",
  );
  assert.equal(
    (await original.render(world, recued)).audio.toString(),
    "clip 3",
  );

  const switched = new VoiceService(
    dir,
    { ...settings, narrator: flash },
    synthesize,
  );
  assert.equal(
    (await switched.render(world, recued)).audio.toString(),
    "clip 4",
  );
  assert.equal(
    (await switched.render(world, recued)).audio.toString(),
    "clip 4",
  );
  assert.equal(
    (await original.render(world, narration)).audio.toString(),
    "clip 1",
  );
  assert.equal(calls, 4);
});

test("a saved cast can switch a character from a cached preset to a custom voice", async (t) => {
  const dir = await voiceRoot(t);
  const directory = join(dir, "worlds", world, "voices");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "cast.json");
  const cast = { "Семён Ильич": "Algenib", Петрович: "ru-ru-concierge-1" };
  await writeFile(file, JSON.stringify(cast));
  const calls = [];
  const synthesize = async ({ voice }) => {
    calls.push(voice);
    return { ...result, audio: Buffer.from(voice) };
  };
  const elder = { speaker: "Семён Ильич", text: "Ночью ворота закрыты." };
  const service = new VoiceService(dir, settings, synthesize);
  assert.equal(
    (await service.render(world, elder)).audio.toString(),
    "Algenib",
  );

  cast["Семён Ильич"] = "voice_12345678-abcd";
  await writeFile(file, JSON.stringify(cast));
  assert.equal(
    (await service.render(world, elder)).audio.toString(),
    cast["Семён Ильич"],
  );
  await service.render(world, { ...elder, speaker: "Петрович" });
  const reopened = new VoiceService(dir, settings, synthesize);
  assert.equal(
    (await reopened.render(world, elder)).audio.toString(),
    cast["Семён Ильич"],
  );
  assert.deepEqual(calls, [
    "Algenib",
    "voice_12345678-abcd",
    "ru-ru-concierge-1",
  ]);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), cast);
});

test("the cost ceiling accounts for in-flight work and preserves uncertain usage", async (t) => {
  const dir = await voiceRoot(t);
  let reject;
  const voice = new VoiceService(
    dir,
    { ...settings, budgetUsd: 0.31 },
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const first = voice.render(world, line);
  const second = { ...line, text: "Попробуй открыть дверь." };
  await assert.rejects(voice.render(world, second), { status: 429 });
  reject(new VoiceProviderError(false));
  await assert.rejects(first, { status: 502 });
  assert.equal(voice.state().spentUsd, 0);
  const next = voice.render(world, second);
  reject(new Error("connection lost"));
  await assert.rejects(next, { status: 502 });
  assert.equal(voice.state().spentUsd, 0.303104);
  const reopened = new VoiceService(dir, { ...settings, budgetUsd: 0.31 }, () =>
    assert.fail("over budget"),
  );
  await assert.rejects(reopened.render(world, line), { status: 429 });
});

// Value: protects=an existing invalid usage ledger blocks voice initialization;
// fails_when=an explicit null balance grants a new budget; why_new=missing and valid balances are already covered;
// seam=none; no_claim=actual Cloud billing (local ledger only).
test("a saved null voice balance cannot reset the spending limit", async (t) => {
  const dir = await voiceRoot(t);
  const ledger = join(dir, "voice", settings.project, "usage.json");
  await mkdir(join(dir, "voice", settings.project), { recursive: true });
  await writeFile(ledger, "null");
  assert.throws(
    () => new VoiceService(dir, settings, async () => result),
    /Invalid saved voice usage/u,
  );
  assert.equal(await readFile(ledger, "utf8"), "null");
});

async function voiceFixture(t, voice) {
  const game = {
    voiceRun: () => ({ id: "run", world }),
    events: (after, turn) =>
      after < 5 && turn === 2
        ? [{ id: 5, turn, data: { ...line, kind: "reaction" } }]
        : [],
  };
  const server = localServer(
    {
      ...game,
      state: () => ({ turn: 2 }),
      command: () => {},
      artDirectory: () => undefined,
    },
    resolve("src"),
    voiceRoutes(voice, game),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = (await fetch(base)).headers.get("set-cookie").split(";")[0];
  const request = (body, headers = { cookie }) =>
    fetch(base + "/api/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ gameId: "run", turn: 2, id: 5, ...body }),
      signal: AbortSignal.timeout(3000),
    });
  return { base, cookie, request };
}

test("the authenticated browser route voices only a public card for the active story", async (t) => {
  const dir = await voiceRoot(t);
  const calls = [];
  const voice = new VoiceService(dir, settings, (request) => {
    calls.push(request);
    return Promise.resolve(result);
  });
  const { base, cookie, request } = await voiceFixture(t, voice);
  const state = await fetch(base + "/api/state", { headers: { cookie } });
  assert.deepEqual((await state.json()).voice, {
    enabled: true,
    narrator: true,
    spentUsd: 0,
    budgetUsd: 1,
  });
  assert.equal((await request({}, {})).status, 403);
  assert.equal((await request({ gameId: "another" })).status, 404);
  assert.equal((await request({ id: 4 })).status, 404);
  assert.equal(calls.length, 0);
  const delivered = await request({ text: "untrusted text" });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.headers.get("content-type"), "audio/wav");
  assert.equal(delivered.headers.get("x-voice-spent-usd"), "0.001812");
  assert.deepEqual(Buffer.from(await delivered.arrayBuffer()), audio);
  assert.equal(calls[0].text, "Стой. <short pause> Ты слышал?");
});

test("audio streams before synthesis completes, and a second listener shares the same clip", async (t) => {
  const dir = await voiceRoot(t);
  const finish = Promise.withResolvers();
  const firstChunk = Buffer.from([1, 2, 3, 4]);
  const secondChunk = Buffer.from([5, 6]);
  let calls = 0;
  const voice = new VoiceService(dir, settings, async (_, emit) => {
    calls += 1;
    emit(firstChunk);
    await finish.promise;
    emit(secondChunk);
    return result;
  });
  const { request, cookie } = await voiceFixture(t, voice);
  const headers = { cookie, accept: "audio/L16, audio/wav" };
  const first = await request({}, headers);
  assert.match(first.headers.get("content-type"), /^audio\/l16/u);
  const reader = first.body.getReader();
  assert.deepEqual(Buffer.from((await reader.read()).value), firstChunk);
  const duplicate = await request({}, headers);
  const duplicateReader = duplicate.body.getReader();
  assert.deepEqual(
    Buffer.from((await duplicateReader.read()).value),
    firstChunk,
  );
  assert.equal(calls, 1);
  finish.resolve();
  for (const stream of [reader, duplicateReader]) {
    assert.deepEqual(Buffer.from((await stream.read()).value), secondChunk);
    assert.ok((await stream.read()).done);
  }
  const saved = await request({}, headers);
  assert.equal(saved.headers.get("content-type"), "audio/wav");
  assert.equal(saved.headers.get("x-voice-spent-usd"), "0.001812");
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), audio);
  assert.equal(calls, 1);
});

// Value: protects=a departing listener leaves shared speech streaming and eligible for caching;
// fails_when=an abort cancels shared synthesis, detaches both listeners, or keeps writing to the departed one;
// why_new=the existing coalesced HTTP test keeps both listeners connected; seam=none;
// no_claim=the test simulates a listener abort at the service boundary.
test("a departing listener leaves shared synthesis running and cacheable", async (t) => {
  const dir = await voiceRoot(t);
  const finish = Promise.withResolvers();
  const firstChunk = Buffer.from([1, 2]);
  const secondChunk = Buffer.from([3, 4]);
  let calls = 0;
  const voice = new VoiceService(dir, settings, async (_, emit) => {
    calls += 1;
    emit(firstChunk);
    await finish.promise;
    emit(secondChunk);
    return result;
  });
  const departing = new AbortController();
  const departedChunks = [];
  const remainingChunks = [];
  const first = voice.render(world, line, {
    signal: departing.signal,
    write: (chunk) => departedChunks.push(chunk),
  });
  const second = voice.render(world, line, {
    signal: new AbortController().signal,
    write: (chunk) => remainingChunks.push(chunk),
  });
  departing.abort();
  finish.resolve();
  const [delivered] = await Promise.all([second, Promise.allSettled([first])]);
  assert.deepEqual(delivered.audio, audio);
  assert.deepEqual(departedChunks, [firstChunk]);
  assert.deepEqual(remainingChunks, [firstChunk, secondChunk]);
  assert.deepEqual((await voice.render(world, line)).audio, audio);
  assert.equal(calls, 1);
});

test("an interrupted PCM stream closes without caching its partial audio", async (t) => {
  const dir = await voiceRoot(t);
  const stopped = Promise.withResolvers();
  let calls = 0;
  const voice = new VoiceService(dir, settings, async (_, emit) => {
    calls += 1;
    if (calls === 1) {
      emit(Buffer.from([1, 2]));
      await stopped.promise;
      throw new VoiceProviderError(true);
    }
    return result;
  });
  const { request, cookie } = await voiceFixture(t, voice);
  const headers = { cookie, accept: "audio/L16, audio/wav" };
  const first = await request({}, headers);
  const reader = first.body.getReader();
  assert.deepEqual(
    Buffer.from((await reader.read()).value),
    Buffer.from([1, 2]),
  );
  stopped.resolve();
  await assert.rejects(reader.read());
  const retried = await request({}, headers);
  assert.equal(retried.headers.get("content-type"), "audio/wav");
  assert.deepEqual(Buffer.from(await retried.arrayBuffer()), audio);
  assert.equal(calls, 2);
});

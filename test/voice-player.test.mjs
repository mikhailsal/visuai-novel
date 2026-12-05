import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createSceneUi } from "../src/page/scene-ui.js";
import { VoicePlayer } from "../src/page/voice-player.js";

const gameId = "saved-story";
const voice = { enabled: true, narrator: true, budgetUsd: 3, spentUsd: 0 };

function useBrowserGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

function readableCard(id, kind = "line") {
  return { id, turn: 2, data: { kind, speaker: "Вера", text: "Стой." } };
}

// Value: protects=dialogue stays readable when a browser cannot create an audio context;
// fails_when=voice startup throws before the scene UI publishes the speaker and text;
// why_new=existing playback tests create a working audio context; seam=none;
// no_claim=browser permission behavior with an actual Web Audio device (constructor fixture).
test("the scene remains readable when Web Audio is unavailable", async (t) => {
  useBrowserGlobal(t, "AudioContext", undefined);
  useBrowserGlobal(t, "localStorage", { getItem: () => "on" });
  useBrowserGlobal(t, "window", { matchMedia: () => ({ matches: false }) });
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail());
  const el = {
    voiceSwitch: {},
    voiceStatus: {},
    speaker: {},
    line: {},
    advanceHint: {},
    waiting: {},
  };
  const player = new VoicePlayer(el);
  const state = { gameId, voice: { ...voice } };
  player.update(state);
  const { showLine } = createSceneUi({
    el,
    game: { lines: [], state, pauseAt: null, reactionAt: null },
    voice: player,
    saveCursor() {},
    waitStatus: { stop() {} },
  });

  player.unlock();
  assert.doesNotThrow(() => showLine(readableCard(8)));
  await setImmediate();
  assert.equal(el.speaker.textContent, "Вера");
  assert.equal(el.line.textContent, "Стой.");
  assert.equal(el.voiceStatus.textContent, "Браузер не запустил озвучку.");
  assert.equal(fetch.mock.callCount(), 0);
});

function browserPlayback(t) {
  const requests = [];
  const starts = [];
  const stopped = [];
  const decoded = [];
  const cachedBuffer = { duration: 0.2 };
  const preferences = new Map([["visual-novel-voice", "on"]]);
  useBrowserGlobal(t, "localStorage", {
    getItem: (key) => preferences.get(key),
    setItem: (key, value) => preferences.set(key, value),
  });
  useBrowserGlobal(
    t,
    "AudioContext",
    class {
      currentTime = 4;
      destination = {};
      state = "running";
      async resume() {}
      async decodeAudioData(bytes) {
        decoded.push(new Uint8Array(bytes));
        return cachedBuffer;
      }
      createBuffer(channels, length, rate) {
        return {
          channels,
          length,
          rate,
          copyToChannel(samples) {
            this.samples = samples;
          },
        };
      }
      createBufferSource() {
        return {
          connect() {},
          disconnect() {},
          start(at) {
            starts.push({ at, buffer: this.buffer });
          },
          stop() {
            stopped.push(this.buffer);
          },
        };
      }
    },
  );
  t.mock.method(globalThis, "fetch", (url, options) => {
    const response = Promise.withResolvers();
    requests.push({ url, options, respond: response.resolve });
    return response.promise;
  });
  const el = { voiceSwitch: {}, voiceStatus: {} };
  const player = new VoicePlayer(el);
  player.update({ gameId, voice: { ...voice } });
  return { player, el, requests, starts, stopped, decoded, cachedBuffer };
}

function openVoiceStream(request) {
  let stream;
  request.respond(
    new Response(
      new ReadableStream({
        start(controller) {
          stream = controller;
        },
      }),
      { headers: { "Content-Type": "audio/l16; rate=24000; channels=1" } },
    ),
  );
  return stream;
}

// Value: protects=the current card starts audible PCM before EOF with samples intact across network boundaries;
// fails_when=playback waits for EOF, misreads little-endian samples, or overlaps adjacent chunks;
// why_new=existing helper tests bypass streaming fetch and buffer startup; seam=none;
// no_claim=audio output on hardware (response stream and AudioContext fixtures).
test("a prefetched PCM card starts before EOF and keeps split samples contiguous", async (t) => {
  const { player, requests, starts } = browserPlayback(t);
  const card = readableCard(8);
  player.unlock();
  player.prefetch(card, gameId);
  const stream = openVoiceStream(requests[0]);
  const first = new Uint8Array(6001);
  first.set([0, 128]);
  first[6000] = 0x00;
  stream.enqueue(first);
  await setImmediate();
  assert.equal(starts.length, 0);

  player.display(card, gameId);
  await setImmediate();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/voice");
  assert.equal(requests[0].options.method, "POST");
  assert.match(requests[0].options.headers.Accept, /audio\/L16/u);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    gameId,
    id: 8,
    turn: 2,
  });
  assert.equal(starts.length, 1);
  assert.equal(starts[0].buffer.channels, 1);
  assert.equal(starts[0].buffer.rate, 24_000);
  assert.equal(starts[0].buffer.samples.length, 3000);
  assert.equal(starts[0].buffer.samples[0], -1);

  stream.enqueue(new Uint8Array([0x40, 0, 0]));
  await setImmediate();
  assert.equal(starts.length, 2);
  assert.deepEqual([...starts[1].buffer.samples], [0.5, 0]);
  assert.equal(starts[1].at - starts[0].at, 3000 / 24_000);
  stream.close();
});

// Value: protects=opening a card retries a failed prefetch and never plays incomplete audio;
// fails_when=an interrupted speculative clip starts or leaves foreground playback silent;
// why_new=the existing stream test completes the prefetch successfully; seam=none;
// no_claim=actual browser audio output (Web Audio and response fixtures).
test("opening a card retries its interrupted prefetch without playing the fragment", async (t) => {
  const { player, el, requests, starts, cachedBuffer } = browserPlayback(t);
  const card = readableCard(8);
  player.unlock();
  player.prefetch(card, gameId);
  const stream = openVoiceStream(requests[0]);
  stream.enqueue(new Uint8Array(6000));
  await setImmediate();
  stream.error(new Error("disconnected"));
  await setImmediate();
  assert.equal(starts.length, 0);
  assert.doesNotMatch(el.voiceStatus.textContent, /disconnected/u);

  player.display(card, gameId);
  await setImmediate();
  assert.equal(starts.length, 0);
  assert.equal(requests.length, 2);
  requests[1].respond(
    new Response(new Uint8Array([82, 73, 70, 70]), {
      headers: { "Content-Type": "audio/wav" },
    }),
  );
  await setImmediate();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].buffer, cachedBuffer);
});

// Value: protects=leaving a card aborts its request and stops queued audio immediately;
// fails_when=an obsolete response can schedule or report an error after the next card opens;
// why_new=server stream tests do not exercise navigation or audio sources; seam=none;
// no_claim=actual browser socket cancellation (fetch and AudioContext fixtures).
test("advancing discards late stream data and plays the next saved WAV", async (t) => {
  const { player, el, requests, starts, stopped, decoded, cachedBuffer } =
    browserPlayback(t);
  player.display(readableCard(8), gameId);
  const stream = openVoiceStream(requests[0]);
  stream.enqueue(new Uint8Array(6000));
  await setImmediate();
  assert.equal(starts.length, 1);

  player.display(readableCard(9, "reaction"), gameId);
  assert.equal(requests[0].options.signal.aborted, true);
  assert.deepEqual(stopped, [starts[0].buffer]);
  const wav = new Uint8Array([82, 73, 70, 70]);
  requests[1].respond(
    new Response(wav, {
      headers: { "Content-Type": "audio/wav", "X-Voice-Spent-Usd": "0.02" },
    }),
  );
  stream.enqueue(new Uint8Array(6000));
  await setImmediate();
  stream.error(new Error("disconnected"));
  await setImmediate();
  assert.deepEqual(decoded, [wav]);
  assert.equal(starts.length, 2);
  assert.equal(starts[1].buffer, cachedBuffer);
  assert.equal(el.voiceStatus.textContent, "Озвучка: $0.02 из $3.00");
});

// Value: protects=disabling narration leaves character reactions available and shows a current generation error;
// fails_when=the browser requests disabled dialogue or drops a useful server error;
// why_new=current browser tests cover happy playback and stale errors; seam=none;
// no_claim=actual Vertex rejection behavior (HTTP response fixture).
test("disabled narration is silent and a character's budget failure is visible", async (t) => {
  const { player, el, requests, starts } = browserPlayback(t);
  player.update({ gameId, voice: { ...voice, narrator: false } });
  const narrator = readableCard(8);
  narrator.data.speaker = "Рассказчик";
  player.display(narrator, gameId);
  assert.equal(requests.length, 0);

  player.display(readableCard(9, "reaction"), gameId);
  requests[0].respond(
    Response.json({ error: "Достигнут лимит озвучки." }, { status: 429 }),
  );
  await setImmediate();
  assert.equal(starts.length, 0);
  assert.equal(el.voiceStatus.textContent, "Достигнут лимит озвучки.");
});

// Value: protects=restoring read dialogue stays silent and the voice switch controls later cards across reloads;
// fails_when=reload autoplays the saved card or turning off voice leaves a request running or the preference on;
// why_new=existing tests exercise already-enabled playback; seam=none;
// no_claim=browser storage permissions or trusted click behavior (storage and audio fixtures).
test("restoring a read card stays silent and the voice setting survives reload", (t) => {
  const { player, el, requests } = browserPlayback(t);
  player.display(readableCard(8), gameId, true);
  assert.equal(requests.length, 0);

  player.display(readableCard(9), gameId);
  assert.equal(requests.length, 1);
  player.toggle();
  assert.equal(el.voiceSwitch.checked, false);
  assert.equal(requests[0].options.signal.aborted, true);

  const reopened = new VoicePlayer(el);
  reopened.update({ gameId, voice: { ...voice } });
  reopened.display(readableCard(10), gameId);
  assert.equal(el.voiceSwitch.checked, false);
  assert.equal(requests.length, 1);

  reopened.toggle();
  assert.equal(el.voiceSwitch.checked, true);
  assert.equal(JSON.parse(requests[1].options.body).id, 10);
});

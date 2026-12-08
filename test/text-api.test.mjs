import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { StoryEngine } from "../dist/engine/index.js";
import { Narrator } from "../dist/narrator/index.js";
import { locations } from "../dist/server/files.js";
import { Runtime } from "../dist/server/runtime.js";
import { StoryStore } from "../dist/store/index.js";
import {
  AgyWriter,
  createWriter,
  TextApiWriter,
} from "../dist/writers/index.js";

const fixture = (name) =>
  readFileSync(new URL(`fixtures/depot/${name}`, import.meta.url), "utf8");
const stage = (text) => packet({ choices: [{ delta: { content: text } }] });
const finish = packet({ choices: [{ finish_reason: "stop" }] });
const closingNote = "Проводник всегда носит два ключа.";
const chosenFact = "За синей дверью есть аптечка.";
const unplayedFact = "Запасной ключ лежит на крыше.";
const done = "data: [DONE]\n\n";

// Value: protects=oversized API requests remain local and do not affect later sends;
// fails_when=a large UTF-8 payload reaches the provider or leaves the session busy;
// why_new=existing tests only exercise upstream and transport rejections;
// seam=none; no_claim=upstream model input capacity.
test("the writer rejects oversized UTF-8 requests before contacting the proxy", async (t) => {
  const proxy = await fakeProxy(t, [success("ok")]);
  const session = await proxy.writer.open({
    system: "rules",
    purpose: "scene",
  });
  t.after(() => session.close());
  await assert.rejects(
    Array.fromAsync(session.send("я".repeat(300_000))),
    /TEXT_API_INPUT_LIMIT/u,
  );
  assert.equal(proxy.received.length, 0);
  assert.deepEqual(await Array.fromAsync(session.send("continue")), ["ok"]);
});

// Value: protects=a long saved scene can finish without resending or losing old cards;
// fails_when=retry sends the full transcript, loses the last card, or rewrites saved dialogue;
// why_new=the existing draft-recovery test uses only two saved cards;
// seam=none; no_claim=continuation prose quality.
test("an oversized saved continuation sends a bounded excerpt and keeps its cards", async (t) => {
  const proxy = await fakeProxy(t, [
    success(fixture("arc-turn2.jsonl").trim().split("\n").slice(-2).join("\n")),
  ]);
  const store = new StoryStore(":memory:");
  t.after(() => store.close());
  const game = store.createGame("long-draft", 6, {
    notes: "",
    heroes: [],
    places: [],
    musicTags: [],
  });
  const opening = store.beginOpening(game.id).turn;
  const foundation = fixture("arc-turn1.jsonl")
    .trim()
    .split("\n")
    .map(JSON.parse);
  for (const row of foundation) store.appendStageEvent(opening.id, row);
  store.completeTurn(opening.id, null);
  const { turn } = store.acceptAction(
    game.id,
    opening.id,
    { kind: "typed", text: "Жду." },
    "wait",
  );
  const frame = JSON.parse(fixture("arc-turn2.jsonl").split("\n")[0]);
  store.appendStageEvent(turn.id, frame);
  const lines = Array.from({ length: 500 }, (_, index) => ({
    kind: "line",
    speaker: "Рассказчик",
    expression: null,
    text: `Карточка ${index}. ${"Тихо в депо. ".repeat(45)}`,
  }));
  lines.at(-1).text += "я".repeat(12_000) + "Свет погас.";
  for (const line of lines) store.appendStageEvent(turn.id, line);
  store.markRetry(turn.id, "Interrupted continuation");
  const engine = new StoryEngine(store, new Narrator({ writer: proxy.writer }));
  engine.resume(game.id);
  await engine.waitForTurn(turn.id);
  const prompt = proxy.received[0].body.messages.at(-1).content;
  assert.ok(Buffer.byteLength(prompt) < 20 * 1024);
  assert.match(prompt, /Свет погас\./u);
  assert.doesNotMatch(prompt, /Карточка 0\./u);
  assert.equal(store.getTurn(turn.id).status, "complete");
  assert.deepEqual(
    store.getStageEvents(turn.id).filter(({ kind }) => kind === "line"),
    lines,
  );
});

// Value: protects=writer startup rejects unusable configuration before sending;
// fails_when=invalid model IDs or unsafe base URL options are accepted;
// why_new=the missing key and URL credential cases exercise different checks;
// seam=none; no_claim=upstream model availability.
test("API is the text default and agy is available without API credentials", () => {
  const apiKey = randomUUID();
  assert.ok(
    createWriter(undefined, { VN_TEXT_MODE: "agy" }) instanceof AgyWriter,
  );
  assert.throws(
    () => createWriter(undefined, {}),
    /TEXT_API_CONFIG.*VN_TEXT_API_KEY/,
  );
  assert.throws(
    () =>
      createWriter(undefined, {
        VN_TEXT_API_KEY: apiKey,
        VN_TEXT_BASE_URL: "https://secret@localhost/v1",
      }),
    (error) =>
      /TEXT_API_CONFIG.*VN_TEXT_BASE_URL/.test(error.message) &&
      !error.message.includes("secret@"),
  );
  assert.throws(
    () => createWriter(undefined, { VN_TEXT_MODE: "invalid" }),
    /TEXT_API_CONFIG.*VN_TEXT_MODE/,
  );
  assert.throws(
    () =>
      createWriter(undefined, {
        VN_TEXT_API_KEY: apiKey,
        VN_TEXT_BASE_URL: "https://proxy.example/v1",
        VN_TEXT_MODEL: "   ",
      }),
    /TEXT_API_CONFIG.*VN_TEXT_MODEL/,
  );
  assert.throws(
    () =>
      createWriter(undefined, {
        VN_TEXT_API_KEY: apiKey,
        VN_TEXT_BASE_URL: "https://proxy.example/v1?debug=1",
      }),
    /TEXT_API_CONFIG.*VN_TEXT_BASE_URL/,
  );
  const localNetwork = {
    VN_TEXT_BASE_URL: "http://proxy.example/v1",
    VN_TEXT_API_KEY: apiKey,
  };
  assert.throws(
    () => createWriter(undefined, localNetwork),
    /TEXT_API_CONFIG.*HTTPS/,
  );
  assert.ok(
    createWriter(undefined, {
      ...localNetwork,
      VN_TEXT_ALLOW_HTTP: "1",
    }) instanceof TextApiWriter,
  );
});

test("the writer streams split UTF-8 frames, ignores metadata, and reads usage", async (t) => {
  const proxy = await fakeProxy(t, [
    async (reply) => {
      reply.writeHead(200, { "Content-Type": "text/event-stream" });
      const frame = Buffer.from(
        ': keepalive\r\n\r\ndata: {"choices": [\r\ndata: {"delta":{"role":"assistant","content":"Вера","reasoning":"internal"}}]}\r\n\r\n',
      );
      const split = frame.indexOf(Buffer.from("В")) + 1;
      reply.write(frame.subarray(0, split));
      await delay(5);
      reply.end(
        Buffer.concat([
          frame.subarray(split),
          Buffer.from(
            finish +
              packet({ choices: [], usage: { prompt_tokens: 21 } }) +
              done,
          ),
        ]),
      );
    },
  ]);
  const session = await proxy.writer.open({
    system: "rules",
    purpose: "scene",
  });
  assert.deepEqual(await Array.fromAsync(session.send("prompt")), ["Вера"]);
  assert.equal(session.contextTokens, 21);
  assert.deepEqual(proxy.received[0], {
    path: "/v1/chat/completions",
    auth: `Bearer ${proxy.apiKey}`,
    userAgent: "visuai",
    body: {
      model: "anthropic/claude-haiku-5.5",
      stream: true,
      max_tokens: 8192,
      reasoning: { enabled: false },
      messages: [
        { role: "system", content: "rules" },
        { role: "user", content: "prompt" },
      ],
    },
  });
  await session.close();
});

test("provider, HTTP, and timeout errors surface without upstream bodies", async (t) => {
  const proxy = await fakeProxy(t, [
    (reply) => reply.writeHead(401).end("private-credentials"),
    (reply) =>
      stream(
        reply,
        stage("partial") +
          packet({
            id: "gen-example",
            error: { message: "private-credentials" },
          }) +
          done,
      ),
    (reply) => stream(reply, finish + done),
    (reply) =>
      reply
        .writeHead(200, { "Content-Type": "text/event-stream" })
        .flushHeaders(),
  ]);
  const session = await proxy.writer.open({ system: "rules" });
  await assert.rejects(
    Array.fromAsync(session.send("prompt")),
    /TEXT_API_HTTP_401.*VN_TEXT_API_KEY/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("prompt")),
    /TEXT_API_STREAM.*request gen-example/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("prompt")),
    /TEXT_API_STREAM.*without a complete answer/,
  );
  const quick = new TextApiWriter({
    endpoint: new URL("chat/completions", proxy.base),
    model: "test",
    apiKey: "key",
    timeoutMs: 200,
  });
  const timed = await quick.open({ system: "rules" });
  await assert.rejects(
    Array.fromAsync(timed.send("prompt")),
    /TEXT_API_TIMEOUT/,
  );
  assert.equal(proxy.received.length, 4);
  await Promise.all([session.close(), timed.close()]);
});

// Value: protects=actionable proxy failures and malformed stream rejection;
// fails_when=status guidance or stop and frame validation regress;
// why_new=the provider test exercises 401, empty text, and timeout;
// seam=none; no_claim=provider acceptance (local fake proxy).
test("HTTP credit/rate errors and malformed streams remain actionable", async (t) => {
  const proxy = await fakeProxy(t, [
    (reply) => reply.writeHead(402).end("private-credit-details"),
    (reply) => reply.writeHead(429).end("private-rate-details"),
    (reply) =>
      reply.writeHead(200, { "Content-Type": "application/json" }).end("{}"),
    (reply) => stream(reply, 'data: {"choices":[\n\n' + done),
    (reply) => stream(reply, stage("partial") + done),
    (reply) =>
      stream(
        reply,
        stage("partial") + packet({ choices: [{ finish_reason: "length" }] }),
      ),
  ]);
  const session = await proxy.writer.open({ system: "rules" });
  await assert.rejects(
    Array.fromAsync(session.send("credit")),
    /TEXT_API_HTTP_402.*credits.*BYOK/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("rate")),
    /TEXT_API_HTTP_429.*rate limit/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("content-type")),
    /TEXT_API_STREAM.*event stream/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("json")),
    /TEXT_API_STREAM.*invalid event/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("empty")),
    /TEXT_API_STREAM.*complete answer/,
  );
  await assert.rejects(
    Array.fromAsync(session.send("limited")),
    /TEXT_API_STREAM.*output token limit/,
  );
  await session.close();
});

test("the Gemini AI Proxy route streams scene context as ordinary messages", async (t) => {
  const proxy = await fakeProxy(t, [success("scene")]);
  const { apiKey } = proxy;
  const writer = createWriter(undefined, {
    VN_TEXT_BASE_URL: proxy.base,
    VN_TEXT_API_KEY: apiKey,
    VN_TEXT_MODEL: "google/gemini-3.5-flash-lite+vertex",
  });
  const session = await writer.open({
    system: "rules and story",
    purpose: "scene",
    sceneCache: { gameId: "saved-game", references: "world cards" },
  });
  assert.deepEqual(await Array.fromAsync(session.send("current action")), [
    "scene",
  ]);
  const { body } = proxy.received[0];
  assert.equal(body.model, "google/gemini-3.5-flash-lite+vertex");
  assert.equal(body.session_id, undefined);
  assert.equal(body.reasoning, undefined);
  assert.deepEqual(body.messages, [
    { role: "system", content: "rules and story\n\nworld cards" },
    { role: "user", content: "current action" },
  ]);
  await session.close();
});

// Value: protects=the persisted API prefix preserves played facts, witnesses, and the visible cast;
// fails_when=choice effects leak from an unplayed branch or the handoff reverts to the scene roster;
// why_new=prior assertions checked reaction text and a legacy stage with no per-card cast;
// seam=none; no_claim=provider interpretation of the request (local fake proxy).
test("API prep repairs JSON, and continuation repairs a durable draft after reopening an agy save", async (t) => {
  const next = fixture("arc-turn2.jsonl").trim().split("\n");
  const cut = Promise.withResolvers();
  t.after(cut.resolve);
  const portrait = JSON.stringify({
    kind: "portrait",
    name: "Новый мастер",
    look: "Рабочий плащ.",
  });
  const prefix = [next[0], portrait, ...next.slice(1, 3)].join("\n") + "\n";
  const repair = [...next.slice(0, 4), next[1], ...next.slice(-2)].join("\n");
  const proxy = await fakeProxy(t, [
    success("{}"),
    success(fixture("prep-world.json")),
    success(fixture("prep-story.json")),
    success(openingWithChoiceFacts()),
    async (reply) => {
      reply
        .writeHead(200, { "Content-Type": "text/event-stream" })
        .write(stage(prefix));
      await cut.promise;
      reply.end();
    },
    success(repair),
    success(fixture("arc-turn3.jsonl")),
  ]);
  const root = await mkdtemp(join(tmpdir(), "novel-api-"));
  const options = {
    root,
    src: resolve("src"),
    writer: proxy.writer,
    art: false,
  };
  let runtime = new Runtime(options);
  t.after(async () => {
    await runtime.stop();
    await rm(root, { recursive: true, force: true });
  });
  const { gameId } = runtime.command("start", {
    notes: "Ночная смена. ".repeat(800) + closingNote,
    turnLimit: 6,
  });
  const saved = JSON.parse(readFileSync(join(root, "current.json"), "utf8"));
  const files = locations(root, saved);
  await event(runtime, 1, "accepted");
  assertPreparation(proxy.received);
  usingLegacySession(files.db, gameId);

  runtime.command("action", { turn: 1, key: "continue-once", choice: 0 });
  await event(runtime, 2, "line");
  const lines = () =>
    runtime.state().events.filter(({ data }) => data.kind === "line");
  const before = lines();
  const index = savePartialCursor(runtime, before.at(-1));
  cut.resolve();
  const retry = await event(runtime, 2, "retry");
  assert.match(retry.data.message, /TEXT_API_STREAM/);
  assert.equal(proxy.received.length, 5);
  await runtime.stop();
  runtime = new Runtime(options);
  await event(runtime, 2, "retry");
  assert.equal(runtime.state().cursor.index, index);
  runtime.command("retry", { turn: 2 });
  await event(runtime, 2, "accepted");
  assert.deepEqual(lines().slice(0, before.length), before);
  assert.deepEqual(
    lines()
      .slice(before.length)
      .map(({ data }) => data.text),
    [next[3], next[1]].map((row) => JSON.parse(row).text),
  );
  assert.equal(
    runtime.state().events.filter(({ data }) => data.kind === "stage").length,
    1,
  );
  runtime.command("action", { turn: 2, key: "continue-again", choice: 0 });
  await event(runtime, 3, "accepted");
  assertCacheRequests(proxy.received.slice(3), gameId, before[0].data.text);
  assertRepairedHistory(proxy.received.slice(4), JSON.parse(next[3]).text);
});

function savePartialCursor(runtime, line) {
  const state = runtime.state();
  const visible = state.events.map(({ data }) => data.kind);
  assert.ok(visible.includes("stage") && visible.includes("line"));
  assert.ok(!visible.includes("choices") && !visible.includes("accepted"));
  const index = state.events
    .filter(({ data }) => ["line", "reaction"].includes(data.kind))
    .findIndex(({ id }) => id === line.id);
  runtime.command("cursor", { turn: 2, index, outcome: false });
  return index;
}

function assertPreparation(requests) {
  assert.deepEqual(
    requests[1].body.messages.map(({ role }) => role),
    ["system", "user", "assistant", "user"],
  );
  assert.equal(requests[1].body.reasoning, undefined);
  assert.equal(requests[1].body.session_id, undefined);
  assert.equal(typeof requests[1].body.messages[0].content, "string");
}

function openingWithChoiceFacts() {
  const events = fixture("arc-turn1.jsonl").trim().split("\n").map(JSON.parse);
  const { choices } = events.find(({ kind }) => kind === "choices");
  choices[0].effects.facts = [chosenFact];
  choices[0].reaction.at(-1).cast = ["Вера"];
  choices[1].effects.facts = [unplayedFact];
  return events.map((event) => JSON.stringify(event)).join("\n");
}

function assertCacheRequests(requests, gameId, savedLine) {
  const [opening, next, retry, later] = requests.map(({ body }) => body);
  const [system, openingUser] = opening.messages;
  for (const body of [opening, next, retry, later]) {
    assert.equal(body.session_id, gameId);
    assert.deepEqual(body.reasoning, { enabled: false });
    assert.deepEqual(body.cache_control, { type: "ephemeral" });
    assert.deepEqual(body.messages[0], system);
  }
  assert.deepEqual(
    system.content.map(({ cache_control }) => cache_control),
    [{ type: "ephemeral" }, { type: "ephemeral" }],
  );
  assert.ok(system.content[0].text.includes(closingNote));
  const secret = JSON.parse(fixture("prep-story.json")).secret[0].fact;
  assert.ok(system.content[0].text.includes(secret));
  assert.deepEqual(
    opening.messages.map(({ role }) => role),
    ["system", "user"],
  );
  assert.match(openingUser.content, /Открой историю/u);

  const [, reusedOpening, openingAssistant, nextUser] = next.messages;
  assert.deepEqual(
    next.messages.map(({ role }) => role),
    ["system", "user", "assistant", "user"],
  );
  assert.deepEqual(reusedOpening, openingUser);
  assertPlayedScene(openingAssistant.content, "arc-turn1.jsonl");
  assert.ok(!openingAssistant.content.includes(secret));
  assert.ok(!openingAssistant.content.includes(chosenFact));
  assert.ok(!openingAssistant.content.includes(unplayedFact));
  const factNote = nextUser.content
    .split("\n")
    .find((line) => line.startsWith("[") && line.includes(chosenFact));
  assert.ok(factNote, "the request carries the committed choice facts");
  const fact = JSON.parse(factNote).find(({ text }) => text === chosenFact);
  assert.deepEqual(fact.witnesses, ["Семён Ильич", "Вера"]);
  assert.deepEqual(fact.knownBy, fact.witnesses);
  assert.ok(!nextUser.content.includes(unplayedFact));
  assert.deepEqual(retry.messages.slice(0, -1), next.messages.slice(0, -1));
  const retryUser = retry.messages.at(-1);
  assert.equal(retryUser.role, "user");
  assert.ok(retryUser.content.startsWith(nextUser.content));
  assert.doesNotMatch(
    nextUser.content,
    /^(Основа|Тайна, игроку не показывается):/mu,
  );
  assertSceneHandoff(nextUser.content);
  assertSceneHandoff(retryUser.content);
  assert.doesNotMatch(
    nextUser.content,
    /Новый мастер|Последние сыгранные ходы/u,
  );
  assert.match(
    retryUser.content.slice(nextUser.content.length),
    /Новый мастер/u,
  );
  assert.ok(
    retryUser.content.slice(nextUser.content.length).includes(savedLine),
  );
}

function assertRepairedHistory(requests, repairedLine) {
  const [next, , later] = requests.map(({ body }) => body.messages);
  assert.deepEqual(later.slice(0, next.length), next);
  assert.deepEqual(
    later.slice(next.length).map(({ role }) => role),
    ["assistant", "user"],
  );
  const repaired = later[next.length].content;
  assert.equal(repaired.split(repairedLine).length - 1, 1);
  assertPlayedScene(repaired, "arc-turn2.jsonl");
  assert.ok(repaired.includes(`${chosenFact} (свидетели: Семён Ильич, Вера`));
  assert.ok(!repaired.includes(unplayedFact));
  assert.equal(later.at(-1).content.split("Новый мастер").length - 1, 1);
}

function assertPlayedScene(prompt, name) {
  const events = fixture(name).trim().split("\n").map(JSON.parse);
  const [start, ...rows] = prompt.split("\n");
  assert.equal(start, "<played_scene>");
  assert.equal(rows.pop(), "</played_scene>");
  const archived = rows.map(JSON.parse);
  assert.ok(archived.every(({ kind }) => kind !== "choices"));
  assert.equal(archived.at(-1).kind, "memory");
  assert.ok(prompt.includes(events.find(({ kind }) => kind === "line").text));
  const { choices } = events.find(({ kind }) => kind === "choices");
  for (const choice of choices) {
    assert.ok(!prompt.includes(choice.label));
    for (const { text } of choice.reaction) assert.ok(!prompt.includes(text));
  }
}

function assertSceneHandoff(prompt) {
  const [stage, ...events] = fixture("arc-turn1.jsonl")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const { choices } = events.find((event) => event.kind === "choices");
  assert.ok(
    prompt.includes(`Текущий кадр: ${stage.background}, ${stage.time}.`),
  );
  assert.ok(prompt.includes("В кадре: Вера."));
  for (const { speaker, text } of choices[0].reaction) {
    assert.ok(prompt.includes(`${speaker}: ${text}`));
  }
  for (const { text } of choices[1].reaction) {
    assert.ok(!prompt.includes(text));
  }
}

function usingLegacySession(file, gameId) {
  const db = new DatabaseSync(file);
  try {
    db.prepare(
      "INSERT INTO sessions (game_id, conversation_id, completed_turn, token_count) VALUES (?, 'agy-legacy', 1, 1000)",
    ).run(gameId);
  } finally {
    db.close();
  }
}

function packet(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function stream(reply, data) {
  reply.writeHead(200, { "Content-Type": "text/event-stream" }).end(data);
}

function success(text) {
  return (reply) => stream(reply, stage(text) + finish + done);
}

async function fakeProxy(t, replies) {
  const received = [];
  const server = createServer(async (request, reply) => {
    const chunks = await Array.fromAsync(request);
    const { authorization: auth } = request.headers;
    received.push({
      path: request.url,
      auth,
      userAgent: request.headers["user-agent"],
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    const send = replies[received.length - 1];
    if (send) await send(reply);
    else reply.writeHead(500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  );
  const base = `http://127.0.0.1:${server.address().port}/v1/`;
  const apiKey = randomUUID();
  const writer = createWriter(undefined, {
    VN_TEXT_BASE_URL: base,
    VN_TEXT_API_KEY: apiKey,
  });
  return { received, writer, base, apiKey };
}

async function event(runtime, turn, kind) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const row = runtime
      .events(0)
      .find((row) => row.turn === turn && row.data.kind === kind);
    if (row) return row;
    const state = runtime.state();
    if (state.phase === "error") throw new Error(state.step);
    await delay(10);
  }
  throw new Error(`Missing ${kind} event on turn ${turn}.`);
}

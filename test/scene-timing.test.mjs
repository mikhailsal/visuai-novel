import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StoryEngine } from "../dist/engine/index.js";
import { readPlayableEvents } from "../dist/store/event-rows.js";
import { StoryStore } from "../dist/store/index.js";

const world = {
  notes: "test",
  heroes: [{ id: "vera", name: "Vera", poses: ["neutral"] }],
  places: [{ id: "yard", name: "Yard", times: ["night"] }],
  musicTags: [],
};

const stage = {
  kind: "stage",
  background: "yard",
  time: "night",
  cast: ["Vera"],
  music: [],
  request_image: null,
};
const choices = {
  kind: "choices",
  choices: ["One", "Two", "Three"].map((label, index) => ({
    id: String(index + 1),
    label,
    reaction: [],
    effects: { facts: [], promises: [] },
  })),
};
const memory = {
  kind: "memory",
  summary: "done",
  facts: [],
  promises: [],
  resolved: [],
};

async function fixture(t, turns = 12) {
  const directory = await mkdtemp(join(tmpdir(), "scene-timing-"));
  const store = new StoryStore(join(directory, "save.sqlite"));
  store.createGame("game", turns, world);
  t.after(() => {
    store.close();
    return rm(directory, { recursive: true, force: true });
  });
  return store;
}

function finish(store, turn) {
  for (const event of [stage, choices, memory])
    store.appendStageEvent(turn.id, event);
  store.completeTurn(turn.id, null);
}

function clock(t, initial = 0) {
  const original = Date.now;
  let now = initial;
  Date.now = () => now;
  t.after(() => {
    Date.now = original;
  });
  return (next) => {
    now = next;
  };
}

test("scene timing averages ten normal turns and falls back for old saves", async (t) => {
  const setNow = clock(t, 0);
  const store = await fixture(t);
  let parent = store.beginOpening("game").turn;
  finish(store, parent);
  for (let index = 0; index < 11; index += 1) {
    setNow(index * 100);
    const turn = store.acceptAction(
      "game",
      parent.id,
      { kind: "typed", text: String(index) },
      `turn-${String(index)}`,
    ).turn;
    if (index === 1)
      store.database
        .prepare("DELETE FROM scene_timing WHERE turn_id = ?")
        .run(turn.id);
    setNow(index * 100 + index);
    finish(store, turn);
    parent = turn;
  }
  const timing = new StoryEngine(store, {}).sceneTiming("game");
  assert.deepEqual(timing, { averageMs: 5.5, sampleCount: 10, active: null });
});

test("legacy retry markers and negative durations stay out of the average", async (t) => {
  const setNow = clock(t, 0);
  const store = await fixture(t, 4);
  const opening = store.beginOpening("game").turn;
  finish(store, opening);
  setNow(10);
  const normal = store.acceptAction(
    "game",
    opening.id,
    { kind: "typed", text: "normal" },
    "normal",
  ).turn;
  setNow(15);
  finish(store, normal);
  setNow(20);
  const retried = store.acceptAction(
    "game",
    normal.id,
    { kind: "typed", text: "retry" },
    "retry",
  ).turn;
  store.markRetry(retried.id, "interrupted");
  store.database
    .prepare("DELETE FROM scene_timing WHERE turn_id = ?")
    .run(retried.id);
  setNow(40);
  finish(store, retried);
  setNow(50);
  const corrected = store.acceptAction(
    "game",
    retried.id,
    { kind: "typed", text: "clock correction" },
    "clock-correction",
  ).turn;
  setNow(55);
  finish(store, corrected);
  store.database
    .prepare("UPDATE turns SET created_at = ? WHERE id = ?")
    .run(60, corrected.id);
  assert.deepEqual(new StoryEngine(store, {}).sceneTiming("game"), {
    averageMs: 5,
    sampleCount: 1,
    active: null,
  });
});

test("retry resumes with a fresh clock and keeps its released prefix readable", async (t) => {
  const setNow = clock(t, 100);
  const store = await fixture(t, 4);
  const opening = store.beginOpening("game").turn;
  finish(store, opening);
  setNow(110);
  const normal = store.acceptAction(
    "game",
    opening.id,
    { kind: "typed", text: "normal" },
    "normal-before-retry",
  ).turn;
  setNow(115);
  finish(store, normal);
  setNow(120);
  const attempted = store.acceptAction(
    "game",
    normal.id,
    { kind: "typed", text: "retry" },
    "retry-attempt",
  ).turn;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let repairs = 0;
  const staging = {
    async *playTurn() {
      yield stage;
    },
    async *repairTurn() {
      repairs += 1;
      if (repairs === 1) return;
      await gate;
      yield choices;
      yield memory;
    },
  };
  const engine = new StoryEngine(store, staging);
  const started = engine.resume("game");
  assert.equal(started?.turnId, attempted.id);
  await engine.waitForTurn(attempted.id);
  assert.equal(store.getGame("game").phase, "retry");
  assert.equal(engine.sceneTiming("game").active, null);

  setNow(500);
  const resumed = engine.resume("game");
  assert.equal(resumed?.status, "staged");
  await Promise.resolve();
  assert.deepEqual(engine.sceneTiming("game").active, {
    turn: 3,
    elapsedMs: 0,
    phase: "repairing",
  });
  assert.equal(store.getGame("game").phase, "staging");
  assert.deepEqual(
    readPlayableEvents(store.database, "game", 0, 3).map(
      (event) => event.data.kind,
    ),
    ["player", "stage", "retry"],
  );
  release();
  await engine.waitForTurn(attempted.id);
  assert.equal(store.getGame("game").phase, "awaiting_action");
  assert.deepEqual(engine.sceneTiming("game"), {
    averageMs: 5,
    sampleCount: 1,
    active: null,
  });
});

test("a terminal draft exposes finishing without resetting a running attempt", async (t) => {
  const setNow = clock(t, 10);
  const store = await fixture(t, 2);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const staging = {
    async *playTurn() {
      yield stage;
      yield choices;
      await gate;
      yield memory;
    },
  };
  const engine = new StoryEngine(store, staging);
  const started = engine.startOpening("game");
  await new Promise((resolve) => setImmediate(resolve));
  const before = engine.sceneTiming("game").active;
  assert.deepEqual(before, { turn: 1, elapsedMs: 0, phase: "finishing" });
  engine.resume("game");
  setNow(20);
  assert.deepEqual(engine.sceneTiming("game").active, {
    turn: 1,
    elapsedMs: 10,
    phase: "finishing",
  });
  release();
  await engine.waitForTurn(started.turnId);
});

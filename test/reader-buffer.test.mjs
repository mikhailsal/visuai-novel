import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readPlayableEvents } from "../dist/store/event-rows.js";
import { StoryStore } from "../dist/store/index.js";

const world = {
  notes: "test",
  heroes: [{ id: "vera", name: "Вера", poses: ["neutral"] }],
  places: [{ id: "yard", name: "Yard", times: ["night"] }],
  musicTags: [],
};

const stage = {
  kind: "stage",
  background: "yard",
  time: "night",
  cast: ["Вера"],
  music: [],
  request_image: null,
};
const line = {
  kind: "line",
  speaker: "Вера",
  expression: "neutral",
  text: "Already written, not yet readable.",
};
const choices = {
  kind: "choices",
  choices: [
    {
      id: "1",
      label: "One",
      reaction: [],
      effects: { facts: [], promises: [] },
    },
    {
      id: "2",
      label: "Two",
      reaction: [],
      effects: { facts: [], promises: [] },
    },
    {
      id: "3",
      label: "Three",
      reaction: [],
      effects: { facts: [], promises: [] },
    },
  ],
};
const memory = {
  kind: "memory",
  summary: "done",
  facts: [],
  promises: [],
  resolved: [],
};

async function storeFor(t) {
  const directory = await mkdtemp(join(tmpdir(), "reader-buffer-"));
  const file = join(directory, "save.sqlite");
  let store = new StoryStore(file);
  t.after(() => {
    store.close();
    return rm(directory, { recursive: true, force: true });
  });
  store.createGame("game", 2, world);
  return {
    get store() {
      return store;
    },
    reopen() {
      store.close();
      store = new StoryStore(file);
    },
  };
}

function kinds(events) {
  return events.map((event) => event.data.kind);
}

test("a held streaming turn becomes readable as one completed card", async (t) => {
  const fixture = await storeFor(t);
  const turn = fixture.store.beginOpening("game").turn;
  fixture.store.appendStageEvent(turn.id, stage);
  fixture.store.appendStageEvent(turn.id, line);
  fixture.store.appendStageEvent(turn.id, choices);
  fixture.store.appendStageEvent(turn.id, memory);

  assert.deepEqual(readPlayableEvents(fixture.store.database, "game", 0), []);
  fixture.store.completeTurn(turn.id, null);
  const playable = readPlayableEvents(fixture.store.database, "game", 0);
  assert.deepEqual(kinds(playable), ["stage", "line", "choices", "accepted"]);
  assert.deepEqual(
    playable.map((event) => event.id),
    [...playable.map((event) => event.id)].sort((a, b) => a - b),
  );
  assert.deepEqual(
    readPlayableEvents(fixture.store.database, "game", playable.at(-1).id),
    [],
  );
});

test("API continuations emit an ordered prefix and publish the terminal only at commit", async (t) => {
  const fixture = await storeFor(t);
  let store = fixture.store;
  const opening = store.beginOpening("game").turn;
  for (const event of [stage, line, choices, memory])
    store.appendStageEvent(opening.id, event);
  store.completeTurn(opening.id, null);
  const read = (after) =>
    readPlayableEvents(store.database, "game", after, 2, 1);
  const { turn } = store.acceptAction(
    "game",
    opening.id,
    { kind: "typed", text: "Continue." },
    "continue",
  );
  const delivered = read(0);
  assert.deepEqual(kinds(delivered), ["player"]);
  store.appendStageEvent(turn.id, stage, 1);
  assert.deepEqual(read(delivered.at(-1).id), []);

  store.appendStageEvent(turn.id, {
    kind: "portrait",
    name: "Николай",
    look: "Пальто",
  });
  store.appendStageEvent(turn.id, line);
  const firstBatch = read(delivered.at(-1).id);
  assert.deepEqual(kinds(firstBatch), ["stage", "line"]);
  delivered.push(...firstBatch);
  fixture.reopen();
  store = fixture.store;
  assert.deepEqual(
    readPlayableEvents(store.database, "game", 0, 2, 2),
    delivered,
  );
  assert.deepEqual(read(0), delivered);

  store.appendStageEvent(turn.id, { ...line, text: "A second card." });
  store.appendStageEvent(turn.id, { kind: "end", outcome: "Done." });
  store.appendStageEvent(turn.id, memory);
  const nextBatch = read(delivered.at(-1).id);
  assert.deepEqual(kinds(nextBatch), ["line"]);
  delivered.push(...nextBatch);
  store.completeTurn(turn.id, "Done.");
  const terminal = read(delivered.at(-1).id);
  assert.deepEqual(kinds(terminal), ["end", "accepted"]);
  assert.deepEqual(read(0), [...delivered, ...terminal]);
});

test("saved player and reaction events stay visible while their next card is held", async (t) => {
  const fixture = await storeFor(t);
  const opening = fixture.store.beginOpening("game").turn;
  for (const event of [stage, line, choices, memory])
    fixture.store.appendStageEvent(opening.id, event);
  fixture.store.completeTurn(opening.id, null);
  const cursor = readPlayableEvents(fixture.store.database, "game", 0).at(
    -1,
  ).id;

  const typed = fixture.store.acceptAction(
    "game",
    opening.id,
    { kind: "typed", text: "I wait." },
    "typed",
  ).turn;
  fixture.store.appendStageEvent(typed.id, stage);
  assert.deepEqual(
    kinds(readPlayableEvents(fixture.store.database, "game", cursor)),
    ["player"],
  );

  fixture.store.markRetry(typed.id, "writer stopped");
  const retry = readPlayableEvents(fixture.store.database, "game", cursor);
  assert.deepEqual(kinds(retry), ["player", "stage", "retry"]);
  const retryCursor = retry.at(-1).id;
  fixture.store.appendStageEvent(typed.id, line);
  assert.deepEqual(
    readPlayableEvents(fixture.store.database, "game", retryCursor),
    [],
  );
  fixture.store.appendStageEvent(typed.id, choices);
  fixture.store.appendStageEvent(typed.id, memory);
  fixture.store.completeTurn(typed.id, null);
  assert.deepEqual(
    kinds(readPlayableEvents(fixture.store.database, "game", retryCursor)),
    ["line", "choices", "accepted"],
  );

  fixture.reopen();
  const snapshot = readPlayableEvents(fixture.store.database, "game", 0);
  assert.deepEqual(kinds(snapshot), [
    "stage",
    "line",
    "choices",
    "accepted",
    "player",
    "stage",
    "retry",
    "line",
    "choices",
    "accepted",
  ]);
  assert.deepEqual(
    readPlayableEvents(fixture.store.database, "game", 0, 2).map(
      (event) => event.turn,
    ),
    Array(6).fill(2),
  );
});

test("a two-card buffer holds the first continuation card and releases both in order", async (t) => {
  const { store } = await storeFor(t);
  const opening = store.beginOpening("game").turn;
  for (const event of [stage, line, choices, memory])
    store.appendStageEvent(opening.id, event);
  store.completeTurn(opening.id, null);
  const { turn } = store.acceptAction(
    "game",
    opening.id,
    { kind: "typed", text: "Continue." },
    "continue",
  );
  const read = (after = 0) =>
    readPlayableEvents(store.database, "game", after, 2, 2);
  const cursor = read().at(-1).id;
  store.appendStageEvent(turn.id, stage);
  store.appendStageEvent(turn.id, line);
  assert.deepEqual(read(cursor), []);

  store.appendStageEvent(turn.id, { ...line, text: "A second card." });
  const batch = read(cursor);
  assert.deepEqual(kinds(batch), ["stage", "line", "line"]);
  store.appendStageEvent(turn.id, { ...line, text: "A third card." });
  assert.deepEqual(kinds(read(batch.at(-1).id)), ["line"]);
});

test("a choice reaction is readable before its replacement scene completes", async (t) => {
  const fixture = await storeFor(t);
  const opening = fixture.store.beginOpening("game").turn;
  const reactiveChoices = {
    ...choices,
    choices: choices.choices.map((choice, index) =>
      index === 0
        ? {
            ...choice,
            reaction: [
              {
                speaker: "Вера",
                expression: "neutral",
                text: "A saved reaction.",
              },
            ],
          }
        : choice,
    ),
  };
  for (const event of [stage, line, reactiveChoices, memory])
    fixture.store.appendStageEvent(opening.id, event);
  fixture.store.completeTurn(opening.id, null);
  const cursor = readPlayableEvents(fixture.store.database, "game", 0).at(
    -1,
  ).id;
  const next = fixture.store.acceptAction(
    "game",
    opening.id,
    { kind: "choice", choiceId: "1", label: "One" },
    "choice",
  ).turn;
  fixture.store.appendStageEvent(next.id, stage);

  const visible = readPlayableEvents(fixture.store.database, "game", cursor);
  assert.deepEqual(kinds(visible), ["reaction"]);
  assert.equal(visible[0].turn, 2);
});

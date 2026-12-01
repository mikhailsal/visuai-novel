import assert from "node:assert/strict";
import test from "node:test";
import {
  actionWasReconciled,
  actionStorage,
  forgetAction,
  pendingAction,
  pendingActions,
  readableIndex,
  rememberAction,
  replayAfter,
} from "../src/page/replay.js";
import { castAfterCard, revealCardCast } from "../src/page/cast.js";

function storage() {
  const values = new Map();
  return {
    get length() {
      return values.size;
    },
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

test("a pending action survives reload and is scoped to its game and turn", () => {
  const session = storage();
  const action = {
    gameId: "depot",
    turn: 3,
    key: "once",
    text: "  verbatim  ",
  };
  rememberAction(session, action);
  assert.deepEqual(pendingAction(session, "depot", 3), action);
  assert.equal(pendingAction(session, "depot", 4), null);
  assert.equal(pendingAction(session, "other", 3), null);
  assert.deepEqual(pendingActions(session, "depot"), [action]);
  forgetAction(session, action);
  assert.equal(pendingAction(session, "depot", 3), null);
});

test("a snapshot reconciles a lost submission without resending it", () => {
  const action = { gameId: "depot", turn: 3, key: "once", choice: 1 };
  assert.equal(
    actionWasReconciled(action, { gameId: "depot", turn: 3 }),
    false,
  );
  assert.equal(actionWasReconciled(action, { gameId: "depot", turn: 4 }), true);
  assert.equal(
    actionWasReconciled(action, { gameId: "other", turn: 4 }),
    false,
  );
});

test("the durable action retains the exact idempotency payload for recovery", () => {
  const session = storage();
  const action = {
    gameId: "depot",
    turn: 3,
    key: "same-key-after-a-network-loss",
    text: "  Do not normalize this draft.  ",
  };
  rememberAction(session, action);
  assert.deepEqual(pendingAction(session, "depot", 3), action);
});

test("an unavailable session store does not prevent an action from being sent", () => {
  const action = { gameId: "depot", turn: 3, key: "once", choice: 1 };
  const blocked = {
    get length() {
      throw new Error("blocked");
    },
    getItem() {
      throw new Error("blocked");
    },
    key() {
      throw new Error("blocked");
    },
    removeItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  };
  assert.equal(rememberAction(blocked, action), action);
  assert.equal(pendingAction(blocked, "depot", 3), null);
  assert.deepEqual(pendingActions(blocked, "depot"), []);
  assert.doesNotThrow(() => forgetAction(blocked, action));
});

test("storage lookup remains optional when the browser denies its getter", (t) => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("denied");
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "sessionStorage"));
  assert.equal(actionStorage(), null);
});

test("card casts are absolute, while legacy cards reveal only roster speakers", () => {
  const visible = ["Ада"];
  const roster = ["Ада", "Борис"];
  assert.deepEqual(castAfterCard(visible, roster, { cast: [] }), []);
  assert.deepEqual(castAfterCard(visible, roster, { speaker: "Борис" }), [
    "Ада",
    "Борис",
  ]);
  assert.deepEqual(castAfterCard(visible, roster, { speaker: "Вера" }), [
    "Ада",
  ]);
  assert.deepEqual(visible, ["Ада"]);
});

test("read cursor indexes all readable events, including child-turn reactions", () => {
  const events = [
    { id: 1, turn: 1, data: { kind: "stage" } },
    { id: 2, turn: 1, data: { kind: "line" } },
    { id: 3, turn: 1, data: { kind: "choices" } },
    { id: 4, turn: 2, data: { kind: "reaction" } },
    { id: 5, turn: 2, data: { kind: "line" } },
    { id: 6, turn: 2, data: { kind: "end" } },
  ];
  assert.equal(readableIndex(events, 4), 0);
  assert.equal(readableIndex(events, 5), 1);
  assert.equal(readableIndex(events, 6), 2);
  assert.equal(replayAfter(events), 6);
});

test("reloading a saved child-turn reaction restores its old stage and retains the next stage and ending", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const previousStage = { id: 1, turn: 1, data: { kind: "stage" } };
  const events = [
    "reaction",
    "reaction",
    "stage",
    "line",
    "end",
    "accepted",
  ].map((kind, i) => ({
    id: 20 + i,
    turn: 2,
    data: kind === "end" ? { kind, outcome: "Home." } : { kind },
  }));
  const game = { events: new Set(), eventRows: new Map() };
  const state = { previousStage, events, cursor: { index: 1, turn: 2 } };
  const seen = [];
  restoreScene(
    game,
    state,
    {
      stage: (event) => seen.push(event.id),
      showLine: (event) => seen.push(event.id),
      renderArtwork: () => {},
      outcome: assert.fail,
    },
    assert.fail,
  );
  assert.deepEqual(seen, [1, 21]);
  assert.deepEqual(
    game.lines.map((e) => e.id),
    [23],
  );
  assert.equal(game.pendingStage.id, 22);
  assert.equal(game.outcome, "Home.");
  assert.equal(replayAfter([...game.eventRows.values()]), 25);
});

test("restoring an ending replays only its read cards to reconstruct the visible cast", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const events = [
    { id: 1, turn: 3, data: { kind: "stage", cast: ["Ада", "Борис"] } },
    { id: 2, turn: 3, data: { kind: "line", cast: ["Ада"] } },
    { id: 3, turn: 3, data: { kind: "line", cast: [] } },
    { id: 4, turn: 3, data: { kind: "line", speaker: "Борис" } },
    { id: 5, turn: 3, data: { kind: "end", outcome: "Home." } },
  ];
  const game = { events: new Set(), eventRows: new Map() };
  const rendered = [];
  restoreScene(
    game,
    { events, cursor: { index: 3, turn: 3 } },
    {
      stage: (event) => {
        game.stage = event.data;
        game.visibleCast = [];
      },
      showLine: (event) => revealCardCast(game, event.data),
      renderArtwork: () => rendered.push(game.visibleCast),
      outcome: () => {},
    },
    assert.fail,
  );
  assert.deepEqual(rendered, [["Борис"]]);
  assert.deepEqual(game.visibleCast, ["Борис"]);
});

test("a restored reaction starts from the last visible cast of the prior stage", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const previousStage = {
    id: 1,
    turn: 2,
    data: { kind: "stage", cast: ["Ада", "Борис"] },
  };
  const reaction = {
    id: 2,
    turn: 3,
    data: { kind: "reaction", speaker: "Борис" },
  };
  const game = { events: new Set(), eventRows: new Map() };
  restoreScene(
    game,
    {
      previousStage,
      previousCast: ["Ада"],
      events: [reaction],
      cursor: { index: 0, turn: 3 },
    },
    {
      stage: (event) => {
        game.stage = event.data;
        game.visibleCast = [];
      },
      showLine: (event) => revealCardCast(game, event.data),
      renderArtwork: assert.fail,
      outcome: assert.fail,
    },
    assert.fail,
  );
  assert.deepEqual(game.visibleCast, ["Ада", "Борис"]);
});

test("restoring between turns retains only the prior stage's visible cast", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const previousStage = {
    id: 1,
    turn: 2,
    data: { kind: "stage", cast: ["Ада", "Борис"] },
  };
  const game = { events: new Set(), eventRows: new Map() };
  const rendered = [];
  restoreScene(
    game,
    { previousStage, previousCast: ["Ада"], events: [] },
    {
      stage: (event) => {
        game.stage = event.data;
        game.visibleCast = [];
      },
      showLine: assert.fail,
      renderArtwork: () => rendered.push(game.visibleCast),
      outcome: assert.fail,
    },
    assert.fail,
  );
  assert.deepEqual(rendered, [["Ада"]]);
  assert.deepEqual(game.visibleCast, ["Ада"]);
});

test("an active retry snapshot does not reopen an older retry error", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const game = { events: new Set(), eventRows: new Map() };
  const retries = [];
  restoreScene(
    game,
    {
      events: [{ id: 1, turn: 2, data: { kind: "retry" } }],
      sceneTiming: {
        active: { turn: 2, elapsedMs: 1_000, phase: "repairing" },
      },
    },
    {
      stage: assert.fail,
      showLine: assert.fail,
      renderArtwork: () => {},
      outcome: assert.fail,
    },
    (event) => retries.push(event),
  );
  assert.deepEqual(retries, []);
  assert.equal(game.eventRows.has(1), true);
});

test("an active retry snapshot suppresses a stale action delivery warning", async () => {
  const { reconcileAction } = await import("../src/page/replay-player.js");
  const messages = [];
  reconcileAction(
    {
      pendingAction: { gameId: "depot", turn: 2, key: "once", choice: 1 },
      submitting: false,
    },
    {
      gameId: "depot",
      turn: 2,
      sceneTiming: {
        active: { turn: 2, elapsedMs: 1_000, phase: "repairing" },
      },
    },
    (message) => messages.push(message),
    assert.fail,
  );
  assert.deepEqual(messages, []);
});

test("restoring a new-stage card does not replay a branch reaction from its prior stage", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const events = [
    { id: 1, turn: 4, data: { kind: "reaction", cast: ["Ада"] } },
    { id: 2, turn: 4, data: { kind: "stage", cast: ["Ада", "Борис"] } },
    { id: 3, turn: 4, data: { kind: "line", speaker: "Борис" } },
  ];
  const game = { events: new Set(), eventRows: new Map() };
  restoreScene(
    game,
    { events, cursor: { index: 1, turn: 4 } },
    {
      stage: (event) => {
        game.stage = event.data;
        game.visibleCast = [];
      },
      showLine: (event) => revealCardCast(game, event.data),
      renderArtwork: assert.fail,
      outcome: assert.fail,
    },
    assert.fail,
  );
  assert.deepEqual(game.visibleCast, ["Борис"]);
});

test("a committed submission clears the stale delivery error and unlocks the scene", async (t) => {
  const { reconcileAction } = await import("../src/page/replay-player.js");
  const session = storage();
  t.mock.method(session, "removeItem");
  Object.defineProperty(globalThis, "sessionStorage", {
    value: session,
    configurable: true,
  });
  t.after(() => Reflect.deleteProperty(globalThis, "sessionStorage"));
  const action = rememberAction(session, {
    gameId: "depot",
    turn: 3,
    key: "once",
    text: "reply",
  });
  const game = { pendingAction: action, submitting: false };
  let cleared = 0;
  reconcileAction(
    game,
    { gameId: "depot", turn: 4 },
    assert.fail,
    () => cleared++,
  );
  assert.equal(game.pendingAction, null);
  assert.equal(cleared, 1);
  assert.equal(session.removeItem.mock.callCount(), 1);
});

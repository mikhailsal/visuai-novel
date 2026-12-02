import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("scene actions start hidden until a final readable line and terminal are both available", async () => {
  const page = await readFile(
    new URL("../src/page/index.html", import.meta.url),
    "utf8",
  );
  assert.match(
    page,
    /<section\s+class="actions"\s+id="actions"\s+hidden\s+aria-label="Ваше действие"\s*>/,
  );
});

test("art progress HUD is absent from the player page", async () => {
  const page = await readFile(
    new URL("../src/page/index.html", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(page, /art-progress/);
});

test("the first music-control click does not trigger the global auto-unmute", async () => {
  const { shouldAutoEnableMusic } =
    await import("../src/page/player-controls.js");
  const musicControl = { closest: () => true };
  const story = { closest: () => null };
  const state = { gate: false, gameVisible: true, muted: true };
  assert.equal(shouldAutoEnableMusic(musicControl, state), false);
  assert.equal(shouldAutoEnableMusic(story, state), true);
  assert.equal(shouldAutoEnableMusic(story, { ...state, muted: false }), false);
});

test("a preparation retry identifies its current game without changing fresh starts", async () => {
  const player = await readFile(
    new URL("../src/page/player.js", import.meta.url),
    "utf8",
  );
  assert.match(player, /retry \? \{ gameId: game\.state\.gameId \} : \{\}/);
});

test("wait time is visual while polite announcements remain separate", async () => {
  const page = await readFile(
    new URL("../src/page/index.html", import.meta.url),
    "utf8",
  );
  assert.match(page, /id="waiting-text"/);
  assert.match(page, /id="wait-announcement" aria-live="polite"/);
  assert.doesNotMatch(page, /id="waiting" hidden aria-live/);
  assert.doesNotMatch(page, /id="prep-status" aria-live/);
});

test("reader shortcuts preserve controls and follow the visible stage", async () => {
  const { displayedTurn, readerKeyAction } =
    await import("../src/page/replay.js");
  const state = {
    actionsUnlocked: false,
    choices: null,
    gameVisible: true,
    outcomeVisible: false,
    settingsVisible: false,
  };
  const page = { closest: () => null };
  const button = { closest: () => true };
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: button }, state),
    null,
  );
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: page }, state),
    "advance",
  );
  assert.equal(
    readerKeyAction(
      { key: " ", repeat: false, target: { closest: () => true } },
      { ...state, actionsUnlocked: true, choices: [{ label: "One" }] },
    ),
    null,
  );
  assert.equal(
    readerKeyAction(
      { key: "Escape", target: page },
      { ...state, settingsVisible: true },
    ),
    "close-settings",
  );
  assert.equal(displayedTurn({ turn: 2 }, 1), 2);
  assert.equal(displayedTurn({ turn: 1 }, 2), 1);
});

test("actions reveal only beside the final readable card", async () => {
  const { shouldRevealActions, shouldWaitForNextScene } =
    await import("../src/page/replay.js");
  const finalLine = { turn: 2, data: { kind: "line" } };
  assert.equal(
    shouldRevealActions({
      choices: [],
      choicesTurn: 2,
      current: finalLine,
      lines: [],
      turn: 2,
    }),
    true,
  );
  assert.equal(
    shouldRevealActions({
      choices: [],
      choicesTurn: 2,
      current: finalLine,
      lines: [{ turn: 2, data: { kind: "line" } }],
      turn: 2,
    }),
    false,
  );
  assert.equal(
    shouldRevealActions({
      choices: [],
      choicesTurn: 3,
      current: finalLine,
      lines: [],
      turn: 2,
    }),
    false,
  );
  assert.equal(
    shouldRevealActions({
      choices: [],
      choicesTurn: 3,
      current: { turn: 2, data: { kind: "reaction" } },
      lines: [],
      pendingStage: { turn: 3 },
      turn: 2,
    }),
    false,
  );
  assert.equal(
    shouldWaitForNextScene({
      choices: null,
      outcome: null,
      current: finalLine,
    }),
    false,
  );
  assert.equal(
    shouldWaitForNextScene({
      choices: null,
      outcome: null,
      current: { turn: 2, data: { kind: "reaction" } },
    }),
    true,
  );
  assert.equal(
    shouldWaitForNextScene({ choices: [], outcome: null, current: null }),
    false,
  );
});

test("an API reader waits for the next card without discarding the current card", async () => {
  const { shouldWaitForNextScene } = await import("../src/page/replay.js");
  const waiting = {
    choices: null,
    outcome: null,
    current: { turn: 2, data: { kind: "line" } },
    state: { streamContinuations: true },
  };
  assert.equal(shouldWaitForNextScene(waiting), true);
  assert.equal(shouldWaitForNextScene({ ...waiting, failedTurn: 2 }), false);
  assert.equal(shouldWaitForNextScene({ ...waiting, outcome: "Done" }), false);
});

test("restoring the final readable line unlocks choices without an extra advance", async () => {
  const { restoreScene } = await import("../src/page/replay-player.js");
  const game = { events: new Set(), eventRows: new Map() };
  const state = {
    cursor: { index: 0, turn: 1 },
    events: [
      { id: 1, turn: 1, data: { kind: "stage" } },
      { id: 2, turn: 1, data: { kind: "line", text: "Last line" } },
      { id: 3, turn: 1, data: { kind: "choices", choices: [] } },
    ],
  };
  restoreScene(
    game,
    state,
    () => {},
    () => {},
    () => {},
    () => {},
  );
  assert.equal(game.actionsUnlocked, true);
});

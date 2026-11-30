import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("scene actions start hidden so the reader must advance past the final line", async () => {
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
      { key: "Escape", target: page },
      { ...state, settingsVisible: true },
    ),
    "close-settings",
  );
  assert.equal(displayedTurn({ turn: 2 }, 1), 2);
  assert.equal(displayedTurn({ turn: 1 }, 2), 1);
});

test("restoring a scene requires an explicit advance before actions unlock", async () => {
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
  assert.equal(game.actionsUnlocked, false);
});

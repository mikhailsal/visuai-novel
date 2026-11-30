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

test("art progress HUD stays suppressed while the reader is in a scene", async () => {
  const source = await readFile(
    new URL("../src/page/scene-ui.js", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /function updateArtStatus\(el\) \{\s+el\.artProgress\.hidden = true;/,
  );
});

test("reader shortcuts do not consume controls, settings, or the ending", async () => {
  const source = await readFile(
    new URL("../src/page/player.js", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /if \(event\.key === "Escape" && !el\.settings\.hidden\)/,
  );
  assert.match(
    source,
    /el\.game\.hidden\s*\|\|\s*!el\.outcome\.hidden\s*\|\|\s*!el\.settings\.hidden/,
  );
  assert.match(
    source,
    /target\.closest\(\s*"button, textarea, input, select, \[contenteditable\], a\[href\]",?\s*\)/,
  );
});

test("the turn label follows the stage currently visible to the reader", async () => {
  const source = await readFile(
    new URL("../src/page/scene-ui.js", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /const visibleTurn = game\.stage\?\.turn \?\? state\.turn \?\? 1;/,
  );
  assert.match(
    source,
    /el\.turnLabel\.textContent = turnLabel\(event\.turn, game\.state\?\.turnLimit\);/,
  );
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

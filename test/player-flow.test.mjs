import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("scene actions start hidden so the reader must advance past the final line", async () => {
  const page = await readFile(new URL("../src/page/index.html", import.meta.url), "utf8");
  assert.match(
    page,
    /<section class="actions" id="actions"[^>]*\bhidden\b[^>]*>/,
  );
});

test("art progress describes the work without exposing a job counter", async () => {
  const { artProgressText } = await import("../src/page/scene-ui.js");
  assert.equal(artProgressText({ art: { pending: 3, failed: 0 } }), "Дорисовываем мир…");
  assert.doesNotMatch(artProgressText({ art: { pending: 0, failed: 2 } }), /\d/);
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
  restoreScene(game, state, () => {}, () => {}, () => {}, () => {});
  assert.equal(game.actionsUnlocked, false);
});

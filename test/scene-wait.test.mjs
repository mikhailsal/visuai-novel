import assert from "node:assert/strict";
import test from "node:test";
import { SceneWait, waitView } from "../src/page/scene-wait.js";

test("scene wait advances from the server elapsed time with a monotonic clock", () => {
  const view = waitView(
    {
      active: { elapsedMs: 12_000, phase: "finishing", turn: 3 },
      averageMs: 22_000,
      sampleCount: 4,
      syncedAt: 10_000,
    },
    null,
    false,
    15_000,
  );
  assert.match(view.text, /Рассказчик заканчивает сцену/);
  assert.match(view.text, /Прошло 0:17/);
  assert.match(view.text, /В среднем 0:22/);
  assert.doesNotMatch(view.text, /осталось|%/);
});

test("scene wait identifies a delay from history or a sixty-second cold wait", () => {
  const fromHistory = waitView(
    {
      active: { elapsedMs: 35_000, phase: "writing", turn: 3 },
      averageMs: 20_000,
      sampleCount: 2,
      syncedAt: 0,
    },
    null,
    false,
    0,
  );
  const cold = waitView(null, 0, false, 60_000, false);
  assert.match(fromHistory.text, /Дольше обычного/);
  assert.match(cold.text, /Ожидание затянулось/);
});

test("scene wait is honest about a reconnecting connection", () => {
  const view = waitView(
    {
      active: { elapsedMs: 3_000, phase: "repairing", turn: 3 },
      averageMs: null,
      sampleCount: 0,
      syncedAt: 0,
    },
    null,
    true,
    0,
  );
  assert.match(view.text, /Статус сцены неизвестен/);
  assert.doesNotMatch(view.text, /продолжается/);
});

test("a new action gets a fresh clock even if the previous poll arrives late", (t) => {
  globalThis.window = { setInterval() {} };
  t.after(() => {
    delete globalThis.window;
  });
  const el = {
    waiting: {},
    waitingText: {},
    waitAnnouncement: {},
    advanceHint: {},
  };
  const wait = new SceneWait(el);
  const old = {
    turn: 2,
    sceneTiming: {
      averageMs: 15_000,
      sampleCount: 1,
      active: { turn: 2, elapsedMs: 80_000, phase: "finishing" },
    },
  };
  wait.sync(old, true);
  wait.begin(3);
  wait.sync(old, true);
  assert.match(
    el.waitingText.textContent,
    /отправляется.+Прошло 0:00.+В среднем 0:15/u,
  );
  assert.doesNotMatch(el.waitingText.textContent, /Дольше обычного/u);
});

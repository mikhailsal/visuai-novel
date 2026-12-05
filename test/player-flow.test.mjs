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

test("settings clicks do not trigger the global auto-unmute", async () => {
  const { shouldAutoEnableMusic } =
    await import("../src/page/player-controls.js");
  const settings = {
    closest: (selector) => selector.includes("#settings"),
  };
  const gear = { closest: (selector) => selector.includes("#menu-button") };
  const story = { closest: () => null };
  const state = { gate: false, gameVisible: true, muted: true };
  assert.equal(shouldAutoEnableMusic(settings, state), false);
  assert.equal(shouldAutoEnableMusic(gear, state), false);
  assert.equal(shouldAutoEnableMusic(story, state), true);
  assert.equal(shouldAutoEnableMusic(story, { ...state, muted: false }), false);
});

test("music and voice switches are in settings and show their state", async () => {
  const page = await readFile(
    new URL("../src/page/index.html", import.meta.url),
    "utf8",
  );
  const { budgetText } = await import("../src/page/voice-player.js");
  const hud = page.match(/<header class="hud">[\s\S]*?<\/header>/)?.[0];
  const settings = page.match(/<aside class="settings"[\s\S]*?<\/aside>/)?.[0];
  assert.match(hud, /id="menu-button"[\s\S]*aria-label="Настройки"[\s\S]*⚙/);
  assert.doesNotMatch(
    hud,
    /music-switch|voice-switch|sound-button|voice-button/,
  );
  assert.match(settings, /id="music-switch"\s+type="checkbox"\s+role="switch"/);
  assert.match(settings, /id="voice-switch"\s+type="checkbox"\s+role="switch"/);
  assert.match(settings, /Выкл[\s\S]*Вкл/);
  assert.match(settings, /id="voice-status"[\s\S]*role="status"/);
  assert.equal(
    budgetText({ enabled: true, spentUsd: 0.013, budgetUsd: 2 }),
    "Озвучка: $0.01 из $2.00",
  );
  assert.equal(
    budgetText({ enabled: false }),
    "Озвучка недоступна для этой истории.",
  );
});

test("PCM chunk joins retain an odd trailing byte for the next network read", async () => {
  const { joinPcm } = await import("../src/page/voice-player.js");
  const first = joinPcm(new Uint8Array(), new Uint8Array([1, 2, 3]));
  assert.deepEqual([...first.bytes], [1, 2]);
  assert.deepEqual([...first.carry], [3]);
  const second = joinPcm(first.carry, new Uint8Array([4, 5]));
  assert.deepEqual([...second.bytes], [3, 4]);
  assert.deepEqual([...second.carry], [5]);
});

test("voice schedules cached WAV natively and PCM chunks consecutively", async () => {
  const { VoicePlayer, scheduledAt } =
    await import("../src/page/voice-player.js");
  const starts = [];
  const context = {
    createBuffer: () => ({ copyToChannel() {} }),
    createBufferSource: () => ({
      connect() {},
      disconnect() {},
      start(time) {
        starts.push(time);
      },
    }),
    currentTime: 4,
    destination: {},
    state: "running",
  };
  const player = new VoicePlayer({ voiceSwitch: {}, voiceStatus: {} });
  player.context = context;
  player.version = 2;
  const cached = { key: "wav", buffer: {} };
  player.entries.set(cached.key, cached);
  player.play(cached, 2);
  const entry = { nextTime: 0, frames: 48, key: "pcm" };
  player.schedule(entry, new Float32Array(48));
  assert.deepEqual(starts, [4.025, 4.025]);
  assert.ok(Math.abs(entry.nextTime - 4.027) < 0.000001);
  assert.equal(scheduledAt(8, 7), 8.025);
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
  const button = { closest: (selector) => selector !== "#menu-button" };
  const gear = { closest: () => true };
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: button }, state),
    null,
  );
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: page }, state),
    "advance",
  );
  const settings = {
    ...state,
    settingsVisible: true,
    actionsUnlocked: true,
    choices: [{ label: "One" }],
  };
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: page }, settings),
    "advance",
  );
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: button }, settings),
    null,
  );
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: gear }, settings),
    "advance",
  );
  assert.equal(
    readerKeyAction({ key: " ", repeat: false, target: gear }, state),
    null,
  );
  assert.equal(readerKeyAction({ key: "1", target: page }, settings), null);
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

import assert from "node:assert/strict";
import test from "node:test";
import { playCue } from "../src/music/effects.js";
import { MusicPlayer } from "../src/music/browser-player.js";

function audio() {
  const calls = [];
  const parameter = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const ctx = {
    state: "running",
    currentTime: 10,
    destination: {},
    createGain: () => ({
      gain: parameter,
      connect() {
        return this;
      },
      disconnect() {},
    }),
    createOscillator: () => ({
      frequency: parameter,
      connect: (gain) => gain,
      disconnect() {},
      start: (at) => calls.push(["start", at]),
      stop: (at) => calls.push(["stop", at]),
    }),
  };
  return { ctx, calls };
}
test("distinct cues schedule bounded notes at the current audio time, and respect mute", () => {
  for (const [kind, notes] of [
    ["advance", 1],
    ["choice", 2],
    ["ending", 3],
  ]) {
    const { ctx, calls } = audio();
    const player = new MusicPlayer();
    player.context = ctx;
    player.cue(kind);
    assert.equal(calls.length, 0);
    player.enabled = true;
    player.cue(kind);
    const starts = calls.filter((c) => c[0] === "start"),
      stops = calls.filter((c) => c[0] === "stop");
    assert.equal(starts.length, notes);
    assert.equal(stops.length, notes);
    for (const [i, stop] of stops.entries())
      assert.ok(stop[1] > starts[i][1] && stop[1] < 11);
    playCue(ctx, 0, kind);
    assert.equal(calls.length, 2 * notes);
  }
});

test("music player keeps a matching loop running and mute stops it", async (t) => {
  const calls = [];
  const parameter = {
    value: 0,
    cancelScheduledValues() {},
    linearRampToValueAtTime() {},
    setTargetAtTime() {},
    setValueAtTime(value) {
      this.value = value;
    },
  };
  const context = {
    currentTime: 10,
    destination: {},
    createGain: () => ({
      gain: { ...parameter },
      connect() {
        return this;
      },
    }),
    createBufferSource: () => ({
      connect: () => ({ connect() {} }),
      start: () => calls.push("start"),
      stop: () => calls.push("stop"),
    }),
    decodeAudioData: async () => ({}),
  };
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.fetch = async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  });
  globalThis.window = { setTimeout: (callback) => callback() };
  t.after(() => {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  });

  const player = new MusicPlayer();
  player.context = context;
  player.enabled = true;
  await player.select("/music/round-loop-suspense.ogg");
  await player.select("/music/round-loop-suspense.ogg");
  assert.deepEqual(calls, ["start"]);

  player.disable();
  assert.deepEqual(calls, ["start", "stop"]);
});

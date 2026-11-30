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

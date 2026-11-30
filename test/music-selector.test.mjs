import assert from "node:assert/strict";
import test from "node:test";
import { selectTrack, tracks } from "../src/music/selector.js";

test("music selector uses mood specificity instead of saved tag order", () => {
  assert.equal(selectTrack(["дождь", "спокойствие"]).id, "horizon");
  assert.equal(selectTrack(["тепло", "надежда"]).id, "voyage");
  assert.equal(selectTrack(["дождь", "ночь", "тепло"]).id, "voyage");
  assert.equal(selectTrack(["тревога", "тайна"]).id, "suspense");
  assert.equal(
    selectTrack(["ночь", "спокойствие", "тайна"]).id,
    "suspense",
  );
});

test("music selector gives silence precedence and retains unknown scenes", () => {
  assert.equal(selectTrack(["тепло", "тишина"]), null);
  assert.equal(selectTrack([]), undefined);
  assert.equal(selectTrack(["неизвестная метка"]), undefined);
});

test("music selector resolves equal semantic scores by catalogue order", () => {
  const tie = [
    { id: "first", moods: ["тишина-внутри"], weights: { "тишина-внутри": 1 } },
    { id: "second", moods: ["тишина-внутри"], weights: { "тишина-внутри": 1 } },
  ];
  assert.equal(selectTrack(["тишина-внутри"], tie).id, "first");
});

test("catalogue records tempo, pulse, intensity, and mood for each bundled loop", () => {
  for (const track of tracks) {
    assert.equal(typeof track.tempo, "string");
    assert.equal(typeof track.pulse, "string");
    assert.equal(typeof track.intensity, "string");
    assert.ok(track.moods.length > 0);
  }
});

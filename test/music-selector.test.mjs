import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { selectTrack, tracks } from "../src/music/selector.js";

test("music selector uses mood specificity instead of saved tag order", () => {
  assert.equal(selectTrack(["дождь", "спокойствие"]).id, "horizon");
  assert.equal(selectTrack(["тепло", "надежда"]).id, "voyage");
  assert.equal(selectTrack(["дождь", "ночь", "тепло"]).id, "voyage");
  assert.equal(selectTrack(["тревога", "тайна"]).id, "suspense");
  assert.equal(selectTrack(["ночь", "спокойствие", "тайна"]).id, "suspense");
});

test("music selector gives silence precedence and retains unknown scenes", () => {
  assert.equal(selectTrack(["тепло", "тишина"]), null);
  assert.equal(selectTrack([]), undefined);
  assert.equal(selectTrack(["неизвестная метка"]), undefined);
});

test("Atlas loops follow the action within the same night setting", () => {
  for (const [moods, id] of [
    [["ночь", "размышление"], "after-the-rain"],
    [["ночь", "доверие", "тепло"], "night-guard-tea"],
    [["ночь", "дружба", "тепло"], "clubroom"],
    [["ночь", "любопытство", "тайна"], "archive-key"],
    [["ночь", "напряжение", "тревога"], "car-lights"],
    [["ночь", "отъезд", "надежда"], "first-tram"],
  ]) {
    assert.equal(selectTrack(moods).id, id);
  }
});

test("music selector resolves equal semantic scores by catalogue order", () => {
  const tie = [
    { id: "first", moods: ["тишина-внутри"], weights: { "тишина-внутри": 1 } },
    { id: "second", moods: ["тишина-внутри"], weights: { "тишина-внутри": 1 } },
  ];
  assert.equal(selectTrack(["тишина-внутри"], tie).id, "first");
});

test("catalogue records tempo, pulse, intensity, and mood for each bundled loop", () => {
  const files = readdirSync(new URL("../src/music/", import.meta.url))
    .filter((name) => name.endsWith(".ogg"))
    .map((name) => "/music/" + name);
  assert.deepEqual(tracks.map((track) => track.url).sort(), files.sort());
  assert.equal(new Set(tracks.map((track) => track.id)).size, tracks.length);
  for (const track of tracks) {
    assert.equal(typeof track.tempo, "string");
    assert.equal(typeof track.pulse, "string");
    assert.equal(typeof track.intensity, "string");
    assert.ok(track.moods.length > 0);
    assert.deepEqual(
      Object.keys(track.weights).sort(),
      [...track.moods].sort(),
    );
    assert.ok(Object.values(track.weights).every((weight) => weight > 0));
  }
});

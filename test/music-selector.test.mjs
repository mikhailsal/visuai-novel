import assert from "node:assert/strict";
import test from "node:test";
import { selectTrack } from "../src/music/selector.js";

test("music selector favours the most matching tags then scene order", () => {
  assert.equal(selectTrack(["ночь", "дождь"]).id, "horizon");
  assert.equal(selectTrack(["тревога", "тепло"]).id, "suspense");
  assert.equal(selectTrack(["тепло", "тревога"]).id, "voyage");
});

test("music selector fades silence and retains unknown scenes", () => {
  assert.equal(selectTrack(["тишина"]), null);
  assert.equal(selectTrack([]), undefined);
  assert.equal(selectTrack(["неизвестная метка"]), undefined);
});

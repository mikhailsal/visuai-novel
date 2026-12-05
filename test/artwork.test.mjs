import assert from "node:assert/strict";
import { test } from "node:test";
import { decodedLayer } from "../src/page/art-layer.js";
import { sceneBackground } from "../src/page/artwork.js";

test("the hangar uses its available illustration, then the exact night setting", () => {
  const stage = { background: "hangar", time: "night" };
  const art = {
    backgrounds: { "lodge@night": "lodge", "hangar@dawn": "hangar" },
  };
  assert.equal(sceneBackground(art, stage), "hangar");
  art.backgrounds["hangar@night"] = "night hangar";
  assert.equal(sceneBackground(art, stage), "night hangar");
  assert.equal(
    sceneBackground(art, { background: "yard", time: "night" }),
    undefined,
  );
});

test("the matching set dressing wins over the base, including a restored reaction", () => {
  const key = "tram@night";
  const art = {
    backgrounds: { [key]: "ordinary" },
    scene: { key, backgroundLook: "bed", background: "sleeper" },
    previousScene: {
      key,
      backgroundLook: "party",
      background: "decorations",
    },
  };
  const stage = { background: "tram", time: "night" };
  assert.equal(sceneBackground(art, stage), "ordinary");
  assert.equal(
    sceneBackground(art, { ...stage, background_look: "bed" }),
    "sleeper",
  );
  assert.equal(
    sceneBackground(art, { ...stage, background_look: "party" }),
    "decorations",
  );
  assert.equal(
    sceneBackground(art, { ...stage, background_look: "unknown" }),
    "ordinary",
  );
});

test("stage changes keep the decoded frame and release superseded loads, even after retry", async () => {
  const loads = [];
  const decode = (url, signal) => {
    const result = Promise.withResolvers();
    const frame = {
      localName: "canvas",
      width: 100,
      height: 80,
      remove() {},
    };
    loads.push({ url, signal, frame, ...result });
    return result.promise;
  };
  const frames = [];
  const { show } = decodedLayer(
    "empty",
    (old, next) => frames.push([old, next]),
    undefined,
    decode,
  );
  const opening = show("opening");
  loads[0].resolve(loads[0].frame);
  await opening;
  show(undefined);
  const superseded = [show("hangar"), show("yard")];
  const failed = show("hangar");
  loads[1].resolve(loads[1].frame);
  loads[2].resolve(loads[2].frame);
  loads[3].reject();
  await Promise.all([...superseded, failed]);
  for (const load of loads.slice(1, 3)) {
    assert.equal(load.signal.aborted, true);
    assert.equal(load.frame.width, 0);
    assert.equal(load.frame.height, 0);
  }
  assert.deepEqual(frames, [["empty", loads[0].frame]]);
  const retry = show("hangar");
  assert.equal(show("hangar"), retry);
  loads[4].resolve(loads[4].frame);
  await retry;
  assert.deepEqual(frames[1], [loads[0].frame, loads[4].frame]);
  assert.equal(loads.length, 5);
});

test("reset discards a painted frame and decodes the same URL for the next story", async () => {
  const placeholder = { id: "backdrop" };
  const discarded = [];
  const load = (url) =>
    Promise.resolve({
      url,
      id: "backdrop",
      localName: "canvas",
      width: 100,
      height: 80,
      replaceWith(node) {
        assert.equal(node, placeholder);
      },
      remove() {
        discarded.push(this);
      },
    });
  const frames = [];
  const layer = decodedLayer(
    placeholder,
    (old, next) => frames.push({ old, next }),
    undefined,
    load,
  );
  await layer.show("depot");
  layer.reset();
  await layer.show("depot");
  assert.deepEqual(discarded, [frames[0].next]);
  assert.equal(discarded[0].width, 0);
  assert.equal(frames[1].old, placeholder);
  assert.notEqual(frames[1].next, frames[0].next);
});

// Value: protects=retry of a frame declined by its layer owner;
// fails_when=the discarded frame suppresses a later show of the same URL;
// why_new=the existing retry covers load failure, not a declined swap;
// seam=none; no_claim=the browser decoder and paint are replaced by test frames.
test("a declined frame is released and can be loaded again", async () => {
  const discarded = [];
  const painted = [];
  let ready = false;
  const { show } = decodedLayer(
    {},
    (_old, next) => {
      if (!ready) return false;
      painted.push(next.url);
    },
    undefined,
    async (url) => ({
      url,
      remove() {
        discarded.push(this.url);
      },
    }),
  );
  await show("depot");
  ready = true;
  await show("depot");
  assert.deepEqual(painted, ["depot"]);
  assert.deepEqual(discarded, ["depot"]);
});

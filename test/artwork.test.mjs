import assert from "node:assert/strict";
import { test } from "node:test";
import { decodedLayer, sceneBackground } from "../src/page/artwork.js";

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
  const art = {
    backgrounds: { "tram@night": "ordinary" },
    scene: { key: "tram@night", backgroundLook: "bed", background: "sleeper" },
    previousScene: {
      key: "tram@night",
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

test("stage changes keep the decoded frame and ignore superseded loads, even after retry", async (t) => {
  const loads = [];
  class Image {
    decode() {
      const result = Promise.withResolvers();
      loads.push({ image: this, ...result });
      return result.promise;
    }
  }
  t.after(() => {
    delete globalThis.Image;
  });
  globalThis.Image = Image;
  const frames = [];
  const show = decodedLayer("empty", (old, next) => frames.push([old, next]));
  show("opening");
  loads[0].resolve();
  await Promise.resolve();
  show(undefined);
  show("hangar");
  show("yard");
  show("hangar");
  loads[1].resolve();
  loads[2].resolve();
  loads[3].reject();
  await Promise.resolve();
  assert.deepEqual(frames, [["empty", loads[0].image]]);
  show("hangar");
  show("hangar");
  loads[4].resolve();
  await Promise.resolve();
  assert.deepEqual(frames[1], [loads[0].image, loads[4].image]);
  assert.equal(loads.length, 5);
});

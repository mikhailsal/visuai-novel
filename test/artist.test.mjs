import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Gallery } from "../dist/artist/index.js";
import { applyRequests, readJson, atomicJson } from "../dist/server/files.js";
const opening = {
  place: "yard",
  time: "night",
  cast: ["Вера"],
  situation: "Вернулась со смены.",
};
function world() {
  return {
    style: "paint",
    places: [{ id: "yard", name: "Двор", look: "shed", times: ["night"] }],
    heroes: [
      {
        id: "vera",
        name: "Вера",
        look: "worker",
        poses: ["neutral", "tired"],
        speech: "",
        wants: "",
        samples: [],
      },
    ],
  };
}
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), "vn-art-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function until(ok) {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await delay(5);
  }
  assert.fail("Art queue did not progress");
}
test("opening backgrounds and neutral cast precede dependent poses and survive reopening", async (t) => {
  const dir = await directory(t);
  const calls = [];
  const render = async (job, style, ref) => {
    calls.push([job.variant, ref, style]);
    return Buffer.from("fixture");
  };
  const art = new Gallery(dir, world(), opening, render);
  t.after(() => art.close());
  await until(() => art.describe().pending === 0);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["night", "neutral", "tired"],
  );
  assert.match(calls[2][1], /\.webp$/);
  const manifests = art.describe();
  assert.ok(manifests.openingReady);
  assert.ok(manifests.heroes["Вера"].tired);
  const restored = new Gallery(dir, world(), opening, render);
  t.after(() => restored.close());
  assert.deepEqual(restored.describe(), manifests);
  assert.equal(calls.length, 3);
  assert.equal((await readdir(dir)).length, 3);
});
test("artist outage unlocks text and placeholders; applying a recovered request twice is idempotent", async (t) => {
  const dir = await directory(t);
  const w = world();
  const requests = [
    { kind: "place", id: "yard", name: "Двор", time: "dawn", look: "fog" },
    { kind: "hero", name: "Сторож", look: "wool cap" },
  ];
  assert.equal(applyRequests(w, requests).length, 2);
  const file = join(dir, "world.json");
  atomicJson(file, w);
  const restored = readJson(file);
  assert.equal(applyRequests(restored, requests).length, 0);
  assert.equal(restored.heroes.length, 2);
  assert.deepEqual(restored.places[0].times, ["night", "dawn"]);
  const gallery = new Gallery(dir, restored, opening, async () => {
    throw Error("quota");
  });
  t.after(() => gallery.close());
  await until(() => gallery.describe().openingReady);
  assert.ok(gallery.describe().failed > 0);
});
test("artist outage stops after three failed batches", async (t) => {
  const dir = await directory(t);
  let calls = 0;
  const gallery = new Gallery(
    dir,
    world(),
    opening,
    async () => {
      calls += 1;
      throw Error("quota");
    },
    true,
    1,
  );
  t.after(() => gallery.close());
  await until(() => gallery.describe().openingReady);
  await until(() => calls === 6);
  await delay(75);
  assert.equal(calls, 6);
  assert.equal(gallery.describe().failed, 2);
});
test("closing a gallery aborts active renders", async (t) => {
  const dir = await directory(t);
  let started = 0;
  let aborted = 0;
  const gallery = new Gallery(
    dir,
    world(),
    opening,
    (_job, _style, _ref, signal) =>
      new Promise((_, reject) => {
        started += 1;
        signal.addEventListener(
          "abort",
          () => {
            aborted += 1;
            reject(Error("cancelled"));
          },
          { once: true },
        );
      }),
  );
  t.after(() => gallery.close());
  await until(() => started === 2);
  gallery.close();
  await until(() => aborted === 2);
  assert.equal(aborted, 2);
});

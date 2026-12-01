import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Gallery } from "../dist/artist/index.js";
import { dressedBackground, filename } from "../dist/artist/jobs.js";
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
    return Buffer.from("RIFFxxxxWEBPfixture");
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
  assert.equal((await readdir(dir)).length, 4);
});
test("the rendered stage, not a stale planned opening, is first and stays identifiable after reopening", async (t) => {
  const dir = await directory(t);
  const w = world();
  w.places.push({
    id: "hangar",
    name: "Ангар",
    look: "trams",
    times: ["night"],
  });
  const calls = [];
  const stage = { place: "hangar", time: "night", cast: ["Вера"] };
  const art = new Gallery(
    dir,
    w,
    opening,
    async (job) => {
      calls.push(job);
      return Buffer.from("RIFFxxxxWEBPfixture");
    },
    true,
    30_000,
    stage,
  );
  t.after(() => art.close());
  await until(() => art.describe().pending === 0);
  assert.equal(calls[0].kind, "place");
  assert.equal(calls[0].subject, "hangar");
  const manifest = art.describe();
  assert.equal(manifest.scene.key, "hangar@night");
  assert.equal(
    manifest.scene.background,
    "/art/" + filename({ kind: "place", subject: "hangar", variant: "night" }),
  );
  assert.equal(manifest.scene.ready, true);
  assert.equal(manifest.heroFraming["Вера"].neutral, "waist-up-v1");
  const restored = new Gallery(
    dir,
    w,
    opening,
    async () => assert.fail("should use cache"),
    true,
    30_000,
    stage,
  );
  t.after(() => restored.close());
  assert.deepEqual(restored.describe(), manifest);
});
test("an unscheduled first-card portrait does not hold the opening after drawable art finishes", async (t) => {
  const dir = await directory(t);
  const stage = {
    place: "yard",
    time: "night",
    cast: ["Вера", "Незнакомка"],
  };
  const calls = [];
  const gallery = new Gallery(
    dir,
    world(),
    opening,
    async (job) => {
      calls.push(job);
      return Buffer.from("RIFFxxxxWEBPfixture");
    },
    true,
    30_000,
    stage,
  );
  t.after(() => gallery.close());
  await until(() => gallery.describe().pending === 0);
  assert.equal(gallery.describe().scene.ready, true);
  assert.equal(gallery.describe().openingReady, true);
  assert.deepEqual(
    calls.map((job) => job.subject),
    ["yard", "Вера", "Вера"],
  );
  gallery.update(world(), [], { ...stage, time: "unregistered time" });
  assert.equal(gallery.describe().openingReady, true);
});
test("stage dressing is cached separately, keeps the canonical background shared, and falls back while pending", async (t) => {
  const dir = await directory(t);
  const w = world();
  const stage = {
    place: "yard",
    time: "night",
    cast: [],
    backgroundLook: "rain-soaked paving and a fallen bicycle",
  };
  const base = filename({ kind: "place", subject: "yard", variant: "night" });
  const dressed = filename(
    dressedBackground(w.places[0], stage.time, stage.backgroundLook),
  );
  await writeFile(join(dir, base), "RIFFxxxxWEBPfixture");
  let release;
  let reference;
  const art = new Gallery(
    dir,
    w,
    opening,
    (job, _style, ref) =>
      job.kind === "place"
        ? new Promise((resolve) => {
            reference = ref;
            release = () => resolve(Buffer.from("RIFFxxxxWEBPfixture"));
          })
        : Promise.resolve(Buffer.from("RIFFxxxxWEBPfixture")),
    true,
    30_000,
    stage,
  );
  t.after(() => art.close());
  await until(() => typeof release === "function");
  assert.equal(art.describe().backgrounds["yard@night"], "/art/" + base);
  assert.equal(art.describe().scene.backgroundLook, stage.backgroundLook);
  assert.equal(art.describe().scene.background, "/art/" + base);
  release();
  await until(() => art.describe().scene.background === "/art/" + dressed);
  assert.equal(reference, join(dir, base));
  assert.equal(art.describe().backgrounds["yard@night"], "/art/" + base);
  assert.equal(art.backgroundFor(stage), "/art/" + dressed);
  assert.equal(
    art.backgroundFor({ ...stage, backgroundLook: undefined }),
    "/art/" + base,
  );
  const reopened = new Gallery(
    dir,
    w,
    opening,
    async () => assert.fail("should use decorated cache"),
    true,
    30_000,
    stage,
  );
  t.after(() => reopened.close());
  assert.equal(reopened.describe().scene.background, "/art/" + dressed);
});
test("first-mentioned neutral portraits preempt only speculative work and report readiness", async (t) => {
  const dir = await directory(t);
  const w = world();
  w.places.push(
    { id: "shed", name: "Сарай", look: "tools", times: ["night"] },
    { id: "hangar", name: "Ангар", look: "trams", times: ["night"] },
  );
  const first = filename({
    kind: "hero",
    subject: "Игорь",
    variant: "neutral",
  });
  const calls = [];
  const art = new Gallery(dir, w, opening, (job, _style, _ref, signal) => {
    calls.push(job.subject);
    if (job.subject === "Игорь")
      return Promise.resolve(Buffer.from("RIFFxxxxWEBPfixture"));
    if (job.subject === "Вера") return new Promise(() => {});
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("cancelled")), {
        once: true,
      }),
    );
  });
  t.after(() => art.close());
  await until(() => calls.length === 3);
  w.heroes.push({
    id: "igor",
    name: "Игорь",
    look: "guard",
    poses: ["neutral"],
    speech: "",
    wants: "",
    samples: [],
  });
  assert.equal(art.describe().portraitStatus["Игорь"], "pending");
  art.update(w, [first]);
  await until(() => calls.includes("Игорь"));
  await until(() => art.describe().portraitStatus["Игорь"] === "ready");
  assert.equal(art.describe().portraitStatus["Вера"], "pending");
});
test("a newly shown background preempts stale active artwork instead of waiting behind it", async (t) => {
  const dir = await directory(t);
  const w = world();
  w.places.push({
    id: "hangar",
    name: "Ангар",
    look: "trams",
    times: ["night"],
  });
  const calls = [];
  const art = new Gallery(dir, w, opening, (job, _style, _ref, signal) => {
    calls.push(job.subject);
    if (job.subject === "hangar")
      return Promise.resolve(Buffer.from("RIFFxxxxWEBPfixture"));
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("cancelled")), {
        once: true,
      }),
    );
  });
  t.after(() => art.close());
  await until(() => calls.length === 3);
  art.update(w, [], { place: "hangar", time: "night", cast: [] });
  await until(() => calls.includes("hangar"));
  await until(() => Boolean(art.describe().backgrounds["hangar@night"]));
  assert.equal(art.describe().failed, 0);
});
test("a stage background starts when a shared visible neutral remains active", async (t) => {
  const dir = await directory(t);
  const w = world();
  w.places.push(
    { id: "shed", name: "Сарай", look: "tools", times: ["night"] },
    { id: "hangar", name: "Ангар", look: "trams", times: ["night"] },
  );
  const calls = [];
  const art = new Gallery(dir, w, opening, (job, _style, _ref, signal) => {
    calls.push(job.subject);
    if (job.subject === "Вера") return new Promise(() => {});
    if (job.subject === "hangar")
      return Promise.resolve(Buffer.from("RIFFxxxxWEBPfixture"));
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("cancelled")), {
        once: true,
      }),
    );
  });
  t.after(() => art.close());
  await until(() => calls.includes("shed"));
  assert.ok(!calls.includes("hangar"));
  art.update(w, [], { place: "hangar", time: "night", cast: ["Вера"] });
  await until(() => Boolean(art.describe().backgrounds["hangar@night"]));
});

test("retry exhaustion opens a changed stage with an unattempted large cast", async (t) => {
  const dir = await directory(t);
  const w = world();
  let calls = 0;
  const art = new Gallery(
    dir,
    w,
    opening,
    async () => {
      calls += 1;
      throw Error("quota");
    },
    true,
    1,
  );
  t.after(() => art.close());
  await until(() => calls === 6);
  w.places.push({
    id: "hangar",
    name: "Ангар",
    look: "trams",
    times: ["night"],
  });
  for (const name of ["Игорь", "Пётр", "Оля"]) {
    w.heroes.push({
      id: name.toLowerCase(),
      name,
      look: "worker",
      poses: ["neutral"],
      speech: "",
      wants: "",
      samples: [],
    });
  }
  art.update(w, [], {
    place: "hangar",
    time: "night",
    cast: ["Игорь", "Пётр", "Оля"],
  });
  await delay(25);
  assert.equal(art.describe().scene.ready, true);
  assert.equal(calls, 6);
});
test("a malformed cached stage image is not advertised and is rendered again", async (t) => {
  const dir = await directory(t);
  const cached = filename({ kind: "place", subject: "yard", variant: "night" });
  await writeFile(join(dir, cached), "incomplete");
  const calls = [];
  const art = new Gallery(dir, world(), opening, async (job) => {
    calls.push(job);
    return Buffer.from("RIFFxxxxWEBPfixture");
  });
  t.after(() => art.close());
  await until(() => art.describe().pending === 0);
  assert.equal(calls[0].subject, "yard");
  assert.equal(art.describe().scene.background, "/art/" + cached);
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
test("a failed visible portrait reports retrying during automatic backoff", async (t) => {
  const dir = await directory(t);
  const gallery = new Gallery(
    dir,
    world(),
    opening,
    async () => {
      throw Error("quota");
    },
    true,
    60_000,
  );
  t.after(() => gallery.close());
  await until(() => gallery.describe().failed > 0);
  assert.equal(gallery.describe().portraitStatus["Вера"], "retrying");
});
test("disabled art never offers a retryable portrait status", async (t) => {
  const dir = await directory(t);
  const gallery = new Gallery(
    dir,
    world(),
    opening,
    async () => {
      assert.fail("disabled art should not render");
    },
    false,
  );
  t.after(() => gallery.close());
  assert.equal(gallery.describe().portraitStatus["Вера"], "disabled");
  assert.equal(gallery.retryPortrait("Вера"), false);
});
test("an exhausted visible portrait can retry once without restarting the queue", async (t) => {
  const dir = await directory(t);
  let calls = 0;
  let release;
  const gallery = new Gallery(
    dir,
    world(),
    opening,
    async (job) => {
      calls += 1;
      if (calls <= 6) throw Error("quota");
      assert.equal(job.kind, "hero");
      return new Promise((resolve) => {
        release = () => resolve(Buffer.from("RIFFxxxxWEBPfixture"));
      });
    },
    true,
    1,
  );
  t.after(() => gallery.close());
  await until(() => calls === 6);
  assert.equal(gallery.describe().portraitStatus["Вера"], "unavailable");
  assert.equal(gallery.retryPortrait("Вера"), true);
  await until(() => typeof release === "function");
  assert.equal(gallery.describe().portraitStatus["Вера"], "retrying");
  assert.equal(gallery.retryPortrait("Вера"), false);
  release();
  await until(() => gallery.describe().portraitStatus["Вера"] === "ready");
  await delay(25);
  assert.equal(calls, 7);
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

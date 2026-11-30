import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { Runtime } from "../dist/server/runtime.js";

const image = Buffer.from("RIFFxxxxWEBPfixture");

test("an offstage portrait starts rendering before narration, stays private, and is ready for its altered later scene", async (t) => {
  const { runtime, opening, second, portrait, started } =
    await mentionRuntime(t);
  const { gameId } = runtime.command("start", {
    notes: "Тестовый мир",
    turnLimit: 2,
  });
  await until(started);
  const beforeLine = runtime.state();
  assert.equal(
    beforeLine.events.some((event) => event.data.kind === "portrait"),
    false,
  );
  assert.equal(
    beforeLine.events.some((event) => event.data.kind === "stage"),
    false,
  );
  assert.equal(
    beforeLine.events.some((event) => event.data.kind === "line"),
    false,
  );
  assert.equal(beforeLine.art.portraitStatus?.["Илья"], "pending");

  opening.resolve();
  await until(() =>
    runtime.state().events.some((event) => event.data.kind === "accepted"),
  );
  const firstStage = runtime
    .state()
    .events.find((event) => event.data.kind === "stage");
  assert.deepEqual(firstStage?.data.cast, ["Вера"]);
  assert.equal(
    firstStage?.data.background_look,
    "Двор залит ливнем, аварийные лампы мигают.",
  );
  runtime.command("action", { gameId, turn: 1, choice: 1, key: "show-ilya" });
  await until(() => runtime.state().art.portraitStatus?.["Илья"] === "pending");
  const onscreen = runtime.state();
  assert.deepEqual(onscreen.previousCast, []);
  assert.deepEqual(onscreen.previousStage.data.cast, ["Вера"]);
  assert.equal(
    onscreen.events.some(
      (event) => event.turn === 2 && event.data.kind === "stage",
    ),
    false,
  );
  assert.equal(onscreen.art.portraitStatus?.["Илья"], "pending");

  second.resolve();
  await until(() =>
    runtime
      .state()
      .events.some(
        (event) => event.turn === 2 && event.data.kind === "accepted",
      ),
  );
  const secondStage = runtime
    .state()
    .events.find((event) => event.turn === 2 && event.data.kind === "stage");
  assert.deepEqual(secondStage?.data.cast, ["Вера", "Илья"]);
  await until(() => runtime.state().art.scene.ready);
  const rows = runtime.state().events.filter((e) => e.data.kind === "line");
  assert.deepEqual(
    rows.map((row) => row.data.cast),
    [["Вера"], ["Вера", "Илья"]],
  );
  runtime.command("cursor", { gameId, turn: 2, index: 1, outcome: false });
  assert.equal(runtime.state().art.scene.ready, false);
  portrait.resolve();
  await until(() => runtime.state().art.portraitStatus?.["Илья"] === "ready");
});

async function mentionRuntime(t) {
  const tempRoot = resolve(".gstack/tmp");
  await mkdir(tempRoot, { recursive: true });
  const root = await mkdtemp(join(tempRoot, "illustrated-mention-"));
  const opening = deferred();
  const second = deferred();
  const portrait = deferred();
  let portraitStarted = false;
  const staging = scriptedStaging({
    opening: () => opening.promise,
    second: () => second.promise,
  });
  const runtime = new Runtime({
    root,
    src: resolve("src"),
    writer: preparationWriter(),
    staging,
    renderer: async (job) => {
      if (job.kind === "hero" && job.subject === "Илья") {
        portraitStarted = true;
        await portrait.promise;
      }
      return image;
    },
  });
  t.after(async () => {
    // Never leave the runtime or Gallery waiting if an assertion aborts early.
    opening.resolve();
    second.resolve();
    portrait.resolve();
    await runtime.stop();
    await rm(root, { recursive: true, force: true });
  });

  return { runtime, opening, second, portrait, started: () => portraitStarted };
}

function deferred() {
  let resolve;
  return {
    promise: new Promise((done) => (resolve = done)),
    resolve: () => resolve(),
  };
}

function scriptedStaging(gates) {
  return {
    async *playTurn(context) {
      const second = context.turnNumber === 2;
      yield {
        kind: "stage",
        background: "yard",
        time: "night",
        cast: second ? ["Вера", "Илья"] : ["Вера"],
        music: [],
        request_image: null,
        ...(second
          ? {}
          : { background_look: "Двор залит ливнем, аварийные лампы мигают." }),
      };
      if (!second)
        yield {
          kind: "portrait",
          name: "Илья",
          look: "Высокий механик в мокром плаще.",
        };
      await (second ? gates.second() : gates.opening());
      yield {
        kind: "line",
        speaker: "Вера",
        expression: "neutral",
        text: "Он скоро придёт.",
        cast: ["Вера"],
      };
      yield {
        kind: "line",
        speaker: "Рассказчик",
        expression: null,
        text: second ? "Илья входит и кивает Вере." : "Вера выходит во двор.",
        cast: second ? ["Вера", "Илья"] : [],
      };
      yield second
        ? { kind: "end", outcome: "Встреча состоялась." }
        : { kind: "choices", choices: choices() };
      yield {
        kind: "memory",
        summary: "Илья упомянут.",
        facts: [],
        promises: [],
        resolved: [],
      };
    },
    repairTurn() {
      throw new Error("the scripted turn is complete");
    },
  };
}

function choices() {
  return ["Ждать", "Искать", "Уйти"].map((label) => ({
    label,
    reaction: [],
    effects: { facts: [], promises: [] },
  }));
}

function preparationWriter() {
  const world = {
    style: "акварель",
    heroes: [
      {
        id: "vera",
        name: "Вера",
        look: "жёлтый дождевик",
        speech: "прямо",
        samples: ["Да."],
        wants: "домой",
        poses: ["neutral", "a", "b", "c", "d", "e"],
      },
    ],
    places: ["yard", "gate", "shed", "office", "roof", "tram"].map((id) => ({
      id,
      name: id,
      look: "ночной двор",
      times: ["night"],
    })),
  };
  const story = {
    secret: [
      { fact: "Один", known_by: ["Вера"] },
      { fact: "Два", known_by: [] },
      { fact: "Три", known_by: ["Вера"] },
    ],
    opening: {
      place: "yard",
      time: "night",
      cast: ["Вера"],
      situation: "Ожидание.",
    },
  };
  let response = 0;
  return {
    async open() {
      return {
        async *send() {
          yield JSON.stringify([world, story][response++]);
        },
        async close() {},
      };
    },
  };
}

async function until(check) {
  for (let index = 0; index < 200; index++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail("Timed out waiting for illustrated mention state");
}

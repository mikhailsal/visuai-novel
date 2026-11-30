import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Runtime } from "../dist/server/runtime.js";
import { locations } from "../dist/server/files.js";
import { RecordedWriter } from "./fixtures/depot/writer.mjs";

async function settled(runtime, turn) {
  for (let i = 0; i < 120; i++) {
    const state = runtime.state();
    assert.notEqual(state.phase, "error", state.step);
    const retry = state.events.find((e) => e.data.kind === "retry");
    assert.equal(retry, undefined, JSON.stringify(retry));
    if (
      state.turn === turn &&
      state.events.some((e) => e.data.kind === "accepted")
    )
      return state;
    await delay(10);
  }
  assert.fail("Scene was not accepted");
}

test("six recorded scenes prepare, stream, register new art, and reopen at the final line and outcome", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "novel-recorded-"));
  const writer = new RecordedWriter();
  const options = { root, src: resolve("src"), writer, art: false };
  let runtime = new Runtime(options);
  t.after(async () => {
    runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.equal(runtime.state().phase, "idle");
  const { gameId } = runtime.command("start", { turnLimit: 6 });
  const saved = JSON.parse(await readFile(join(root, "current.json"), "utf8"));
  const files = locations(root, saved);
  let state = await settled(runtime, 1);
  assert.deepEqual(state.sceneTiming, {
    sampleCount: 0,
    averageMs: null,
    active: null,
  });
  assert.deepEqual(
    state.events.find((event) => event.data.kind === "stage").data.music,
    ["тишина"],
  );
  assert.equal(state.events.filter((e) => e.data.kind === "line").length, 10);
  assert.deepEqual(
    state.events
      .find((e) => e.data.kind === "choices")
      .data.choices.map(Object.keys),
    Array(3).fill(["id", "label"]),
  );
  assert.ok(!JSON.stringify(state).includes("known_by"));
  for (let turn = 1; turn < 6; turn++) {
    const input =
      turn === 1
        ? {
            text: "Я обещаю Вере до конца смены починить дворник на восьмом вагоне.",
          }
        : { choice: 2 };
    const body = { gameId, turn, key: "recorded-" + turn, ...input };
    const accepted = runtime.command("action", body);
    assert.ok(!accepted.duplicate);
    assert.ok(runtime.command("action", body).duplicate);
    assert.equal(runtime.state().sceneTiming.active.turn, turn + 1);
    if (turn > 1) assert.equal(accepted.events.length, 2);
    state = await settled(runtime, turn + 1);
    assert.equal(state.sceneTiming.sampleCount, turn);
    assert.equal(state.sceneTiming.active, null);
    assert.ok(
      !Object.hasOwn(
        state.events.find((e) => e.data.kind === "stage").data,
        "request_image",
      ),
    );
    if (turn === 1) assert.equal(state.openPromises, 1);
    if (turn === 3) assert.equal(state.openPromises, 0);
  }
  assert.ok(state.events.some((e) => e.data.kind === "end"));
  const world = JSON.parse(await readFile(files.world, "utf8"));
  assert.equal(world.places.filter((p) => p.id === "depot_roof").length, 1);
  assert.equal(world.heroes.filter((p) => p.name === "Михалыч").length, 1);
  runtime.command("cursor", { gameId, turn: 6, index: 4, outcome: false });
  runtime.close();
  runtime = new Runtime(options);
  assert.deepEqual(runtime.state().sceneTiming, state.sceneTiming);
  assert.deepEqual(runtime.state().cursor, {
    turn: 6,
    index: 4,
    outcome: false,
  });
  runtime.command("cursor", { gameId, turn: 6, index: 0, outcome: true });
  runtime.close();
  runtime = new Runtime(options);
  assert.equal(runtime.state().cursor.outcome, true);
  assert.equal(writer.calls, 8);
});

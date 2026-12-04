import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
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

  await assertReplacementFailurePreservesEnding(runtime, root, gameId);
  assert.equal(writer.calls, 8);
});

async function assertReplacementFailurePreservesEnding(runtime, root, gameId) {
  const current = join(root, "current.json");
  await rename(current, current + ".saved");
  await mkdir(current);
  assert.throws(() => runtime.command("start", { newGame: true }), {
    code: "EISDIR",
  });
  const original = runtime.state();
  assert.equal(original.gameId, gameId);
  assert.equal(original.cursor.outcome, true);
}

test("start can be retried after the current-game file becomes writable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "novel-start-"));
  const writer = new RecordedWriter();
  const runtime = new Runtime({
    root,
    src: resolve("src"),
    writer,
    art: false,
  });
  t.after(async () => {
    await runtime.stop();
    await rm(root, { recursive: true, force: true });
  });
  const current = join(root, "current.json");
  await mkdir(current);
  assert.throws(() => runtime.command("start", { turnLimit: 6 }), {
    code: "EISDIR",
  });
  assert.equal(runtime.state().phase, "idle");
  assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp")));
  assert.equal(writer.calls, 0);
  await rm(current, { recursive: true });
  const run = runtime.command("start", { turnLimit: 6 });
  assert.deepEqual(runtime.command("start", { turnLimit: 6 }), run);
  assert.equal((await settled(runtime, 1)).gameId, run.gameId);
  assert.equal(JSON.parse(await readFile(current, "utf8")).id, run.gameId);
});

// Value: protects=an explicit custom-world retry requires notes and preserves the saved game on validation failure;
// fails_when=a retry silently ignores an edited mode when no notes are supplied;
// why_new=existing retry assertions cover unchanged notes and stale game IDs;
// seam=none; no_claim=generated story quality (recorded writer).
test("a preparation retry from an older tab cannot replace the current story", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "novel-prep-retry-"));
  const writer = new RecordedWriter();
  let available = false;
  const runtime = new Runtime({
    root,
    src: resolve("src"),
    art: false,
    writer: {
      open(options) {
        if (!available) throw new Error("writer temporarily unavailable");
        return writer.open(options);
      },
    },
  });
  t.after(async () => {
    await runtime.stop();
    await rm(root, { recursive: true, force: true });
  });
  const notes = { notes: "First", notesMode: "depot" };
  const first = runtime.command("start", { ...notes, turnLimit: 6 });
  const readNotes = async () =>
    JSON.parse(await readFile(join(root, "current.json"), "utf8")).notes;
  assert.match(await readNotes(), /Игрок: новый слесарь/u);
  assert.match(await readNotes(), /вагон номер 12/u);
  assert.match(await readNotes(), /First/u);
  const waitForError = async () => {
    for (let i = 0; i < 100 && runtime.state().phase !== "error"; i++)
      await delay(10);
    assert.equal(runtime.state().phase, "error");
  };
  await waitForError();
  assert.throws(
    () =>
      runtime.command("retry", { gameId: first.gameId, notesMode: "custom" }),
    { status: 400 },
  );
  assert.equal(runtime.state().gameId, first.gameId);
  assert.match(await readNotes(), /First/u);
  runtime.command("retry", { gameId: first.gameId, ...notes });
  await waitForError();
  assert.equal(runtime.state().gameId, first.gameId);
  runtime.command("retry", {
    gameId: first.gameId,
    notes: "Second",
    notesMode: "custom",
  });
  await waitForError();
  const current = runtime.state().gameId;
  assert.notEqual(current, first.gameId);
  assert.throws(
    () => runtime.command("retry", { gameId: first.gameId, notes: "Old tab" }),
    { status: 409 },
  );
  assert.equal(runtime.state().gameId, current);
  assert.equal(await readNotes(), "Second");
  available = true;
  runtime.command("retry", { gameId: current });
  assert.equal((await settled(runtime, 1)).gameId, current);
});

import test from "node:test";
import assert from "node:assert/strict";
import { cleanupArgs } from "../dist/sessions/cleanup.js";
import { needsRebuild } from "../dist/sessions/index.js";
import { schemaVersion } from "../dist/store/database.js";

test("retirement targets exactly one conversation and never an empty ID or filter", () => {
  const id = "cf220bf7-1964-4544-93ad-f2fda965af72";
  assert.deepEqual(cleanupArgs(id), ["conversations", "clean", "--yes", id]);
  for (const invalid of ["", "--older-than", "1d", id + " " + id, "unknown"])
    assert.equal(cleanupArgs(invalid), undefined);
});
test("a lagging session may catch up, while an ahead, over-budget or missing session rebuilds", () => {
  const make = (completedTurn, tokenCount) => ({
    conversationId: "saved",
    completedTurn,
    tokenCount,
  });
  assert.equal(needsRebuild(5, make(3, 60_000)), false);
  assert.equal(needsRebuild(5, make(4, 79_999)), false);
  assert.equal(needsRebuild(5, make(4, 80_000)), true);
  assert.equal(needsRebuild(5, make(5, 1000)), true);
  assert.equal(needsRebuild(5, undefined), true);
});

test("a resumed writer subtracts the saved conversation total before applying the rebuild threshold", async (t) => {
  const { spawn } = await import("node:child_process");
  const { AgyWriter } = await import("../dist/writers/index.js");
  const { StoryStore } = await import("../dist/store/index.js");
  const store = new StoryStore(":memory:");
  t.after(() => store.close());
  store.createGame("g", 12, {
    notes: "",
    heroes: [],
    places: [],
    musicTags: [],
  });
  store.saveSession("g", {
    conversationId: "c",
    completedTurn: 6,
    tokenCount: 29000,
    cumulativeInput: 195000,
  });
  const saved = store.getSession("g");
  assert.equal(saved.cumulativeInput, 195000);
  const writer = new AgyWriter({
    spawnProcess(command, args, options) {
      return spawn(
        process.execPath,
        [
          "-e",
          `process.stdin.once("data", () => {
        console.log(JSON.stringify({event: "result", result: {response: "ok", usage: {input_tokens: 25000, cache_read_tokens: 200000}}}));
      });`,
        ],
        options,
      );
    },
  });
  const session = await writer.open({
    system: "",
    conversationId: saved.conversationId,
    cumulativeInput: saved.cumulativeInput,
  });
  t.after(() => session.close());
  assert.deepEqual(await Array.fromAsync(session.send("next")), ["ok"]);
  assert.equal(session.contextTokens, 30000);
  assert.equal(session.cumulativeInput, 225000);
  assert.equal(
    needsRebuild(8, {
      ...saved,
      completedTurn: 7,
      tokenCount: session.contextTokens,
    }),
    false,
  );
});

test("reopening a v2 save retains the native conversation and initializes its new usage counter", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { StoryStore } = await import("../dist/store/index.js");
  const dir = await mkdtemp(join(tmpdir(), "vn-migrate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  let store = new StoryStore(path);
  store.createGame("game", 12, {
    notes: "",
    heroes: [],
    places: [],
    musicTags: [],
  });
  const ref = { conversationId: "saved", completedTurn: 6, tokenCount: 27000 };
  store.saveSession("game", ref);
  store.database.exec(
    "DROP TABLE scene_timing; ALTER TABLE sessions DROP COLUMN cumulative_input; PRAGMA user_version = 2",
  );
  store.close();
  store = new StoryStore(path);
  t.after(() => store.close());
  assert.deepEqual(store.getSession("game"), ref);
  assert.equal(
    store.database.prepare("PRAGMA user_version").get().user_version,
    schemaVersion,
  );
});

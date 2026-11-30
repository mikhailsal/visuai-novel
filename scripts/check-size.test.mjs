import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-size.mjs", import.meta.url));
const manifest = {
  version: 1,
  limits: { source: 500, test: 1000, function: 4 },
  exceptions: {
    source: {},
    test: {},
    function: {
      "sample.py:actual@2": 4,
      ".githooks/pre-push:run@1": 5,
    },
  },
};

function run(directory) {
  return spawnSync(
    process.execPath,
    [checker, "--root", directory, "--manifest", "size.json"],
    { encoding: "utf8" },
  );
}

test("parses multiline Python definitions and shell heredocs", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "check-size-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "size.json"), JSON.stringify(manifest));
  writeFileSync(
    join(directory, "sample.py"),
    "@decorator\ndef actual(\n    value,\n):\n    return 'def fake(): pass'\n",
  );
  const hooks = join(directory, ".githooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "pre-push"),
    "run() {\n  cat <<'TEXT'\nfunction fake() { }\nTEXT\n}\n",
  );
  assert.equal(run(directory).status, 0);
  writeFileSync(
    join(directory, "sample.py"),
    "@decorator\ndef actual(\n    value,\n):\n    return 'def fake(): pass'\n    return value\n",
  );
  assert.match(run(directory).stderr, /function exception increased/);
});

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

test("the server serves the start page on an ephemeral loopback port", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "novel-server-"));
  const server = spawn(process.execPath, ["dist/server/index.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: "0",
      VN_DATA_DIR: data,
      VN_TEXT_MODE: "api",
      VN_TEXT_BASE_URL: "http://127.0.0.1:1/v1",
      VN_TEXT_API_KEY: randomUUID(),
      VN_TEXT_MODEL: "test-startup-model",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const ended = once(server, "close");
      server.kill();
      await ended;
    }
    await rm(data, { recursive: true, force: true });
  });

  const url = await getStartupUrl(server);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);

  const getResponse = await fetch(url);
  assert.equal(getResponse.status, 200);
  assert.equal(
    getResponse.headers.get("content-type"),
    "text/html; charset=utf-8",
  );
  assert.match(await getResponse.text(), /<html lang="ru">/);

  const headResponse = await fetch(url, { method: "HEAD" });
  assert.equal(headResponse.status, 200);
  assert.equal(await headResponse.text(), "");

  const missingResponse = await fetch(new URL("missing", url));
  assert.equal(missingResponse.status, 404);
});

function getStartupUrl(server) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("The server did not report a startup URL."));
    }, 5_000);

    server.once("error", reject);
    let errors = "";
    server.stderr.on("data", (chunk) => {
      errors += chunk.toString();
    });
    server.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error(errors || "Server exited before opening."));
    });
    server.stdout.on("data", (chunk) => {
      const match = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+\//);

      if (match === null) {
        return;
      }

      clearTimeout(timeout);
      resolve(match[0]);
    });
  });
}

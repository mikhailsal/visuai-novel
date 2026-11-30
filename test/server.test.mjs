import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

test("the server serves the start page on an ephemeral loopback port", async (t) => {
  const server = spawn(process.execPath, ["dist/server/index.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(() => {
    server.kill();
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
    server.stderr.once("data", (chunk) => reject(new Error(chunk.toString())));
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

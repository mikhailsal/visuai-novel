import assert from "node:assert/strict";
import { once } from "node:events";
import { resolve } from "node:path";
import test from "node:test";
import { localServer } from "../dist/server/http.js";

async function fixture(t) {
  const calls = [];
  const rows = [1, 2, 3].map((id) => ({
    id,
    turn: 1,
    data: { kind: "line", text: String(id) },
  }));
  const server = localServer(
    {
      state: () => ({ turn: 1 }),
      events: (after) => rows.filter((r) => r.id > after),
      command: (name, input) => {
        calls.push({ name, input });
        return { ok: true };
      },
      artDirectory: () => undefined,
    },
    resolve("src"),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const page = await fetch(base + "/");
  const cookie = page.headers.get("set-cookie").split(";")[0];
  return { base, cookie, calls, rows };
}
test("launch cookie, origin, host and body guards run before an action", async (t) => {
  const { base, cookie, calls } = await fixture(t);
  const post = (headers, body = "{}") =>
    fetch(base + "/api/start", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  assert.equal((await post({})).status, 403);
  assert.equal(
    (await post({ cookie, origin: "https://foreign.example" })).status,
    403,
  );
  assert.equal(
    (await post({ cookie, "sec-fetch-site": "cross-site" })).status,
    403,
  );
  // Node's low-level client preserves the supplied Host header.
  const { request } = await import("node:http");
  const hostStatus = await new Promise((done) => {
    const r = request(
      base + "/api/start",
      { method: "POST", headers: { host: "foreign.example", cookie } },
      (res) => {
        res.resume();
        done(res.statusCode);
      },
    );
    r.end("{}");
  });
  assert.equal(hostStatus, 403);
  assert.equal((await post({ cookie }, "bad")).status, 400);
  assert.equal((await post({ cookie }, "[]")).status, 400);
  assert.equal(
    (await post({ cookie, "content-type": "text/plain" })).status,
    415,
  );
  assert.equal(
    (await post({ cookie }, " ".repeat(192 * 1024 + 1))).status,
    413,
  );
  assert.equal(calls.length, 0);
  assert.equal((await post({ cookie, origin: base })).status, 200);
  assert.deepEqual(calls, [{ name: "start", input: {} }]);
});
test("world preparation accepts multibyte notes while gameplay requests keep their smaller limit", async (t) => {
  const { base, cookie, calls } = await fixture(t);
  const notes = "夜".repeat(32_000);
  const send = (path, body) =>
    fetch(base + "/api/" + path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body,
    });
  assert.equal((await send("start", JSON.stringify({ notes }))).status, 200);
  const escaped = '{"notes":"' + "\\u591c".repeat(32_000) + '"}';
  assert.equal((await send("retry", escaped)).status, 200);
  assert.equal(
    (await send("action", JSON.stringify({ text: notes }))).status,
    413,
  );
  assert.deepEqual(
    calls,
    ["start", "retry"].map((name) => ({ name, input: { notes } })),
  );
});
test("portrait retry uses the same session-protected JSON command path", async (t) => {
  const { base, cookie, calls } = await fixture(t);
  const response = await fetch(base + "/api/portrait-retry", {
    method: "POST",
    headers: {
      cookie,
      origin: base,
      "content-type": "application/json",
    },
    body: JSON.stringify({ gameId: "game", turn: 2, cardId: 8, hero: "Вера" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [
    {
      name: "portrait-retry",
      input: { gameId: "game", turn: 2, cardId: 8, hero: "Вера" },
    },
  ]);
});
test("SSE resumes strictly after Last-Event-ID and follows new events", async (t) => {
  const { base, cookie, rows } = await fixture(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const res = await fetch(base + "/api/events?after=0", {
    headers: { cookie, "Last-Event-ID": "2" },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  let received = "";
  const readThrough = async (id) => {
    while (!received.includes("id: " + id + "\n"))
      received += new TextDecoder().decode((await reader.read()).value);
  };
  await readThrough(3);
  rows.push({ id: 4, turn: 1, data: { kind: "line", text: "4" } });
  await readThrough(4);
  assert.deepEqual(
    [...received.matchAll(/^id: (\d+)/gm)].map((m) => m[1]),
    ["3", "4"],
  );
  controller.abort();
});

test("the browser can receive a whole turn in one reconnectable SSE message", async (t) => {
  const { base, cookie, rows } = await fixture(t);
  rows.push({ id: 4, turn: 2, data: { kind: "line", text: "next turn" } });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const res = await fetch(base + "/api/events?batch=turn&after=0", {
    headers: { cookie },
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  let wire = "";
  while (!wire.includes("id: 4\n"))
    wire += new TextDecoder().decode((await reader.read()).value);
  const packets = [...wire.matchAll(/^data: (.+)$/gm)].map((m) =>
    JSON.parse(m[1]),
  );
  assert.deepEqual(
    packets.map((packet) => packet.map((e) => e.id)),
    [[1, 2, 3], [4]],
  );
  assert.deepEqual(
    [...wire.matchAll(/^id: (\d+)/gm)].map((m) => m[1]),
    ["3", "4"],
  );
  controller.abort();
});

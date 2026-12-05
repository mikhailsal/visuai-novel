import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { VoiceStream } from "../voice/index.js";

export type Body = Record<string, unknown>;
export type EventRow = { id: number; turn: number; data: unknown };
export interface Application {
  state(): object;
  events(after: number): EventRow[];
  command(name: string, input: Body): unknown;
  artDirectory(): string | undefined;
}
export interface VoiceRoutes {
  state(): {
    enabled: boolean;
    narrator: boolean;
    spentUsd: number;
    budgetUsd: number;
  };
  render(
    input: Body,
    stream?: VoiceStream,
  ): Promise<{ audio: Buffer; spentUsd: number }>;
}
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
function packets(rows: EventRow[], batch: boolean) {
  const groups: EventRow[][] = [];
  for (const row of rows) {
    const previous = groups.at(-1);
    if (batch && previous && previous[0]?.turn === row.turn) previous.push(row);
    else groups.push([row]);
  }
  return groups;
}

function eventStream(
  req: IncomingMessage,
  res: ServerResponse,
  app: Application,
  url: URL,
) {
  const id = String(
    req.headers["last-event-id"] ?? url.searchParams.get("after") ?? "0",
  );
  const batch = url.searchParams.get("batch") === "turn";
  if (!/^\d{1,15}$/u.test(id))
    throw new HttpError(400, "Некорректный номер события.");
  let after = Number(id);
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  let last = Date.now();
  const send = () => {
    if (res.writableLength > 64_000) return;
    try {
      for (const packet of packets(app.events(after), batch)) {
        const lastRow = packet.at(-1);
        if (!lastRow) continue;
        res.write(
          "id: " +
            String(lastRow.id) +
            "\ndata: " +
            JSON.stringify(batch ? packet : lastRow) +
            "\n\n",
        );
        after = lastRow.id;
        last = Date.now();
        if (res.writableLength > 64_000) break;
      }
      if (Date.now() - last > 15_000) {
        res.write(": heartbeat\n\n");
        last = Date.now();
      }
    } catch {
      res.end();
    }
  };
  const interval = setInterval(send, 140).unref();
  req.once("close", () => {
    clearInterval(interval);
  });
  send();
}

async function readBody(req: IncomingMessage, limit: number): Promise<Body> {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
    throw new HttpError(415, "Требуется JSON.");
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Запрос слишком большой.");
    parts.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new HttpError(400, "Некорректный JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new HttpError(400, "Ожидался объект.");
  return body as Body;
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
async function asset(req: IncomingMessage, res: ServerResponse, path: string) {
  let file: Buffer;
  try {
    file = await readFile(path);
  } catch {
    throw new HttpError(404, "Файл не найден.");
  }
  res.setHeader(
    "Content-Type",
    mime[extname(path)] ?? "application/octet-stream",
  );
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/u.exec(range);
    const first = m?.[1],
      last = m?.[2];
    const start = first
      ? Number(first)
      : Math.max(0, file.length - Number(last));
    const end =
      first && last ? Math.min(file.length - 1, Number(last)) : file.length - 1;
    if ((!first && !last) || !Number.isSafeInteger(start) || start > end) {
      res.writeHead(416, { "Content-Range": "bytes */" + String(file.length) });
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader(
      "Content-Range",
      `bytes ${String(start)}-${String(end)}/${String(file.length)}`,
    );
    file = file.subarray(start, end + 1);
  }
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Length", file.length);
  res.end(req.method === "HEAD" ? undefined : file);
}
export function localServer(
  app: Application,
  src: string,
  voice?: VoiceRoutes,
) {
  const session = randomBytes(32).toString("hex");

  const server = createServer((req, res) => {
    const authority = "127.0.0.1:" + String(req.socket.localPort);
    const cookie = "vn_session_" + String(req.socket.localPort) + "=" + session;
    const context = { req, res, app, src, authority, cookie, voice };
    void route(context).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const expected = error instanceof HttpError;
      if (!expected)
        console.error(
          "Request failed:",
          error instanceof Error ? error.message : "unknown error",
        );
      json(res, expected ? error.status : 500, {
        error: expected ? error.message : "Не удалось выполнить запрос.",
      });
    });
  });
  return server;
}
interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  app: Application;
  src: string;
  authority: string;
  cookie: string;
  voice: VoiceRoutes | undefined;
}
async function route({
  req,
  res,
  app,
  src,
  authority,
  cookie,
  voice,
}: RequestContext) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  res.setHeader("Cache-Control", "no-store");
  if (
    req.headers.host !== authority ||
    req.headers["sec-fetch-site"] === "cross-site" ||
    (req.headers.origin && req.headers.origin !== "http://" + authority)
  )
    throw new HttpError(403, "Откройте игру по адресу локального сервера.");
  const url = new URL(req.url ?? "/", "http://" + authority);
  const method = req.method;
  const path = url.pathname;
  if (method === "GET" || method === "HEAD") {
    if (path === "/") {
      res.setHeader(
        "Set-Cookie",
        cookie + "; Path=/; HttpOnly; SameSite=Strict",
      );
      return asset(req, res, join(src, "page/index.html"));
    }
    const file = /^\/(page|music)\/([\w./%-]+)$/u.exec(path);
    if (
      file?.[1] &&
      file[2] &&
      file[2]
        .split("/")
        .every((s) => s && !s.startsWith(".") && !s.includes("%"))
    ) {
      return asset(req, res, join(src, file[1], file[2]));
    }
    if (!path.startsWith("/api/") && !path.startsWith("/art/"))
      throw new HttpError(404, "Файл не найден.");
  }
  if (!req.headers.cookie?.split(/;\s*/u).includes(cookie))
    throw new HttpError(403, "Откройте страницу игры заново.");
  if (method === "GET") {
    if (path === "/api/state") {
      const state = app.state();
      json(res, 200, voice ? { ...state, voice: voice.state() } : state);
      return;
    }
    if (path === "/api/events") {
      eventStream(req, res, app, url);
      return;
    }
    const dir = app.artDirectory();
    if (dir && /^\/art\/[a-f0-9]{64}\.webp$/u.test(path))
      return asset(req, res, join(dir, path.slice(5)));
  }
  if (method === "POST" && path === "/api/voice")
    return voiceResponse(req, res, voice);
  if (
    method === "POST" &&
    /^\/api\/(start|action|cursor|portrait-retry|retry|timing)$/u.test(path)
  ) {
    // World notes allow 32,000 UTF-16 units. Each unit can take six bytes in JSON.
    const limit =
      path === "/api/start" || path === "/api/retry" ? 192 * 1024 : 65_536;
    const body = await readBody(req, limit);
    json(res, 200, await Promise.resolve(app.command(path.slice(5), body)));
    return;
  }
  throw new HttpError(
    method === "GET" ? 404 : 405,
    "Запрос не поддерживается.",
  );
}

async function voiceResponse(
  req: IncomingMessage,
  res: ServerResponse,
  voice?: VoiceRoutes,
) {
  if (!voice) throw new HttpError(403, "Озвучка выключена на сервере.");
  const input = await readBody(req, 1024);
  const disconnected = () => res.destroyed;
  if (disconnected()) return;
  const stream = req.headers.accept
    ?.toLowerCase()
    .split(",")
    .some((entry) => entry.trim().split(";")[0] === "audio/l16")
    ? voiceStream(res)
    : undefined;
  let output;
  try {
    output = await voice.render(input, stream);
  } catch (error) {
    // A transport error tells the reader to discard an unfinished clip.
    if (!res.headersSent) throw error;
    res.destroy();
    return;
  }
  if (disconnected()) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  const { audio, spentUsd } = output;
  res.writeHead(200, {
    "Content-Type": "audio/wav",
    "Content-Length": audio.length,
    "X-Voice-Spent-Usd": String(spentUsd),
  });
  res.end(audio);
}

function voiceStream(res: ServerResponse): VoiceStream {
  const abort = new AbortController();
  res.once("close", () => {
    abort.abort();
  });
  return {
    signal: abort.signal,
    write(pcm) {
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent)
        res.writeHead(200, {
          "Content-Type": "audio/l16; rate=24000; channels=1",
          "X-Accel-Buffering": "no",
        });
      res.write(pcm);
    },
  };
}

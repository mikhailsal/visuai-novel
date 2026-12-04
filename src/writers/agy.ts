import { cleanConversation } from "../sessions/cleanup.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../staging/index.js";

export interface WriterOpenOptions {
  system: string;
  purpose?: "scene";
  sceneCache?: { gameId: string; references: string };
  history?: readonly ChatMessage[];
  conversationId?: string;
  cumulativeInput?: number;
}

export interface WriterSession {
  readonly conversationId: string | undefined;
  readonly contextTokens: number | undefined;
  readonly cumulativeInput?: number | undefined;
  send(text: string): AsyncIterable<string>;
  close(): Promise<void>;
}

export interface Writer {
  readonly reuseConversation?: boolean;
  retire?(conversationId: string): Promise<void>;
  open(options: WriterOpenOptions): Promise<WriterSession>;
}

export interface AgyWriterOptions {
  command?: string;
  signal?: AbortSignal;
  model?: string;
  timeoutSeconds?: number;
  workDir?: string;
  spawnProcess?: typeof spawn;
}

type AgyEvent = {
  event?: string;
  conversation_id?: string;
  step_update?: { step_type?: string; text_delta?: string };
  result?: {
    response?: string;
    usage?: { input_tokens?: number; cache_read_tokens?: number };
  };
};

/** A persistent, JSON-streaming Antigravity writer. */
export class AgyWriter implements Writer {
  readonly #command: string;
  readonly #model: string;
  readonly #timeoutSeconds: number;
  readonly #workDir: string;
  readonly #spawnProcess: typeof spawn;
  readonly #signal: AbortSignal | undefined;

  constructor(options: AgyWriterOptions = {}) {
    this.#signal = options.signal;
    this.#command = options.command ?? "agy";
    this.#model = options.model ?? "gemini-4-carbon-low";
    this.#timeoutSeconds = options.timeoutSeconds ?? 300;
    this.#workDir = options.workDir ?? tmpdir();
    this.#spawnProcess = options.spawnProcess ?? spawn;
  }

  retire(conversationId: string) {
    return cleanConversation(this.#command, conversationId);
  }

  async open(options: WriterOpenOptions): Promise<WriterSession> {
    this.#signal?.throwIfAborted();
    const cwd = await mkdtemp(join(this.#workDir, "visuai-novel-agy-"));
    const args = [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--print-timeout",
      "0",
      "--model",
      this.#model,
      ...(options.conversationId === undefined
        ? []
        : ["--conversation", options.conversationId]),
    ];
    const environment = { ...process.env };
    delete environment.SSH_CONNECTION;
    delete environment.VN_TEXT_API_KEY;
    const child = this.#spawnProcess(this.#command, args, {
      cwd,
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
      signal: this.#signal,
    });
    child.stdin.on("error", () => {
      /* Process close terminates the response iterator. */
    });
    child.stderr.resume();
    child.once("close", () => {
      void rm(cwd, { force: true, recursive: true }).catch(() => undefined);
    });
    await waitForSpawn(child, this.#command);
    return new AgySession(
      child,
      options.system,
      options.conversationId,
      options.cumulativeInput,
      this.#timeoutSeconds,
    );
  }
}

class AgySession implements WriterSession {
  readonly #process: ChildProcessWithoutNullStreams;
  readonly #lines: LineQueue;
  #pendingSystem: string | undefined;
  #closed = false;
  #inFlight = false;
  #conversationId: string | undefined;
  #contextTokens: number | undefined;
  #previousInput: number | undefined;
  #failure: Error | undefined;

  constructor(
    process: ChildProcessWithoutNullStreams,
    system: string,
    conversationId: string | undefined,
    cumulativeInput: number | undefined,
    private readonly timeoutSeconds: number,
  ) {
    this.#process = process;
    this.#previousInput = conversationId === undefined ? 0 : cumulativeInput;
    this.#lines = new LineQueue(process);
    process.once("error", (error) => {
      this.#failure = error;
    });
    this.#pendingSystem = conversationId === undefined ? system : undefined;
    this.#conversationId = conversationId;
  }

  get conversationId(): string | undefined {
    return this.#conversationId;
  }

  get cumulativeInput(): number | undefined {
    return this.#previousInput;
  }

  get contextTokens(): number | undefined {
    return this.#contextTokens;
  }

  async *send(text: string): AsyncIterable<string> {
    if (this.#closed) throw new Error("agy session is closed");
    if (this.#inFlight)
      throw new Error("agy session already has a turn in flight");
    this.#inFlight = true;
    let receivedDelta = false;
    // Limit each response independently; the conversation can stay open while the player reads.
    const deadline = setTimeout(() => {
      this.#failure = new Error("Narrator response timed out.");
      this.#process.kill("SIGKILL");
    }, this.timeoutSeconds * 1000).unref();
    try {
      const message = this.#withSystem(text);
      this.#process.stdin.write(
        `${JSON.stringify({ event: "user", message: { content: message } })}\n`,
      );
      let line: string | undefined;
      do {
        line = await this.#lines.next();
        if (line === undefined) continue;
        const event = parseEvent(line);
        if (event === undefined) continue;
        this.#recordMetadata(event);
        const delta = event.step_update;
        if (delta?.step_type === "agent_response" && delta.text_delta) {
          receivedDelta = true;
          yield delta.text_delta;
        }
        if (event.event === "result") {
          if (!receivedDelta && event.result?.response)
            yield event.result.response;
          return;
        }
      } while (line !== undefined);
      throw (
        this.#failure ?? new Error("agy ended before completing its response")
      );
    } finally {
      clearTimeout(deadline);
      this.#inFlight = false;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#process.exitCode !== null || this.#process.signalCode !== null)
      return;
    this.#process.stdin.end();
    await new Promise<void>((resolve) => {
      this.#process.once("close", () => {
        resolve();
      });
      this.#process.once("error", () => {
        resolve();
      });
      setTimeout(() => {
        this.#process.kill();
        resolve();
      }, 1_000).unref();
    });
  }

  #withSystem(text: string): string {
    if (this.#pendingSystem === undefined) return text;
    const system = this.#pendingSystem;
    this.#pendingSystem = undefined;
    return `${system}\n\n${text}`;
  }

  #recordMetadata(event: AgyEvent): void {
    if (event.event === "init" && event.conversation_id) {
      this.#conversationId = event.conversation_id;
    }
    const usage = event.result?.usage;
    if (usage === undefined) return;
    if (
      usage.input_tokens === undefined &&
      usage.cache_read_tokens === undefined
    )
      return;
    const total = (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0);
    const baseline = this.#previousInput;
    this.#contextTokens =
      baseline === undefined
        ? undefined
        : total < baseline
          ? total
          : total - baseline;
    this.#previousInput = total;
  }
}

class LineQueue {
  readonly #items: string[] = [];
  readonly #waiters: ((line: string | undefined) => void)[] = [];
  #closed = false;
  #partial = "";

  constructor(process: ChildProcessWithoutNullStreams) {
    process.stdout.setEncoding("utf8");
    process.stdout.on("data", (chunk: Buffer) => {
      this.#receive(chunk.toString());
    });
    process.stdout.on("end", () => {
      this.#finish();
    });
    process.on("close", () => {
      this.#finish();
    });
  }

  next(): Promise<string | undefined> {
    const line = this.#items.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.#closed) return Promise.resolve(undefined);
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  #receive(chunk: string): void {
    this.#partial += chunk;
    const parts = this.#partial.split("\n");
    this.#partial = parts.pop() ?? "";
    for (const line of parts) this.#push(line);
  }

  #push(line: string): void {
    const waiter = this.#waiters.shift();
    if (waiter) waiter(line);
    else this.#items.push(line);
  }

  #finish(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#partial) this.#push(this.#partial);
    while (this.#waiters.length) this.#waiters.shift()?.(undefined);
  }
}

function parseEvent(line: string): AgyEvent | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function waitForSpawn(
  child: ChildProcessWithoutNullStreams,
  command: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once("spawn", () => {
      resolve();
    });
    child.once("error", (error) => {
      reject(
        new Error(`could not start ${command}: ${error.message}`, {
          cause: error,
        }),
      );
    });
  });
}

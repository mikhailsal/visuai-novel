import type { Writer, WriterOpenOptions, WriterSession } from "./agy.js";

export const DEFAULT_TEXT_MODEL = "anthropic/claude-haiku-5.5";
const requestByteLimit = 512 * 1024;

type Options = {
  endpoint: URL;
  apiKey: string;
  model: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};
type CachedText = {
  type: "text";
  text: string;
  cache_control: { type: "ephemeral" };
};
type Message = {
  role: "system" | "user" | "assistant";
  content: string | CachedText[];
};
type Chunk = {
  id?: unknown;
  error?: unknown;
  choices?: { delta?: { content?: unknown }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number } | null;
};

export class TextApiError extends Error {
  constructor(code: string, message: string, trace?: string) {
    super(`TEXT_API_${code}: ${message}${trace ? ` (request ${trace})` : ""}`);
    this.name = "TextApiError";
  }
}

export class TextApiWriter implements Writer {
  readonly reuseConversation = false;

  constructor(private readonly options: Options) {}

  open({
    system,
    purpose,
    sceneCache,
    history = [],
    conversationId,
  }: WriterOpenOptions): Promise<WriterSession> {
    if (conversationId !== undefined)
      throw new TextApiError("SESSION", "Rebuild this turn from the save.");
    const cache =
      purpose === "scene" && this.options.model === DEFAULT_TEXT_MODEL
        ? sceneCache
        : undefined;
    const content = cache
      ? [cachedText(system), cachedText(cache.references)]
      : sceneCache
        ? `${system}\n\n${sceneCache.references}`
        : system;
    return Promise.resolve(
      new TextApiSession(
        this.options,
        content,
        history,
        purpose === "scene",
        cache?.gameId,
      ),
    );
  }
}

class TextApiSession implements WriterSession {
  readonly conversationId = undefined;
  contextTokens: number | undefined;
  readonly #messages: Message[];
  readonly #closed = new AbortController();
  #sending = false;

  constructor(
    private readonly options: Options,
    system: Message["content"],
    history: readonly Message[],
    private readonly scene: boolean,
    private readonly cacheSessionId?: string,
  ) {
    this.#messages = [{ role: "system", content: system }, ...history];
  }

  async *send(content: string): AsyncIterable<string> {
    this.#closed.signal.throwIfAborted();
    if (this.#sending)
      throw new Error("Text API session already has a request in flight.");
    const deadline = AbortSignal.timeout(this.options.timeoutMs ?? 90_000);
    const closed = this.#closed.signal;
    const shutdown = this.options.signal;
    const signal = AbortSignal.any(
      shutdown ? [deadline, closed, shutdown] : [deadline, closed],
    );
    const user = { role: "user", content } as const;
    this.#sending = true;
    let trace: string | undefined;
    try {
      const response = await this.#request(user, signal);
      trace = requestId(response.headers.get("x-generation-id"));
      if (
        !response.ok ||
        !response.body ||
        !response.headers.get("content-type")?.includes("text/event-stream")
      ) {
        void response.body?.cancel().catch(() => undefined);
        throw response.ok
          ? streamError("The proxy did not send an event stream.", trace)
          : httpError(response.status, trace);
      }

      let answer = "";
      let stopped = false;
      for await (const data of sseData(response.body)) {
        if (data === "[DONE]") {
          if (!stopped || !answer.trim())
            throw streamError(
              "The proxy ended the stream without a complete answer.",
              trace,
            );
          this.#messages.push(user, { role: "assistant", content: answer });
          return;
        }
        const chunk = parseChunk(data, trace);
        trace ??= requestId(chunk.id);
        if (chunk.error != null)
          throw streamError("The provider reported a stream error.", trace);
        const choice = chunk.choices?.[0];
        stopped = finished(choice?.finish_reason, trace) || stopped;
        this.contextTokens = chunk.usage?.prompt_tokens ?? this.contextTokens;
        const delta = choice?.delta?.content;
        if (typeof delta === "string" && delta) {
          answer += delta;
          yield delta;
        }
      }
      throw streamError(
        "The connection closed before the end of the stream.",
        trace,
      );
    } catch (error) {
      if (closed.aborted || shutdown?.aborted) signal.throwIfAborted();
      if (deadline.aborted)
        throw new TextApiError(
          "TIMEOUT",
          "The proxy did not finish in time. Retry the saved turn.",
          trace,
        );
      if (error instanceof TextApiError) throw error;
      throw new TextApiError(
        "CONNECTION",
        "Check VN_TEXT_BASE_URL and proxy availability, then retry.",
        trace,
      );
    } finally {
      this.#sending = false;
    }
  }

  #request(user: Message, signal: AbortSignal) {
    const { endpoint, apiKey, model } = this.options;
    const body = JSON.stringify({
      model,
      messages: [...this.#messages, user],
      stream: true,
      max_tokens: 8192,
      ...(this.scene && model === DEFAULT_TEXT_MODEL
        ? { reasoning: { enabled: false } }
        : {}),
      ...(this.cacheSessionId === undefined
        ? {}
        : {
            session_id: this.cacheSessionId,
            cache_control: { type: "ephemeral" },
          }),
    });
    if (Buffer.byteLength(body) > requestByteLimit)
      throw new TextApiError(
        "INPUT_LIMIT",
        "The text request exceeds the 512 KiB limit. Switch writers to continue this save.",
      );
    return fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "visuai",
      },
      body,
      redirect: "error",
      signal,
    });
  }

  close(): Promise<void> {
    this.#closed.abort();
    return Promise.resolve();
  }
}

function cachedText(text: string): CachedText {
  return { type: "text", text, cache_control: { type: "ephemeral" } };
}

function finished(reason: string | null | undefined, trace?: string): boolean {
  if (reason == null) return false;
  if (reason === "stop") return true;
  throw streamError(
    reason === "length"
      ? "The answer reached its output token limit."
      : "The provider stopped without a complete answer.",
    trace,
  );
}

async function* sseData(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/u);
      buffer = events.pop() ?? "";
      for (const event of events) {
        const data = event
          .split(/\r?\n/u)
          .filter((line) => line === "data" || line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /u, ""))
          .join("\n");
        if (data) yield data;
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseChunk(data: string, trace?: string): Chunk {
  try {
    const chunk = JSON.parse(data) as unknown;
    if (chunk && typeof chunk === "object" && !Array.isArray(chunk))
      return chunk;
  } catch {
    // Report the frame type without copying upstream output into the save.
  }
  throw streamError("The proxy sent an invalid event.", trace);
}

function requestId(value: unknown): string | undefined {
  return typeof value === "string" && /^gen-[A-Za-z0-9-]{1,100}$/u.test(value)
    ? value
    : undefined;
}

function streamError(message: string, trace?: string): TextApiError {
  return new TextApiError("STREAM", `${message} Retry the saved turn.`, trace);
}

function httpError(status: number, trace?: string): TextApiError {
  const fix =
    status === 401 || status === 403
      ? "Check that VN_TEXT_API_KEY has access to the proxy and model."
      : status === 402
        ? "Check the proxy account's credits and BYOK route."
        : status === 429
          ? "Wait for the proxy rate limit to reset before retrying."
          : status >= 500
            ? "Check proxy and provider health before retrying."
            : "Check VN_TEXT_BASE_URL and VN_TEXT_MODEL before retrying.";
  return new TextApiError(
    `HTTP_${String(status)}`,
    `The proxy rejected the request. ${fix}`,
    trace,
  );
}

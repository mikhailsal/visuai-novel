import { AgyWriter, type Writer } from "./agy.js";
import { DEFAULT_TEXT_MODEL, TextApiError, TextApiWriter } from "./text-api.js";

export {
  AgyWriter,
  type AgyWriterOptions,
  type Writer,
  type WriterOpenOptions,
  type WriterSession,
} from "./agy.js";
export { TextApiError, TextApiWriter } from "./text-api.js";

export function createWriter(signal?: AbortSignal, env = process.env): Writer {
  const mode = env.VN_TEXT_MODE ?? "api";
  const options = signal === undefined ? {} : { signal };
  if (mode === "agy") return new AgyWriter(options);
  if (mode !== "api")
    throw new TextApiError("CONFIG", "Set VN_TEXT_MODE to api or agy.");

  const apiKey = env.VN_TEXT_API_KEY?.trim();
  if (!apiKey)
    throw new TextApiError(
      "CONFIG",
      "Set VN_TEXT_API_KEY to your AI Proxy access key.",
    );
  const base = env.VN_TEXT_BASE_URL?.trim();
  const url = base ? URL.parse(base) : null;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new TextApiError(
      "CONFIG",
      "Set VN_TEXT_BASE_URL to the proxy's HTTP(S) API base without credentials. AI Proxy 2 uses /v1.",
    );
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/chat/completions`;
  if (
    url.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    env.VN_TEXT_ALLOW_HTTP !== "1"
  )
    throw new TextApiError(
      "CONFIG",
      "Use HTTPS for a network proxy or set VN_TEXT_ALLOW_HTTP=1 for a trusted private HTTP proxy.",
    );
  const model = (env.VN_TEXT_MODEL ?? DEFAULT_TEXT_MODEL).trim();
  if (!model)
    throw new TextApiError(
      "CONFIG",
      "Set VN_TEXT_MODEL to a model ID served by the proxy.",
    );
  return new TextApiWriter({ ...options, endpoint: url, apiKey, model });
}

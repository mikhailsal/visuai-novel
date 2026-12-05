import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const flash = "gemini-3.8-flash-tts";
export const lite = "gemini-3.8-flash-lite-tts";
export type VoiceModel = typeof flash | typeof lite;
export type Utterance = {
  model: VoiceModel;
  voice: string;
  text: string;
  style?: string;
};
export type Synthesis = {
  audio: Buffer;
  inputTokens: number;
  audioTokens: number;
};
/** `onAudio` receives raw signed 16-bit little-endian PCM at 24 kHz, mono. */
export type Synthesizer = (
  line: Utterance,
  onAudio?: (pcm: Buffer) => void,
) => Promise<Synthesis>;
const execute = promisify(execFile);
export const maxInputTokens = 8192;
export const maxAudioTokens = 16_384;
const maxAudioBytes = 32 * 1024 * 1024;
const maxFrameBytes = 4 * 1024 * 1024;
const tokenTtl = 5 * 60_000;
const sampleRate = 24_000;
const channels = 1;
const maxSseChars = Math.ceil(maxAudioBytes / 3) * 4 + 64 * 1024;

export class VoiceProviderError extends Error {
  constructor(readonly mayHaveUsage: boolean) {
    super("Vertex AI did not return usable speech.");
  }
}

export function vertexVoice(
  project: string,
  shutdown?: AbortSignal,
): Synthesizer {
  let credentials: Promise<string> | undefined;
  let refreshAt = 0;
  function token() {
    if (!credentials || Date.now() >= refreshAt) {
      refreshAt = Date.now() + tokenTtl;
      credentials = execute(
        "gcloud",
        ["auth", "application-default", "print-access-token"],
        {
          timeout: 8000,
          ...(shutdown && { signal: shutdown }),
        },
      )
        .then(({ stdout }) => {
          const access = stdout.trim();
          if (!access || /\s/u.test(access))
            throw new Error("Missing access token.");
          return access;
        })
        .catch(() => {
          refreshAt = 0;
          throw new VoiceProviderError(false);
        });
    }
    return credentials;
  }
  // Authentication is usually slower than the first synthesis. Warm it without
  // delaying server startup; a later request retries if this attempt failed.
  void token().catch(() => {});

  return async (line, onAudio) => {
    let response = await stream(project, line, await token(), shutdown);
    if (response.status === 401) {
      await dispose(response);
      refreshAt = 0;
      credentials = undefined;
      response = await stream(project, line, await token(), shutdown);
    }
    if (!response.ok) {
      // These responses reject the request before synthesis, including a
      // second failed authentication attempt.
      const error = new VoiceProviderError(
        ![400, 401, 403, 404, 429].includes(response.status),
      );
      await dispose(response);
      throw error;
    }
    return readVoiceStream(response, onAudio);
  };
}

async function dispose(response: Response) {
  await response.body?.cancel().catch(() => {});
}

function stream(
  project: string,
  line: Utterance,
  access: string,
  shutdown?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(30_000);
  return fetch(
    `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${line.model}:streamGenerateContent?alt=sse`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access}`,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: shutdown ? AbortSignal.any([timeout, shutdown]) : timeout,
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: line.text,
                ...(line.style && { speechMetadata: { style: line.style } }),
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            languageCode: "ru-RU",
            voiceConfig: { voice: line.voice },
          },
        },
      }),
    },
  );
}

export async function readVoiceStream(
  response: Response,
  onAudio: ((pcm: Buffer) => void) | undefined,
): Promise<Synthesis> {
  if (response.body === null) throw new VoiceProviderError(true);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const state: SseState = { audio: [], bytes: 0, stop: false };
  let pending = "";
  let event: string[] = [];
  let eventChars = 0;
  const appendData = (line: string) => {
    const data = line.slice(5).replace(/^ /u, "");
    eventChars += data.length + 1;
    if (eventChars > maxSseChars) throw new VoiceProviderError(true);
    event.push(data);
  };
  const dispatch = () => {
    if (!event.length) return;
    acceptEvent(state, event.join("\n"), onAudio);
    event = [];
    eventChars = 0;
  };
  const read = (text: string) => {
    pending += text;
    let newline = pending.indexOf("\n");
    while (newline !== -1) {
      if (newline > maxSseChars) throw new VoiceProviderError(true);
      const line = pending.slice(0, newline).replace(/\r$/u, "");
      pending = pending.slice(newline + 1);
      if (line === "") dispatch();
      else if (line.startsWith("data:")) appendData(line);
      newline = pending.indexOf("\n");
    }
    if (pending.length > maxSseChars) throw new VoiceProviderError(true);
  };

  try {
    let done = false;
    while (!done) {
      const result = await reader.read();
      done = result.done;
      if (!done) read(decoder.decode(result.value, { stream: true }));
    }
    read(decoder.decode());
    if (pending) {
      const line = pending.replace(/\r$/u, "");
      if (line.startsWith("data:")) appendData(line);
    }
    dispatch();
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof VoiceProviderError) throw error;
    throw new VoiceProviderError(true);
  } finally {
    reader.releaseLock();
  }
  if (!(state.stop && state.bytes > 0 && state.bytes % 2 === 0))
    throw new VoiceProviderError(true);
  return {
    audio: wav(Buffer.concat(state.audio, state.bytes)),
    inputTokens: tokenCount(state.usage?.promptTokenCount, maxInputTokens),
    audioTokens: tokenCount(state.usage?.candidatesTokenCount, maxAudioTokens),
  };
}

function acceptEvent(
  state: SseState,
  payload: string,
  onAudio: ((pcm: Buffer) => void) | undefined,
) {
  if (payload === "[DONE]") return;
  let chunk: VertexResponse;
  try {
    chunk = JSON.parse(payload) as VertexResponse;
  } catch {
    throw new VoiceProviderError(true);
  }
  const candidate = chunk.candidates?.[0];
  if (candidate?.finishReason === "STOP") state.stop = true;
  if (chunk.usageMetadata !== undefined) state.usage = chunk.usageMetadata;
  for (const part of candidate?.content?.parts ?? []) {
    const inline = part.inlineData;
    if (inline?.data === undefined) continue;
    if (!linear16(inline.mimeType)) throw new VoiceProviderError(true);
    if (inline.data.length > maxBase64Frame) throw new VoiceProviderError(true);
    const pcm = Buffer.from(inline.data, "base64");
    if (
      !pcm.length ||
      pcm.length > maxFrameBytes ||
      state.bytes + pcm.length > maxAudioBytes
    )
      throw new VoiceProviderError(true);
    state.bytes += pcm.length;
    state.audio.push(pcm);
    onAudio?.(pcm);
  }
}

const maxBase64Frame = Math.ceil(maxFrameBytes / 3) * 4;

function linear16(value: string | undefined) {
  if (value === undefined) return false;
  const [type, ...parameters] = value
    .toLowerCase()
    .split(";")
    .map((item) => item.trim());
  return (
    type === "audio/l16" &&
    (parameters.length === 0 ||
      (parameters.length === 2 &&
        parameters.includes("rate=24000") &&
        parameters.includes("channels=1")))
  );
}

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

type VertexResponse = {
  candidates?: {
    finishReason?: string;
    content?: {
      parts?: { inlineData?: { data?: string; mimeType?: string } }[];
    };
  }[];
  usageMetadata?: VertexUsage;
};
type VertexUsage = {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
};
type SseState = {
  audio: Buffer[];
  bytes: number;
  stop: boolean;
  usage?: VertexUsage;
};

function tokenCount(value: number | undefined, fallback: number) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : fallback;
}

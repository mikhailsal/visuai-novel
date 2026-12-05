import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicJson, atomicWrite, readJson } from "../server/files.js";
import { HttpError } from "../server/http.js";
import type { Line } from "../staging/index.js";
import {
  flash,
  lite,
  maxAudioTokens,
  maxInputTokens,
  vertexVoice,
  VoiceProviderError,
  type Synthesizer,
  type Utterance,
  type VoiceModel,
} from "./vertex.js";

const narrator = "Рассказчик";
const narratorVoice = "Charon";
const depotVoices = new Map([
  ["Вера", "Kore"],
  ["Семён Ильич", "Algenib"],
  ["Петрович", "Orus"],
]);
const otherVoices = [
  "Zephyr",
  "Puck",
  "Fenrir",
  "Aoede",
  "Enceladus",
  "Iapetus",
  "Umbriel",
  "Algieba",
  "Despina",
  "Erinome",
  "Gacrux",
  "Rasalgethi",
  "Laomedeia",
  "Achernar",
  "Alnilam",
  "Schedar",
  "Pulcherrima",
  "Achird",
  "Zubenelgenubi",
  "Vindemiatrix",
  "Sadachbia",
  "Sadaltager",
  "Sulafat",
  "Leda",
  "Callirrhoe",
  "Autonoe",
];
const voiceId = /^(?!voicekey_)[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const microsPerDollar = 1_000_000;
const audioRate = (model: VoiceModel) => (model === lite ? 12 : 18);

export interface VoiceSettings {
  project: string;
  narrator: VoiceModel | "off";
  budgetUsd: number;
}

export interface VoiceStream {
  write(pcm: Buffer): void;
  signal: AbortSignal;
}

type SpeechJob = {
  chunks: Buffer[];
  listeners: Set<VoiceStream>;
  result: Promise<Buffer>;
};

export function voiceSettings(env = process.env): VoiceSettings | undefined {
  const project = env.VN_VOICE_PROJECT?.trim();
  if (!project) return undefined;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(project))
    throw new Error("VN_VOICE_PROJECT must be a Google Cloud project ID.");
  const narratorMode = env.VN_VOICE_NARRATOR ?? "flash";
  if (
    narratorMode !== "flash" &&
    narratorMode !== "lite" &&
    narratorMode !== "off"
  )
    throw new Error("VN_VOICE_NARRATOR must be flash, lite, or off.");
  const budgetUsd = Number(env.VN_VOICE_BUDGET_USD ?? "3");
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0 || budgetUsd > 1000)
    throw new Error("VN_VOICE_BUDGET_USD must be between 0 and 1000.");
  return {
    project,
    narrator:
      narratorMode === "flash" ? flash : narratorMode === "lite" ? lite : "off",
    budgetUsd,
  };
}

export class VoiceService {
  private readonly budget: Budget;
  private readonly pending = new Map<string, SpeechJob>();
  constructor(
    private readonly root: string,
    private readonly settings: VoiceSettings,
    private readonly synthesize: Synthesizer = vertexVoice(settings.project),
  ) {
    this.budget = new Budget(
      join(root, "voice", settings.project, "usage.json"),
      settings.budgetUsd,
    );
  }

  state() {
    return {
      enabled: true,
      narrator: this.settings.narrator !== "off",
      spentUsd: this.budget.spentUsd,
      budgetUsd: this.settings.budgetUsd,
    };
  }

  async waitForIdle() {
    await Promise.allSettled(
      [...this.pending.values()].map((job) => job.result),
    );
  }

  async render(
    world: string,
    line: Pick<Line, "speaker" | "text" | "speech">,
    stream?: VoiceStream,
  ) {
    const model = line.speaker === narrator ? this.settings.narrator : flash;
    if (model === "off")
      throw new HttpError(404, "Голос рассказчика выключен.");
    const directory = join(this.root, "worlds", world, "voices");
    const text = spokenText(line);
    if (Buffer.byteLength(text) > 6000)
      throw new HttpError(422, "Реплика слишком длинная для озвучки.");
    const voice = assignedVoice(directory, line.speaker);
    const style = line.speech?.style;
    const key = createHash("sha256")
      .update(JSON.stringify([model, voice, text, style]))
      .digest("hex");
    const file = join(directory, key + ".wav");
    const audio =
      cachedAudio(file) ??
      (await this.renderOnce(
        file,
        {
          model,
          voice,
          text,
          ...(style && { style }),
        },
        stream,
      ));
    return { audio, spentUsd: this.budget.spentUsd };
  }

  private async renderOnce(
    file: string,
    line: Utterance,
    stream?: VoiceStream,
  ) {
    const job = this.pending.get(file) ?? this.startJob(file, line);
    if (!stream) return job.result;
    const connected = () => !stream.signal.aborted;
    if (!connected()) return job.result;
    const detach = () => {
      job.listeners.delete(stream);
    };
    stream.signal.addEventListener("abort", detach, { once: true });
    try {
      for (const chunk of job.chunks) {
        if (!connected()) break;
        stream.write(chunk);
      }
      if (connected()) job.listeners.add(stream);
      return await job.result;
    } finally {
      detach();
      stream.signal.removeEventListener("abort", detach);
    }
  }

  private startJob(file: string, line: Utterance): SpeechJob {
    const chunks: Buffer[] = [];
    const listeners = new Set<VoiceStream>();
    const result = this.generate(file, line, (chunk) => {
      chunks.push(chunk);
      for (const listener of listeners) listener.write(chunk);
    }).finally(() => this.pending.delete(file));
    const job = { chunks, listeners, result };
    this.pending.set(file, job);
    return job;
  }

  private async generate(
    file: string,
    line: Utterance,
    emit: (pcm: Buffer) => void,
  ) {
    const rate = audioRate(line.model);
    const settle = this.budget.reserve(maxInputTokens + maxAudioTokens * rate);
    let result;
    try {
      result = await this.synthesize(line, emit);
    } catch (err) {
      settle(
        err instanceof VoiceProviderError && !err.mayHaveUsage ? 0 : undefined,
      );
      throw new HttpError(502, "Озвучка временно недоступна.");
    }
    settle(result.inputTokens + result.audioTokens * rate);
    atomicWrite(file, result.audio);
    return result.audio;
  }
}

class Budget {
  private spent: number;
  private held = 0;
  private readonly limit: number;
  constructor(
    private readonly file: string,
    budgetUsd: number,
  ) {
    const stored = readJson(file);
    const previous = stored === undefined ? 0 : stored;
    if (
      typeof previous !== "number" ||
      !Number.isSafeInteger(previous) ||
      previous < 0
    )
      throw new Error("Invalid saved voice usage.");
    this.spent = previous;
    this.limit = Math.round(budgetUsd * microsPerDollar);
  }

  get spentUsd() {
    return this.spent / microsPerDollar;
  }

  reserve(amount: number) {
    const reserved = this.spent + this.held + amount;
    if (reserved > this.limit)
      throw new HttpError(429, "Достигнут лимит озвучки.");
    // Persist in-flight cost before the request so a restart cannot reuse it.
    atomicJson(this.file, reserved);
    this.held += amount;
    return (cost = amount) => {
      const spent = this.spent + cost;
      const held = this.held - amount;
      atomicJson(this.file, spent + held);
      this.spent = spent;
      this.held = held;
    };
  }
}

function spokenText(line: Pick<Line, "text" | "speech">) {
  const cue = line.speech?.cues?.[0];
  if (!cue) return line.text;
  const position = line.text.indexOf(cue.before);
  return position === -1
    ? line.text
    : `${line.text.slice(0, position)}<${cue.tag}> ${line.text.slice(position)}`;
}

function assignedVoice(directory: string, speaker: string) {
  if (speaker === narrator) return narratorVoice;
  const file = join(directory, "cast.json");
  const cast = (readJson(file) ?? {}) as Record<string, string>;
  if (Object.hasOwn(cast, speaker)) {
    const previous = cast[speaker];
    if (typeof previous === "string" && voiceId.test(previous)) return previous;
  }
  const used = new Set(Object.values(cast));
  const voice =
    depotVoices.get(speaker) ??
    otherVoices.find((name) => !used.has(name)) ??
    otherVoices[used.size % otherVoices.length] ??
    "Puck";
  atomicJson(file, { ...cast, [speaker]: voice });
  return voice;
}

function cachedAudio(path: string) {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

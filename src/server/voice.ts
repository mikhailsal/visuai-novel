import { readSpeech } from "../protocol/index.js";
import type { PublicEvent } from "../store/index.js";
import type { VoiceService } from "../voice/index.js";
import type { Run } from "./files.js";
import { HttpError, type VoiceRoutes } from "./http.js";

export function voiceRoutes(
  voice: VoiceService,
  game: {
    voiceRun(): Run | undefined;
    events(after: number, turn: number): PublicEvent[];
  },
): VoiceRoutes {
  return {
    state: () => voice.state(),
    async render({ gameId, turn, id }, stream) {
      const run = game.voiceRun();
      if (!run || gameId !== run.id)
        throw new HttpError(404, "История не найдена.");
      if (!positiveInteger(turn) || !positiveInteger(id))
        throw new HttpError(400, "Некорректный номер реплики.");
      const row = game.events(id - 1, turn)[0];
      const { kind, text, speaker, speech } = row?.data ?? {};
      if (
        row?.id !== id ||
        (kind !== "line" && kind !== "reaction") ||
        typeof text !== "string" ||
        !text.trim() ||
        typeof speaker !== "string"
      )
        throw new HttpError(404, "Реплика пока недоступна.");
      return voice.render(
        run.world,
        {
          text,
          speaker,
          ...readSpeech(speech, text),
        },
        stream,
      );
    },
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

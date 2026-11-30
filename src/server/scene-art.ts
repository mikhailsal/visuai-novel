import type { Gallery, Scene } from "../artist/index.js";
import { filename } from "../artist/jobs.js";
import { castAfterCard } from "../page/cast.js";
import type { PublicEvent } from "../store/index.js";
import type { ImageRequest } from "../staging/index.js";

export function mentionedPortraits(requests: ImageRequest[]) {
  return requests.flatMap((request) =>
    request.kind === "hero"
      ? [filename({ kind: "hero", subject: request.name, variant: "neutral" })]
      : [],
  );
}

export function stageScene(
  events: PublicEvent[],
  cursorId = 0,
): Scene | undefined {
  const stage = events.findLast((event) => event.data.kind === "stage")?.data;
  if (
    !stage ||
    typeof stage.background !== "string" ||
    typeof stage.time !== "string" ||
    !Array.isArray(stage.cast) ||
    !stage.cast.every((name) => typeof name === "string")
  )
    return undefined;
  return {
    place: stage.background,
    time: stage.time,
    cast: cardCast(events, stage.cast, cursorId),
    ...(typeof stage.background_look === "string" && {
      backgroundLook: stage.background_look,
    }),
  };
}

// Focus the first card while the reader is still entering this location.
// Old saves identify speakers and a scene roster, but have no entrance cues.
function cardCast(events: PublicEvent[], roster: string[], cursorId: number) {
  let cast: string[] = [];
  const lines = events.filter((e) => e.data.kind === "line");
  const through = Math.max(cursorId, lines[0]?.id ?? 0);
  for (const { id, data } of lines) {
    if (id > through) break;
    cast = castAfterCard(cast, roster, data);
  }
  return cast;
}

export function previousView(gallery: Gallery, event?: PublicEvent) {
  const previous = event && stageScene([event]);
  if (!previous) return;
  return {
    key: previous.place + "@" + previous.time,
    backgroundLook: previous.backgroundLook,
    background: gallery.backgroundFor(previous),
  };
}

import type { Gallery, Scene } from "../artist/index.js";
import { filename } from "../artist/jobs.js";
import type { PublicEvent } from "../store/index.js";
import type { ImageRequest } from "../staging/index.js";

export function mentionedPortraits(requests: ImageRequest[]) {
  return requests.flatMap((request) =>
    request.kind === "hero"
      ? [filename({ kind: "hero", subject: request.name, variant: "neutral" })]
      : [],
  );
}

export function stageScene(events: PublicEvent[]): Scene | undefined {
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
    cast: stage.cast,
    ...(typeof stage.background_look === "string" && {
      backgroundLook: stage.background_look,
    }),
  };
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

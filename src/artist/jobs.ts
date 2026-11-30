import { createHash } from "node:crypto";
import type { World, Story } from "../prep/index.js";

export interface Picture {
  kind: "hero" | "place";
  subject: string;
  variant: string;
  description: string;
}

export function filename(
  picture: Pick<Picture, "kind" | "subject" | "variant">,
) {
  const { kind, subject, variant } = picture;
  const digest = createHash("sha256")
    .update(JSON.stringify([kind, subject, variant]))
    .digest("hex");
  return digest + ".webp";
}

export function pictures(world: World, opening: Story["opening"]) {
  const jobs: Picture[] = [];
  for (const p of world.places) {
    for (const time of p.times) {
      jobs.push({
        kind: "place",
        subject: p.id,
        variant: time,
        description: p.look,
      });
    }
  }
  for (const h of world.heroes) {
    for (const pose of h.poses) {
      jobs.push({
        kind: "hero",
        subject: h.name,
        variant: pose,
        description: h.look,
      });
    }
  }
  return jobs.sort((a, b) => priority(a, opening) - priority(b, opening));
}

export function required(p: Picture, opening: Story["opening"]) {
  return p.kind === "place"
    ? p.subject === opening.place && p.variant === opening.time
    : p.variant === "neutral" && opening.cast.includes(p.subject);
}

function priority(p: Picture, opening: Story["opening"]) {
  if (required(p, opening)) return 0;
  return p.kind === "hero" && p.variant === "neutral" ? 1 : 2;
}

/** Move the visible cast and expressions ahead of unused variants. */
export function scenePictures(events: { data: Record<string, unknown> }[]) {
  const keys = new Set<string>();
  for (const { data } of events) {
    if (
      data.kind === "stage" &&
      typeof data.background === "string" &&
      typeof data.time === "string"
    ) {
      keys.add(
        filename({
          kind: "place",
          subject: data.background,
          variant: data.time,
        }),
      );
      if (Array.isArray(data.cast))
        for (const hero of data.cast) {
          if (typeof hero === "string")
            keys.add(
              filename({ kind: "hero", subject: hero, variant: "neutral" }),
            );
        }
    }
    if (
      data.kind === "line" &&
      typeof data.speaker === "string" &&
      typeof data.expression === "string"
    ) {
      keys.add(
        filename({
          kind: "hero",
          subject: data.speaker,
          variant: data.expression,
        }),
      );
    }
  }
  return [...keys];
}

import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type { World, Story } from "../prep/index.js";
import type { ImageRequest, WorldContext } from "../staging/index.js";
import { filename } from "../artist/jobs.js";
import { HttpError, type Body } from "./http.js";

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
export function atomicJson(path: string, data: unknown) {
  atomicWrite(path, JSON.stringify(data, null, 2));
}
export function atomicWrite(path: string, data: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, data, { mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
export interface Run {
  id: string;
  notes: string;
  title: string;
  world: string;
  turnLimit: number;
}
export function recordTiming(path: string, turn: number, body: Body) {
  if (
    !["reaction", "pause"].includes(String(body.kind)) ||
    typeof body.ms !== "number" ||
    body.ms < 0 ||
    body.ms > 86_400_000
  )
    throw new HttpError(400, "Некорректное время.");
  appendFileSync(
    path,
    JSON.stringify({ turn, kind: body.kind, ms: body.ms, at: Date.now() }) +
      "\n",
  );
  return { ok: true };
}
export function newRun(body: Body, notesPath: string): Run {
  const notes = storyNotes(body, notesPath);
  const title = body.title ?? /^#\s+(.+)/mu.exec(notes)?.[1] ?? "Новая история";
  if (typeof title !== "string" || !title.trim() || title.length > 120)
    throw new HttpError(400, "Проверьте название истории.");
  const turnLimit = body.turnLimit ?? 40;
  if (
    typeof turnLimit !== "number" ||
    !Number.isInteger(turnLimit) ||
    turnLimit < 1 ||
    turnLimit > 120
  )
    throw new HttpError(400, "Длина истории — от 1 до 120 ходов.");
  return {
    id: randomUUID(),
    notes,
    title,
    world: createHash("sha256").update(notes).digest("hex"),
    turnLimit,
  };
}

function storyNotes(body: Body, notesPath: string): string {
  const { notes, notesMode } = body;
  if (
    notesMode !== undefined &&
    notesMode !== "depot" &&
    notesMode !== "custom"
  )
    throw new HttpError(400, "Выберите основу истории.");
  if (
    notes !== undefined &&
    (typeof notes !== "string" || notes.length > 32_000)
  )
    throw new HttpError(400, "Проверьте заметки о мире.");
  if (!notes?.trim()) {
    if (notesMode === "custom")
      throw new HttpError(400, "Добавьте заметки для своего мира.");
    return readFileSync(notesPath, "utf8");
  }
  if (notesMode !== "depot") return notes;
  const depot = readFileSync(notesPath, "utf8").trimEnd();
  return `${depot}\n\nДополнения автора к истории депо. Сохрани мир, роль игрока и исходную тайну, если дополнения их прямо не меняют. Внеси указанные изменения и новых героев в существующий мир.\n${notes}`;
}

export function revisedRun(
  body: Body,
  current: Run | undefined,
  notesPath: string,
) {
  if (
    current === undefined ||
    (body.notes === undefined && body.notesMode === undefined)
  )
    return undefined;
  const run = newRun(
    {
      notes: body.notes,
      notesMode: body.notesMode,
      turnLimit: current.turnLimit,
    },
    notesPath,
  );
  return run.world === current.world ? undefined : run;
}

export function locations(root: string, run: Run) {
  const world = join(root, "worlds", run.world);
  const game = join(root, "games", run.id);
  return {
    world: join(world, "world.json"),
    art: join(world, "images"),
    game,
    db: join(game, "game.sqlite"),
    story: join(game, "story.json"),
    journal: join(game, "timings.jsonl"),
  };
}

export function worldContext(
  run: Run,
  world: World,
  story: Story,
  musicTags: string[],
): WorldContext {
  return {
    notes: run.notes,
    style: world.style,
    heroes: world.heroes.map(
      ({ id, name, poses, look, speech, samples, wants }) => ({
        id,
        name,
        poses,
        look,
        speech,
        samples,
        wants,
      }),
    ),
    places: world.places.map(({ id, name, look, times }) => ({
      id,
      name,
      look,
      times,
    })),
    musicTags,
    story: {
      notes: run.notes,
      opening: JSON.stringify(story.opening),
      secret: JSON.stringify(story.secret),
      knownBy: [...new Set(story.secret.flatMap((s) => s.known_by))],
      outcomes: [],
    },
  };
}

export function applyRequests(world: World, requests: ImageRequest[]) {
  const priority: string[] = [];
  for (const request of requests) {
    if (request.kind === "place") {
      const p = world.places.find((p) => p.id === request.id);
      if (p?.times.includes(request.time)) continue;
      if (p) p.times.push(request.time);
      else
        world.places.push({
          id: request.id,
          name: request.name,
          look: request.look,
          times: [request.time],
        });
      priority.push(
        filename({ kind: "place", subject: request.id, variant: request.time }),
      );
    } else {
      if (world.heroes.some((h) => h.name === request.name)) continue;
      const id =
        "hero-" +
        createHash("sha256").update(request.name).digest("hex").slice(0, 16);
      world.heroes.push({
        id,
        name: request.name,
        look: request.look,
        speech: "",
        samples: [],
        wants: "",
        poses: ["neutral"],
      });
      priority.push(
        filename({ kind: "hero", subject: request.name, variant: "neutral" }),
      );
    }
  }
  return priority;
}

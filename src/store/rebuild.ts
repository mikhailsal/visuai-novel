import { readStageEvents } from "./event-rows.js";
import type { DatabaseSync } from "node:sqlite";
import { buildRebuildContext, type PlayedTurn } from "../memory/index.js";
import { castAfterCard } from "../page/cast.js";
import type { Line, PlayerInput, StageEvent } from "../staging/index.js";
import { number, parse, text } from "./records.js";

type PlayedEvent = StageEvent | ({ kind: "reaction" } & Line);
type TurnDraft = { number: number; input: PlayerInput; events: PlayedEvent[] };

export function rebuildContext(
  database: DatabaseSync,
  gameId: string,
  includeFoundation = true,
  recentTurns = 8,
): string {
  const foundation = includeFoundation
    ? narrativeFoundation(
        text(
          database
            .prepare("SELECT world_json FROM games WHERE id = ?")
            .get(gameId)?.world_json,
        ),
      )
    : "";
  const turns = completed(database, gameId);
  return buildRebuildContext({
    foundation,
    openPromises: includeFoundation ? promises(database, gameId) : [],
    facts: facts(database, gameId),
    chronicle: turns.map((turn) => summary(turn.events)).filter(Boolean),
    turns: turns.slice(-recentTurns).map(playedTurn),
  });
}

/** Visual cards are sent separately by the narrator, so a rebuild does not repeat them. */
function narrativeFoundation(raw: string): string {
  const world = parse(raw);
  if (typeof world !== "object" || world === null || Array.isArray(world))
    return raw;
  const foundation = structuredClone(world) as Record<string, unknown>;
  delete foundation.style;
  const { story, notes } = foundation;
  delete foundation.story;
  delete foundation.notes;
  if (typeof story === "object" && story !== null && !Array.isArray(story))
    delete (story as Record<string, unknown>).notes;
  for (const key of ["heroes", "places"] as const) {
    const cards = foundation[key];
    if (!Array.isArray(cards)) continue;
    for (const card of cards) {
      if (typeof card === "object" && card !== null && !Array.isArray(card))
        delete (card as Record<string, unknown>).look;
    }
  }
  // Keep the secret ahead of author notes, which can exceed the foundation budget.
  return JSON.stringify({ story, notes, ...foundation });
}

export function draft(
  database: DatabaseSync,
  turnId: number,
): { input: PlayerInput; events: StageEvent[] } | undefined {
  const row = database
    .prepare("SELECT input_json FROM turns WHERE id = ?")
    .get(turnId);
  if (row === undefined) return undefined;
  return {
    input: parse(text(row.input_json)) as PlayerInput,
    events: readStageEvents(database, turnId),
  };
}

export function sceneTransition(
  database: DatabaseSync,
  parentTurnId: number | null,
  turnId: number,
) {
  if (parentTurnId === null) return undefined;
  const previous = readStageEvents(database, parentTurnId);
  const stage = previous.find((event) => event.kind === "stage");
  if (stage === undefined) return undefined;
  const reaction = eventsFor(database, turnId).filter(
    (event) => event.kind === "reaction",
  );
  const cards = [
    ...previous.filter((event) => event.kind === "line"),
    ...reaction,
  ];
  const cast = cards.reduce<string[]>(
    (visible, card) => castAfterCard(visible, stage.cast, card),
    [],
  );
  return { background: stage.background, time: stage.time, cast, reaction };
}

/** Past illustrated changes that can be reused verbatim on a return visit. */
export function rememberedBackdrops(database: DatabaseSync, gameId: string) {
  const views = new Map<
    string,
    { place: string; time: string; look: string }
  >();
  for (const row of database
    .prepare(
      `SELECT json_extract(e.public_json,'$.background') AS place,
            json_extract(e.public_json,'$.time') AS time,
            json_extract(e.public_json,'$.background_look') AS look
       FROM turn_events e JOIN turns t ON t.id=e.turn_id
       WHERE t.game_id=? AND t.status='complete' AND e.kind='stage'
         AND json_type(e.public_json,'$.background_look')='text' ORDER BY e.id`,
    )
    .all(gameId)) {
    const view = {
      place: text(row.place),
      time: text(row.time),
      look: text(row.look),
    };
    views.set(JSON.stringify([view.place, view.time]), view);
  }
  return [...views.values()];
}

export function catchup(database: DatabaseSync, gameId: string, after: number) {
  const turns = completed(database, gameId, after);
  return (
    "Пропущенные сыгранные ходы из сохранения (не переигрывай их):\n" +
    JSON.stringify(turns) +
    "\n"
  );
}

function completed(
  database: DatabaseSync,
  gameId: string,
  after = 0,
): TurnDraft[] {
  return database
    .prepare(
      "SELECT id, number, input_json FROM turns WHERE game_id = ? AND status = 'complete' AND number > ? ORDER BY number",
    )
    .all(gameId, after)
    .map((row) => ({
      number: number(row.number),
      input: parse(text(row.input_json)) as PlayerInput,
      events: eventsFor(database, number(row.id)),
    }));
}

function eventsFor(database: DatabaseSync, turnId: number): PlayedEvent[] {
  return database
    .prepare(
      "SELECT kind, public_json, private_json FROM turn_events WHERE turn_id = ? ORDER BY id",
    )
    .all(turnId)
    .flatMap((row) => event(row));
}

function event(row: Record<string, unknown>): PlayedEvent[] {
  const kind = text(row.kind);
  if (
    kind === "choices" ||
    kind === "accepted" ||
    kind === "continuation_buffer" ||
    kind === "text_chat"
  )
    return [];
  const json = row.private_json === null ? row.public_json : row.private_json;
  return json === null ? [] : [parse(text(json)) as PlayedEvent];
}

function promises(database: DatabaseSync, gameId: string) {
  return database
    .prepare(
      "SELECT id, who, recipient, what, witnesses_json FROM promises WHERE game_id = ? AND state = 'open' ORDER BY id",
    )
    .all(gameId)
    .map((row) => ({
      id: text(row.id),
      who: text(row.who),
      to: text(row.recipient),
      what: text(row.what),
      witnesses: parse(text(row.witnesses_json)) as string[],
    }));
}

export function facts(database: DatabaseSync, gameId: string, turnId?: number) {
  return database
    .prepare(
      "SELECT text, witnesses_json, secret, known_by_json FROM facts WHERE game_id = ? AND (? IS NULL OR turn_id = ?) ORDER BY id",
    )
    .all(gameId, turnId ?? null, turnId ?? null)
    .map((row) => ({
      text: text(row.text),
      witnesses: parse(text(row.witnesses_json)) as string[],
      secret: number(row.secret) === 1,
      knownBy:
        row.known_by_json === null
          ? []
          : (parse(text(row.known_by_json)) as string[]),
    }));
}

function playedTurn(turn: TurnDraft): PlayedTurn {
  return {
    number: turn.number,
    player: player(turn.input),
    summary: summary(turn.events),
    lines: turn.events
      .filter(isLine)
      .map(({ speaker, text }) => ({ speaker, text })),
  };
}

function player(input: PlayerInput): string {
  if (input.kind === "opening") return "Начало истории";
  return input.kind === "typed" ? input.text : input.label;
}

function summary(events: PlayedEvent[]): string {
  return events.find((event) => event.kind === "memory")?.summary ?? "";
}

function isLine(
  event: PlayedEvent,
): event is { kind: "line" | "reaction" } & Line {
  return event.kind === "line" || event.kind === "reaction";
}

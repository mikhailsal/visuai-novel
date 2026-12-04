import type { DatabaseSync } from "node:sqlite";
import type { ImageRequest, StageEvent } from "../staging/index.js";
import { number, parse, stringify, text, type PublicEvent } from "./records.js";

export function readStageEvents(
  database: DatabaseSync,
  turnId: number,
): StageEvent[] {
  const rows = database
    .prepare(
      `
        SELECT kind, public_json, private_json FROM turn_events WHERE turn_id = ?
        AND kind IN ('stage', 'portrait', 'line', 'choices', 'end', 'memory') ORDER BY id
      `,
    )
    .all(turnId);
  return rows.map((row) => {
    const value =
      row.private_json === null ? row.public_json : row.private_json;
    return parse(text(value)) as StageEvent;
  });
}

export function readPublicEvents(
  database: DatabaseSync,
  gameId: string,
  afterId: number,
  turnNumber?: number,
): PublicEvent[] {
  return readEvents(database, gameId, afterId, turnNumber);
}

/**
 * Continuations publish the stage with their initial buffer, then each
 * subsequent line. The terminal receives a public ID on completion.
 * A retry releases its saved prefix, including an orphan stage, so a client
 * that sees the retry marker never skips an older ID.
 */
export function readPlayableEvents(
  database: DatabaseSync,
  gameId: string,
  afterId: number,
  turnNumber?: number,
  continuationBuffer = 0,
): PublicEvent[] {
  return readEvents(database, gameId, afterId, turnNumber, continuationBuffer);
}

function readEvents(
  database: DatabaseSync,
  gameId: string,
  afterId: number,
  turnNumber: number | undefined,
  continuationBuffer?: number,
) {
  const streaming = continuationBuffer
    ? `OR (t.number > 1 AND e.kind IN ('stage','line')
       AND (SELECT COUNT(*) FROM turn_events line
            WHERE line.turn_id=t.id AND line.kind='line')
           >= COALESCE((SELECT CAST(buffer.private_json AS INTEGER) FROM turn_events buffer
                        WHERE buffer.turn_id=t.id AND buffer.kind='continuation_buffer'
                        ORDER BY buffer.id LIMIT 1), ?))`
    : "";
  const eligible =
    continuationBuffer === undefined
      ? ""
      : `AND (t.status='complete' OR e.kind IN ('player','reaction') ${streaming}
     OR (e.id <= (SELECT MAX(marker.id) FROM turn_events marker
           WHERE marker.turn_id=t.id AND marker.kind='retry')))`;
  const filter = turnNumber === undefined ? "" : "AND t.number = ?";
  const rows = database
    .prepare(
      `
    SELECT e.id, t.number, e.public_json FROM turn_events e JOIN turns t ON t.id = e.turn_id
    WHERE t.game_id = ? AND e.id > ? ${filter} AND e.public_json IS NOT NULL
      ${eligible}
    ORDER BY e.id
  `,
    )
    .all(
      gameId,
      afterId,
      ...(turnNumber === undefined ? [] : [turnNumber]),
      ...(continuationBuffer ? [continuationBuffer] : []),
    );
  return rows.map((row) => ({
    id: number(row.id),
    turn: number(row.number),
    data: publicData(text(row.public_json)),
  }));
}

function publicData(json: string): Record<string, unknown> {
  const data = parse(json) as Record<string, unknown>;
  if (data.kind === "stage") delete data.request_image;
  return data;
}

export function appendPrivateEvent(
  database: DatabaseSync,
  turnId: number,
  kind: string,
  data: unknown,
): void {
  database
    .prepare(
      "INSERT INTO turn_events(turn_id, kind, private_json, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(turnId, kind, stringify(data), Date.now());
}

export function publishTerminal(database: DatabaseSync, turnId: number): void {
  const row = database
    .prepare(
      "SELECT kind, private_json FROM turn_events WHERE turn_id = ? AND kind IN ('choices', 'end')",
    )
    .get(turnId);
  if (row === undefined || row.private_json === null)
    throw new Error("The scene has no terminal event.");
  const event = parse(text(row.private_json)) as Extract<
    StageEvent,
    { kind: "choices" | "end" }
  >;
  const publicData =
    event.kind === "end"
      ? event
      : {
          kind: "choices",
          choices: event.choices.map((choice, index) => ({
            id: choice.id ?? String(index + 1),
            label: choice.label,
          })),
        };
  database
    .prepare(
      "INSERT INTO turn_events(turn_id, kind, public_json, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(turnId, event.kind, stringify(publicData), Date.now());
}

export function recordArtRequest(
  database: DatabaseSync,
  turnId: number,
  event: StageEvent,
) {
  const request: ImageRequest | null =
    event.kind === "portrait"
      ? { kind: "hero", name: event.name, look: event.look }
      : event.kind === "stage"
        ? event.request_image
        : null;
  if (!request) return;
  database
    .prepare(
      "INSERT OR IGNORE INTO image_requests(game_id, turn_id, request_json) SELECT game_id, id, ? FROM turns WHERE id = ?",
    )
    .run(stringify(request), turnId);
}

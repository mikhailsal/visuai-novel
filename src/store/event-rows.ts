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
        AND kind IN ('stage', 'line', 'choices', 'end', 'memory') ORDER BY id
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
  const filter = turnNumber === undefined ? "" : "AND t.number = ?";
  const rows = database
    .prepare(
      `
    SELECT e.id, t.number, e.public_json FROM turn_events e JOIN turns t ON t.id = e.turn_id
    WHERE t.game_id = ? AND e.id > ? ${filter} AND e.public_json IS NOT NULL ORDER BY e.id
  `,
    )
    .all(
      ...(turnNumber === undefined
        ? [gameId, afterId]
        : [gameId, afterId, turnNumber]),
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

export function persistStagedImageRequest(
  database: DatabaseSync,
  gameId: string,
  turnId: number,
): void {
  const row = database
    .prepare(
      "SELECT public_json FROM turn_events WHERE turn_id = ? AND kind = 'stage'",
    )
    .get(turnId);
  if (row === undefined || row.public_json === null) return;
  const stage = parse(text(row.public_json)) as Extract<
    StageEvent,
    { kind: "stage" }
  >;
  if (stage.request_image !== null)
    persistImageRequest(database, gameId, turnId, stage.request_image);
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

function persistImageRequest(
  database: DatabaseSync,
  gameId: string,
  turnId: number,
  request: ImageRequest,
): void {
  database
    .prepare(
      "INSERT OR IGNORE INTO image_requests(game_id, turn_id, request_json) VALUES (?, ?, ?)",
    )
    .run(gameId, turnId, stringify(request));
}

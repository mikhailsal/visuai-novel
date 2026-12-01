import type { DatabaseSync } from "node:sqlite";
import { number, text } from "./records.js";

export type SceneTiming = {
  averageMs: number | null;
  sampleCount: number;
  active: null | {
    turn: number;
    elapsedMs: number;
    phase: "writing" | "finishing" | "repairing";
  };
};

type AttemptPhase = NonNullable<SceneTiming["active"]>["phase"];

export function startSceneTurn(
  database: DatabaseSync,
  turnId: number,
  gameId: string,
): void {
  database
    .prepare(
      `INSERT INTO scene_timing(turn_id, attempt_started_at, phase)
       VALUES (?, ?, 'writing')`,
    )
    .run(turnId, Date.now());
  database
    .prepare(
      "UPDATE games SET phase = 'staging', current_turn_id = ? WHERE id = ?",
    )
    .run(turnId, gameId);
}

export function restartSceneAttempt(
  database: DatabaseSync,
  turnId: number,
): void {
  database
    .prepare(
      `INSERT INTO scene_timing(turn_id, attempt_started_at, phase, unrepresentative)
       VALUES (?, ?, 'writing', 1)
       ON CONFLICT(turn_id) DO UPDATE SET attempt_started_at = excluded.attempt_started_at,
         phase = excluded.phase, unrepresentative = 1`,
    )
    .run(turnId, Date.now());
}

export function setSceneAttemptPhase(
  database: DatabaseSync,
  turnId: number,
  phase: AttemptPhase,
): void {
  database
    .prepare(
      `UPDATE scene_timing SET phase = ?, unrepresentative = MAX(unrepresentative, ?)
       WHERE turn_id = ?`,
    )
    .run(phase, phase === "repairing" ? 1 : 0, turnId);
}

export function sceneTiming(
  database: DatabaseSync,
  gameId: string,
): SceneTiming {
  const samples = database
    .prepare(
      `SELECT accepted.created_at - t.created_at AS elapsed_ms
       FROM turns t JOIN turn_events accepted ON accepted.turn_id = t.id
         AND accepted.kind = 'accepted'
       LEFT JOIN scene_timing timing ON timing.turn_id = t.id
       WHERE t.game_id = ? AND t.number > 1 AND t.status = 'complete'
         AND accepted.created_at >= t.created_at
         AND COALESCE(timing.unrepresentative, 0) = 0
         AND NOT EXISTS (SELECT 1 FROM turn_events retry
           WHERE retry.turn_id = t.id AND retry.kind = 'retry')
       ORDER BY t.number DESC LIMIT 10`,
    )
    .all(gameId)
    .map((row) => number(row.elapsed_ms));
  const total = samples.reduce((sum, elapsed) => sum + elapsed, 0);
  return {
    averageMs: samples.length === 0 ? null : total / samples.length,
    sampleCount: samples.length,
    active: activeAttempt(database, gameId),
  };
}

function activeAttempt(
  database: DatabaseSync,
  gameId: string,
): SceneTiming["active"] {
  const row = database
    .prepare(
      `SELECT t.number, timing.attempt_started_at, timing.phase
       FROM games g JOIN turns t ON t.id = g.current_turn_id
       JOIN scene_timing timing ON timing.turn_id = t.id
       WHERE g.id = ? AND g.phase = 'staging'`,
    )
    .get(gameId);
  if (row === undefined) return null;
  return {
    turn: number(row.number),
    elapsedMs: Math.max(0, Date.now() - number(row.attempt_started_at)),
    phase: text(row.phase) as AttemptPhase,
  };
}

import type { PlayerInput, WorldContext } from "../staging/index.js";

export type Game = {
  id: string;
  totalTurns: number;
  world: WorldContext;
  phase: "new" | "staging" | "awaiting_action" | "finished" | "retry";
  currentTurnId: number | null;
  outcome: string | null;
};
export type Turn = {
  id: number;
  gameId: string;
  parentTurnId: number | null;
  number: number;
  input: PlayerInput;
  idempotencyKey: string;
  status: "staging" | "complete" | "retry";
};
export type PublicEvent = {
  id: number;
  turn: number;
  data: Record<string, unknown>;
};
export type AcceptedTurn = { turn: Turn; duplicate: boolean };

export function gameFromRow(row: Record<string, unknown>): Game {
  return {
    id: text(row.id),
    totalTurns: number(row.total_turns),
    world: parse(text(row.world_json)) as WorldContext,
    phase: text(row.phase) as Game["phase"],
    currentTurnId:
      row.current_turn_id === null ? null : number(row.current_turn_id),
    outcome: row.outcome === null ? null : text(row.outcome),
  };
}

export function turnFromRow(row: Record<string, unknown>): Turn {
  return {
    id: number(row.id),
    gameId: text(row.game_id),
    parentTurnId:
      row.parent_turn_id === null ? null : number(row.parent_turn_id),
    number: number(row.number),
    input: parse(text(row.input_json)) as PlayerInput,
    idempotencyKey: text(row.idempotency_key),
    status: text(row.status) as Turn["status"],
  };
}

export function stringify(value: unknown): string {
  return JSON.stringify(value);
}
export function parse(value: string): unknown {
  return JSON.parse(value) as unknown;
}
export function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected text from SQLite.");
  return value;
}
export function number(value: unknown): number {
  if (typeof value !== "number")
    throw new Error("Expected number from SQLite.");
  return value;
}

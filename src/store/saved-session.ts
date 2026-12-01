import type { DatabaseSync } from "node:sqlite";
import type { SessionSnapshot } from "../staging/index.js";
import { text, number } from "./records.js";
export function getSession(
  database: DatabaseSync,
  gameId: string,
): SessionSnapshot | undefined {
  const row = database
    .prepare("SELECT * FROM sessions WHERE game_id = ?")
    .get(gameId);
  if (row === undefined) return undefined;
  return {
    conversationId: text(row.conversation_id),
    completedTurn: number(row.completed_turn),
    tokenCount: number(row.token_count),
    ...(row.cumulative_input === null
      ? {}
      : { cumulativeInput: number(row.cumulative_input) }),
  };
}

export function saveSession(
  database: DatabaseSync,
  gameId: string,
  session: SessionSnapshot,
): void {
  database
    .prepare(
      `
      INSERT INTO sessions(game_id, conversation_id, completed_turn, token_count, cumulative_input) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(game_id) DO UPDATE SET conversation_id = excluded.conversation_id,
      completed_turn = excluded.completed_turn, token_count = excluded.token_count, cumulative_input = excluded.cumulative_input
    `,
    )
    .run(
      gameId,
      session.conversationId,
      session.completedTurn,
      session.tokenCount,
      session.cumulativeInput ?? null,
    );
}

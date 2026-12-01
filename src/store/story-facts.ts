import type { DatabaseSync } from "node:sqlite";
import { stringify, type Game } from "./records.js";

export function seedStoryFacts(
  database: DatabaseSync,
  game: Game,
  turnId: number,
) {
  if (!game.world.story) return;
  const facts: unknown = JSON.parse(game.world.story.secret);
  if (!Array.isArray(facts)) return;
  const insert = database.prepare(
    "INSERT OR IGNORE INTO facts(game_id,turn_id,text,witnesses_json,secret,known_by_json) VALUES (?,?,?,'[]',1,?)",
  );
  for (const entry of facts as unknown[]) {
    if (
      entry &&
      typeof entry === "object" &&
      "fact" in entry &&
      typeof entry.fact === "string" &&
      "known_by" in entry &&
      Array.isArray(entry.known_by)
    ) {
      insert.run(game.id, turnId, entry.fact, JSON.stringify(entry.known_by));
    }
  }
}

export function saveFact(
  database: DatabaseSync,
  gameId: string,
  turnId: number,
  textValue: string,
  witnesses: string[],
): void {
  database
    .prepare(
      "INSERT OR IGNORE INTO facts(game_id, turn_id, text, witnesses_json, secret, known_by_json) VALUES (?, ?, ?, ?, 0, ?)",
    )
    .run(gameId, turnId, textValue, stringify(witnesses), stringify(witnesses));
}

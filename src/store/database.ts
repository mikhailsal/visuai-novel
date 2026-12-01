import { DatabaseSync } from "node:sqlite";

export const schemaVersion = 4;

export function openDatabase(path: string): DatabaseSync {
  const database = new DatabaseSync(path, { timeout: 5_000 });
  database.exec("PRAGMA foreign_keys = ON;");
  migrate(database);
  database.exec("PRAGMA journal_mode = WAL;");
  return database;
}

function migrate(database: DatabaseSync): void {
  const version = readVersion(database);

  if (version > schemaVersion) {
    throw new Error("This save was created by a newer version of the game.");
  }

  if (version === schemaVersion) {
    return;
  }

  transaction(database, () => {
    if (version < 1) createV1(database);
    if (version < 2) migrateV2(database);
    if (version < 3)
      database.exec("ALTER TABLE sessions ADD COLUMN cumulative_input INTEGER");
    if (version < 4) createTiming(database);
    database.exec(`PRAGMA user_version = ${String(schemaVersion)};`);
  });
}

function readVersion(database: DatabaseSync): number {
  const row = database.prepare("PRAGMA user_version").get();
  return Number(row?.user_version ?? 0);
}

function createV1(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE games (
      id TEXT PRIMARY KEY,
      total_turns INTEGER NOT NULL CHECK(total_turns > 0),
      world_json TEXT NOT NULL,
      phase TEXT NOT NULL CHECK(phase IN ('new', 'staging', 'awaiting_action', 'finished', 'retry')),
      current_turn_id INTEGER,
      outcome TEXT,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE turns (
      id INTEGER PRIMARY KEY,
      game_id TEXT NOT NULL REFERENCES games(id),
      parent_turn_id INTEGER REFERENCES turns(id),
      number INTEGER NOT NULL CHECK(number > 0),
      input_json TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('staging', 'complete', 'retry')),
      created_at INTEGER NOT NULL,
      UNIQUE(game_id, idempotency_key),
      UNIQUE(game_id, number)
    ) STRICT;
    CREATE TABLE turn_events (
      id INTEGER PRIMARY KEY,
      turn_id INTEGER NOT NULL REFERENCES turns(id),
      kind TEXT NOT NULL,
      public_json TEXT,
      private_json TEXT,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX events_by_turn ON turn_events(turn_id, id);
    CREATE TABLE facts (
      id INTEGER PRIMARY KEY,
      game_id TEXT NOT NULL REFERENCES games(id),
      turn_id INTEGER NOT NULL REFERENCES turns(id),
      text TEXT NOT NULL,
      witnesses_json TEXT NOT NULL,
      UNIQUE(game_id, turn_id, text)
    ) STRICT;
    CREATE TABLE promises (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL REFERENCES games(id),
      turn_id INTEGER NOT NULL REFERENCES turns(id),
      who TEXT NOT NULL,
      recipient TEXT NOT NULL,
      what TEXT NOT NULL,
      witnesses_json TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('open', 'kept', 'broken')),
      UNIQUE(game_id, who, recipient, what, turn_id)
    ) STRICT;
    CREATE TABLE image_requests (
      id INTEGER PRIMARY KEY,
      game_id TEXT NOT NULL REFERENCES games(id),
      turn_id INTEGER NOT NULL REFERENCES turns(id),
      request_json TEXT NOT NULL,
      UNIQUE(game_id, request_json)
    ) STRICT;
    CREATE TABLE sessions (
      game_id TEXT PRIMARY KEY REFERENCES games(id),
      conversation_id TEXT NOT NULL,
      completed_turn INTEGER NOT NULL,
      token_count INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE read_cursors (
      game_id TEXT PRIMARY KEY REFERENCES games(id),
      event_id INTEGER NOT NULL
    ) STRICT;
  `);
}

function migrateV2(database: DatabaseSync): void {
  database.exec(`
    ALTER TABLE games ADD COLUMN players_json TEXT;
    ALTER TABLE games ADD COLUMN voice_json TEXT;
    ALTER TABLE facts ADD COLUMN secret INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE facts ADD COLUMN known_by_json TEXT;
  `);
}

function createTiming(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE scene_timing (
      turn_id INTEGER PRIMARY KEY REFERENCES turns(id),
      attempt_started_at INTEGER NOT NULL,
      phase TEXT NOT NULL CHECK(phase IN ('writing', 'finishing', 'repairing')),
      unrepresentative INTEGER NOT NULL DEFAULT 0 CHECK(unrepresentative IN (0, 1))
    ) STRICT;
  `);
}

export function transaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = work();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

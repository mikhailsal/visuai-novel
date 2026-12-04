import { getSession, saveSession } from "./saved-session.js";
import { startSceneTurn } from "./scene-timing.js";
import { saveFact, seedStoryFacts } from "./story-facts.js";
import { castAfterCard } from "../page/cast.js";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase, transaction } from "./database.js";
import {
  appendPrivateEvent,
  recordArtRequest,
  publishTerminal,
  readPublicEvents,
  readStageEvents,
} from "./event-rows.js";
import { draft, rebuildContext } from "./rebuild.js";
import {
  gameFromRow,
  number,
  parse,
  stringify,
  text,
  turnFromRow,
  type AcceptedTurn,
  type Game,
  type PublicEvent,
  type Turn,
} from "./records.js";
import type {
  Choice,
  ImageRequest,
  MemoryPromiseNote,
  OpenPromise,
  PlayerInput,
  PromiseNote,
  SessionSnapshot,
  StageEvent,
  WorldContext,
} from "../staging/index.js";

export type { AcceptedTurn, Game, PublicEvent, Turn } from "./records.js";
export class StoryStore {
  readonly database: DatabaseSync;

  constructor(path: string) {
    this.database = openDatabase(path);
  }

  close(): void {
    this.database.close();
  }

  createGame(id: string, totalTurns: number, world: WorldContext): Game {
    if (!Number.isInteger(totalTurns) || totalTurns < 1) {
      throw new Error("totalTurns must be a positive integer.");
    }
    transaction(this.database, () => {
      this.database
        .prepare(
          "INSERT INTO games(id, total_turns, world_json, phase, created_at) VALUES (?, ?, ?, 'new', ?)",
        )
        .run(id, totalTurns, stringify(world), Date.now());
    });
    return this.getGame(id);
  }

  getGame(id: string): Game {
    const row = this.database
      .prepare("SELECT * FROM games WHERE id = ?")
      .get(id);
    if (row === undefined) {
      throw new Error(`Unknown game: ${id}`);
    }
    return gameFromRow(row);
  }

  beginOpening(gameId: string): AcceptedTurn {
    return transaction(this.database, () => {
      const game = this.getGame(gameId);
      if (game.phase !== "new") {
        const existing = this.getTurnByKey(gameId, "opening");
        if (existing === undefined)
          throw new Error("Game has no opening turn.");
        return { turn: existing, duplicate: true };
      }
      const turn = this.insertTurn(game, null, { kind: "opening" }, "opening");
      seedStoryFacts(this.database, game, turn.id);
      return { turn, duplicate: false };
    });
  }

  acceptAction(
    gameId: string,
    parentTurnId: number,
    input: Exclude<PlayerInput, { kind: "opening" }>,
    idempotencyKey: string,
  ): AcceptedTurn {
    if (idempotencyKey.length === 0)
      throw new Error("An idempotency key is required.");
    return transaction(this.database, () => {
      const existing = this.getTurnByKey(gameId, idempotencyKey);
      if (existing !== undefined) {
        if (
          existing.parentTurnId !== parentTurnId ||
          stringify(existing.input) !== stringify(input)
        ) {
          throw new Error(
            "Idempotency key was already used for a different action.",
          );
        }
        return { turn: existing, duplicate: true };
      }
      const game = this.getGame(gameId);
      if (
        game.phase !== "awaiting_action" ||
        game.currentTurnId !== parentTurnId
      ) {
        throw new Error("The selected scene is no longer current.");
      }
      const parent = this.getTurn(parentTurnId);
      const choice =
        input.kind === "choice"
          ? this.findChoice(parent.id, input.choiceId)
          : undefined;
      if (input.kind === "choice" && choice === undefined)
        throw new Error("Unknown choice.");
      if (
        choice !== undefined &&
        input.kind === "choice" &&
        choice.label !== input.label
      ) {
        throw new Error("Choice label does not match its id.");
      }
      const turn = this.insertTurn(game, parentTurnId, input, idempotencyKey);
      if (choice !== undefined)
        this.saveChoiceEffects(
          gameId,
          turn.id,
          choice,
          this.decisionWitnesses(parent.id),
        );
      if (input.kind === "typed")
        this.appendPublic(turn.id, "player", {
          kind: "player",
          text: input.text,
        });
      return { turn, duplicate: false };
    });
  }

  appendStageEvent(id: number, event: StageEvent, buffer?: number): void {
    transaction(this.database, () => {
      if (event.kind === "stage" && buffer !== undefined)
        appendPrivateEvent(this.database, id, "continuation_buffer", buffer);
      this.appendEvent(id, event);
    });
  }

  getStageEvents(turnId: number): StageEvent[] {
    return readStageEvents(this.database, turnId);
  }

  completeTurn(
    turnId: number,
    outcome: string | null,
    session?: SessionSnapshot | null,
  ): void {
    transaction(this.database, () => {
      const turn = this.getTurn(turnId);
      const phase = outcome === null ? "awaiting_action" : "finished";
      this.database
        .prepare("UPDATE turns SET status = 'complete' WHERE id = ?")
        .run(turnId);
      this.database
        .prepare(
          "UPDATE games SET phase = ?, current_turn_id = ?, outcome = ? WHERE id = ?",
        )
        .run(phase, turnId, outcome, turn.gameId);
      publishTerminal(this.database, turnId);
      if (session === null) this.clearSession(turn.gameId);
      else if (session !== undefined) this.saveSession(turn.gameId, session);
      this.appendPublic(turnId, "accepted", { kind: "accepted" });
    });
  }

  markRetry(turnId: number, message: string): void {
    transaction(this.database, () => {
      const turn = this.getTurn(turnId);
      this.database
        .prepare("UPDATE turns SET status = 'retry' WHERE id = ?")
        .run(turnId);
      this.database
        .prepare("UPDATE games SET phase = 'retry' WHERE id = ?")
        .run(turn.gameId);
      this.appendPublic(turnId, "retry", { kind: "retry", message });
    });
  }

  saveMemory(
    turnId: number,
    facts: string[],
    promises: MemoryPromiseNote[],
    resolved: { id: string; state: "kept" | "broken" }[],
  ): void {
    transaction(this.database, () => {
      this.applyMemory(turnId, facts, promises, resolved);
    });
  }

  getOpenPromises(gameId: string): OpenPromise[] {
    const rows = this.database
      .prepare(
        "SELECT id, who, recipient, what, witnesses_json FROM promises WHERE game_id = ? AND state = 'open' ORDER BY id",
      )
      .all(gameId);
    return rows.map((row) => ({
      id: text(row.id),
      who: text(row.who),
      to: text(row.recipient),
      what: text(row.what),
      witnesses: parse(text(row.witnesses_json)) as string[],
    }));
  }

  getPublicEvents(
    gameId: string,
    afterId = 0,
    turnNumber?: number,
  ): PublicEvent[] {
    return readPublicEvents(this.database, gameId, afterId, turnNumber);
  }

  getReadCursor(gameId: string): number {
    const row = this.database
      .prepare("SELECT event_id FROM read_cursors WHERE game_id = ?")
      .get(gameId);
    return row === undefined ? 0 : number(row.event_id);
  }

  getRebuildContext(gameId: string, includeFoundation = true): string {
    return rebuildContext(this.database, gameId, includeFoundation);
  }

  getDraft(
    turnId: number,
  ): { input: PlayerInput; events: StageEvent[] } | undefined {
    return draft(this.database, turnId);
  }

  saveReadCursor(gameId: string, eventId: number): void {
    this.database
      .prepare(
        `
      INSERT INTO read_cursors(game_id, event_id) VALUES (?, ?)
      ON CONFLICT(game_id) DO UPDATE SET event_id = MAX(event_id, excluded.event_id)
    `,
      )
      .run(gameId, eventId);
  }

  updateWorld(gameId: string, world: WorldContext): void {
    this.database
      .prepare("UPDATE games SET world_json = ? WHERE id = ?")
      .run(stringify(world), gameId);
  }

  getSession(gameId: string) {
    return getSession(this.database, gameId);
  }
  saveSession(gameId: string, session: SessionSnapshot) {
    saveSession(this.database, gameId, session);
  }
  clearSession(gameId: string): void {
    this.database.prepare("DELETE FROM sessions WHERE game_id = ?").run(gameId);
  }

  getImageRequests(gameId: string): ImageRequest[] {
    return this.database
      .prepare(
        "SELECT request_json FROM image_requests WHERE game_id = ? ORDER BY id",
      )
      .all(gameId)
      .map((row) => parse(text(row.request_json)) as ImageRequest);
  }

  getTurn(id: number): Turn {
    const row = this.database
      .prepare("SELECT * FROM turns WHERE id = ?")
      .get(id);
    if (row === undefined) throw new Error(`Unknown turn: ${String(id)}`);
    return turnFromRow(row);
  }

  private insertTurn(
    game: Game,
    parentTurnId: number | null,
    input: PlayerInput,
    key: string,
  ): Turn {
    const number =
      parentTurnId === null ? 1 : this.getTurn(parentTurnId).number + 1;
    const inserted = this.database
      .prepare(
        `
      INSERT INTO turns(game_id, parent_turn_id, number, input_json, idempotency_key, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'staging', ?)
    `,
      )
      .run(game.id, parentTurnId, number, stringify(input), key, Date.now());
    const turn = this.getTurn(Number(inserted.lastInsertRowid));
    startSceneTurn(this.database, turn.id, game.id);
    return turn;
  }

  private appendEvent(turnId: number, event: StageEvent): void {
    recordArtRequest(this.database, turnId, event);
    if (event.kind === "portrait") {
      appendPrivateEvent(this.database, turnId, event.kind, event);
      return;
    }
    if (event.kind === "memory") {
      this.applyMemory(turnId, event.facts, event.promises, event.resolved);
      appendPrivateEvent(this.database, turnId, event.kind, event);
      return;
    }
    if (event.kind === "choices") {
      appendPrivateEvent(this.database, turnId, "choices", event);
      return;
    }
    if (event.kind === "end") {
      appendPrivateEvent(this.database, turnId, "end", event);
      return;
    }
    this.appendPublic(turnId, event.kind, event);
  }

  private appendPublic(
    turnId: number,
    kind: string,
    publicData: Record<string, unknown>,
    privateData?: unknown,
  ): void {
    this.database
      .prepare(
        "INSERT INTO turn_events(turn_id, kind, public_json, private_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        turnId,
        kind,
        stringify(publicData),
        privateData === undefined ? null : stringify(privateData),
        Date.now(),
      );
  }

  private findChoice(turnId: number, choiceId: string): Choice | undefined {
    const row = this.database
      .prepare(
        "SELECT private_json FROM turn_events WHERE turn_id = ? AND kind = 'choices'",
      )
      .get(turnId);
    if (row === undefined || row.private_json === null) return undefined;
    const choices = (parse(text(row.private_json)) as { choices: Choice[] })
      .choices;
    return choices.find(
      (choice, index) => (choice.id ?? String(index + 1)) === choiceId,
    );
  }

  private decisionWitnesses(turnId: number): string[] {
    const roster = this.castForTurn(turnId);
    const lines = this.getStageEvents(turnId).filter((e) => e.kind === "line");
    if (!lines.some((line) => line.cast !== undefined)) return roster;
    return lines.reduce<string[]>(
      (cast, line) => castAfterCard(cast, roster, line),
      [],
    );
  }

  private castForTurn(turnId: number): string[] {
    const row = this.database
      .prepare(
        "SELECT public_json FROM turn_events WHERE turn_id = ? AND kind = 'stage'",
      )
      .get(turnId);
    if (row === undefined || row.public_json === null) return [];
    return (parse(text(row.public_json)) as { cast: string[] }).cast;
  }

  private saveChoiceEffects(
    gameId: string,
    turnId: number,
    choice: Choice,
    witnesses: string[],
  ): void {
    for (const line of choice.reaction)
      this.appendPublic(turnId, "reaction", { kind: "reaction", ...line });
    for (const fact of choice.effects.facts)
      saveFact(this.database, gameId, turnId, fact, witnesses);
    for (const note of choice.effects.promises)
      this.savePromise(this.getTurn(turnId), note, witnesses);
  }

  private applyMemory(
    turnId: number,
    facts: string[],
    promises: MemoryPromiseNote[],
    resolved: { id: string; state: "kept" | "broken" }[],
  ): void {
    const turn = this.getTurn(turnId);
    const currentWitnesses = this.castForTurn(turnId);
    const typedWitnesses =
      turn.input.kind === "typed" && turn.parentTurnId !== null
        ? this.decisionWitnesses(turn.parentTurnId)
        : currentWitnesses;
    for (const fact of facts)
      saveFact(this.database, turn.gameId, turnId, fact, currentWitnesses);
    const choiceEffects =
      turn.input.kind === "choice" &&
      turn.parentTurnId !== null &&
      promises.length
        ? (this.findChoice(turn.parentTurnId, turn.input.choiceId)?.effects
            .promises ?? [])
        : [];
    for (const note of promises) {
      if (
        !note.independent &&
        choiceEffects.some(({ who, to }) => who === note.who && to === note.to)
      )
        continue;
      this.savePromise(
        turn,
        note,
        turn.input.kind === "typed" && note.who === "игрок"
          ? typedWitnesses
          : currentWitnesses,
      );
    }
    for (const resolution of resolved)
      this.resolvePromise(turn.gameId, resolution.id, resolution.state);
  }

  private savePromise(
    turn: Turn,
    note: PromiseNote,
    witnesses: string[],
  ): void {
    const duplicate = this.database
      .prepare(
        `
      SELECT 1 FROM promises WHERE game_id = ? AND turn_id = ? AND who = ? AND recipient = ? AND what = ? AND state = 'open'
    `,
      )
      .get(turn.gameId, turn.id, note.who, note.to, note.what);
    if (duplicate !== undefined) return;
    const next =
      number(
        this.database
          .prepare("SELECT COUNT(*) AS count FROM promises WHERE game_id = ?")
          .get(turn.gameId)?.count,
      ) + 1;
    this.database
      .prepare(
        `
      INSERT INTO promises(id, game_id, turn_id, who, recipient, what, witnesses_json, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
    `,
      )
      .run(
        `p${String(next)}`,
        turn.gameId,
        turn.id,
        note.who,
        note.to,
        note.what,
        stringify(witnesses),
      );
  }

  private resolvePromise(
    gameId: string,
    id: string,
    state: "kept" | "broken",
  ): void {
    this.database
      .prepare(
        "UPDATE promises SET state = ? WHERE id = ? AND game_id = ? AND state = 'open'",
      )
      .run(state, id, gameId);
  }

  private getTurnByKey(gameId: string, key: string): Turn | undefined {
    const row = this.database
      .prepare("SELECT * FROM turns WHERE game_id = ? AND idempotency_key = ?")
      .get(gameId, key);
    return row === undefined ? undefined : turnFromRow(row);
  }
}

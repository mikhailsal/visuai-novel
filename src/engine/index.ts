import {
  catchup,
  rememberedBackdrops,
  sceneTransition,
} from "../store/rebuild.js";
import { transaction } from "../store/database.js";
import {
  restartSceneAttempt,
  sceneTiming,
  setSceneAttemptPhase,
} from "../store/scene-timing.js";
import { needsRebuild } from "../sessions/index.js";
import { TextApiError } from "../writers/index.js";
import { apiScenePrompt } from "../narrator/index.js";
import { prepareTextChat } from "../store/text-chat.js";
import type {
  PlayerInput,
  StageEvent,
  Staging,
  TurnContext,
} from "../staging/index.js";
import {
  StoryStore,
  type AcceptedTurn,
  type Game,
  type PublicEvent,
  type Turn,
} from "../store/index.js";

export type SubmitTurn = {
  gameId: string;
  parentTurnId: number;
  input: Exclude<PlayerInput, { kind: "opening" }>;
  idempotencyKey: string;
};

export type Submitted = {
  turnId: number;
  duplicate: boolean;
  status: "staged" | "complete" | "retry";
};

export class StoryEngine {
  private readonly running = new Map<number, Promise<void>>();

  constructor(
    readonly store: StoryStore,
    private readonly staging: Staging,
    private readonly signal?: AbortSignal,
    private readonly onArtwork?: (gameId: string, turn: number) => void,
  ) {}

  startOpening(gameId: string): Submitted {
    return this.submit(this.store.beginOpening(gameId));
  }

  submitTurn(request: SubmitTurn): Submitted {
    return this.submit(
      this.store.acceptAction(
        request.gameId,
        request.parentTurnId,
        request.input,
        request.idempotencyKey,
      ),
    );
  }

  resume(gameId: string): Submitted | undefined {
    const game = this.store.getGame(gameId);
    if (
      game.currentTurnId === null ||
      game.phase === "finished" ||
      game.phase === "awaiting_action"
    )
      return undefined;
    if (this.running.has(game.currentTurnId))
      return this.runExisting(this.store.getTurn(game.currentTurnId));
    this.store.clearSession(gameId);
    return this.runExisting(
      this.restart(this.store.getTurn(game.currentTurnId)),
    );
  }

  readEvents(
    gameId: string,
    afterEventId = 0,
    turnNumber?: number,
  ): PublicEvent[] {
    return this.store.getPublicEvents(gameId, afterEventId, turnNumber);
  }

  readCursor(gameId: string): number {
    return this.store.getReadCursor(gameId);
  }

  saveCursor(gameId: string, eventId: number): void {
    this.store.saveReadCursor(gameId, eventId);
  }

  sceneTiming(gameId: string) {
    return sceneTiming(this.store.database, gameId);
  }

  async waitForTurn(turnId: number): Promise<void> {
    await this.running.get(turnId);
  }

  async waitForIdle(): Promise<void> {
    await Promise.all(this.running.values());
  }

  private submit(accepted: AcceptedTurn): Submitted {
    if (accepted.duplicate) {
      return {
        turnId: accepted.turn.id,
        duplicate: true,
        status:
          accepted.turn.status === "complete"
            ? "complete"
            : accepted.turn.status === "retry"
              ? "retry"
              : "staged",
      };
    }
    const submitted = this.runExisting(accepted.turn);
    return {
      turnId: submitted.turnId,
      duplicate: accepted.duplicate,
      status: submitted.status,
    };
  }

  private runExisting(turn: Turn): Submitted {
    if (turn.status === "complete")
      return { turnId: turn.id, duplicate: true, status: "complete" };
    if (!this.running.has(turn.id)) {
      const task = this.play(turn).finally(() => this.running.delete(turn.id));
      this.running.set(turn.id, task);
    }
    return {
      turnId: turn.id,
      duplicate: false,
      status: turn.status === "retry" ? "retry" : "staged",
    };
  }

  private async play(turn: Turn): Promise<void> {
    const game = this.store.getGame(turn.gameId);
    const saved = this.store.getStageEvents(turn.id);
    const state = inspect(saved, turn.number, game.totalTurns);
    try {
      if (saved.length === 0) {
        await this.consume(
          turn,
          game,
          state,
          this.staging.playTurn(this.context(game, turn), turn.input),
          false,
        );
      } else if (!state.complete) {
        setSceneAttemptPhase(this.store.database, turn.id, "repairing");
        await this.consume(
          turn,
          game,
          state,
          this.staging.repairTurn(
            this.context(game, turn),
            problemFor(state, turn.number === game.totalTurns),
          ),
          true,
        );
      }
      if (!state.complete)
        throw new Error("The scene ended before its memory record.");
      this.complete(turn, game, state.outcome);
    } catch (error) {
      if (this.signal?.aborted) return;
      if (saved.length === 0 && !(error instanceof TextApiError)) {
        try {
          if (isResumeFailure(error)) this.store.clearSession(turn.gameId);
          setSceneAttemptPhase(this.store.database, turn.id, "repairing");
          await this.consume(
            turn,
            game,
            state,
            this.staging.repairTurn(
              this.context(game, turn),
              problemFor(state, turn.number === game.totalTurns),
            ),
            true,
          );
          if (!state.complete) {
            throw new Error(
              "The repaired scene ended before its memory record.",
              { cause: error },
            );
          }
          this.complete(turn, game, state.outcome);
          return;
        } catch (repairError) {
          if (this.signal?.aborted) return;
          this.markRetry(turn.id, repairError);
          return;
        }
      }
      this.markRetry(turn.id, error);
    }
  }

  private markRetry(turnId: number, error: unknown) {
    if (error instanceof TextApiError)
      console.error("Scene text:", error.message);
    this.store.markRetry(turnId, messageFor(error));
  }

  private async consume(
    turn: Turn,
    game: Game,
    state: SceneState,
    events: AsyncIterable<StageEvent>,
    repair: boolean,
  ): Promise<void> {
    const keepExistingDialogue =
      repair &&
      state.lines > 0 &&
      (!this.staging.continuationBuffer || turn.number === 1);
    for await (const event of events) {
      if (repair && event.kind === "stage" && state.stage) continue;
      if (keepExistingDialogue && event.kind === "line") continue;
      accept(state, event, turn.number, game.totalTurns);
      if (event.kind === "choices" || event.kind === "end")
        setSceneAttemptPhase(this.store.database, turn.id, "finishing");
      this.store.appendStageEvent(
        turn.id,
        event,
        turn.number > 1 ? this.staging.continuationBuffer : undefined,
      );
      if (event.kind === "stage" || event.kind === "portrait") {
        try {
          this.onArtwork?.(turn.gameId, turn.number);
        } catch (error) {
          // The committed scene remains readable; the next state poll retries projection.
          console.error("Scene illustrations:", messageFor(error));
        }
      }
    }
  }

  private context(game: Game, turn: Turn): TurnContext {
    const reuseConversation = this.staging.reuseConversation !== false;
    const session = reuseConversation
      ? this.store.getSession(game.id)
      : undefined;
    const draft = this.store.getDraft(turn.id);
    const rebuild = reuseConversation && needsRebuild(turn.number, session);
    const transition =
      !reuseConversation || rebuild
        ? sceneTransition(this.store.database, turn.parentTurnId, turn.id)
        : undefined;
    const context: TurnContext = {
      gameId: game.id,
      turnNumber: turn.number,
      totalTurns: game.totalTurns,
      world: game.world,
      backdrops: rememberedBackdrops(this.store.database, game.id),
      openPromises: this.store.getOpenPromises(game.id),
      ...(transition === undefined ? {} : { transition }),
      ...(rebuild
        ? { rebuild: this.store.getRebuildContext(game.id) }
        : session === undefined
          ? {}
          : {
              session,
              ...(session.completedTurn < turn.number - 1
                ? {
                    catchup: catchup(
                      this.store.database,
                      game.id,
                      session.completedTurn,
                    ),
                  }
                : {}),
            }),
      ...(draft === undefined ? {} : { draft }),
    };
    if (!reuseConversation) {
      const { user, references } = apiScenePrompt(context, turn.input);
      context.chat = prepareTextChat(
        this.store.database,
        turn,
        user,
        references,
      );
    }
    return context;
  }

  private complete(turn: Turn, game: Game, outcome: string | null): void {
    if (this.staging.reuseConversation === false) {
      this.store.completeTurn(turn.id, outcome, null);
      return;
    }
    const previous = this.store.getSession(game.id);
    const session = this.staging.sessionState?.(this.context(game, turn));
    this.store.completeTurn(turn.id, outcome, session);
    if (
      previous &&
      session &&
      previous.conversationId !== session.conversationId
    ) {
      void this.staging.retire?.(previous.conversationId).catch(() => {
        /* A provider cache failure must not roll back the story. */
      });
    }
  }

  private restart(turn: Turn): Turn {
    return transaction(this.store.database, () => {
      restartSceneAttempt(this.store.database, turn.id);
      this.store.database
        .prepare("UPDATE turns SET status = 'staging' WHERE id = ?")
        .run(turn.id);
      this.store.database
        .prepare("UPDATE games SET phase = 'staging' WHERE id = ?")
        .run(turn.gameId);
      return this.store.getTurn(turn.id);
    });
  }
}

type SceneState = {
  stage: boolean;
  lines: number;
  terminal: "choices" | "end" | null;
  complete: boolean;
  outcome: string | null;
};

function inspect(
  events: StageEvent[],
  turn: number,
  total: number,
): SceneState {
  const state: SceneState = {
    stage: false,
    lines: 0,
    terminal: null,
    complete: false,
    outcome: null,
  };
  for (const event of events) accept(state, event, turn, total);
  return state;
}

function accept(
  state: SceneState,
  event: StageEvent,
  turn: number,
  total: number,
): void {
  if (state.complete)
    throw new Error("A completed scene cannot receive more events.");
  if (event.kind === "stage") {
    if (state.stage)
      throw new Error("A scene may contain only one stage event.");
    state.stage = true;
    return;
  }
  if (!state.stage) throw new Error("A scene must start with a stage event.");
  if (event.kind === "portrait") {
    if (state.terminal !== null)
      throw new Error("Portraits must precede the scene ending.");
    return;
  }
  if (event.kind === "line") {
    if (state.terminal !== null)
      throw new Error("Lines must precede the scene ending.");
    state.lines += 1;
    return;
  }
  if (event.kind === "memory") {
    if (state.terminal === null)
      throw new Error("Memory must follow choices or an ending.");
    state.complete = true;
    return;
  }
  if (state.terminal !== null)
    throw new Error("A scene may contain only one ending.");
  if (event.kind === "choices") {
    if (turn === total)
      throw new Error("The final turn requires an ending, not choices.");
    if (event.choices.length !== 3)
      throw new Error("A scene requires exactly three choices.");
    state.terminal = "choices";
    return;
  }
  if (turn !== total) throw new Error("Only the final turn may end the game.");
  state.terminal = "end";
  state.outcome = event.outcome;
}

function problemFor(state: SceneState, final: boolean): string {
  if (!state.stage)
    return "Start with the missing stage event, then complete the scene in protocol order.";
  if (state.terminal === null)
    return final
      ? "Complete the final scene with end, then memory."
      : "This is not the final turn. Supply three choices, then memory.";
  return "Continue with only the missing memory event. Do not repeat shown lines.";
}

function messageFor(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "The narrator could not complete this scene.";
}

function isResumeFailure(error: unknown): boolean {
  return error instanceof Error && error.name === "SessionResumeError";
}

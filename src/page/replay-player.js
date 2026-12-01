/* global EventSource */

import {
  actionStorage,
  actionWasReconciled,
  forgetAction,
  pendingAction,
  pendingActions,
  readableIndex,
  replayAfter,
  shouldRevealActions,
} from "./replay.js";
import { revealCardCast } from "./cast.js";

const readable = (event) =>
  ["line", "reaction", "end"].includes(event.data.kind);
const idOf = (event) => Number(event.id) || 0;

export function connect(game, accept, problem, waitStatus) {
  game.source?.close();
  game.source = new EventSource(
    `/api/events?batch=turn&after=${replayAfter([...game.eventRows.values()])}`,
  );
  game.source.addEventListener("message", (message) => {
    try {
      const packet = JSON.parse(message.data);
      for (const event of Array.isArray(packet) ? packet : [packet])
        accept(event);
    } catch {
      problem("Сервер прислал непонятное событие.", true);
    }
  });
  game.source.onerror = () => {
    waitStatus.connectionLost();
  };
  game.source.onopen = () => waitStatus.connected();
}

// Restore from the same atomic snapshot as the reading position, then subscribe after its last event.
export function restoreScene(
  game,
  state,
  sceneUi,
  acceptOrShowLine,
  ...legacyCallbacks
) {
  const legacy = typeof sceneUi === "function";
  const { stage, showLine, renderArtwork, outcome } = legacy
    ? {
        stage: sceneUi,
        showLine: acceptOrShowLine,
        renderArtwork: () => {},
        outcome: legacyCallbacks[0],
      }
    : sceneUi;
  const accept = legacy ? legacyCallbacks[1] : acceptOrShowLine;
  const events = state.events || [];
  const rows = events.filter(readable);
  const current = rows[state.cursor?.index ?? 0];
  game.pendingStage = null;
  game.actionsUnlocked = false;
  game.choices = null;
  game.choicesTurn = null;
  game.outcome = null;
  if (!current) {
    if (state.previousStage) {
      stage(state.previousStage);
      game.visibleCast = state.previousCast ?? [];
      renderArtwork();
    }
    events.forEach((event) => {
      if (event.data.kind !== "retry" || !state.sceneTiming?.active)
        return accept(event);
      const id = idOf(event);
      if (id) {
        game.events.add(id);
        game.eventRows.set(id, event);
      }
    });
    return;
  }
  for (const event of events) {
    game.events.add(idOf(event));
    game.eventRows.set(idOf(event), event);
  }
  const scene = events.find((e) => e.data.kind === "stage");
  const reaction = current.data.kind === "reaction";
  const visible = reaction ? state.previousStage : scene;
  if (visible) stage(visible);
  if (reaction) game.visibleCast = state.previousCast ?? [];
  const sceneRows = reaction
    ? rows
    : rows.filter((event) => event.data.kind !== "reaction");
  const prefix = sceneRows.slice(0, sceneRows.indexOf(current));
  for (const event of prefix) revealCardCast(game, event.data);
  if (reaction) game.pendingStage = scene;
  const after = rows.slice(rows.indexOf(current) + 1);
  game.lines = after.filter((e) => e.data.kind !== "end");
  const terminal = events.find((e) => ["choices", "end"].includes(e.data.kind));
  game.choices = terminal?.data.choices ?? null;
  game.choicesTurn = terminal?.data.kind === "choices" ? terminal.turn : null;
  game.outcome = terminal?.data.outcome ?? null;
  if (current.data.kind === "end") {
    renderArtwork();
    game.current = current;
    outcome();
  } else {
    game.current = current;
    game.actionsUnlocked = shouldRevealActions(game);
    showLine(current);
  }
  const error = events.at(-1);
  if (error?.data.kind === "retry" && !state.sceneTiming?.active) {
    game.events.delete(idOf(error));
    accept(error);
  }
}

export function reconcileAction(game, state, problem, clearProblem) {
  const storage = actionStorage();
  const action =
    game.pendingAction ??
    pendingAction(storage, state.gameId, state.turn) ??
    pendingActions(storage, state.gameId)[0];
  if (!action) return;
  if (actionWasReconciled(action, state)) {
    forgetAction(storage, action);
    game.pendingAction = null;
    if (!game.failedTurn) clearProblem();
    return;
  }
  game.pendingAction = action;
  if (state.sceneTiming?.active?.turn === action.turn) return;
  if (!game.submitting)
    problem(
      "Связь прервалась после действия. Проверьте продолжение или повторите восстановление.",
      true,
    );
}

export function readingProgress(game, api) {
  function saveCursor(outcome) {
    if (!game.current || game.current.local || game.gate) return;
    const index = readableIndex([...game.eventRows.values()], game.current.id);
    if (index < 0) return;
    api("/api/cursor", {
      method: "POST",
      body: JSON.stringify({
        turn: game.current.turn,
        index,
        outcome,
        gameId: game.state?.gameId,
      }),
    }).catch(() => {});
  }
  function timing(kind, ms) {
    api("/api/timing", {
      method: "POST",
      body: JSON.stringify({
        turn: game.turn,
        kind,
        ms: Math.round(ms),
        gameId: game.state?.gameId,
      }),
    }).catch(() => {});
  }
  return { saveCursor, timing };
}

export function portraitRetry(api, game) {
  return (hero) =>
    api("/api/portrait-retry", {
      method: "POST",
      body: JSON.stringify({
        gameId: game.state?.gameId,
        turn: game.current?.turn,
        cardId: game.current?.id,
        hero,
      }),
    });
}

/* global document, window */
import { createArtwork } from "./artwork.js";
import { revealCardCast } from "./cast.js";
import { displayedTurn } from "./replay.js";

export function createSceneUi(deps) {
  const art = createArtwork(deps);
  return {
    outcome: createOutcome(deps),
    showLine: createLineReader(deps, art.render),
    stage: createStage(deps, art.render),
    renderArtwork: art.render,
    clearArtwork: art.clear,
    updateState: (state) => updateState(deps, art.render, state),
  };
}

function updateState(
  { el, game, problem, status, voice, waitStatus },
  render,
  state,
) {
  game.state = state;
  voice?.update(state);
  document.title = `${state.title || "Визуальная новелла"} — визуальная новелла`;
  el.gameTitle.textContent = state.title || "Ночная смена";
  if (state.phase === "idle")
    el.welcomeCopy.textContent =
      state.step || "История рождается по ходу игры.";
  const visibleTurn = displayedTurn(game.stage, state.turn);
  el.turnLabel.textContent = turnLabel(visibleTurn, state.turnLimit);
  el.promiseCount.textContent = `Обещания: ${state.openPromises || 0}`;
  el.startButton.textContent =
    state.phase === "error" ? "Повторить подготовку" : "Начать игру";
  const artwork = render();
  if (state.phase === "playing") {
    showPlaying(el, game, status);
    if (game.gate && artwork)
      prepareFirstFrame(el, game, state, status, artwork);
  }
  if (state.phase === "preparing" && !waitStatus.opening(state))
    status(state.step || "Готовим первую сцену…");
  if (state.phase !== "preparing") waitStatus.opening(state);
  if (state.phase === "idle")
    status(state.step || "Можно начать новую историю.");
  if (state.phase === "error") showError(el, state, problem, status);
}

function turnLabel(turn, turnLimit) {
  return `Ход ${turn} из ${turnLimit || 40}`;
}

function showPlaying(el, game, status) {
  if (!game.gate) {
    el.welcome.hidden = true;
    el.game.hidden = false;
    return;
  }
  el.welcome.hidden = false;
  el.game.hidden = true;
  el.startForm.hidden = true;
  el.enterButton.hidden = false;
  status("Первая сцена готова.");
}

// An available file can still be decoding on the device. Keep the welcome
// visible until the first frame is painted, with a bounded wait for broken media.
function prepareFirstFrame(el, game, state, status, artwork) {
  el.enterButton.disabled = true;
  status("Открываем первую сцену…");
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, 2500);
  });
  void Promise.race([artwork, deadline]).finally(() => {
    clearTimeout(timer);
    if (game.gate && game.state === state) {
      el.enterButton.disabled = false;
      status("Первая сцена готова.");
    }
  });
}

function showError(el, state, problem, status) {
  if (el.game.hidden)
    status(state.step || "Подготовка не удалась. Попробуйте ещё раз.", true);
  else problem(state.step || "История остановилась.", true);
}

function createStage({ el, enabled, game, music }, render) {
  return (event, keepLines = false) => {
    game.turn = event.turn;
    game.stage = { ...event.data, turn: event.turn };
    game.visibleCast = [];
    el.turnLabel.textContent = turnLabel(event.turn, game.state?.turnLimit);
    if (!keepLines) {
      game.lines = [];
      game.current = null;
      game.choices = null;
      game.choicesTurn = null;
      game.outcome = null;
    }
    el.outcome.hidden = true;
    el.choiceList.replaceChildren();
    el.advanceHint.hidden = false;
    el.actions.hidden = true;
    game.actionsUnlocked = false;
    enabled(false);
    render();
    music.selectLabels(event.data.music || []);
  };
}

function createLineReader(
  { el, game, saveCursor, timing, voice, waitStatus },
  render,
) {
  return (line) => {
    if (
      line.data.kind === "reaction" ||
      (game.state?.streamContinuations && line.turn > 1)
    )
      waitStatus.hide();
    else waitStatus.stop();
    game.awaitingContent = false;
    game.current = line;
    voice?.display(line, game.state?.gameId, game.restoring);
    voice?.prefetch(game.lines[0], game.state?.gameId);
    revealCardCast(game, line.data);
    el.speaker.textContent = line.data.speaker || "Рассказчик";
    el.line.textContent = line.data.text;
    el.advanceHint.hidden = false;
    el.advanceHint.textContent = window.matchMedia("(pointer: coarse)").matches
      ? "Коснитесь, чтобы продолжить"
      : "Пробел или клик — дальше";
    el.waiting.hidden = true;
    render();
    saveCursor(false);
    if (line.data.kind === "reaction" && game.reactionAt !== null) {
      timing("reaction", performance.now() - game.reactionAt);
      game.reactionAt = null;
    }
    if (game.pauseAt !== null) {
      timing("pause", performance.now() - game.pauseAt);
      game.pauseAt = null;
    }
  };
}

function createOutcome({
  el,
  enabled,
  game,
  music,
  saveCursor,
  voice,
  waitStatus,
}) {
  return (playSound = false) => {
    waitStatus.stop();
    voice?.cancel();
    game.awaitingContent = false;
    el.outcomeText.textContent = game.outcome;
    el.outcome.hidden = false;
    el.advanceHint.hidden = true;
    el.restartButton.focus({ preventScroll: true });
    el.waiting.hidden = true;
    enabled(false);
    saveCursor(true);
    if (playSound) music.cue("ending");
  };
}

export function worldNotes({ startForm, notes, customWorld }) {
  let edited = false;
  startForm.addEventListener("input", () => {
    edited = true;
  });
  return (retry) => {
    if (retry && !edited && !notes.value.trim() && !customWorld.checked)
      return {};
    return {
      notes: notes.value,
      notesMode: customWorld.checked ? "custom" : "depot",
    };
  };
}

export function elements() {
  const ids = [
    "actions",
    "advance-hint",
    "answer",
    "answer-button",
    "answer-form",
    "backdrop",
    "cast",
    "choice-list",
    "error",
    "error-text",
    "enter-button",
    "game",
    "game-title",
    "line",
    "location",
    "menu-button",
    "music-switch",
    "notes",
    "custom-world",
    "outcome",
    "outcome-text",
    "prep-status",
    "promise-count",
    "player-quote",
    "restart-button",
    "retry-button",
    "settings",
    "sound-volume",
    "speaker",
    "start-button",
    "start-form",
    "story-panel",
    "turn-label",
    "waiting",
    "waiting-text",
    "voice-switch",
    "voice-status",
    "wait-announcement",
    "welcome",
    "welcome-copy",
  ];
  return Object.fromEntries(
    ids.map((id) => [
      id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
      document.getElementById(id),
    ]),
  );
}

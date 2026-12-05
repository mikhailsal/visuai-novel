/* global document, window */
import { MusicPlayer } from "/music/browser-player.js";
import { bindMusicControls } from "/page/audio-controls.js";
import { api, readState } from "/page/api.js";
import { createSceneUi, elements, worldNotes } from "/page/scene-ui.js";
import { SceneWait } from "/page/scene-wait.js";
import { musicControls } from "/page/player-controls.js";
import { VoicePlayer } from "/page/voice-player.js";
import {
  actionStorage,
  forgetAction,
  pendingAction,
  readerKeyAction,
  rememberAction,
  shouldRevealActions,
  shouldWaitForNextScene,
} from "/page/replay.js";
import * as replayPlayer from "/page/replay-player.js";

const el = elements();
const readWorldNotes = worldNotes(el);
const game = {
  choices: null,
  current: null,
  events: new Set(),
  eventRows: new Map(),
  lines: [],
  muted: true,
  outcome: null,
  pauseAt: null,
  pendingStage: null,
  reactionAt: null,
  restoredGameId: null,
  stage: null,
  submitting: false,
  pendingAction: null,
  gate: false,
  source: null,
  state: null,
  turn: 0,
};
const music = new MusicPlayer();
const voice = new VoicePlayer(el);
const waitStatus = new SceneWait(el);
const { saveCursor, timing } = replayPlayer.readingProgress(game, api);

const actionStore = actionStorage();
let restartGeneration = 0;
const idOf = (event) => Number(event.id) || 0;
function enabled(value) {
  el.answerButton.disabled = !value;
  el.choiceList.querySelectorAll("button").forEach((button) => {
    button.disabled = !value;
  });
}
function setStartBusy() {
  const busy = game.starting || game.state?.phase === "preparing";
  el.startForm.setAttribute("aria-busy", String(busy));
  el.notes.disabled = busy;
  el.customWorld.disabled = busy;
  el.startButton.disabled = busy;
  if (busy) el.startButton.textContent = "Готовим историю…";
}
function status(text, bad = false) {
  el.prepStatus.textContent = text;
  el.prepStatus.style.color = bad ? "#f19f87" : "";
  if (el.waitAnnouncement.textContent !== text)
    el.waitAnnouncement.textContent = text;
}
function problem(message, retry = false) {
  el.errorText.textContent = message;
  el.retryButton.hidden = !retry;
  el.error.hidden = false;
  enabled(false);
}
function showPlayerQuote(text, turn) {
  game.quoteTurn = turn;
  el.playerQuote.textContent = text ? "Вы: " + text : "";
  el.playerQuote.hidden = !text;
}
function clearProblem() {
  el.error.hidden = true;
  if (game.actionsUnlocked && game.choices && el.choiceList.childElementCount)
    enabled(true);
}
function renderChoices() {
  waitStatus.stop();
  game.awaitingContent = false;
  el.waiting.hidden = true;
  if (!game.choices || !game.actionsUnlocked) return;
  el.actions.hidden = false;
  el.advanceHint.hidden = true;
  enabled(true);
  if (el.choiceList.childElementCount) return;
  game.choices.forEach((choice, index) => {
    const button = document.createElement("button");
    button.className = "choice";
    button.type = "button";
    button.textContent = `${index + 1}. ${choice.label}`;
    button.addEventListener("click", () => choose(index));
    el.choiceList.append(button);
  });
}
function revealActionsAtFinalLine() {
  if (!shouldRevealActions(game)) return false;
  game.actionsUnlocked = true;
  renderChoices();
  return true;
}
function progress(advanced = false) {
  const line = game.lines.shift();
  if (line) {
    showLine(line);
    revealActionsAtFinalLine();
    return;
  }
  if (game.choices) {
    revealActionsAtFinalLine();
    return;
  }
  if (game.outcome) {
    if (advanced) outcome(true);
    return;
  }
  game.awaitingContent = shouldWaitForNextScene(game);
  waitStatus.resume(game.awaitingContent);
  if (game.awaitingContent) game.pauseAt ??= performance.now();
}
function advance() {
  if (
    document.activeElement !== el.answer &&
    document.activeElement !== el.notes &&
    el.outcome.hidden
  ) {
    voice.unlock();
    voice.stop();
    const lastReaction =
      game.current?.data.kind === "reaction" &&
      !game.lines.some((line) => line.data.kind === "reaction");
    if (lastReaction) {
      if (game.pendingStage) {
        stage(game.pendingStage, true);
        game.pendingStage = null;
      }
      game.current = null;
      game.pauseAt = performance.now();
    }
    const before = game.current;
    progress(true);
    if (game.current !== before) music.cue("advance");
  }
}
function choose(index) {
  if (game.actionsUnlocked && game.choices?.[index] && !game.submitting)
    return submit({ choice: index });
}
function sendText(text) {
  if (text.trim() && !el.answerButton.disabled && !game.submitting)
    return submit({ text });
}
async function submit(input) {
  voice.unlock();
  voice.cancel();
  clearProblem();
  showPlayerQuote(input.text, game.turn + 1);
  el.choiceList.replaceChildren();
  game.choices = null;
  game.actionsUnlocked = false;
  el.actions.hidden = true;
  game.current = null;
  game.awaitingContent = true;
  waitStatus.begin(game.turn + 1);
  el.waiting.hidden = false;
  el.advanceHint.hidden = true;
  if ("text" in input) el.speaker.textContent = el.line.textContent = "";
  if ("choice" in input) game.reactionAt = performance.now();
  enabled(false);
  const action = rememberAction(actionStore, {
    ...input,
    gameId: game.state.gameId,
    key: crypto.randomUUID(),
    turn: game.turn,
  });
  game.pendingAction = action;
  music.cue("choice");
  await postAction(action);
}
async function postAction(action) {
  game.submitting = true;
  try {
    const response = await api("/api/action", {
      method: "POST",
      body: JSON.stringify(action),
    });
    waitStatus.confirm();
    response?.events?.forEach((event) => accept(event));
    if ("text" in action && el.answer.value === action.text)
      el.answer.value = "";
    if (!game.current) progress();
    if (!game.failedTurn) clearProblem();
  } catch (cause) {
    if ([400, 409].includes(cause.status)) {
      waitStatus.stop();
      forgetAction(actionStore, action);
      game.pendingAction = null;
      game.restoredGameId = null;
      await refresh();
      problem(cause.message);
      if (game.choices && !game.lines.length) renderChoices();
    } else if (game.pendingAction?.key === action.key) {
      waitStatus.connectionLost();
      problem(cause.message, true);
    }
  } finally {
    game.submitting = false;
  }
}
function accept(event) {
  const id = idOf(event);
  if (!event?.data || (id && game.events.has(id))) return;
  if (id) {
    game.events.add(id);
    game.eventRows.set(id, event);
  }
  const data = event.data;
  if (
    game.pendingAction &&
    event.turn > game.pendingAction.turn &&
    game.state?.gameId === game.pendingAction.gameId
  ) {
    forgetAction(actionStore, game.pendingAction);
    game.pendingAction = null;
    if (!game.failedTurn) clearProblem();
  }
  if (data.kind === "player") {
    showPlayerQuote(data.text, event.turn);
    return;
  }
  if (data.kind === "stage") {
    game.failedTurn = null;
    if (game.quoteTurn !== event.turn) showPlayerQuote();
    if (
      game.current?.data.kind === "reaction" ||
      game.lines.some((line) => line.data.kind === "reaction")
    ) {
      game.pendingStage = event;
      return;
    }
    stage(event);
    return;
  }
  if (data.kind === "line" || data.kind === "reaction") {
    game.lines.push({ data, turn: event.turn, id });
    if (!game.current || game.awaitingContent) progress();
    else voice.prefetch(game.lines[0], game.state?.gameId);
    return;
  }
  if (data.kind === "choices") {
    if (event.turn !== (game.pendingStage?.turn ?? game.turn)) return;
    game.choices = data.choices || [];
    game.choicesTurn = event.turn;
    revealActionsAtFinalLine();
    return;
  }
  if (data.kind === "end") {
    if (event.turn !== (game.pendingStage?.turn ?? game.turn)) return;
    game.outcome = data.outcome;
    if (game.awaitingContent && !game.lines.length) outcome(true);
    return;
  }
  if (data.kind === "retry") {
    waitStatus.stop();
    if (game.pendingAction && event.turn > game.pendingAction.turn) {
      forgetAction(actionStore, game.pendingAction);
      game.pendingAction = null;
    }
    game.failedTurn = event.turn;
    problem(
      "Не удалось дописать сцену. Сохранённые реплики можно дочитать.",
      true,
    );
  }
}
async function refresh() {
  if (game.creating) return;
  const generation = restartGeneration;
  try {
    const state = await readState();
    if (!state || generation !== restartGeneration) return;
    if (game.state?.gameId && game.state.gameId !== state.gameId) {
      game.source?.close();
      voice.cancel();
      game.events = new Set();
      game.eventRows = new Map();
      game.current = null;
      game.lines = [];
      game.stage = null;
      game.visibleCast = [];
      game.source = null;
      game.pendingAction = null;
      game.failedTurn = null;
      waitStatus.reset();
      clearProblem();
    }
    const storedAction = pendingAction(actionStore, state.gameId, state.turn);
    if (game.restoredGameId !== state.gameId) {
      game.gate =
        state.phase !== "error" &&
        state.turn === 1 &&
        state.cursor === null &&
        !game.pendingAction &&
        !storedAction;
    }
    const waiting =
      state.sceneTiming?.active && !game.current && state.phase === "playing";
    game.awaitingContent ||= waiting;
    waitStatus.sync(state, game.awaitingContent);
    updateState(state);
    if (
      game.starting &&
      !game.startResponse &&
      ["idle", "error"].includes(state.phase)
    )
      status(game.startStatus);
    if (game.startResponse && state.phase !== "preparing") {
      game.starting = false;
      game.startResponse = false;
      game.startStatus = null;
    }
    setStartBusy();
    const events = (state.events || []).sort((a, b) => idOf(a) - idOf(b));
    replayPlayer.reconcileAction(game, state, problem, clearProblem);
    if (state.phase !== "playing" || game.gate) return;
    if (game.restoredGameId !== state.gameId) {
      game.restoredGameId = state.gameId;
      showPlayerQuote(
        events.find((e) => e.data.kind === "player")?.data.text,
        state.turn,
      );
      restoreScene();
      revealActionsAtFinalLine();
      replayPlayer.connect(game, accept, problem, waitStatus);
    } else {
      events.forEach((event) => accept(event));
    }
  } catch (cause) {
    if (generation !== restartGeneration) return;
    if (game.awaitingContent) waitStatus.connectionLost();
    status(`Нет связи: ${cause.message}`, true);
  }
}
const sceneUi = createSceneUi({
  el,
  enabled,
  game,
  music: musicControls(music),
  problem,
  requestPortraitRetry: replayPlayer.portraitRetry(api, game),
  saveCursor,
  status,
  timing,
  voice,
  waitStatus,
});
const { outcome, stage, showLine, updateState } = sceneUi;
function restoreScene(restoring = true) {
  voice.cancel();
  game.restoring = restoring;
  replayPlayer.restoreScene(game, game.state, sceneUi, accept);
  game.restoring = false;
}
const { enable: enableMusic } = bindMusicControls({ el, game, music });
el.enterButton.addEventListener("click", () => {
  if (!game.gate) return;
  game.gate = false;
  el.enterButton.hidden = true;
  el.startForm.hidden = false;
  el.welcome.hidden = true;
  el.game.hidden = false;
  if (game.muted) enableMusic();
  voice.unlock();
  game.restoredGameId = game.state.gameId;
  restoreScene(false);
  revealActionsAtFinalLine();
  replayPlayer.connect(game, accept, problem, waitStatus);
});
el.startForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (game.starting) return;
  game.starting = true;
  setStartBusy();
  try {
    const retry = game.state?.phase === "error";
    game.startStatus = retry
      ? "Готовим историю заново…"
      : "Начинаем подготовку истории…";
    status(game.startStatus);
    await api(retry ? "/api/retry" : "/api/start", {
      method: "POST",
      body: JSON.stringify({
        ...(game.creating ? { newGame: true } : {}),
        ...(retry ? { gameId: game.state.gameId } : {}),
        ...readWorldNotes(retry),
      }),
    });
    game.creating = false;
    game.startResponse = true;
    await refresh();
  } catch (cause) {
    game.starting = false;
    game.startResponse = false;
    game.startStatus = null;
    setStartBusy();
    status(cause.message, true);
  }
});
el.answerForm.addEventListener("submit", (event) => {
  event.preventDefault();
  sendText(el.answer.value);
});
el.storyPanel.addEventListener("click", advance);
el.storyPanel.addEventListener("keydown", (event) => {
  if (event.key === "Enter") advance();
});
document.addEventListener("keydown", (event) => {
  const action = readerKeyAction(event, {
    actionsUnlocked: game.actionsUnlocked,
    choices: game.choices,
    gameVisible: !el.game.hidden,
    outcomeVisible: !el.outcome.hidden,
    settingsVisible: !el.settings.hidden,
  });
  if (action === "close-settings") {
    el.settings.hidden = true;
    el.menuButton.setAttribute("aria-expanded", "false");
    el.storyPanel.focus({ preventScroll: true });
    return;
  }
  if (action === "advance") {
    event.preventDefault();
    advance();
  }
  if (Number.isInteger(action)) el.choiceList.children[action]?.click();
});
el.menuButton.addEventListener("click", () => {
  const opening = el.settings.hidden;
  el.settings.hidden = !opening;
  el.menuButton.setAttribute("aria-expanded", String(opening));
  (opening ? el.menuButton : el.storyPanel).focus({ preventScroll: true });
});
el.voiceSwitch.addEventListener("change", () => voice.toggle());
el.retryButton.addEventListener("click", async () => {
  const action =
    game.pendingAction ??
    pendingAction(actionStore, game.state?.gameId, game.turn);
  try {
    waitStatus.begin(
      action ? action.turn + 1 : game.failedTurn || game.state?.turn,
    );
    if (!action) {
      await api("/api/retry", {
        method: "POST",
        body: JSON.stringify({
          turn: game.failedTurn || game.state?.turn || game.turn,
          gameId: game.state?.gameId,
        }),
      });
      waitStatus.confirm();
    } else {
      if (game.current?.turn === action.turn) game.current = null;
      await postAction(action);
      return;
    }
    clearProblem();
  } catch (cause) {
    waitStatus.connectionLost();
    problem(cause.message, true);
  } finally {
    game.submitting = false;
  }
});
el.restartButton.addEventListener("click", () => {
  voice.cancel();
  sceneUi.clearArtwork();
  restartGeneration += 1;
  game.creating = true;
  game.source?.close();
  el.welcome.hidden = false;
  el.game.hidden = true;
  el.enterButton.hidden = true;
  el.startForm.hidden = false;
  el.notes.value = "";
  el.customWorld.checked = false;
  el.welcomeCopy.textContent =
    "Вернитесь в депо или задайте мир новой истории.";
  status("Можно начать новую историю.");
  el.notes.focus();
});
refresh();
window.setInterval(refresh, 3_000);

/* global document, window */

import { MusicPlayer } from "/music/browser-player.js";
import { selectTrack } from "/music/selector.js";
import { createSceneUi, elements } from "/page/scene-ui.js";
import {
  forgetAction,
  pendingAction,
  readableIndex,
  readerKeyAction,
  rememberAction,
} from "/page/replay.js";
import { connect, reconcileAction, restoreScene } from "/page/replay-player.js";

const el = elements();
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

function api(path, options = {}) {
  return fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  }).then(async (response) => {
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const error = new Error(failure?.error || "Сервер не принял действие.");
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  });
}
function idOf(event) {
  return Number(event.id) || 0;
}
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
  el.startButton.disabled = busy;
  if (busy) el.startButton.textContent = "Готовим историю…";
}
function status(text, bad = false) {
  el.prepStatus.textContent = text;
  el.prepStatus.style.color = bad ? "#f19f87" : "";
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
function renderChoices() {
  game.awaitingContent = false;
  el.waiting.hidden = true;
  if (!game.choices || !game.actionsUnlocked) return;
  el.actions.hidden = false;
  el.advanceHint.hidden = true;
  enabled(true);
  if (el.choiceList.childElementCount) {
    el.choiceList.firstElementChild.focus({ preventScroll: true });
    return;
  }
  game.choices.forEach((choice, index) => {
    const button = document.createElement("button");
    button.className = "choice";
    button.type = "button";
    button.textContent = `${index + 1}. ${choice.label}`;
    button.addEventListener("click", () => choose(index));
    el.choiceList.append(button);
  });
  (el.choiceList.firstElementChild || el.answer).focus({ preventScroll: true });
}
function progress(advanced = false) {
  const line = game.lines.shift();
  if (line) {
    showLine(line);
    return;
  }
  if (game.choices) {
    if (advanced) game.actionsUnlocked = true;
    renderChoices();
    return;
  }
  if (game.outcome) {
    if (advanced) outcome(true);
    return;
  }
  game.awaitingContent = true;
  el.waiting.hidden = false;
  game.pauseAt ??= performance.now();
}
function advance() {
  if (
    document.activeElement !== el.answer &&
    document.activeElement !== el.notes &&
    el.outcome.hidden
  ) {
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
  clearProblem();
  showPlayerQuote(input.text, game.turn + 1);
  el.choiceList.replaceChildren();
  game.choices = null;
  game.actionsUnlocked = false;
  el.actions.hidden = true;
  game.current = null;
  game.awaitingContent = true;
  el.waiting.hidden = false;
  if ("choice" in input) game.reactionAt = performance.now();
  enabled(false);
  const action = rememberAction(sessionStorage, {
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
    response?.events?.forEach((event) => accept(event));
    if ("text" in action && el.answer.value === action.text)
      el.answer.value = "";
    if (!game.current) progress();
    if (!game.failedTurn) clearProblem();
  } catch (cause) {
    if ([400, 409].includes(cause.status)) {
      forgetAction(sessionStorage, action);
      game.pendingAction = null;
      game.restoredGameId = null;
      await refresh();
      problem(cause.message);
      if (game.choices && !game.lines.length) renderChoices();
    } else if (game.pendingAction?.key === action.key)
      problem(cause.message, true);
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
    forgetAction(sessionStorage, game.pendingAction);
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
    return;
  }
  if (data.kind === "choices") {
    if (event.turn !== (game.pendingStage?.turn ?? game.turn)) return;
    game.choices = data.choices || [];
    if (
      game.awaitingContent &&
      game.current?.turn === event.turn &&
      !game.lines.length
    ) {
      game.actionsUnlocked = true;
      renderChoices();
    }
    return;
  }
  if (data.kind === "end") {
    if (event.turn !== (game.pendingStage?.turn ?? game.turn)) return;
    game.outcome = data.outcome;
    if (game.awaitingContent && !game.lines.length) outcome(true);
    return;
  }
  if (data.kind === "retry") {
    if (game.pendingAction && event.turn > game.pendingAction.turn) {
      forgetAction(sessionStorage, game.pendingAction);
      game.pendingAction = null;
    }
    game.failedTurn = event.turn;
    problem(
      "Не удалось дописать сцену. Сохранённые реплики можно дочитать.",
      true,
    );
  }
}
function connectEvents() {
  connect(game, accept, problem);
  game.source.onerror = () => {
    el.waiting.hidden = false;
  };
}
async function refresh() {
  if (game.creating) return;
  try {
    const state = await api("/api/state");
    if (game.state?.gameId && game.state.gameId !== state.gameId) {
      game.source?.close();
      game.events = new Set();
      game.eventRows = new Map();
      game.current = null;
      game.lines = [];
      game.stage = null;
      game.source = null;
      game.pendingAction = null;
      game.failedTurn = null;
      clearProblem();
    }
    const storedAction = pendingAction(
      sessionStorage,
      state.gameId,
      state.turn,
    );
    if (game.restoredGameId !== state.gameId) {
      game.gate =
        state.phase !== "error" &&
        state.turn === 1 &&
        state.cursor === null &&
        !game.pendingAction &&
        !storedAction;
    }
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
    reconcileAction(game, state, problem, clearProblem);
    if (state.phase !== "playing" || game.gate) return;
    if (game.restoredGameId !== state.gameId) {
      game.restoredGameId = state.gameId;
      showPlayerQuote(
        events.find((e) => e.data.kind === "player")?.data.text,
        state.turn,
      );
      restoreScene(game, state, stage, showLine, outcome, accept);
      connectEvents();
    } else {
      events.forEach((event) => accept(event));
    }
  } catch (cause) {
    status(`Нет связи: ${cause.message}`, true);
  }
}
function selectMusic(labels) {
  const selected = selectTrack(labels);
  if (selected === null) music.silence();
  if (selected) void music.select(selected.url);
}
const { outcome, stage, showLine, updateState } = createSceneUi({
  el,
  enabled,
  game,
  music: { cue: (kind) => music.cue(kind), selectLabels: selectMusic },
  problem,
  saveCursor,
  status,
  timing,
});
function toggleMusic() {
  game.muted = !game.muted;
  if (game.muted) music.disable();
  else
    void music.enable().catch(() => {
      game.muted = true;
    });
  const label = game.muted ? "Включить музыку" : "Выключить музыку";
  el.soundButton.setAttribute("aria-pressed", String(!game.muted));
  el.soundButton.setAttribute("aria-label", label);
  el.muteButton.textContent = label;
}

el.enterButton.addEventListener("click", () => {
  if (!game.gate) return;
  game.gate = false;
  el.enterButton.hidden = true;
  el.startForm.hidden = false;
  el.welcome.hidden = true;
  el.game.hidden = false;
  if (game.muted) toggleMusic();
  game.restoredGameId = game.state.gameId;
  restoreScene(game, game.state, stage, showLine, outcome, accept);
  connectEvents();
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
        ...(retry && !el.notes.value.trim() ? {} : { notes: el.notes.value }),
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
    el.menuButton.focus();
    return;
  }
  if (action === "advance") {
    event.preventDefault();
    advance();
  }
  if (Number.isInteger(action)) el.choiceList.children[action]?.click();
});
el.menuButton.addEventListener("click", () => {
  el.settings.hidden = !el.settings.hidden;
  el.menuButton.setAttribute("aria-expanded", String(!el.settings.hidden));
});
el.soundButton.addEventListener("click", toggleMusic);
el.muteButton.addEventListener("click", toggleMusic);
el.soundVolume.addEventListener("input", () =>
  music.setVolume(Number(el.soundVolume.value)),
);
el.retryButton.addEventListener("click", async () => {
  const action =
    game.pendingAction ??
    pendingAction(sessionStorage, game.state?.gameId, game.turn);
  try {
    if (!action) {
      await api("/api/retry", {
        method: "POST",
        body: JSON.stringify({
          turn: game.failedTurn || game.state?.turn || game.turn,
          gameId: game.state?.gameId,
        }),
      });
    } else {
      if (game.current?.turn === action.turn) game.current = null;
      await postAction(action);
      return;
    }
    clearProblem();
  } catch (cause) {
    problem(cause.message, true);
  } finally {
    game.submitting = false;
  }
});
el.restartButton.addEventListener("click", () => {
  game.creating = true;
  el.welcome.hidden = false;
  el.game.hidden = true;
  el.enterButton.hidden = true;
  el.startForm.hidden = false;
  el.notes.value = "";
  el.welcomeCopy.textContent =
    "Вернитесь в депо или задайте мир новой истории.";
  status("Можно начать новую историю.");
  el.notes.focus();
});
document.addEventListener(
  "pointerdown",
  () => {
    if (game.muted && !game.gate && !el.game.hidden) toggleMusic();
  },
  { once: true },
);
refresh();
window.setInterval(refresh, 3_000);

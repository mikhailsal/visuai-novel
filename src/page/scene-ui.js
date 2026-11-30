/* global Image, document */

export function createSceneUi(deps) {
  const art = createArtwork(deps);
  return {
    outcome: createOutcome(deps),
    showLine: createLineReader(deps, art.expression),
    stage: createStage(deps, art.render),
    updateState: (state) => updateState(deps, art.render, state),
  };
}

function createArtwork({ el, game }) {
  const placeName = (background, time) => {
    const name =
      game.state?.art?.places?.[background] ||
      background ||
      "Неизвестное место";
    const label = {
      dawn: "Рассвет",
      day: "День",
      dusk: "Сумерки",
      evening: "Вечер",
      morning: "Утро",
      night: "Ночь",
    }[time];
    return label ? `${name}. ${label}` : name;
  };
  const expression = () => {
    const line = game.current;
    const url =
      game.state?.art?.heroes?.[line?.data.speaker]?.[line?.data.expression];
    const hero = [...el.cast.querySelectorAll("img")].find(
      (image) => image.alt === line?.data.speaker,
    );
    if (url && hero) hero.src = url;
  };
  const render = () => {
    const data = game.stage;
    if (!data) return;
    el.location.textContent = placeName(data.background, data.time);
    const image =
      game.state?.art?.backgrounds?.[`${data.background}@${data.time}`];
    if (image) el.backdrop.src = image;
    else el.backdrop.removeAttribute("src");
    renderCast(el, game, data.cast || []);
    expression();
  };
  return { expression, render };
}

function renderCast(el, game, names) {
  el.cast.replaceChildren();
  names.forEach((name) => {
    const url = game.state?.art?.heroes?.[name]?.neutral;
    if (url) {
      const image = new Image();
      image.className = "hero";
      image.src = url;
      image.alt = name;
      el.cast.append(image);
    } else {
      const ghost = document.createElement("div");
      ghost.className = "hero placeholder";
      ghost.textContent = name;
      el.cast.append(ghost);
    }
  });
}

function updateState({ el, game, problem, status }, render, state) {
  game.state = state;
  document.title = `${state.title || "Визуальная новелла"} — визуальная новелла`;
  el.gameTitle.textContent = state.title || "Ночная смена";
  el.welcomeCopy.textContent = state.step || "История рождается по ходу игры.";
  el.turnLabel.textContent = `Ход ${state.turn || 1} из ${state.turnLimit || 40}`;
  el.promiseCount.textContent = `Обещания: ${state.openPromises || 0}`;
  el.startButton.textContent =
    state.phase === "error" ? "Повторить подготовку" : "Начать игру";
  updateArtStatus(el, state);
  render();
  if (state.phase === "playing") showPlaying(el, game, status);
  if (state.phase === "preparing")
    status(state.step || "Готовим первую сцену…");
  if (state.phase === "idle")
    status(state.step || "Можно начать новую историю.");
  if (state.phase === "error") showError(el, state, problem, status);
}

function updateArtStatus(el, state) {
  const pending = state.art?.pending || 0,
    failed = state.art?.failed || 0;
  el.artProgress.hidden = !pending && !failed;
  el.artProgress.textContent = failed
    ? `Не удалось дорисовать: ${failed}. Игра продолжается.`
    : `Дорисовываем мир: ${pending}`;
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

function showError(el, state, problem, status) {
  if (el.game.hidden)
    status(state.step || "Подготовка не удалась. Попробуйте ещё раз.", true);
  else problem(state.step || "История остановилась.", true);
}

function createStage({ el, enabled, game, music }, render) {
  return (event, keepLines = false) => {
    game.turn = event.turn;
    game.stage = event.data;
    if (!keepLines) {
      game.lines = [];
      game.current = null;
      game.choices = null;
      game.outcome = null;
    }
    el.outcome.hidden = true;
    el.choiceList.replaceChildren();
    enabled(false);
    render();
    music.selectLabels(event.data.music || []);
  };
}

function createLineReader({ el, game, saveCursor, timing }, expression) {
  return (line) => {
    game.awaitingContent = false;
    game.current = line;
    el.speaker.textContent = line.data.speaker || "Рассказчик";
    el.line.textContent = line.data.text;
    el.waiting.hidden = true;
    expression();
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

function createOutcome({ el, enabled, game, music, saveCursor }) {
  return (playSound = false) => {
    game.awaitingContent = false;
    el.outcomeText.textContent = game.outcome;
    el.outcome.hidden = false;
    el.waiting.hidden = true;
    enabled(false);
    saveCursor(true);
    if (playSound) music.cue("ending");
  };
}

export function elements() {
  const ids = [
    "answer",
    "answer-button",
    "answer-form",
    "art-progress",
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
    "mute-button",
    "notes",
    "outcome",
    "outcome-text",
    "prep-status",
    "promise-count",
    "player-quote",
    "restart-button",
    "retry-button",
    "settings",
    "sound-button",
    "sound-volume",
    "speaker",
    "start-button",
    "start-form",
    "story-panel",
    "turn-label",
    "waiting",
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

const pendingPrefix = "visual-novel.action:";

export function actionKey(gameId, turn) {
  return `${pendingPrefix}${gameId}:${turn}`;
}

export function rememberAction(storage, action) {
  storage.setItem(
    actionKey(action.gameId, action.turn),
    JSON.stringify(action),
  );
  return action;
}

export function pendingAction(storage, gameId, turn) {
  try {
    const value = storage.getItem(actionKey(gameId, turn));
    const action = value && JSON.parse(value);
    return action?.gameId === gameId && action?.turn === turn ? action : null;
  } catch {
    return null;
  }
}

export function pendingActions(storage, gameId) {
  const actions = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(`${pendingPrefix}${gameId}:`)) continue;
    try {
      const action = JSON.parse(storage.getItem(key));
      if (action?.gameId === gameId && Number.isInteger(action.turn))
        actions.push(action);
    } catch {
      storage.removeItem(key);
    }
  }
  return actions.sort((left, right) => right.turn - left.turn);
}

export function forgetAction(storage, action) {
  if (action) storage.removeItem(actionKey(action.gameId, action.turn));
}

export function actionWasReconciled(action, state) {
  return (
    action &&
    state.gameId === action.gameId &&
    Number.isInteger(state.turn) &&
    state.turn > action.turn
  );
}

export function readableIndex(events, eventId) {
  const turn = events.find((event) => event.id === eventId)?.turn;
  return events
    .filter(
      (event) =>
        event.turn === turn &&
        ["line", "reaction", "end"].includes(event.data?.kind),
    )
    .sort((left, right) => Number(left.id) - Number(right.id))
    .findIndex((event) => Number(event.id) === Number(eventId));
}

export function replayAfter(events) {
  return events.reduce(
    (last, event) => Math.max(last, Number(event.id) || 0),
    0,
  );
}

export function displayedTurn(stage, turn) {
  return stage?.turn ?? turn ?? 1;
}

// Actions belong beside the last readable card, not behind an extra advance.
// A terminal may arrive before or after that card, so keep this predicate free
// of delivery order and require both pieces to be present.
export function shouldRevealActions({
  choices,
  choicesTurn,
  current,
  lines,
  pendingStage,
  turn,
}) {
  const visibleTurn = pendingStage?.turn ?? turn ?? current?.turn;
  return (
    Array.isArray(choices) &&
    ["line", "reaction"].includes(current?.data?.kind) &&
    lines.length === 0 &&
    current.turn === visibleTurn &&
    (choicesTurn === undefined || choicesTurn === visibleTurn)
  );
}

// Whole scenes are delivered together. The only reader wait is the branch
// boundary after a submitted action or a stored reaction, while the next scene
// is being prepared.
export function shouldWaitForNextScene({ choices, current, outcome }) {
  return (
    choices === null &&
    outcome === null &&
    (!current || current.data?.kind === "reaction")
  );
}

export function readerKeyAction(event, state) {
  if (event.key === "Escape" && state.settingsVisible) return "close-settings";
  if (
    !state.gameVisible ||
    state.settingsVisible ||
    state.outcomeVisible ||
    event.target.closest(
      "button, textarea, input, select, [contenteditable], a[href]",
    )
  )
    return null;
  if (event.key === " " && !event.repeat) return "advance";
  if (/^[1-3]$/.test(event.key) && state.actionsUnlocked && state.choices)
    return Number(event.key) - 1;
  return null;
}

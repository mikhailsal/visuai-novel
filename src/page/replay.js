const pendingPrefix = "visual-novel.action:";

// Storage is a recovery aid, not a prerequisite for delivering an action.
// Browsers can deny sessionStorage entirely (privacy mode or a sandboxed
// embed), and an action still has an in-memory idempotency key for this page.
export function actionStorage() {
  try {
    return globalThis.sessionStorage;
  } catch {
    return null;
  }
}

function useStorage(storage, operation, fallback = null) {
  try {
    return storage ? operation(storage) : fallback;
  } catch {
    return fallback;
  }
}

function removeStoredAction(storage, key) {
  useStorage(storage, (store) => store.removeItem(key));
}

function storedAction(storage, key) {
  const value = useStorage(storage, (store) => store.getItem(key));
  try {
    return value && JSON.parse(value);
  } catch {
    removeStoredAction(storage, key);
    return null;
  }
}

export function actionKey(gameId, turn) {
  return `${pendingPrefix}${gameId}:${turn}`;
}

export function rememberAction(storage, action) {
  useStorage(storage, (store) =>
    store.setItem(
      actionKey(action.gameId, action.turn),
      JSON.stringify(action),
    ),
  );
  return action;
}

export function pendingAction(storage, gameId, turn) {
  const action = storedAction(storage, actionKey(gameId, turn));
  return action?.gameId === gameId && action?.turn === turn ? action : null;
}

export function pendingActions(storage, gameId) {
  const actions = [];
  const count = useStorage(storage, (store) => store.length, 0);
  for (let index = count - 1; index >= 0; index -= 1) {
    const key = useStorage(storage, (store) => store.key(index));
    if (!key?.startsWith(`${pendingPrefix}${gameId}:`)) continue;
    const action = storedAction(storage, key);
    if (action?.gameId === gameId && Number.isInteger(action.turn))
      actions.push(action);
  }
  return actions.sort((left, right) => right.turn - left.turn);
}

export function forgetAction(storage, action) {
  if (action)
    removeStoredAction(storage, actionKey(action.gameId, action.turn));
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

// Called on an empty reading queue. An API continuation can run out of
// available cards before its terminal event has arrived.
export function shouldWaitForNextScene({
  choices,
  current,
  outcome,
  failedTurn,
  state,
}) {
  const streaming =
    state?.streamContinuations === true &&
    current?.turn > 1 &&
    (!failedTurn || state.sceneTiming?.active?.turn === current.turn);
  return (
    choices === null &&
    outcome === null &&
    (!current || current.data?.kind === "reaction" || streaming)
  );
}

export function readerKeyAction(event, state) {
  if (event.key === "Escape" && state.settingsVisible) return "close-settings";
  if (!state.gameVisible || state.outcomeVisible) return null;
  const advance = event.key === " " && !event.repeat;
  if (advance && state.settingsVisible && event.target.closest("#menu-button"))
    return "advance";
  if (
    event.target.closest(
      "button, textarea, input, select, [contenteditable], a[href]",
    )
  )
    return null;
  if (advance) return "advance";
  if (
    !state.settingsVisible &&
    /^[1-3]$/.test(event.key) &&
    state.actionsUnlocked &&
    state.choices
  )
    return Number(event.key) - 1;
  return null;
}

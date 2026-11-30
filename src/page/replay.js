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

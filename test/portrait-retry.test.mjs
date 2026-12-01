import assert from "node:assert/strict";
import test from "node:test";
import { retryVisiblePortrait } from "../dist/server/portrait-retry.js";

test("portrait retry follows the read reaction and the subsequent location cut", () => {
  const row = (id, data) => ({ id, turn: 2, data });
  const place = {
    kind: "stage",
    background: "hall",
    time: "night",
    cast: ["Клавдия", "Вера"],
  };
  const state = {
    gameId: "save",
    turn: 2,
    cursor: { index: 0 },
    previousStage: { id: 1, turn: 1, data: place },
    previousCast: ["Клавдия"],
    events: [
      row(4, { kind: "reaction", speaker: "Рассказчик" }),
      row(5, { kind: "reaction", cast: [] }),
      row(6, place),
      row(7, { kind: "line", cast: ["Вера"] }),
      row(8, { kind: "line", cast: ["Клавдия", "Вера"] }),
    ],
  };
  const retried = [];
  const retry = (hero, cardId, turn = 2) =>
    retryVisiblePortrait(
      state,
      { gameId: "save", turn, hero, cardId },
      {
        retryPortrait: (name) => {
          retried.push(name);
          return true;
        },
      },
    );
  retry("Клавдия", 4);
  assert.throws(() => retry("Вера", 4));
  assert.throws(() => retry("Клавдия", 5));
  assert.throws(() => retry("Клавдия", 8));
  state.cursor.index = 1;
  retry("Вера", 7);
  assert.throws(() => retry("Клавдия", 7));
  assert.throws(() => retry("Клавдия", 4));
  assert.throws(() => retry("Вера", 7, 1));
  assert.deepEqual(retried, ["Клавдия", "Вера"]);
});

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StoryStore } from "../dist/store/index.js";
import { prepareTextChat } from "../dist/store/text-chat.js";

test("a legacy save starts with a frozen snapshot and compacts only at the history budget", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "text-chat-"));
  const path = join(root, "story.sqlite");
  let store = new StoryStore(path);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const game = store.createGame("game", 8, {
    notes: "",
    heroes: [],
    places: [],
    musicTags: [],
  });
  const opening = store.beginOpening(game.id).turn;
  complete(store, opening, "Previously played story.");
  const second = nextTurn(store, opening, "Continue in the hall.");
  const chat = prepareTextChat(store.database, second, "second prompt", "hall");
  assert.deepEqual(chat.history, []);
  assert.match(chat.references, /Previously played story/u);

  store.close();
  store = new StoryStore(path);
  assert.deepEqual(
    prepareTextChat(store.database, second, "changed retry", "changed card"),
    chat,
  );
  complete(store, second, "A clue in the hall.");
  const third = nextTurn(store, second, "Open the door.");
  const warm = prepareTextChat(store.database, third, "third prompt", "door");
  assert.equal(warm.references, chat.references);
  assert.match(warm.user, /Обновлённые карточки мира/u);
  assert.deepEqual(
    warm.history.map(({ role }) => role),
    ["user", "assistant"],
  );
  assert.equal(warm.history[0].content, chat.user);
  assert.match(warm.history[1].content, /A clue in the hall/u);

  complete(store, third, "An unusually long scene. " + "я".repeat(34_000));
  const fourth = nextTurn(store, third, "Follow the clue.");
  const compacted = prepareTextChat(
    store.database,
    fourth,
    "fourth prompt",
    "door",
  );
  assert.deepEqual(compacted.history, []);
  assert.notEqual(compacted.references, warm.references);
  assert.match(compacted.references, /An unusually long scene/u);
  complete(store, fourth, "After the door.");
  const fifth = nextTurn(store, fourth, "Keep going.");
  const following = prepareTextChat(
    store.database,
    fifth,
    "fifth prompt",
    "door",
  );
  assert.equal(following.references, compacted.references);
  assert.equal(following.history.length, 2);
  assert.equal(following.history[0].content, compacted.user);
});

function nextTurn(store, prior, action) {
  return store.acceptAction(
    prior.gameId,
    prior.id,
    { kind: "typed", text: action },
    action,
  ).turn;
}

function complete(store, turn, text) {
  const events = [
    {
      kind: "stage",
      background: "hall",
      time: "night",
      cast: [],
      music: [],
      request_image: null,
    },
    { kind: "line", speaker: "Рассказчик", text, expression: null },
    { kind: "choices", choices: [] },
    {
      kind: "memory",
      summary: "The scene happened.",
      facts: [],
      promises: [],
      resolved: [],
    },
  ];
  for (const event of events) store.appendStageEvent(turn.id, event);
  store.completeTurn(turn.id, null);
}

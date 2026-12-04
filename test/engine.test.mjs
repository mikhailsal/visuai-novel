import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StoryEngine } from "../dist/engine/index.js";
import { StoryStore } from "../dist/store/index.js";

const world = {
  notes: "Ночная смена в трамвайном депо.",
  heroes: [{ id: "vera", name: "Вера", poses: ["neutral", "warm"] }],
  places: [{ id: "depot", name: "Депо", times: ["night"] }],
  musicTags: ["rain"],
};

// Value: protects=a rebuilt writer receives the played reaction and the legacy visible cast;
// fails_when=the handoff omits the reaction or treats silent legacy roster members as visible;
// why_new=warm API handoff fixtures use explicit card casts and do not change writers;
// seam=none; no_claim=live model interpretation of the handoff.
test("Antigravity rebuild uses the played reaction and visible cast from an API save", async (t) => {
  const store = new StoryStore(":memory:");
  t.after(() => store.close());
  store.createGame("game", 2, {
    ...world,
    heroes: [
      ...world.heroes,
      { id: "semen", name: "Семён", poses: ["neutral"] },
    ],
  });
  const api = new StoryEngine(store, {
    reuseConversation: false,
    async *playTurn() {
      yield stage(["Вера", "Семён"]);
      yield* opening().slice(1);
    },
  });
  const first = api.startOpening("game");
  await api.waitForTurn(first.turnId);

  let handoff;
  const agy = new StoryEngine(store, {
    async *playTurn(context) {
      handoff = context.transition;
      yield* ending();
    },
  });
  const next = agy.submitTurn({
    gameId: "game",
    parentTurnId: first.turnId,
    input: { kind: "choice", choiceId: "1", label: "Помочь Вере" },
    idempotencyKey: "switch-writer",
  });
  await agy.waitForTurn(next.turnId);
  assert.equal(store.getGame("game").phase, "finished");
  assert.equal(handoff?.reaction[0]?.text, "Спасибо.");
  assert.deepEqual(handoff.cast, ["Вера"]);
});

test("choice effects are atomic, private, and idempotent", async (t) => {
  const fixture = await createFixture(t, [opening(), ending()]);
  const first = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(first.turnId);
  const initial = fixture.engine.readEvents("game");
  const choices = initial.find(({ data }) => data.kind === "choices");
  assert.deepEqual(choices?.data.choices, [
    { id: "1", label: "Помочь Вере" },
    { id: "2", label: "Уйти" },
    { id: "3", label: "Молчать" },
  ]);
  assert.equal(JSON.stringify(initial).includes("обещание"), false);

  const request = {
    gameId: "game",
    parentTurnId: first.turnId,
    input: { kind: "choice", choiceId: "1", label: "Помочь Вере" },
    idempotencyKey: "click-1",
  };
  const accepted = fixture.engine.submitTurn(request);
  await fixture.engine.waitForTurn(accepted.turnId);
  const duplicate = fixture.engine.submitTurn(request);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.turnId, accepted.turnId);
  assert.equal(fixture.staging.calls, 2);
  assert.equal(fixture.store.getGame("game").phase, "finished");
  assert.equal(
    fixture.store.database
      .prepare("SELECT COUNT(*) AS count FROM promises")
      .get().count,
    1,
  );
  assert.equal(
    fixture.store.database.prepare("SELECT state FROM promises").get().state,
    "kept",
  );
  assert.equal(
    fixture.engine
      .readEvents("game")
      .filter(({ data }) => data.kind === "reaction").length,
    1,
  );
});

test("a malformed early ending gets one repair without duplicate dialogue", async (t) => {
  const bad = [stage(), { kind: "end", outcome: "слишком рано" }];
  const repaired = [
    {
      kind: "line",
      speaker: "Вера",
      expression: "warm",
      text: "Повтор не виден.",
    },
    {
      kind: "line",
      speaker: "Вера",
      expression: "warm",
      text: "Вторая реплика ремонта.",
    },
    choices(),
    memory(),
  ];
  const fixture = await createFixture(t, [bad], [repaired]);
  const started = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(started.turnId);
  assert.equal(fixture.staging.repairs, 1);
  assert.equal(fixture.store.getGame("game").phase, "awaiting_action");
  assert.equal(
    fixture.engine.readEvents("game").filter(({ data }) => data.kind === "line")
      .length,
    2,
  );
  assert.equal(
    fixture.engine
      .readEvents("game")
      .filter(({ data }) => data.kind === "choices").length,
    1,
  );
});

test("a second incomplete response persists retry and resume finishes the same turn", async (t) => {
  const fixture = await createFixture(
    t,
    [[stage()]],
    [[], [choices(), memory()]],
  );
  const started = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(started.turnId);
  assert.equal(fixture.store.getGame("game").phase, "retry");
  assert.equal(fixture.engine.readEvents("game").at(-1)?.data.kind, "retry");
  const repeated = fixture.engine.startOpening("game");
  assert.deepEqual(repeated, {
    turnId: started.turnId,
    duplicate: true,
    status: "retry",
  });
  assert.equal(fixture.staging.calls, 1);

  const restarted = new StoryEngine(fixture.store, fixture.staging);
  const resumed = restarted.resume("game");
  assert.equal(resumed?.turnId, started.turnId);
  await restarted.waitForTurn(started.turnId);
  assert.equal(fixture.store.getGame("game").phase, "awaiting_action");
  assert.equal(
    restarted.readEvents("game").filter(({ data }) => data.kind === "stage")
      .length,
    1,
  );
});

test("finished games replay saved events and never call the narrator again", async (t) => {
  const fixture = await createFixture(
    t,
    [[stage(), { kind: "end", outcome: "Конец." }, memory()]],
    [],
    1,
  );
  const started = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(started.turnId);
  assert.equal(fixture.store.getGame("game").outcome, "Конец.");
  assert.equal(fixture.engine.startOpening("game").status, "complete");
  assert.equal(fixture.staging.calls, 1);
  assert.equal(fixture.engine.resume("game"), undefined);
  assert.throws(
    () =>
      fixture.engine.submitTurn({
        gameId: "game",
        parentTurnId: started.turnId,
        input: { kind: "typed", text: "ещё" },
        idempotencyKey: "late",
      }),
    /no longer current/,
  );
});

test("typed promises keep the visible parent cast without inventing recipients", async (t) => {
  const typedText = "Я лично отвезу документы Нине.";
  const fixture = await createFixture(
    t,
    [
      [
        stage(["Вера", "Семён"]),
        { ...line("Семён", "Я пойду."), cast: ["Вера", "Семён"] },
        { ...line("Рассказчик", "Семён вышел."), cast: ["Вера"] },
        choicesWithoutEffects(),
        memory(),
      ],
      [
        stage(["Семён"]),
        line("Семён", "Мы уже в другом месте."),
        { kind: "end", outcome: "Конец." },
        memory({
          promises: [
            { who: "игрок", to: "Нина", what: "отвезти документы" },
            { who: "Семён", to: "Вера", what: "вернуться к утру" },
          ],
        }),
      ],
    ],
    [],
    2,
  );
  const openingTurn = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(openingTurn.turnId);
  const typedTurn = fixture.engine.submitTurn({
    gameId: "game",
    parentTurnId: openingTurn.turnId,
    input: { kind: "typed", text: typedText },
    idempotencyKey: "typed-promise",
  });
  await fixture.engine.waitForTurn(typedTurn.turnId);

  assert.deepEqual(fixture.store.getTurn(typedTurn.turnId).input, {
    kind: "typed",
    text: typedText,
  });
  const promises = fixture.store.database
    .prepare(
      "SELECT turn_id, who, recipient, what, witnesses_json FROM promises ORDER BY id",
    )
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(promises, [
    {
      turn_id: typedTurn.turnId,
      who: "игрок",
      recipient: "Нина",
      what: "отвезти документы",
      witnesses_json: JSON.stringify(["Вера"]),
    },
    {
      turn_id: typedTurn.turnId,
      who: "Семён",
      recipient: "Вера",
      what: "вернуться к утру",
      witnesses_json: JSON.stringify(["Семён"]),
    },
  ]);
});

test("choice-memory echoes are scoped to the clicked turn", async (t) => {
  const fixture = await createFixture(
    t,
    [
      opening(),
      [
        stage(["Семён"]),
        line("Семён", "Я слышал обещание."),
        choicesWithoutEffects(),
        memory({
          promises: [{ who: "игрок", to: "Вера", what: "я займусь дворником" }],
        }),
      ],
      [
        stage(["Марина"]),
        line("Рассказчик", "Новое обязательство."),
        { kind: "end", outcome: "Конец." },
        memory({
          promises: [{ who: "игрок", to: "Вера", what: "починить вагон" }],
        }),
      ],
    ],
    [],
    3,
  );
  const openingTurn = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(openingTurn.turnId);
  const clickedTurn = fixture.engine.submitTurn({
    gameId: "game",
    parentTurnId: openingTurn.turnId,
    input: { kind: "choice", choiceId: "1", label: "Помочь Вере" },
    idempotencyKey: "clicked-promise",
  });
  await fixture.engine.waitForTurn(clickedTurn.turnId);
  const futureTurn = fixture.engine.submitTurn({
    gameId: "game",
    parentTurnId: clickedTurn.turnId,
    input: { kind: "choice", choiceId: "1", label: "Продолжить" },
    idempotencyKey: "future-promise",
  });
  await fixture.engine.waitForTurn(futureTurn.turnId);

  const promises = fixture.store.database
    .prepare(
      "SELECT turn_id, who, recipient, what FROM promises WHERE who = 'игрок' AND recipient = 'Вера' ORDER BY id",
    )
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(promises, [
    {
      turn_id: clickedTurn.turnId,
      who: "игрок",
      recipient: "Вера",
      what: "починить вагон",
    },
    {
      turn_id: futureTurn.turnId,
      who: "игрок",
      recipient: "Вера",
      what: "починить вагон",
    },
  ]);
});

test("two untagged memory promises survive a zero-effect choice", async (t) => {
  const fixture = await createFixture(t, [
    opening(),
    [
      stage(),
      line("Вера", "Запомню оба обещания."),
      { kind: "end", outcome: "Конец." },
      memory({
        promises: [
          { who: "игрок", to: "Вера", what: "принести инструменты" },
          { who: "игрок", to: "Вера", what: "вернуться к рассвету" },
        ],
      }),
    ],
  ]);
  const openingTurn = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(openingTurn.turnId);
  const selectedTurn = await choose(
    fixture,
    openingTurn.turnId,
    "Уйти",
    "two-memory-promises",
    "2",
  );
  assert.deepEqual(promisesForVera(fixture.store), [
    promiseRow(selectedTurn.turnId, "принести инструменты", ["Вера"]),
    promiseRow(selectedTurn.turnId, "вернуться к рассвету", ["Вера"]),
  ]);
});

test("independent choice-memory promises survive with card-level witnesses", async (t) => {
  const fixture = await createFixture(t, independentPromisePlays(), [], 3);
  const openingTurn = fixture.engine.startOpening("game");
  await fixture.engine.waitForTurn(openingTurn.turnId);
  const clickedTurn = await choose(
    fixture,
    openingTurn.turnId,
    "Помочь Вере",
    "clicked-independent-promise",
  );
  const futureTurn = await choose(
    fixture,
    clickedTurn.turnId,
    "Вернуться",
    "continued-independent-promise",
  );
  assert.deepEqual(promisesForVera(fixture.store), [
    promiseRow(clickedTurn.turnId, "починить вагон", ["Вера"]),
    promiseRow(clickedTurn.turnId, "принести инструменты", ["Вера", "Семён"]),
    promiseRow(futureTurn.turnId, "вернуться к рассвету", ["Вера", "Семён"]),
    promiseRow(futureTurn.turnId, "сохранить тайну", ["Марина"]),
  ]);
});

function promisesForVera(store) {
  return store.database
    .prepare(
      "SELECT turn_id, who, recipient, what, witnesses_json FROM promises WHERE who = 'игрок' AND recipient = 'Вера' ORDER BY id",
    )
    .all()
    .map((row) => ({ ...row }));
}

async function choose(
  fixture,
  parentTurnId,
  label,
  idempotencyKey,
  choiceId = "1",
) {
  const turn = fixture.engine.submitTurn({
    gameId: "game",
    parentTurnId,
    input: { kind: "choice", choiceId, label },
    idempotencyKey,
  });
  await fixture.engine.waitForTurn(turn.turnId);
  return turn;
}

function promiseRow(turnId, what, witnesses) {
  return {
    turn_id: turnId,
    who: "игрок",
    recipient: "Вера",
    what,
    witnesses_json: JSON.stringify(witnesses),
  };
}

async function createFixture(t, plays, repairs = [], totalTurns = 2) {
  const directory = await mkdtemp(join(tmpdir(), "visuai-engine-"));
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const staging = new FakeStaging(plays, repairs);
  const store = new StoryStore(join(directory, "game.sqlite"));
  store.createGame("game", totalTurns, world);
  t.after(() => store.close());
  return { engine: new StoryEngine(store, staging), store, staging };
}

class FakeStaging {
  calls = 0;
  repairs = 0;
  constructor(plays, repairs) {
    this.plays = plays;
    this.repairPlans = repairs;
  }
  async *playTurn() {
    this.calls += 1;
    yield* this.plays.shift() ?? [];
  }
  async *repairTurn() {
    this.repairs += 1;
    yield* this.repairPlans.shift() ?? [];
  }
}

function stage(cast = ["Вера"]) {
  return {
    kind: "stage",
    background: "depot",
    time: "night",
    cast,
    music: ["rain"],
    request_image: null,
  };
}
function choices() {
  return opening().at(-2);
}
function memory({ promises = [] } = {}) {
  return {
    kind: "memory",
    summary: "Память",
    facts: [],
    promises,
    resolved: [],
  };
}
function line(speaker, text) {
  return { kind: "line", speaker, expression: "warm", text };
}
function choicesWithoutEffects() {
  return {
    kind: "choices",
    choices: ["Продолжить", "Подождать", "Уйти"].map((label) => ({
      label,
      reaction: [],
      effects: { facts: [], promises: [] },
    })),
  };
}
function continuationChoices() {
  return {
    kind: "choices",
    choices: [
      {
        label: "Вернуться",
        reaction: [],
        effects: {
          facts: [],
          promises: [
            { who: "игрок", to: "Вера", what: "вернуться к рассвету" },
          ],
        },
      },
      ...choicesWithoutEffects().choices.slice(1),
    ],
  };
}
function independentPromisePlays() {
  return [
    openingWithCardCast(),
    [
      stage(["Вера", "Семён"]),
      line("Семён", "Я слышал обещание."),
      continuationChoices(),
      memory({
        promises: [
          { who: "игрок", to: "Вера", what: "починить вагон" },
          {
            who: "игрок",
            to: "Вера",
            what: "принести инструменты",
            independent: true,
          },
        ],
      }),
    ],
    [
      stage(["Марина"]),
      line("Рассказчик", "Новое обязательство."),
      { kind: "end", outcome: "Конец." },
      memory({
        promises: [
          { who: "игрок", to: "Вера", what: "вернуться к рассвету" },
          {
            who: "игрок",
            to: "Вера",
            what: "сохранить тайну",
            independent: true,
          },
        ],
      }),
    ],
  ];
}
function ending() {
  return [
    stage(),
    { kind: "end", outcome: "Конец." },
    { ...memory(), resolved: [{ id: "p1", state: "kept" }] },
  ];
}
function opening() {
  return [
    stage(),
    { kind: "line", speaker: "Вера", expression: "warm", text: "Я здесь." },
    {
      kind: "choices",
      choices: [
        {
          label: "Помочь Вере",
          reaction: [{ speaker: "Вера", expression: "warm", text: "Спасибо." }],
          effects: {
            facts: ["Вера доверяет игроку."],
            promises: [{ who: "игрок", to: "Вера", what: "починить вагон" }],
          },
        },
        { label: "Уйти", reaction: [], effects: { facts: [], promises: [] } },
        {
          label: "Молчать",
          reaction: [],
          effects: { facts: [], promises: [] },
        },
      ],
    },
    memory(),
  ];
}
function openingWithCardCast() {
  const events = opening();
  events[0] = stage(["Вера", "Семён"]);
  events[1] = { ...events[1], cast: ["Вера"] };
  return events;
}

test("a reopened SQLite draft keeps private choices for repair without publishing them early", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "novel-tail-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "save.sqlite");
  let store = new StoryStore(file);
  store.createGame("game", 2, world);
  const turn = store.beginOpening("game").turn;
  for (const event of opening().filter((e) => e.kind !== "memory"))
    store.appendStageEvent(turn.id, event);
  store.close();
  store = new StoryStore(file);
  t.after(() => store.close());
  const draft = store.getDraft(turn.id);
  assert.equal(draft.events.at(-1).kind, "choices");
  assert.equal(
    store.getPublicEvents("game").some((e) => e.data.kind === "choices"),
    false,
  );
  const staging = {
    playTurn() {
      assert.fail("The durable prefix must not be rewritten");
    },
    async *repairTurn(ctx) {
      assert.deepEqual(ctx.draft, draft);
      yield memory();
    },
  };
  const engine = new StoryEngine(store, staging);
  engine.resume("game");
  await engine.waitForIdle();
  assert.equal(store.getGame("game").phase, "awaiting_action");
  assert.equal(
    store.getPublicEvents("game").filter((e) => e.data.kind === "choices")
      .length,
    1,
  );
});

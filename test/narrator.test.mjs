import assert from "node:assert/strict";
import test from "node:test";

import { buildRebuildContext } from "../dist/memory/index.js";
import { AgyNarrator, turnPrompt } from "../dist/narrator/index.js";
import {
  parseTurn,
  ProtocolError,
  protocolWorld,
} from "../dist/protocol/index.js";
import { prepareStory, prepareWorld } from "../dist/prep/index.js";
import { AgyWriter } from "../dist/writers/index.js";

const world = {
  notes: "Ночная смена в депо.",
  heroes: [
    { id: "vera", name: "Вера", poses: ["neutral", "tired"] },
    { id: "semen", name: "Семён", poses: ["neutral", "warm"] },
  ],
  places: [{ id: "depot", name: "Депо", times: ["night"] }],
  musicTags: ["дождь"],
};

function scene({ memory = true, lineCount = 8 } = {}) {
  const lines = Array.from({ length: lineCount }, (_, index) =>
    JSON.stringify({
      kind: "line",
      speaker: index % 2 ? "Вера" : "Рассказчик",
      expression: index % 2 ? "tired" : null,
      text: `Реплика ${index + 1}`,
    }),
  );
  const events = [
    JSON.stringify({
      kind: "stage",
      background: "depot",
      time: "night",
      cast: ["Вера"],
      music: ["дождь"],
      request_image: null,
    }),
    ...lines,
    JSON.stringify({ kind: "choices", choices: choices() }),
  ];
  if (memory) events.push(JSON.stringify(memoryEvent()));
  return `${events.join("\n")}\n`;
}

function choices() {
  return ["Поговорить", "Уйти", "Подождать"].map((label) => ({
    label,
    reaction: [{ speaker: "Вера", expression: "neutral", text: "Ладно." }],
    effects: { facts: [], promises: [] },
  }));
}

function memoryEvent() {
  return {
    kind: "memory",
    summary: "Игрок встретил Веру.",
    facts: [],
    promises: [],
    resolved: [],
  };
}

async function* chunks(text) {
  for (let index = 0; index < text.length; index += 31)
    yield text.slice(index, index + 31);
}

test("protocol normalizes fallbacks and requires memory", async () => {
  const parsed = await parseTurn(chunks(scene()), protocolWorld(world), false);
  assert.equal(parsed.events.filter(({ kind }) => kind === "line").length, 8);
  assert.equal(parsed.events.at(-1)?.kind, "memory");
  await assert.rejects(
    parseTurn(chunks(scene({ memory: false })), protocolWorld(world), false),
    ProtocolError,
  );
  for (const lineCount of [1, 12]) {
    const accepted = await parseTurn(
      chunks(scene({ lineCount })),
      protocolWorld(world),
      false,
    );
    assert.equal(
      accepted.events.filter(({ kind }) => kind === "line").length,
      lineCount,
    );
  }
});

test("protocol preserves an explicitly independent memory promise", async () => {
  const rows = scene().split("\n");
  const memoryIndex = rows.length - 2;
  const memory = JSON.parse(rows[memoryIndex]);
  memory.promises = [
    {
      who: "игрок",
      to: "Вера",
      what: "принести инструменты",
      independent: true,
    },
  ];
  rows[memoryIndex] = JSON.stringify(memory);
  const parsed = await parseTurn(
    chunks(rows.join("\n")),
    protocolWorld(world),
    false,
  );
  assert.deepEqual(parsed.events.at(-1)?.promises, memory.promises);
});

test("protocol preserves optional per-card casts and normalizes present casts", async () => {
  const rows = scene().split("\n");
  const firstLine = JSON.parse(rows[1]);
  firstLine.cast = ["Вера", "Новый", "Вера"];
  rows[1] = JSON.stringify(firstLine);
  const terminal = JSON.parse(rows[9]);
  terminal.choices[0].reaction[0].cast = [];
  terminal.choices[1].reaction[0].speaker = "Голос за кадром";
  terminal.choices[1].reaction[0].cast = ["Вера", "Вера"];
  rows[9] = JSON.stringify(terminal);

  const parsed = await parseTurn(
    chunks(rows.join("\n")),
    protocolWorld(world),
    false,
  );
  const lines = parsed.events.filter(({ kind }) => kind === "line");
  assert.deepEqual(lines[0].cast, ["Вера", "Новый"]);
  assert.equal("cast" in lines[1], false);
  const reactions = parsed.events.find(
    ({ kind }) => kind === "choices",
  ).choices;
  assert.deepEqual(reactions[0].reaction[0].cast, []);
  assert.equal(reactions[1].reaction[0].speaker, "Голос за кадром");
  assert.deepEqual(reactions[1].reaction[0].cast, ["Вера"]);
  assert.equal("cast" in reactions[2].reaction[0], false);
});

test("protocol keeps only valid optional speech metadata on lines and reactions", async () => {
  const rows = scene().split("\n");
  const firstLine = JSON.parse(rows[1]);
  firstLine.text = "Стой, не уходи.";
  firstLine.speech = {
    style: "quietly, with urgency",
    cues: [{ before: "не уходи", tag: "sigh" }],
  };
  rows[1] = JSON.stringify(firstLine);
  const terminal = JSON.parse(rows[9]);
  terminal.choices[0].reaction[0].text = "Да, подожду.";
  terminal.choices[0].reaction[0].speech = {
    style: "<em>invalid</em>",
    cues: [{ before: "Да", tag: "breath" }],
  };
  terminal.choices[1].reaction[0].speech = {
    style: "too many cues",
    cues: [
      { before: "Ладно", tag: "sigh" },
      { before: ".", tag: "gasp" },
    ],
  };
  terminal.choices[2].reaction[0].speech = {
    style: "x".repeat(121),
    cues: [{ before: "Ладно", tag: "whisper" }],
  };
  rows[9] = JSON.stringify(terminal);

  const parsed = await parseTurn(
    chunks(rows.join("\n")),
    protocolWorld(world),
    false,
  );
  const lines = parsed.events.filter(({ kind }) => kind === "line");
  assert.deepEqual(lines[0].speech, firstLine.speech);
  const reactions = parsed.events.find(
    ({ kind }) => kind === "choices",
  ).choices;
  assert.deepEqual(reactions[0].reaction[0].speech, {
    cues: [{ before: "Да", tag: "breath" }],
  });
  assert.deepEqual(reactions[1].reaction[0].speech, {
    style: "too many cues",
  });
  assert.equal("speech" in reactions[2].reaction[0], false);
});

test("protocol accepts an offstage portrait before dialogue, including a known repeat", async () => {
  const rows = scene().split("\n");
  rows.splice(
    1,
    0,
    JSON.stringify({
      kind: "portrait",
      name: "Михалыч",
      look: "Седой слесарь в потёртом свитере.",
    }),
  );
  const parsed = await parseTurn(
    chunks(rows.join("\n")),
    protocolWorld(world),
    false,
  );
  assert.deepEqual(parsed.events[1], {
    kind: "portrait",
    name: "Михалыч",
    look: "Седой слесарь в потёртом свитере.",
  });

  const repeated = rows.join("\n").replace("Михалыч", "Вера");
  const known = await parseTurn(chunks(repeated), protocolWorld(world), false);
  assert.equal(known.events[1]?.kind, "portrait");
});

test("protocol keeps a bounded altered background alongside a legacy hero request", async () => {
  const altered = scene().replace(
    '"request_image":null',
    '"request_image":{"kind":"hero","name":"Михалыч","look":"седой слесарь"},"background_look":"Депо затоплено дождевой водой, аварийный свет мигает."',
  );
  const parsed = await parseTurn(chunks(altered), protocolWorld(world), false);
  const stage = parsed.events[0];
  assert.equal(stage?.kind, "stage");
  assert.deepEqual(stage?.request_image, {
    kind: "hero",
    name: "Михалыч",
    look: "седой слесарь",
  });
  assert.equal(
    stage?.kind === "stage" ? stage.background_look : undefined,
    "Депо затоплено дождевой водой, аварийный свет мигает.",
  );

  const canonical = await parseTurn(
    chunks(scene()),
    protocolWorld(world),
    false,
  );
  const canonicalStage = canonical.events[0];
  assert.equal(
    canonicalStage?.kind === "stage" && "background_look" in canonicalStage,
    false,
  );
});

test("engine-owned repair completes an incomplete ending without replaying lines", async () => {
  const writer = fakeWriter([
    scene({ memory: false }),
    `${JSON.stringify(memoryEvent())}\n`,
  ]);
  const narrator = new AgyNarrator({ writer });
  const events = [];
  await assert.rejects(async () => {
    for await (const event of narrator.playTurn(context(), { kind: "opening" }))
      events.push(event);
  });
  for await (const event of narrator.repairTurn(context(), "missing memory"))
    events.push(event);
  assert.equal(events.filter(({ kind }) => kind === "line").length, 8);
  assert.equal(events.filter(({ kind }) => kind === "memory").length, 1);
  assert.equal(writer.prompts.length, 2);
});

test("speech directions are opt-in system rules for new and repair sessions", async () => {
  const plainWriter = fakeWriter([scene()]);
  await consume(
    new AgyNarrator({ writer: plainWriter, system: "custom rules" }).playTurn(
      context(),
      { kind: "opening" },
    ),
  );
  assert.equal(plainWriter.opens[0].system, "custom rules");

  const writer = fakeWriter([
    scene({ memory: false }),
    `${JSON.stringify(memoryEvent())}\n`,
  ]);
  const narrator = new AgyNarrator({
    writer,
    system: "custom rules",
    speech: true,
  });
  const events = [];
  await assert.rejects(async () => {
    for await (const event of narrator.playTurn(context(), { kind: "opening" }))
      events.push(event);
  });
  await collect(narrator.repairTurn(context(), "missing memory"));
  assert.match(writer.opens[0].system, /speech/u);
  assert.match(writer.opens[0].system, /choice\.reaction/u);
  assert.equal(writer.opens.length, 1);
});

// Value: protects=warm agy repair preserves the playable prefix and appends its tail;
// fails_when=repair replays the prefix, omits the tail, or opens another conversation;
// why_new=opening repair and cold draft tests cannot detect warm continuation regressions;
// seam=none; no_claim=provider output quality (recorded response strings).
test("a warm narrator repairs a continuation after the saved dialogue", async () => {
  const [stage, first, second, third, fourth, ...ending] = scene()
    .trim()
    .split("\n");
  const prefix = [stage, first, second, first, third];
  const withNewCast = JSON.stringify({ ...JSON.parse(third), cast: [] });
  const portrait = JSON.stringify({
    kind: "portrait",
    name: "Семён",
    look: "Мокрое пальто.",
  });
  const cases = [
    { replay: [first, third], tail: [fourth] },
    { replay: [first, portrait, third], tail: [fourth], added: [portrait] },
    { replay: [], tail: [first, fourth] },
    { replay: [], tail: [withNewCast, fourth] },
  ];
  const input = { kind: "typed", text: "Продолжаю." };
  const turn = { ...context(), turnNumber: 2, totalTurns: 3 };
  for (const { replay, tail, added = [] } of cases) {
    const writer = fakeWriter([
      prefix.join("\n") + "\n",
      [...replay, ...tail, ...ending].join("\n") + "\n",
    ]);
    const narrator = new AgyNarrator({ writer });
    const events = [];
    await assert.rejects(async () => {
      for await (const event of narrator.playTurn(turn, input))
        events.push(event);
    }, ProtocolError);
    const repair = await collect(
      narrator.repairTurn(
        { ...turn, draft: { input, events } },
        "missing tail",
      ),
    );
    const expected = await parseTurn(
      chunks([...prefix, ...added, ...tail, ...ending].join("\n")),
      protocolWorld(world),
      false,
    );
    assert.deepEqual([...events, ...repair], expected.events);
    assert.equal(writer.opens.length, 1);
    assert.ok(writer.prompts[1].includes(JSON.stringify(events.at(-1))));
  }
});

test("a reopened narrator sees the real saved prefix when completing memory", async () => {
  const writer = fakeWriter([JSON.stringify(memoryEvent()) + "\n"]);
  const parsed = await parseTurn(chunks(scene()), protocolWorld(world), false);
  const prefix = parsed.events.filter((e) => e.kind !== "memory");
  const contextWithDraft = {
    ...context(),
    draft: { input: { kind: "opening" }, events: prefix },
  };
  const events = await collect(
    new AgyNarrator({ writer }).repairTurn(contextWithDraft, "missing memory"),
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    ["memory"],
  );
  assert.ok(writer.prompts[0].includes(JSON.stringify(prefix[1])));
});

test("fresh narrators repair durable drafts before, during, and after a scene", async () => {
  const writer = fakeWriter([
    scene(),
    scene(),
    `${JSON.stringify(memoryEvent())}\n`,
  ]);
  const full = await parseTurn(chunks(scene()), protocolWorld(world), false);
  const stageOnly = full.events.filter(({ kind }) => kind === "stage");
  const withoutMemory = full.events.filter(({ kind }) => kind !== "memory");
  const drafts = [stageOnly, [], withoutMemory];

  for (const events of drafts) {
    const narrator = new AgyNarrator({ writer });
    const repaired = await collect(
      narrator.repairTurn(
        {
          ...context(),
          rebuild: "Долговечная память",
          draft: { input: { kind: "opening" }, events },
        },
        "Continue with only the missing memory event.",
      ),
    );
    assert.equal(repaired.at(-1)?.kind, "memory");
  }
  assert.equal(writer.opens.length, 3);
  assert.match(writer.prompts[0], /Долговечная память/u);
});

test("rebuild context carries only played text and not unplayed reactions", () => {
  const rebuilt = buildRebuildContext({
    foundation: "Мир депо",
    openPromises: [],
    facts: [],
    chronicle: [],
    turns: [
      {
        number: 2,
        player: "выбрал чай",
        summary: "Игрок остался",
        lines: [{ speaker: "Вера", text: "Пей." }],
      },
    ],
  });
  assert.match(rebuilt, /выбрал чай/);
  assert.doesNotMatch(rebuilt, /несыгранная реакция/);
});

test("warm turns omit foundation while rebuilds carry secret and witnesses", () => {
  const turn = {
    ...context(),
    world: {
      ...world,
      story: {
        notes: "",
        opening: "Депо",
        secret: "Секрет",
        knownBy: ["Вера"],
        outcomes: [],
      },
    },
    openPromises: [
      {
        id: "p1",
        who: "игрок",
        to: "Вера",
        what: "починить вагон",
        witnesses: ["Вера", "Семён"],
      },
    ],
  };
  const warm = turnPrompt(turn, { kind: "typed", text: "Иду к вагону." });
  assert.doesNotMatch(warm, /Ночная смена в депо|Секрет/u);
  const rebuilt = turnPrompt(
    { ...turn, rebuild: "Основа: Ночная смена в депо. Секрет" },
    { kind: "typed", text: "Иду к вагону." },
  );
  assert.match(rebuilt, /Основа: Ночная смена в депо/u);
  assert.match(rebuilt, /Секрет/u);
  assert.match(rebuilt, /свидетели: Вера, Семён/u);
});

test("recovered and rebuilt turns receive compact visual cards", () => {
  const visualWorld = {
    ...world,
    style: "акварель",
    heroes: [{ ...world.heroes[0], look: "жёлтый дождевик" }],
    places: [{ ...world.places[0], look: "кирпичный ангар под дождём" }],
  };
  const recovered = turnPrompt(
    {
      ...context(),
      world: visualWorld,
      session: { conversationId: "saved", completedTurn: 1 },
    },
    { kind: "typed", text: "Жду." },
    true,
  );
  assert.match(recovered, /жёлтый дождевик/u);
  assert.match(recovered, /кирпичный ангар/u);

  const rebuilt = turnPrompt(
    { ...context(), world: visualWorld, rebuild: "Долговечная память" },
    { kind: "typed", text: "Жду." },
  );
  assert.match(rebuilt, /Стиль изображений: акварель/u);
  assert.match(rebuilt, /Визуальные карточки героев/u);
});

test("preparation validates generated world and story", async () => {
  const preparedWorld = {
    style: "акварель",
    heroes: [
      {
        name: "Вера",
        look: "куртка",
        speech: "прямо",
        samples: ["Да."],
        wants: "домой",
        poses: ["neutral", "a", "b", "c", "d", "e"],
      },
    ],
    places: ["depot", "gate", "yard", "workshop", "roof", "office"].map(
      (id) => ({ id, name: id, look: "цех", times: ["night"] }),
    ),
  };
  const preparedStory = {
    secret: [
      { fact: "Один", known_by: ["Вера"] },
      { fact: "Два", known_by: [] },
      { fact: "Три", known_by: ["Вера"] },
    ],
    opening: {
      place: "depot",
      time: "night",
      cast: ["Вера"],
      situation: "Начало",
    },
  };
  const writer = fakeWriter([
    JSON.stringify({}),
    JSON.stringify(preparedWorld),
    JSON.stringify(preparedStory),
  ]);
  const result = await prepareWorld("Заметки", writer);
  const story = await prepareStory("Заметки", result, writer);
  assert.equal(result.heroes[0].id, "hero-1-character");
  assert.equal(story.opening.place, "depot");
});

test("writer reports an unavailable agy executable", async () => {
  const writer = new AgyWriter({ command: "/definitely/missing/agy" });
  await assert.rejects(writer.open({ system: "test" }), /could not start/);
});

test("narrator persists, resumes, and rebuilds a session at a turn boundary", async () => {
  const writer = fakeWriter([scene(), scene(), scene(), scene()]);
  const narrator = new AgyNarrator({ writer });
  await consume(narrator.playTurn(context(), { kind: "opening" }));
  const snapshot = narrator.sessionState(context());
  assert.deepEqual(snapshot, {
    conversationId: "fake",
    completedTurn: 1,
    tokenCount: 1,
  });
  const resumed = {
    ...context(),
    turnNumber: 2,
    totalTurns: 3,
    session: snapshot,
  };
  await consume(narrator.playTurn(resumed, { kind: "typed", text: "Жду." }));
  assert.equal(writer.opens.length, 1);
  await narrator.close("game-1");
  const reopenedNarrator = new AgyNarrator({ writer });
  const updatedWorld = { ...world, musicTags: [...world.musicTags, "доверие"] };
  await consume(
    reopenedNarrator.playTurn(
      { ...resumed, world: updatedWorld },
      { kind: "typed", text: "Жду." },
    ),
  );
  assert.equal(writer.opens[1].conversationId, "fake");
  assert.match(writer.prompts.at(-1), /Метки музыки: дождь, доверие/u);
  const rebuilt = {
    ...context(),
    turnNumber: 2,
    totalTurns: 3,
    world: updatedWorld,
    rebuild: "Долговечная память: только сыгранные события.",
  };
  await consume(
    reopenedNarrator.playTurn(rebuilt, { kind: "typed", text: "Иду." }),
  );
  assert.equal(writer.opens[2].conversationId, undefined);
  assert.match(writer.prompts.at(-1), /^Долговечная память/u);
  assert.match(writer.prompts.at(-1), /Метки музыки: дождь, доверие/u);
});

test("world preparation can repair an ambiguous cast in one turn", async () => {
  const ambiguous = preparedWorld();
  ambiguous.heroes.push({ ...ambiguous.heroes[0] });
  const writer = fakeWriter([
    JSON.stringify(ambiguous),
    JSON.stringify(preparedWorld()),
  ]);
  const world = await prepareWorld("Заметки", writer);
  assert.equal(world.heroes.length, 1);
  assert.match(writer.prompts[1], /unique/);
  assert.equal(writer.opens.length, 1);
});

function context() {
  return {
    gameId: "game-1",
    turnNumber: 1,
    totalTurns: 2,
    world,
    openPromises: [],
  };
}

async function consume(events) {
  await collect(events);
}

async function collect(events) {
  const received = [];
  for await (const event of events) received.push(event);
  return received;
}

function preparedWorld() {
  return {
    style: "акварель",
    heroes: [
      {
        name: "Вера",
        look: "куртка",
        speech: "прямо",
        samples: ["Да."],
        wants: "домой",
        poses: ["neutral", "a", "b", "c", "d", "e"],
      },
    ],
    places: ["depot", "gate", "yard", "workshop", "roof", "office"].map(
      (id) => ({ id, name: id, look: "цех", times: ["night"] }),
    ),
  };
}

function fakeWriter(responses) {
  const prompts = [];
  const opens = [];
  let response = 0;
  return {
    prompts,
    opens,
    async open(options) {
      opens.push(options);
      return {
        conversationId: "fake",
        contextTokens: 1,
        async *send(prompt) {
          prompts.push(prompt);
          yield responses[response++] ?? "";
        },
        async close() {},
      };
    },
  };
}

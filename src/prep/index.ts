import { TextApiError, type Writer } from "../writers/index.js";

export type Hero = {
  id: string;
  name: string;
  look: string;
  speech: string;
  samples: string[];
  wants: string;
  poses: string[];
};

export type Place = {
  id: string;
  name: string;
  look: string;
  times: string[];
};

export type World = { style: string; heroes: Hero[]; places: Place[] };

export type SecretFact = { fact: string; known_by: string[] };
export type Opening = {
  place: string;
  time: string;
  cast: string[];
  situation: string;
};
export type Story = { secret: SecretFact[]; opening: Opening };

export async function prepareWorld(
  notes: string,
  writer: Writer,
): Promise<World> {
  return askValidated(
    writer,
    WORLD_RULES,
    `Заметки автора:\n${notes}\nПодготовь мир.`,
    parseWorld,
  );
}

export async function prepareStory(
  notes: string,
  world: World,
  writer: Writer,
): Promise<Story> {
  const prompt = `Заметки автора:\n${notes}\nГерои:\n${heroCards(world)}\n\nГотовые места:\n${placeCards(world)}\n\nПодготовь историю.`;
  return askValidated(writer, STORY_RULES, prompt, (value) =>
    parseStory(value, world),
  );
}

export function heroCards(world: World): string {
  return world.heroes
    .map(
      (hero) =>
        `- ${hero.name}. Внешность для художника: ${hero.look} Речь: ${hero.speech} Образцы: ${hero.samples.join(" / ")} Хочет: ${hero.wants} Позы: ${hero.poses.join(", ")}`,
    )
    .join("\n");
}

export function placeCards(world: World): string {
  return world.places
    .map(
      (place) =>
        `- ${place.id}: ${place.name} (${place.times.join(", ")}). Вид для художника: ${place.look}`,
    )
    .join("\n");
}

async function askValidated<T>(
  writer: Writer,
  system: string,
  prompt: string,
  validate: (value: unknown) => T,
): Promise<T> {
  const session = await writer.open({ system });
  try {
    try {
      return validate(await collectJson(session.send(prompt)));
    } catch (error) {
      if (error instanceof TextApiError) throw error;
      const reason =
        error instanceof Error ? error.message : "invalid response";
      const repair = `Ошибка проверки: ${reason}. Исправь её и верни полный JSON-объект без пояснений.`;
      try {
        return validate(await collectJson(session.send(repair)));
      } catch (retryError) {
        if (retryError instanceof TextApiError) throw retryError;
        throw new Error("preparation remained invalid after one repair", {
          cause: retryError,
        });
      }
    }
  } finally {
    await session.close();
  }
}

async function collectJson(chunks: AsyncIterable<string>): Promise<unknown> {
  let output = "";
  for await (const chunk of chunks) output += chunk;
  return parseJson(output);
}

function parseWorld(value: unknown): World {
  const source = record(value, "world");
  const heroes = array(source.heroes, "world.heroes").map((hero, index) =>
    parseHero(hero, index),
  );
  const places = array(source.places, "world.places").map(parsePlace);
  if (
    !text(source.style) ||
    heroes.length === 0 ||
    places.length < 6 ||
    places.length > 10
  ) {
    throw new Error("world must have a style, heroes, and 6 to 10 places");
  }
  if (
    new Set(heroes.map((h) => h.id)).size !== heroes.length ||
    new Set(heroes.map((h) => h.name)).size !== heroes.length ||
    new Set(places.map((p) => p.id)).size !== places.length
  )
    throw new Error("Hero names, hero IDs and place IDs must each be unique.");
  return { style: source.style, heroes, places };
}

function parseHero(value: unknown, index: number): Hero {
  const source = record(value, "hero");
  const name = requiredText(source.name, "hero.name");
  const poses = strings(source.poses, "hero.poses");
  if (
    poses.length !== 6 ||
    new Set(poses).size !== 6 ||
    poses[0] !== "neutral"
  ) {
    throw new Error(`hero ${name} must have six poses beginning with neutral`);
  }
  return {
    id: optionalId(source.id, name, index),
    name,
    look: requiredText(source.look, "hero.look"),
    speech: requiredText(source.speech, "hero.speech"),
    samples: strings(source.samples, "hero.samples"),
    wants: requiredText(source.wants, "hero.wants"),
    poses,
  };
}

function parsePlace(value: unknown): Place {
  const source = record(value, "place");
  const times = strings(source.times, "place.times");
  if (!times.length || new Set(times).size !== times.length)
    throw new Error("A place needs distinct times of day.");
  return {
    id: requiredId(source.id, "place.id"),
    name: requiredText(source.name, "place.name"),
    look: requiredText(source.look, "place.look"),
    times,
  };
}

function parseStory(value: unknown, world: World): Story {
  const source = record(value, "story");
  const secret = array(source.secret, "story.secret").map((item) => {
    const fact = record(item, "story.secret item");
    const knownBy = strings(fact.known_by, "secret.known_by");
    assertKnownHeroes(knownBy, world, "secret.known_by");
    return { fact: requiredText(fact.fact, "secret.fact"), known_by: knownBy };
  });
  if (secret.length < 3 || secret.length > 5)
    throw new Error("story needs 3 to 5 secret facts");
  const opening = record(source.opening, "story.opening");
  const place = requiredText(opening.place, "opening.place");
  const foundPlace = world.places.find(({ id }) => id === place);
  if (foundPlace === undefined)
    throw new Error("opening.place is not a world place");
  const time = requiredText(opening.time, "opening.time");
  if (!foundPlace.times.includes(time))
    throw new Error("opening.time is not available at this place");
  const cast = strings(opening.cast, "opening.cast");
  assertKnownHeroes(cast, world, "opening.cast");
  return {
    secret,
    opening: {
      place,
      time,
      cast,
      situation: requiredText(opening.situation, "opening.situation"),
    },
  };
}

function parseJson(raw: string): unknown {
  const body = raw
    .trim()
    .replace(/^```(?:json)?\s*/u, "")
    .replace(/\s*```$/u, "");
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error(
      `writer did not return JSON: ${error instanceof Error ? error.message : "unknown error"}`,
      { cause: error },
    );
  }
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  return value;
}

function strings(value: unknown, name: string): string[] {
  return array(value, name).map((item) => requiredText(item, name));
}

function requiredText(value: unknown, name: string): string {
  if (!text(value)) throw new Error(`${name} must be a non-empty string`);
  return value;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function requiredId(value: unknown, name: string): string {
  const id = requiredText(value, name);
  if (!/^[a-z][a-z0-9_-]*$/u.test(id))
    throw new Error(`${name} must be a Latin identifier`);
  return id;
}

function optionalId(value: unknown, name: string, index: number): string {
  return value === undefined
    ? `hero-${String(index + 1)}-${slug(name)}`
    : requiredId(value, "hero.id");
}

function slug(value: string): string {
  const latin = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");
  return latin || "character";
}

function assertKnownHeroes(names: string[], world: World, field: string): void {
  const known = new Set(world.heroes.map(({ name }) => name));
  if (names.some((name) => !known.has(name)))
    throw new Error(`${field} contains an unknown hero`);
}

const JSON_ONLY =
  "Отвечай только одним объектом JSON, без пояснений и без ограждения кодом.";
const WORLD_RULES = `Ты готовишь мир визуальной новеллы по заметкам автора. Сцены и диалоги не пиши. ${JSON_ONLY}
Формат: {"style":"одна строка: стиль всех картинок","heroes":[{"id":"латинский id","name":"имя","look":"внешность для художника","speech":"манера речи","samples":["две-три реплики"],"wants":"чего хочет","poses":["neutral","ещё пять поз"]}],"places":[{"id":"латиницей","name":"название","look":"описание для художника","times":["время суток"]}]}
Правила: героев бери из заметок, игрока не описывай; у каждого героя ровно 6 поз, первая neutral; мест от 6 до 10.`;
const STORY_RULES = `Ты готовишь одну историю в готовом мире. Сцены и диалоги не пиши. ${JSON_ONLY}
Формат: {"secret":[{"fact":"скрытая правда","known_by":["имена героев"]}],"opening":{"place":"id места","time":"время","cast":["герои"],"situation":"кто игрок, почему он здесь и какое событие требует его внимания прямо сейчас"}}
Правила: secret содержит 3–5 фактов и вместе отвечает на тайну; не все герои знают всё; каждый исход из заметок остаётся возможным.
В secret[].known_by и opening.cast копируй точные имена из списка «Герои». Не добавляй туда игрока, должности и новых персонажей. Для opening.place выбери id из списка «Готовые места». Для opening.time скопируй одно из времён именно этого места.`;

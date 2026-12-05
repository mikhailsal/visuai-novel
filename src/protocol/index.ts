import type {
  Choice,
  ImageRequest,
  Line,
  MemoryPromiseNote,
  MemoryEvent,
  SpeechDirection,
  SpeechTag,
  StageEvent,
} from "../staging/index.js";

const speechTags: ReadonlySet<SpeechTag> = new Set([
  "breath",
  "sigh",
  "gasp",
  "chuckle",
  "short pause",
  "long pause",
]);

export type ProtocolWorld = {
  heroes: ReadonlyMap<string, readonly string[]>;
  places: ReadonlyMap<string, readonly string[]>;
  musicTags: ReadonlySet<string>;
  previousBackground?: string;
};

export type ProtocolIssue = { message: string; event?: string };
export type ParsedTurn = { events: StageEvent[]; issues: ProtocolIssue[] };

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

/** Parse JSON-lines incrementally and enforce a complete playable turn. */
export async function parseTurn(
  chunks: AsyncIterable<string>,
  world: ProtocolWorld,
  finalTurn: boolean,
  existing: readonly StageEvent[] = [],
): Promise<ParsedTurn> {
  const collector = new TurnCollector(world, finalTurn, existing);
  let remainder = "";
  for await (const chunk of chunks) {
    remainder += chunk;
    const rows = remainder.split("\n");
    remainder = rows.pop() ?? "";
    rows.forEach((row) => {
      collector.read(row);
    });
  }
  if (remainder.trim()) collector.read(remainder);
  return collector.complete();
}

/** Like parseTurn, but exposes each fully closed protocol line without waiting for the turn end. */
export async function* parseTurnStream(
  chunks: AsyncIterable<string>,
  world: ProtocolWorld,
  finalTurn: boolean,
  existing: readonly StageEvent[] = [],
): AsyncIterable<StageEvent> {
  const collector = new TurnCollector(world, finalTurn, existing);
  let remainder = "";
  let memory: StageEvent | undefined;
  for await (const chunk of chunks) {
    remainder += chunk;
    const rows = remainder.split("\n");
    remainder = rows.pop() ?? "";
    for (const row of rows) {
      for (const event of collector.readEvents(row)) {
        if (event.kind === "memory") memory = event;
        else yield event;
      }
    }
  }
  if (remainder.trim()) {
    for (const event of collector.readEvents(remainder)) {
      if (event.kind === "memory") memory = event;
      else yield event;
    }
  }
  collector.complete();
  if (memory !== undefined) yield memory;
}

export function protocolWorld(context: {
  heroes: { name: string; poses: string[] }[];
  places: { id: string; times: string[] }[];
  musicTags: string[];
}): ProtocolWorld {
  return {
    heroes: new Map(context.heroes.map((hero) => [hero.name, hero.poses])),
    places: new Map(context.places.map((place) => [place.id, place.times])),
    musicTags: new Set(context.musicTags),
  };
}

class TurnCollector {
  readonly #world: ProtocolWorld;
  readonly #finalTurn: boolean;
  readonly #events: StageEvent[];
  readonly #issues: ProtocolIssue[] = [];
  #stageSeen: boolean;
  #terminalSeen = false;
  #memorySeen = false;
  #lineCount: number;

  constructor(
    world: ProtocolWorld,
    finalTurn: boolean,
    existing: readonly StageEvent[],
  ) {
    this.#world = world;
    this.#finalTurn = finalTurn;
    this.#events = [...existing];
    this.#stageSeen = existing.some(({ kind }) => kind === "stage");
    this.#lineCount = existing.filter(({ kind }) => kind === "line").length;
    this.#terminalSeen = existing.some(
      ({ kind }) => kind === "choices" || kind === "end",
    );
    this.#memorySeen = existing.some(({ kind }) => kind === "memory");
  }

  read(row: string): void {
    if (!row.trim().startsWith("{")) return;
    let value: unknown;
    try {
      value = JSON.parse(row) as unknown;
    } catch {
      this.#issues.push({ message: "invalid JSON line" });
      return;
    }
    try {
      const event = parseEvent(value, this.#world);
      this.#accept(event);
    } catch (error) {
      const event = kindOf(value);
      this.#issues.push({
        message: message(error),
        ...(event === undefined ? {} : { event }),
      });
    }
  }

  *readEvents(row: string): Iterable<StageEvent> {
    const count = this.#events.length;
    this.read(row);
    yield* this.#events.slice(count);
  }

  complete(): ParsedTurn {
    if (this.#issues.length > 0)
      throw new ProtocolError(this.#issues[0]?.message ?? "invalid turn");
    if (!this.#stageSeen) throw new ProtocolError("turn has no stage event");
    if (this.#lineCount < 1)
      throw new ProtocolError("turn has no readable lines");
    if (!this.#terminalSeen)
      throw new ProtocolError("turn has no choices or end event");
    if (!this.#memorySeen) throw new ProtocolError("turn has no memory event");
    return { events: this.#events, issues: this.#issues };
  }

  #accept(event: StageEvent): void {
    if (this.#memorySeen) throw new ProtocolError("event after memory");
    if (event.kind === "stage") {
      if (this.#stageSeen) return;
      if (this.#lineCount > 0) throw new ProtocolError("stage must be first");
      this.#stageSeen = true;
    } else if (event.kind === "portrait") {
      if (!this.#stageSeen || this.#terminalSeen) return;
    } else if (event.kind === "line") {
      if (!this.#stageSeen || this.#terminalSeen) return;
      this.#lineCount += 1;
    } else if (event.kind === "choices" || event.kind === "end") {
      if (this.#terminalSeen || !this.#stageSeen || this.#lineCount < 1) {
        throw new ProtocolError("terminal event is out of order");
      }
      if ((event.kind === "end") !== this.#finalTurn) {
        throw new ProtocolError(
          this.#finalTurn
            ? "last turn requires end"
            : "only the last turn may end",
        );
      }
      this.#terminalSeen = true;
    } else {
      if (!this.#terminalSeen)
        throw new ProtocolError("memory must follow terminal event");
      this.#memorySeen = true;
    }
    this.#events.push(event);
  }
}

function parseEvent(value: unknown, world: ProtocolWorld): StageEvent {
  const source = object(value, "event");
  switch (source.kind) {
    case "stage":
      return parseStage(source, world);
    case "portrait":
      return parsePortrait(source);
    case "line":
      return { kind: "line", ...parseLine(source, world) };
    case "choices":
      return { kind: "choices", choices: parseChoices(source.choices, world) };
    case "end":
      return { kind: "end", outcome: string(source.outcome, "end.outcome") };
    case "memory":
      return parseMemory(source);
    default:
      throw new ProtocolError("unknown event kind");
  }
}

function parseStage(
  source: Record<string, unknown>,
  world: ProtocolWorld,
): StageEvent {
  const requested = parseImage(source.request_image);
  const background = string(source.background, "stage.background");
  const validPlace = world.places.get(background);
  const fallback = world.previousBackground ?? world.places.keys().next().value;
  const resolvedBackground =
    validPlace === undefined && requested === null ? fallback : background;
  if (resolvedBackground === undefined)
    throw new ProtocolError("stage needs a known background");
  const times = validPlace ?? world.places.get(resolvedBackground) ?? [];
  const requestedTime = string(source.time, "stage.time");
  const time =
    times.includes(requestedTime) || requested !== null
      ? requestedTime
      : (times[0] ?? requestedTime);
  return {
    kind: "stage",
    background: resolvedBackground,
    time,
    cast: strings(source.cast, "stage.cast"),
    music: strings(source.music, "stage.music").filter((tag) =>
      world.musicTags.has(tag),
    ),
    request_image: requested,
    ...backgroundLook(source.background_look),
  };
}

function parsePortrait(source: Record<string, unknown>): StageEvent {
  const look = string(source.look, "portrait.look");
  if (look.length > 2_000) throw new ProtocolError("portrait.look is too long");
  return {
    kind: "portrait",
    name: string(source.name, "portrait.name"),
    look,
  };
}

function parseLine(
  source: Record<string, unknown>,
  world: ProtocolWorld,
): Line {
  const speaker = string(source.speaker, "line.speaker");
  const expressions = world.heroes.get(speaker);
  const expression = nullableString(source.expression, "line.expression");
  const text = string(source.text, "line.text");
  return {
    speaker,
    expression:
      speaker === "Рассказчик" || expressions?.includes(expression ?? "")
        ? expression
        : "neutral",
    text,
    ...(source.cast !== undefined && {
      cast: [...new Set(strings(source.cast, "line.cast"))],
    }),
    ...readSpeech(source.speech, text),
  };
}

/** Invalid optional speech notes never make an otherwise playable card invalid. */
export function readSpeech(
  value: unknown,
  text: string,
): { speech?: SpeechDirection } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {};
  const source = value as Record<string, unknown>;
  const style = validSpeechStyle(source.style);
  const cue = validSpeechCue(source.cues, text);
  const direction: SpeechDirection = {
    ...(style === undefined ? {} : { style }),
    ...(cue === undefined ? {} : { cues: [cue] }),
  };
  return Object.keys(direction).length ? { speech: direction } : {};
}

function validSpeechStyle(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > 120 ||
    /[<>\r\n]/u.test(value)
  )
    return undefined;
  return value;
}

function validSpeechCue(
  value: unknown,
  text: string,
): { before: string; tag: SpeechTag } | undefined {
  if (!Array.isArray(value) || value.length !== 1) return undefined;
  const [cue] = value as unknown[];
  if (typeof cue !== "object" || cue === null || Array.isArray(cue))
    return undefined;
  const { before, tag } = cue as Record<string, unknown>;
  if (
    typeof before !== "string" ||
    before === "" ||
    typeof tag !== "string" ||
    !speechTags.has(tag as SpeechTag) ||
    occurrences(text, before) !== 1
  )
    return undefined;
  return { before, tag: tag as SpeechTag };
}

function occurrences(text: string, substring: string): number {
  let count = 0;
  let found = text.indexOf(substring);
  while (found !== -1) {
    count += 1;
    found = text.indexOf(substring, found + 1);
  }
  return count;
}

function parseChoices(value: unknown, world: ProtocolWorld): Choice[] {
  const choices = array(value, "choices").map((choice) => {
    const source = object(choice, "choice");
    const effects = object(source.effects, "choice.effects");
    return {
      label: string(source.label, "choice.label"),
      reaction: array(source.reaction, "choice.reaction").map((line) =>
        parseLine(object(line, "reaction line"), world),
      ),
      effects: {
        facts: strings(effects.facts, "effects.facts"),
        promises: parsePromises(effects.promises),
      },
    };
  });
  if (choices.length !== 3)
    throw new ProtocolError("turn needs exactly three choices");
  return choices;
}

function parseMemory(source: Record<string, unknown>): MemoryEvent {
  return {
    kind: "memory",
    summary: string(source.summary, "memory.summary"),
    facts: strings(source.facts, "memory.facts"),
    promises: parsePromises(source.promises, true),
    resolved: array(source.resolved, "memory.resolved").map((item) => {
      const result = object(item, "memory.resolved item");
      const state = string(result.state, "memory.resolved.state");
      if (state !== "kept" && state !== "broken")
        throw new ProtocolError("invalid resolved state");
      return { id: string(result.id, "memory.resolved.id"), state };
    }),
  };
}

function parsePromises(value: unknown, memory = false): MemoryPromiseNote[] {
  return array(value, "promises").map((item) => {
    const note = object(item, "promise");
    if (
      memory &&
      note.independent !== undefined &&
      typeof note.independent !== "boolean"
    )
      throw new ProtocolError("promise.independent must be a boolean");
    return {
      who: string(note.who, "promise.who"),
      to: string(note.to, "promise.to"),
      what: string(note.what, "promise.what"),
      ...(memory && note.independent === true ? { independent: true } : {}),
    };
  });
}

function parseImage(value: unknown): ImageRequest | null {
  if (value === null) return null;
  const image = object(value, "request_image");
  if (image.kind === "place")
    return {
      kind: "place",
      id: string(image.id, "image.id"),
      name: string(image.name, "image.name"),
      look: string(image.look, "image.look"),
      time: string(image.time, "image.time"),
    };
  if (image.kind === "hero")
    return {
      kind: "hero",
      name: string(image.name, "image.name"),
      look: string(image.look, "image.look"),
    };
  throw new ProtocolError("invalid request_image");
}

/** Null and omission mean the canonical prepared view of the place. */
function backgroundLook(value: unknown): { background_look?: string } {
  if (value === undefined || value === null) return {};
  const look = string(value, "stage.background_look");
  if (look.length > 2_000)
    throw new ProtocolError("stage.background_look is too long");
  return { background_look: look };
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ProtocolError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value))
    throw new ProtocolError(`${label} must be an array`);
  return value;
}

function strings(value: unknown, label: string): string[] {
  return array(value, label).map((item) => string(item, label));
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new ProtocolError(`${label} must be a non-empty string`);
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null || value === "") return null;
  return string(value, label);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "invalid event";
}

function kindOf(value: unknown): string | undefined {
  return typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    typeof value.kind === "string"
    ? value.kind
    : undefined;
}

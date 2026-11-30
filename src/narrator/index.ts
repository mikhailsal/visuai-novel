import {
  ProtocolError,
  parseTurnStream,
  protocolWorld,
  type ProtocolWorld,
} from "../protocol/index.js";
import type {
  PlayerInput,
  SessionSnapshot,
  StageEvent,
  Staging,
  TurnContext,
} from "../staging/index.js";
import {
  AgyWriter,
  type Writer,
  type WriterSession,
} from "../writers/index.js";

export type NarratorOptions = { writer?: Writer; system?: string };

class SessionResumeError extends Error {
  constructor(cause: unknown) {
    super("The saved narrator conversation could not be resumed.", { cause });
    this.name = "SessionResumeError";
  }
}

/** Milestone-one narrator: one persistent Antigravity conversation per game. */
export class AgyNarrator implements Staging {
  readonly #writer: Writer;
  readonly #system: string;
  readonly #sessions = new Map<string, WriterSession>();
  readonly #partial = new Map<string, StageEvent[]>();

  constructor(options: NarratorOptions = {}) {
    this.#writer = options.writer ?? new AgyWriter();
    this.#system = options.system ?? NARRATOR_RULES;
  }

  async *playTurn(
    context: TurnContext,
    input: PlayerInput,
  ): AsyncIterable<StageEvent> {
    const resuming =
      !!context.session &&
      !this.#sessions.has(context.gameId) &&
      !context.rebuild;
    const session = await this.#session(context);
    const key = turnKey(context);
    const events: StageEvent[] = [];
    this.#partial.set(key, events);
    try {
      for await (const event of parseTurnStream(
        session.send(turnPrompt(context, input)),
        protocolWorld(context.world),
        context.turnNumber === context.totalTurns,
      )) {
        events.push(event);
        yield event;
      }
      this.#partial.delete(key);
    } catch (error) {
      this.#partial.set(key, events);
      if (!(error instanceof ProtocolError) || (resuming && !events.length)) {
        await this.close(context.gameId);
        throw new SessionResumeError(error);
      }
      throw error;
    }
  }

  async *repairTurn(
    context: TurnContext,
    problem: string,
  ): AsyncIterable<StageEvent> {
    const key = turnKey(context);
    const existing = context.draft?.events ?? this.#partial.get(key) ?? [];
    const continuing = this.#sessions.has(context.gameId);
    try {
      yield* this.#repair(
        await this.#session(context, true),
        context,
        problem,
        existing,
        !continuing,
      );
      this.#partial.delete(key);
    } catch (error) {
      this.#partial.set(key, existing);
      await this.close(context.gameId);
      throw error;
    }
  }

  async retire(id: string) {
    await this.#writer.retire?.(id);
  }

  async close(gameId: string): Promise<void> {
    const session = this.#sessions.get(gameId);
    this.#sessions.delete(gameId);
    await session?.close();
  }

  sessionState(context: TurnContext): SessionSnapshot | undefined {
    const session = this.#sessions.get(context.gameId);
    if (session?.conversationId === undefined) return undefined;
    return {
      conversationId: session.conversationId,
      completedTurn: context.turnNumber,
      tokenCount: session.contextTokens ?? 0,
      ...(session.cumulativeInput === undefined
        ? {}
        : { cumulativeInput: session.cumulativeInput }),
    };
  }

  async *#repair(
    session: WriterSession,
    context: TurnContext,
    problem: string,
    existing: StageEvent[],
    includeFoundation: boolean,
  ): AsyncIterable<StageEvent> {
    for await (const event of parseTurnStream(
      session.send(
        repairPrompt(
          context,
          problem,
          existing,
          context.turnNumber === context.totalTurns,
          includeFoundation,
        ),
      ),
      protocolWorld(context.world),
      context.turnNumber === context.totalTurns,
      existing,
    )) {
      if (!existing.includes(event)) yield event;
    }
  }

  async #session(context: TurnContext, retain = false): Promise<WriterSession> {
    const current = this.#sessions.get(context.gameId);
    if (current !== undefined && (context.rebuild === undefined || retain))
      return current;
    if (current !== undefined) {
      this.#sessions.delete(context.gameId);
      await current.close();
    }
    let session: WriterSession;
    try {
      session = await this.#writer.open({
        system: this.#system,
        ...(context.session === undefined || context.rebuild !== undefined
          ? {}
          : {
              conversationId: context.session.conversationId,
              ...(context.session.cumulativeInput === undefined
                ? {}
                : { cumulativeInput: context.session.cumulativeInput }),
            }),
      });
    } catch (error) {
      if (context.session !== undefined && context.rebuild === undefined) {
        throw new SessionResumeError(error);
      }
      throw error;
    }
    this.#sessions.set(context.gameId, session);
    return session;
  }
}

export function turnPrompt(context: TurnContext, input: PlayerInput): string {
  const promises =
    context.openPromises.length === 0
      ? ""
      : `Открытые обещания:\n${context.openPromises.map(promiseLine).join("\n")}\n`;
  const ending =
    context.turnNumber === context.totalTurns
      ? `Ход ${String(context.turnNumber)} из ${String(context.totalTurns)}, последний. Напиши заключительную сцену.`
      : `Ход ${String(context.turnNumber)} из ${String(context.totalTurns)}. История продолжается. Напиши следующую сцену с тремя вариантами выбора; финал только на последнем ходу.`;
  const rebuild = context.rebuild === undefined ? "" : `${context.rebuild}\n\n`;
  const foundation = input.kind === "opening" ? foundationContext(context) : "";
  return `${rebuild}${context.catchup ?? ""}${foundation}${actionPrompt(input)}${promises}${ending}`;
}

function foundationContext(context: TurnContext): string {
  const { world } = context;
  const story = world.story;
  const heroes = world.heroes.map(heroCard).join("\n");
  const places = world.places.map(placeCard).join("\n");
  const storyText =
    story === undefined
      ? ""
      : `\nТайна, игроку не показывается:\n${story.secret}\n\nНачало: ${story.opening}\n\n`;
  return `Заметки автора:\n${world.notes}\nГерои:\n${heroes}\n\nГотовые места:\n${places}\n\nМетки музыки: ${world.musicTags.join(", ")}${storyText}`;
}

function actionPrompt(input: PlayerInput): string {
  if (input.kind === "opening") return "";
  if (input.kind === "typed")
    return `Игрок не выбрал ни один вариант и написал сам: «${input.text}».\n`;
  return `Игрок выбрал вариант: «${input.label || input.choiceId}». Реакция на него уже показана игроку. Остальные варианты не случились.\n`;
}

function promiseLine(item: TurnContext["openPromises"][number]): string {
  return `- ${item.id} (${item.who}, кому: ${item.to}; свидетели: ${item.witnesses.join(", ") || "нет"}): ${item.what}`;
}

function heroCard(hero: TurnContext["world"]["heroes"][number]): string {
  const samples = hero.samples?.join(" / ") ?? "";
  return `- ${hero.name}. Речь: ${hero.speech ?? ""} Образцы: ${samples} Хочет: ${hero.wants ?? ""} Позы: ${hero.poses.join(", ")}`;
}

function placeCard(place: TurnContext["world"]["places"][number]): string {
  return `- ${place.id}: ${place.name} (${place.times.join(", ")})`;
}

function repairPrompt(
  context: TurnContext,
  problem: string,
  existing: StageEvent[],
  finalTurn: boolean,
  includeFoundation: boolean,
): string {
  const foundation = includeFoundation
    ? turnPrompt(context, context.draft?.input ?? { kind: "opening" }) +
      "\nСохранённое начало текущей сцены:\n" +
      existing.map((event) => JSON.stringify(event)).join("\n") +
      "\n"
    : "";
  const terminal = finalTurn ? "end" : "choices";
  let needed = terminal + " и memory";
  if (!existing.some((e) => e.kind === "stage"))
    needed = "stage, реплики line, " + needed;
  else if (!existing.some((e) => e.kind === "line"))
    needed = "реплики line, " + needed;
  else if (existing.some((e) => e.kind === "end" || e.kind === "choices"))
    needed = "только одну строку memory";
  return `${foundation}Предыдущий ответ не принят: ${problem}. Продолжи тот же ход. Сохрани уже показанные реплики дословно. Не повторяй их. Пришли ${needed}. Каждое событие на отдельной строке JSON.`;
}

function turnKey(context: TurnContext): string {
  return `${context.gameId}:${String(context.turnNumber)}`;
}

const NARRATOR_RULES = `Ты рассказчик визуальной новеллы. Ты пишешь по-русски, живо и конкретно, без пересказа и без морали.
Игрок это герой, к которому ты обращаешься на «ты». Его самого на экране нет.
Отвечай строками JSON, одно событие на строку, без пояснений, без пустых строк и без ограждения кодом.
Порядок строк в ответе:
{"kind":"stage","background":"id места","time":"время суток","cast":["кто из героев сейчас в сцене"],"music":["метки настроения"],"request_image":null}
{"kind":"line","speaker":"имя или Рассказчик","expression":"поза героя или null","text":"реплика"}
{"kind":"choices","choices":[{"label":"что может сделать или сказать игрок","reaction":[{"speaker":"...","expression":"...","text":"..."}],"effects":{"facts":[],"promises":[{"who":"игрок","to":"кому","what":"что обещано, если вариант это обещание"}]}}]}
{"kind":"memory","summary":"одно-два предложения: что произошло в этом фрагменте","facts":["новый факт о мире"],"promises":[{"who":"кто","to":"кому","what":"что обещано в этом фрагменте"}],"resolved":[{"id":"номер открытого обещания","state":"kept или broken"}]}
Строка stage одна и идёт первой. Строк line от 8 до 10, по одной реплике в каждой. Строка choices одна, за ней одна строка memory.
Правила:
- background и time только из списка готовых мест; cast только из героев; music только из меток. Метки music выбирай по сцене, а не по времени суток: «тайна», «тревога» и «опасность» только для реального напряжения; «тепло», «надежда» и «размышление» для тёплой или созерцательной сцены; «дождь», «ночь» и «спокойствие» для спокойного фона. «тишина» означает отсутствие музыки: ставь только ["тишина"], не сочетай с другими метками. В первой тихой вводной сцене по умолчанию используй ["тишина"]; музыку ставь там только при сразу ощутимом напряжении или движении.
- Если нужны новое место, знакомое место в новом времени суток или новый герой, задай не больше одного request_image. Место: {"kind":"place","id":"латиницей","name":"название","look":"описание для художника","time":"время суток"}. Герой: {"kind":"hero","name":"имя","look":"внешность для художника"}. Иначе request_image равен null.
- line говорят только герои сцены или Рассказчик; expression только из поз героя. Первые реплики первой сцены объясняют, кто игрок, где он и что происходит.
- choices ровно три, разные по смыслу. У каждого reaction из двух коротких реплик, вместе около 200 знаков. Реакция отвечает, а не решает: без новых фактов, событий и перемещений.
- cast перечисляет всех, кто физически присутствует, включая молчащих свидетелей. Если игрок даёт обещание прямо собеседнику, сохрани адресата в cast до конца этой сцены. Вне сцены герой не может слышать разговор, кивать или реагировать даже в словах Рассказчика. Закрытые сведения доступны только названным свидетелям, пока кто-то явно не расскажет о них.
- Тайну раскрывай постепенно. memory содержит только появившееся в фрагменте. Если обещаний нет, используй пустой список. Открытое обещание закрывай только id из списка.
- Если ход последний, вместо choices напиши {"kind":"end","outcome":"какой исход наступил, одна фраза"}, затем memory.`;

export { type ProtocolWorld };

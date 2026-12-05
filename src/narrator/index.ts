import {
  ProtocolError,
  parseTurnStream,
  protocolWorld,
  type ProtocolWorld,
} from "../protocol/index.js";
import type {
  Line,
  PlayerInput,
  SessionSnapshot,
  StageEvent,
  Staging,
  TurnContext,
} from "../staging/index.js";
import {
  createWriter,
  type Writer,
  type WriterSession,
} from "../writers/index.js";

export type NarratorOptions = {
  writer?: Writer;
  system?: string;
  speech?: boolean;
};

class SessionResumeError extends Error {
  constructor(cause: unknown) {
    super("The saved narrator conversation could not be resumed.", { cause });
    this.name = "SessionResumeError";
  }
}

export class Narrator implements Staging {
  readonly #writer: Writer;
  readonly #system: string;
  readonly #speech: boolean;
  readonly #sessions = new Map<string, WriterSession>();
  readonly #partial = new Map<string, StageEvent[]>();

  constructor(options: NarratorOptions = {}) {
    this.#writer = options.writer ?? createWriter();
    const system = options.system ?? NARRATOR_RULES;
    this.#speech = options.speech ?? false;
    this.#system = this.#speech ? `${system}${SPEECH_DIRECTION_RULES}` : system;
  }

  get reuseConversation(): boolean {
    return this.#writer.reuseConversation !== false;
  }

  get continuationBuffer(): number {
    return this.reuseConversation ? 2 : 1;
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
        session.send(
          this.#withSpeech(
            context.chat?.user ??
              turnPrompt(context, input, resuming, this.reuseConversation),
          ),
        ),
        protocolWorld(context.world),
        context.turnNumber === context.totalTurns,
      )) {
        events.push(event);
        yield event;
      }
      this.#partial.delete(key);
    } catch (error) {
      this.#partial.set(key, events);
      if (!this.reuseConversation) throw error;
      if (!(error instanceof ProtocolError) || (resuming && !events.length)) {
        await this.close(context.gameId);
        throw new SessionResumeError(error);
      }
      throw error;
    } finally {
      if (!this.reuseConversation) await this.close(context.gameId);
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
    } finally {
      if (!this.reuseConversation) await this.close(context.gameId);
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
    const continuesDialogue = context.turnNumber > 1;
    const shown = continuesDialogue
      ? existing.flatMap((event) =>
          event.kind === "line" ? [dialogueKey(event)] : [],
        )
      : [];
    let offsets = shown.map((_, index) => index);
    let pending: StageEvent[] = [];
    for await (const event of parseTurnStream(
      session.send(
        this.#withSpeech(
          repairPrompt(
            context,
            problem,
            existing,
            context.turnNumber === context.totalTurns,
            includeFoundation,
            this.reuseConversation,
          ),
        ),
      ),
      protocolWorld(context.world),
      context.turnNumber === context.totalTurns,
      existing,
    )) {
      if (event.kind === "line" && offsets.length) {
        const key = dialogueKey(event);
        offsets = offsets
          .filter((index) => shown[index] === key)
          .map((index) => index + 1);
        if (offsets.length) {
          pending.push(event);
          if (offsets.at(-1) === shown.length) {
            yield* pending.filter(({ kind }) => kind === "portrait");
            pending = [];
            offsets.pop();
          }
          continue;
        }
      }
      if (pending.length) {
        if (event.kind === "portrait") {
          pending.push(event);
          continue;
        }
        yield* pending;
        pending = [];
        offsets = [];
      }
      if (!existing.includes(event)) yield event;
    }
  }

  #withSpeech(prompt: string) {
    return this.#speech ? prompt + SPEECH_OUTPUT_RULE : prompt;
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
        ...(this.reuseConversation
          ? { system: this.#system }
          : {
              system: `${this.#system}${context.chat === undefined ? "" : API_HISTORY_RULE}\n\nЗаметки автора:\n${context.world.notes}\n${storyPrelude(context)}`,
              sceneCache: {
                gameId: context.gameId,
                references:
                  context.chat?.references ?? sceneReferences(context),
              },
              ...(context.chat === undefined
                ? {}
                : { history: context.chat.history }),
            }),
        purpose: "scene",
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

export { Narrator as AgyNarrator };

export function apiScenePrompt(context: TurnContext, input: PlayerInput) {
  const { backdrops, ...current } = context;
  const promises = current.openPromises.length
    ? ""
    : "На этот ход открытых обещаний нет.\n";
  const terminal =
    context.turnNumber === context.totalTurns
      ? 'Заверши историю строкой {"kind":"end","outcome":"исход истории в одной фразе"}, затем новой строкой memory.'
      : 'Заверши новую сцену ровно одной строкой {"kind":"choices","choices":[вариант A, вариант Б, вариант В]}, затем новой строкой memory. Все три варианта должны предлагать разные действия именно в новом кадре. Каждый вариант заполни полями label, reaction (две новые реплики с speaker, expression, text, cast) и effects (facts и promises). Придумай новые тексты для каждого поля и каждой реакции.';
  return {
    user: `${promises}${turnPrompt(current, input, false, false)}\nСыгранные сцены в истории чата уже закончены. Сочини новый ответ для действия из этого сообщения. ${terminal} Выведи только JSONL, начиная со stage, затем от 8 до 10 line.`,
    references: sceneReferences(context) + backdropPrompt(backdrops),
  };
}

export function turnPrompt(
  context: TurnContext,
  input: PlayerInput,
  resuming = false,
  includeFoundation = true,
): string {
  const promises =
    context.openPromises.length === 0
      ? ""
      : `Открытые обещания:\n${context.openPromises.map(promiseLine).join("\n")}\n`;
  const finalTurn = context.turnNumber === context.totalTurns;
  const direction =
    context.turnNumber === 1
      ? "Открой историю с подготовленной завязки. В первых карточках покажи, кто игрок, почему он здесь и что сейчас требует его внимания. Если роль игрока не задана, выбери роль, совместимую с заметками."
      : finalTurn
        ? "Напиши заключительную сцену."
        : "Напиши следующую сцену.";
  const ending = `Ход ${String(context.turnNumber)} из ${String(context.totalTurns)}. ${direction} ${finalTurn ? "Заверши историю событием end." : "Дай три варианта выбора; финал только на последнем ходу."}`;
  const rebuild = context.rebuild === undefined ? "" : `${context.rebuild}\n\n`;
  const foundation =
    input.kind === "opening" && includeFoundation
      ? `Заметки автора:\n${context.world.notes}\n${sceneReferences(context)}${storyPrelude(context)}`
      : "";
  const references =
    includeFoundation &&
    (resuming || context.rebuild !== undefined) &&
    input.kind !== "opening"
      ? sceneReferences(context)
      : "";
  const savedViews = backdropPrompt(context.backdrops);
  return `${rebuild}${context.catchup ?? ""}${references}${foundation}${savedViews}${actionPrompt(input)}${transitionPrompt(context.transition)}${promises}${ending}`;
}

function backdropPrompt(backdrops: TurnContext["backdrops"]): string {
  return backdrops?.length
    ? `Уже нарисованные варианты мест. Если обстановка осталась такой же, повтори look дословно в background_look, чтобы использовать готовую иллюстрацию. Для обычного вида из карточки опусти background_look.\n${JSON.stringify(backdrops)}\n`
    : "";
}

function transitionPrompt(transition: TurnContext["transition"]): string {
  if (transition === undefined) return "";
  const { background, time, cast, reaction } = transition;
  const played = reaction.length
    ? `Реакция, уже сыгранная и показанная игроку:\n${reaction.map(({ speaker, text }) => `${speaker}: ${text}`).join("\n")}\n`
    : "";
  return `Текущий кадр: ${background}, ${time}. В кадре: ${cast.join(", ") || "никого"}.\n${played}Продолжай с последствия действия и с нового события. Не переигрывай показанную реакцию и не пересказывай предыдущую сцену. Если игрок меняет место, покажи переход и следуй за ним. Оставшиеся позади персонажи доступны, только пока игрок их видит или слышит.\n`;
}

function storyPrelude(context: TurnContext): string {
  const { story } = context.world;
  return story === undefined
    ? ""
    : `\nТайна, игроку не показывается:\n${story.secret}\n\nНачало: ${story.opening}\n\n`;
}

function sceneReferences(context: TurnContext): string {
  const { world } = context;
  const style =
    world.style === undefined ? "" : `Стиль изображений: ${world.style}\n`;
  const heroes = world.heroes.map(heroCard).join("\n");
  const places = world.places.map(placeCard).join("\n");
  const artRules =
    'Для уже изображённого места соблюдай детали карточки. Если обстановка существенно отличается, передай видимые изменения в stage.background_look. При первом упоминании нового персонажа закажи его портрет отдельной строкой {"kind":"portrait","name":"имя","look":"внешность"}, между stage и концом реплик.';
  return `${artRules}\n${CARD_CAST_RULES}\n${style}Визуальные карточки героев:\n${heroes}\n\nВизуальные карточки мест:\n${places}\n\nМетки музыки: ${world.musicTags.join(", ")}\n\n`;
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
  return `- ${hero.name}. Внешность: ${hero.look ?? "не задана"}. Речь: ${hero.speech ?? ""} Образцы: ${samples} Хочет: ${hero.wants ?? ""} Позы: ${hero.poses.join(", ")}`;
}

function placeCard(place: TurnContext["world"]["places"][number]): string {
  return `- ${place.id}: ${place.name} (${place.times.join(", ")}). Канонический вид: ${place.look ?? "не задан"}`;
}

function repairPrompt(
  context: TurnContext,
  problem: string,
  existing: StageEvent[],
  finalTurn: boolean,
  includeFoundation: boolean,
  reuseConversation: boolean,
): string {
  const foundation =
    context.chat?.user ??
    (includeFoundation
      ? turnPrompt(
          context,
          context.draft?.input ?? { kind: "opening" },
          true,
          reuseConversation,
        )
      : "");
  const prefix =
    includeFoundation || context.turnNumber > 1
      ? "\nСохранённое начало текущей сцены:\n" +
        savedDraft(existing, reuseConversation) +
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
  else if (context.turnNumber > 1)
    needed =
      "недостающие реплики line после последней сохранённой реплики (до 8–10 всего), если диалог не закончен, затем " +
      needed;
  return `${foundation}${prefix}Предыдущий ответ не принят: ${problem}. Продолжи тот же ход. Сохрани уже показанные реплики дословно. Не повторяй их. Пришли ${needed}. Каждое событие на отдельной строке JSON.`;
}

const apiDraftBudget = 16 * 1024;

function savedDraft(events: StageEvent[], reuseConversation: boolean): string {
  if (reuseConversation)
    return events.map((event) => JSON.stringify(event)).join("\n");

  const rows: string[] = [];
  let remaining = apiDraftBudget;
  for (const event of events.toReversed()) {
    const row = JSON.stringify(event);
    const size = Buffer.byteLength(row) + 1;
    if (size > remaining) break;
    remaining -= size;
    rows.push(row);
  }
  const excerpt = rows.reverse().join("\n");
  if (rows.length === events.length) return excerpt;

  const scene = events.find((event) => event.kind === "stage");
  const last = events.findLast((event) => event.kind === "line");
  const frame = scene
    ? `Место и время сцены: ${JSON.stringify([scene.background.slice(0, 128), scene.time.slice(0, 128)])}.\n`
    : "";
  const omitted = events.length - rows.length;
  const lastLine =
    last && events.indexOf(last) < omitted
      ? `Конец последней сохранённой реплики: ${JSON.stringify(last.text.slice(-640))}\n`
      : "";
  return `Ранние события сцены сохранены. Ниже только конец черновика.\n${frame}${lastLine}${excerpt}`;
}

function dialogueKey(line: Line): string {
  return JSON.stringify([line.speaker, line.expression, line.text, line.cast]);
}

function turnKey(context: TurnContext): string {
  return `${context.gameId}:${String(context.turnNumber)}`;
}

const CARD_CAST_RULES =
  "В stage.cast перечисли героев, которые будут видны хотя бы раз за сцену, включая новых героев. У каждой line и каждой реплики reaction укажи свой cast: имена всех, кого игрок уже видит на этой карточке, включая молчащих. На карточке входа добавь имя, на карточке выхода убери его. Сохраняй расположение оставшихся героев в списке. Для пустого кадра используй []. Упоминание, голос за дверью и заказ портрета сами по себе никого в кадр не добавляют. Игрок и Рассказчик остаются за кадром.";

const API_HISTORY_RULE =
  "\nТеги <played_scene> отмечают архив сыгранных сцен, где записаны только сохранившиеся события. Новый ответ пиши без тегов: текущая сцена JSONL со своими вариантами и реакциями, затем memory.";

const SPEECH_DIRECTION_RULES = `
Если персонаж шепчет, кричит, смеётся, вздыхает или говорит с заметной эмоцией, добавь речевые указания в speech той же карточки. Сам text оставляй простым отображаемым текстом, без ремарок, разметки и тегов.
Пример карточки с шёпотом и паузой: {"kind":"line","speaker":"Вера","expression":null,"text":"Постой. Ты это слышал?","speech":{"style":"whispered, tense","cues":[{"before":"Ты это слышал?","tag":"short pause"}]}}
style задаёт подачу всей реплики. Используй краткое указание по-английски до 120 символов. Для нейтральных реплик speech можно опустить. cues необязательны. Для заметной паузы или звука используй не больше одного тега из списка breath, sigh, gasp, chuckle, short pause, long pause. before — непустая точная подстрока text, встречающаяся в нём ровно один раз. Те же правила действуют для каждой реплики choice.reaction.`;

const SPEECH_OUTPUT_RULE =
  '\nВ каждой новой line и каждой реплике reaction добавь поле speech. Для нейтральной реплики используй speech: null. Для шёпота, крика, заметной эмоции или вокального звука используй объект, например "speech":{"style":"whispered, tense"}. Если рассказчик описал, как герой сейчас произносит свою реплику, перенеси эту подачу в speech реплики героя.';

const NARRATOR_RULES = `Ты рассказчик визуальной новеллы. Ты пишешь по-русски, живо и конкретно, без пересказа и без морали.
Игрок это герой, к которому ты обращаешься на «ты». Его самого на экране нет.
Отвечай строками JSON, одно событие на строку, без пояснений, без пустых строк и без ограждения кодом.
Порядок строк в ответе:
{"kind":"stage","background":"id места","time":"время суток","cast":["имена героев, которые появятся в кадре за всю сцену"],"music":["метки настроения"],"request_image":null,"background_look":"необязательный особый вид этого существующего места"}
{"kind":"line","speaker":"имя или Рассказчик","expression":"поза героя или null","text":"реплика","cast":["все видимые на этой карточке"]}
{"kind":"choices","choices":[{"label":"что может сделать или сказать игрок","reaction":[{"speaker":"...","expression":"...","text":"...","cast":["все видимые на этой карточке"]}],"effects":{"facts":[],"promises":[{"who":"игрок","to":"кому","what":"что обещано, если вариант это обещание"}]}}]}
{"kind":"memory","summary":"одно-два предложения: что произошло в этом фрагменте","facts":["новый факт о мире"],"promises":[{"who":"кто","to":"кому","what":"что обещано в этом фрагменте"}],"resolved":[{"id":"номер открытого обещания","state":"kept или broken"}]}
Строка stage одна и идёт первой. После неё можно прислать portrait и строки line в любом порядке. Строк line от 8 до 10, по одной реплике в каждой. Строка choices одна, за ней одна строка memory.
Правила:
- background и time только из списка готовых мест; music только из списка «Метки музыки». Выбирай метки по тому, что переживает игрок. Например, когда сторож впервые говорит по душам, подходят «доверие» и «тепло», при разборе старых записей — «исследование» и «сосредоточенность», перед отъездом — «отъезд» и «предвкушение». Метки «тайна», «тревога» и «опасность» уместны только при реальном напряжении. В первой тихой вводной сцене по умолчанию используй ["тишина"]; музыку ставь там только при сразу ощутимом напряжении или движении. «тишина» всегда ставится отдельно.
- background_look допускается только для заметно изменённого вида уже готового background: коротко и конкретно опиши освещение, погоду, разрушения или обстановку для художника. Для канонического вида поля нет (или оно null). Это не новое место и может сочетаться с request_image нового героя.
- Когда впервые по-настоящему упоминаешь нового названного человека — даже если он пока не в кадре, не входит в cast и о нём только говорят, — сразу добавь одну строку {"kind":"portrait","name":"имя","look":"внешность для художника"}. Так портрет начнёт готовиться заранее. Портрет можно заказать до появления персонажа в кадре. portrait можно повторить как безвредную подсказку при повторе, восстановлении или для знакомого героя вне кадра. Для нового героя используй portrait, а request_image hero оставлен только для совместимости; request_image используй для нового места или известного места в новом времени суток: {"kind":"place","id":"латиницей","name":"название","look":"описание для художника","time":"время суток"}. Иначе request_image равен null.
- line говорят только герои сцены, новые введённые персонажи или Рассказчик; expression только из поз героя. Первые реплики первой сцены объясняют, кто игрок, где он и что происходит.
- choices ровно три, разные по смыслу. У каждого reaction из двух коротких реплик, вместе около 200 знаков. Реакция отвечает, а не решает: без новых фактов, событий и перемещений.
- Если игрок даёт обещание прямо собеседнику, сохраняй адресата в покадровом cast, пока он физически остаётся в кадре. Вне сцены герой не может слышать разговор, кивать или реагировать даже в словах Рассказчика. Закрытые сведения доступны только названным свидетелям, пока кто-то явно не расскажет о них.
- Тайну раскрывай постепенно. memory содержит только появившееся в фрагменте. Если обещаний нет, используй пустой список. После выбранного варианта пересказ или перефразирование его обещания не добавляй в memory. Для отдельного нового обещания того же автора тому же адресату в memory добавь поле "independent":true. Открытое обещание закрывай только id из списка.
- Если ход последний, вместо choices напиши {"kind":"end","outcome":"какой исход наступил, одна фраза"}, затем memory.`;

export { type ProtocolWorld };

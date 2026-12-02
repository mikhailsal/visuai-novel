import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createWriter, type Writer } from "../writers/index.js";
import { Narrator } from "../narrator/index.js";
import {
  prepareWorld,
  prepareStory,
  type World,
  type Story,
} from "../prep/index.js";
import { StoryStore, type PublicEvent } from "../store/index.js";
import { StoryEngine } from "../engine/index.js";
import { scenePictures } from "../artist/jobs.js";
import { readPlayableEvents, recordArtRequest } from "../store/event-rows.js";
import { Gallery } from "../artist/index.js";
import { codexRenderer, type Renderer } from "../artist/render.js";
import {
  applyRequests,
  atomicJson,
  readJson,
  locations,
  newRun,
  worldContext,
  type Run,
} from "./files.js";
import { stageScene, previousView, mentionedPortraits } from "./scene-art.js";
import { retryVisiblePortrait } from "./portrait-retry.js";
import { HttpError, type Body, type Application } from "./http.js";
import type { Staging } from "../staging/index.js";

interface Options {
  root: string;
  src: string;
  writer?: Writer;
  staging?: Staging;
  renderer?: Renderer;
  art?: boolean;
}
interface Play {
  run: Run;
  world: World;
  story: Story;
  files: ReturnType<typeof locations>;
  projected: number;
  artEvent: number;
  artCursor: number;
  mentionedPortraits: Set<string>;
  gallery: Gallery;
  store: StoryStore;
  engine: StoryEngine;
}
const noArt = {
  backgrounds: {},
  heroes: {},
  places: {},
  pending: 0,
  failed: 0,
};
const readable = (e: PublicEvent) =>
  ["line", "reaction", "end"].includes(String(e.data.kind));

export class Runtime implements Application {
  private run: Run | undefined;
  private play: Play | undefined;
  private step = "";
  private error = false;
  private preparing: Promise<void> | undefined;
  private readonly abort = new AbortController();
  private readonly writer: Writer;
  private readonly stage: Staging;
  private readonly tags: string[];
  private readonly renderer: Renderer;
  private readonly lease: DatabaseSync;

  constructor(private readonly options: Options) {
    const { root, src } = options;
    this.writer = options.writer ?? createWriter(this.abort.signal);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.lease = new DatabaseSync(join(root, "runtime.lock.sqlite"));
    try {
      this.lease.exec("BEGIN EXCLUSIVE");
    } catch {
      this.lease.close();
      throw new Error("Этот каталог сохранений уже открыт другим сервером.");
    }
    this.stage = options.staging ?? new Narrator({ writer: this.writer });
    const tracks =
      (readJson(join(src, "music/tracks.json")) as
        { moods: string[] }[] | undefined) ?? [];
    this.tags = [...new Set([...tracks.flatMap((t) => t.moods), "тишина"])];
    const artWork = join(root, "artist");
    mkdirSync(artWork, { recursive: true });
    this.renderer =
      options.renderer ?? codexRenderer(artWork, this.abort.signal);
    this.run = readJson(join(root, "current.json")) as Run | undefined;
    if (this.run) this.prepare();
  }

  private prepare() {
    if (this.preparing || !this.run) return;
    this.error = false;
    this.preparing = this.open(this.run)
      .catch((err: unknown) => {
        if (this.abort.signal.aborted) return;
        this.error = true;
        this.step +=
          " — не удалось завершить. Проверьте доступ к писателю и повторите.";
        console.error(
          "Story preparation:",
          err instanceof Error ? err.message : "unknown error",
        );
      })
      .finally(() => {
        this.preparing = undefined;
      });
  }

  private async open(run: Run) {
    const files = locations(this.options.root, run);
    this.step = "Подготовка мира";
    let world = readJson(files.world) as World | undefined;
    if (!world) {
      world = await prepareWorld(run.notes, this.writer);
      atomicJson(files.world, world);
    }
    this.step = "Подготовка истории";
    let story = readJson(files.story) as Story | undefined;
    if (!story) {
      story = await prepareStory(run.notes, world, this.writer);
      atomicJson(files.story, story);
    }
    this.step = "Первая сцена";
    this.openGame(run, world, story, files);
  }

  private openGame(run: Run, world: World, story: Story, files: Play["files"]) {
    const store = new StoryStore(files.db);
    try {
      const ctx = worldContext(run, world, story, this.tags);
      if (!store.database.prepare("SELECT 1 FROM games WHERE id=?").get(run.id))
        store.createGame(run.id, run.turnLimit, ctx);
      const engine = new StoryEngine(
        store,
        this.stage,
        this.abort.signal,
        (id, turn) => {
          const play = this.play;
          if (play?.run.id === id)
            this.syncArtwork(play, engine.readEvents(id, 0, turn));
        },
      );
      const game = store.getGame(run.id);
      // Earlier versions registered a stage's image request only at the end of the turn.
      if (
        game.currentTurnId !== null &&
        ["retry", "staging"].includes(game.phase)
      ) {
        for (const event of store.getStageEvents(game.currentTurnId))
          recordArtRequest(store.database, game.currentTurnId, event);
      }
      const requests = store.getImageRequests(run.id);
      const priority = applyRequests(world, requests);
      if (priority.length) atomicJson(files.world, world);
      store.updateWorld(run.id, worldContext(run, world, story, this.tags));
      const currentTurn =
        game.currentTurnId === null
          ? undefined
          : store.getTurn(game.currentTurnId).number;
      const currentEvents =
        currentTurn === undefined
          ? []
          : engine.readEvents(run.id, 0, currentTurn);
      const currentScene = stageScene(currentEvents, engine.readCursor(run.id));
      const gallery = new Gallery(
        files.art,
        world,
        story.opening,
        this.renderer,
        this.options.art ?? true,
        undefined,
        currentScene,
      );
      this.play = {
        run,
        world,
        story,
        store,
        engine,
        gallery,
        files,
        projected: requests.length,
        artEvent: 0,
        artCursor: 0,
        mentionedPortraits: new Set(mentionedPortraits(requests)),
      };
      if (game.phase === "new") engine.startOpening(run.id);
      if (game.phase === "staging") engine.resume(run.id);
    } catch (err) {
      store.close();
      this.play = undefined;
      throw err;
    }
  }

  private syncWorld(p: Play) {
    const requests = p.store.getImageRequests(p.run.id);
    if (p.projected === requests.length) return;
    const next = structuredClone(p.world);
    const added = requests.slice(p.projected);
    for (const file of mentionedPortraits(added))
      p.mentionedPortraits.add(file);
    const priority = applyRequests(next, added);
    if (priority.length) {
      atomicJson(p.files.world, next);
      p.store.updateWorld(
        p.run.id,
        worldContext(p.run, next, p.story, this.tags),
      );
      p.world = next;
    }
    p.projected = requests.length;
  }

  private syncArtwork(
    p: Play,
    events: PublicEvent[],
    cursor = p.engine.readCursor(p.run.id),
  ) {
    const projected = p.projected;
    this.syncWorld(p);
    const last = events.at(-1)?.id ?? 0;
    if (
      p.artEvent === last &&
      p.projected === projected &&
      p.artCursor === cursor
    )
      return;
    p.gallery.update(
      p.world,
      [...scenePictures(events), ...p.mentionedPortraits],
      stageScene(events, cursor),
    );
    p.artEvent = last;
    p.artCursor = cursor;
  }

  events(after: number, turn?: number) {
    const p = this.play;
    return p
      ? readPlayableEvents(
          p.store.database,
          p.run.id,
          after,
          turn,
          this.stage.continuationBuffer,
        )
      : [];
  }
  artDirectory() {
    return this.play?.files.art;
  }
  state() {
    const p = this.play;
    const base = {
      title: this.run?.title ?? "Депо",
      gameId: this.run?.id ?? "",
      turnLimit: this.run?.turnLimit ?? 40,
      step: this.step,
      streamContinuations: Boolean(this.stage.continuationBuffer),
    };
    if (!p)
      return {
        ...base,
        phase: this.error ? "error" : this.run ? "preparing" : "idle",
        turn: 0,
        events: [],
        cursor: null,
        sceneTiming: { averageMs: null, sampleCount: 0, active: null },
        art: noArt,
      };
    const game = p.store.getGame(p.run.id);
    const turn =
      game.currentTurnId === null
        ? 0
        : p.store.getTurn(game.currentTurnId).number;
    const raw = p.engine.readEvents(p.run.id, 0, turn);
    const cursorId = p.engine.readCursor(p.run.id);
    this.syncArtwork(p, raw, cursorId);
    const events = this.events(0, turn);
    const rows = events.filter(readable);
    const index = rows.findIndex((e) => e.id === cursorId);
    const cursor =
      index === -1
        ? null
        : { turn, index, outcome: rows[index]?.data.kind === "end" };
    const previousEvents =
      turn > 1 ? p.engine.readEvents(p.run.id, 0, turn - 1) : [];
    const previousStage = previousEvents.find(
      (event) => event.data.kind === "stage",
    );
    const art = {
      ...p.gallery.describe(),
      previousScene: previousView(p.gallery, previousStage),
    };
    const awaitingOpening =
      turn <= 1 &&
      game.phase !== "retry" &&
      (game.phase === "staging" || (!art.openingReady && cursorId === 0));
    return {
      ...base,
      phase: awaitingOpening ? "preparing" : "playing",
      step:
        awaitingOpening && game.phase !== "staging"
          ? "Художник готовит первую сцену"
          : this.step,
      turn,
      events,
      previousStage,
      previousCast: stageScene(previousEvents, Infinity)?.cast ?? [],
      cursor,
      sceneTiming: p.engine.sceneTiming(p.run.id),
      art,
      openPromises: p.store.getOpenPromises(p.run.id).length,
    };
  }

  command(name: string, body: Body) {
    if (name === "start") {
      const old = this.play;
      const replace =
        body.newGame === true &&
        old?.store.getGame(old.run.id).phase === "finished";
      if (!this.run || replace) {
        const run = newRun(
          body,
          join(this.options.src, "../worlds/depo/notes.md"),
        );
        atomicJson(join(this.options.root, "current.json"), run);
        if (old) {
          old.gallery.close();
          old.store.close();
          if (this.stage instanceof Narrator) void this.stage.close(old.run.id);
          this.play = undefined;
        }
        this.run = run;
        this.prepare();
      }
      return { gameId: this.run.id };
    }
    if (body.gameId !== undefined && body.gameId !== this.run?.id)
      throw new HttpError(409, "Открыта другая история.");
    if (name === "retry" && this.error && body.turn === undefined)
      return this.retryPreparation(body);
    const p = this.play;
    if (!p) throw new HttpError(409, "Подготовка ещё идёт.");
    if (name === "portrait-retry")
      return retryVisiblePortrait(this.state(), body, p.gallery);
    const turn = body.turn;
    if (typeof turn !== "number" || !Number.isSafeInteger(turn) || turn < 1)
      throw new HttpError(400, "Некорректный номер хода.");
    if (name === "timing") return this.recordTiming(p, turn, body);
    const events = p.engine.readEvents(p.run.id, 0, turn);
    if (name === "cursor") {
      if (
        typeof body.index !== "number" ||
        !Number.isInteger(body.index) ||
        typeof body.outcome !== "boolean"
      )
        throw new HttpError(400, "Некорректная позиция.");
      const row = body.outcome
        ? events.find((e) => e.data.kind === "end")
        : events.filter(readable)[body.index];
      if (!row || (!body.outcome && row.data.kind === "end"))
        throw new HttpError(409, "Реплика пока недоступна.");
      p.engine.saveCursor(p.run.id, row.id);
      return { ok: true };
    }
    if (name === "retry") {
      const game = p.store.getGame(p.run.id);
      if (
        game.phase !== "retry" ||
        game.currentTurnId === null ||
        p.store.getTurn(game.currentTurnId).number !== turn
      )
        throw new HttpError(409, "Ход уже изменился.");
      return p.engine.resume(p.run.id);
    }
    return this.action(p, turn, body, events);
  }

  private recordTiming(p: Play, turn: number, body: Body) {
    if (
      !["reaction", "pause"].includes(String(body.kind)) ||
      typeof body.ms !== "number" ||
      body.ms < 0 ||
      body.ms > 86_400_000
    )
      throw new HttpError(400, "Некорректное время.");
    appendFileSync(
      p.files.journal,
      JSON.stringify({ turn, kind: body.kind, ms: body.ms, at: Date.now() }) +
        "\n",
    );
    return { ok: true };
  }

  private retryPreparation(body: Body) {
    if (body.notes !== undefined && this.run && body.notes !== this.run.notes) {
      const updated = newRun(
        { notes: body.notes, turnLimit: this.run.turnLimit },
        join(this.options.src, "../worlds/depo/notes.md"),
      );
      atomicJson(join(this.options.root, "current.json"), updated);
      this.run = updated;
    }
    this.prepare();
    return { ok: true };
  }

  private action(p: Play, turn: number, body: Body, events: PublicEvent[]) {
    if (
      typeof body.key !== "string" ||
      body.key.length < 1 ||
      body.key.length > 128 ||
      body.key === "opening"
    )
      throw new HttpError(400, "Требуется ключ действия.");
    const parent = p.store.database
      .prepare("SELECT id FROM turns WHERE game_id=? AND number=?")
      .get(p.run.id, turn);
    if (!parent) throw new HttpError(409, "Сцена не найдена.");
    const input = playerInput(body, events);
    this.syncWorld(p);
    try {
      const result = p.engine.submitTurn({
        gameId: p.run.id,
        parentTurnId: Number(parent.id),
        input,
        idempotencyKey: body.key,
      });
      return {
        ...result,
        events: p.engine
          .readEvents(p.run.id, 0, turn + 1)
          .filter((e) => e.data.kind === "reaction"),
      };
    } catch (err) {
      if (
        err instanceof Error &&
        /different action|no longer current|Unknown choice/iu.test(err.message)
      )
        throw new HttpError(409, "Ход уже изменился. Обновите сцену.");
      throw err;
    }
  }

  async stop() {
    this.abort.abort();
    await this.preparing;
    this.play?.gallery.close();
    await this.play?.engine.waitForIdle();
    if (this.play && this.stage instanceof Narrator)
      await this.stage.close(this.play.run.id);
    this.close();
  }

  close() {
    this.play?.gallery.close();
    this.play?.store.close();
    this.lease.close();
  }
}

function playerInput(body: Body, events: PublicEvent[]) {
  if (
    typeof body.text === "string" &&
    body.text.trim().length &&
    body.text.length <= 4000 &&
    body.choice === undefined
  )
    return { kind: "typed" as const, text: body.text };
  if (
    body.text === undefined &&
    typeof body.choice === "number" &&
    Number.isInteger(body.choice)
  ) {
    const choices = events.find((e) => e.data.kind === "choices")?.data
      .choices as { id: string; label: string }[] | undefined;
    const choice = choices?.[body.choice];
    if (choice)
      return {
        kind: "choice" as const,
        choiceId: choice.id,
        label: choice.label,
      };
  }
  throw new HttpError(400, "Выберите ответ или введите текст.");
}

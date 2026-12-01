import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { World, Story } from "../prep/index.js";
import { dressedBackground, filename, pictures, type Picture } from "./jobs.js";
import type { Renderer } from "./render.js";

type Batch = { succeeded: number; failed: number; attempted: Set<string> };
export type Scene = Pick<Story["opening"], "place" | "time" | "cast"> & {
  backgroundLook?: string;
};
type Framing = "waist-up-v1";

function webp(data: Uint8Array) {
  return (
    data.length > 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  );
}

function usableArt(path: string) {
  try {
    return webp(readFileSync(path, { encoding: null, flag: "r" }));
  } catch {
    return false;
  }
}

export class Gallery {
  private jobs: Picture[] = [];
  private readonly done = new Set<string>();
  private readonly active = new Map<string, AbortController>();
  private readonly manualRetries = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly framing = new Map<string, Framing>();
  private readonly manifest: string;
  private readonly abort = new AbortController();
  private retryAt = 0;
  private timer?: NodeJS.Timeout;
  private batch: Batch | undefined;
  private closed = false;
  private failedBatches = 0;
  private retriesExhausted = false;
  private scene: Scene;
  private first = new Set<string>();
  private mentioned = new Set<string>();

  constructor(
    private readonly directory: string,
    private world: World,
    private readonly opening: Story["opening"],
    private readonly render: Renderer,
    private readonly enabled = true,
    private readonly retryDelayMs = 30_000,
    scene: Scene = opening,
  ) {
    mkdirSync(directory, { recursive: true });
    this.manifest = join(directory, "manifest.json");
    try {
      const saved = JSON.parse(readFileSync(this.manifest, "utf8")) as {
        framing?: Record<string, unknown>;
      };
      for (const [file, frame] of Object.entries(saved.framing ?? {})) {
        if (frame === "waist-up-v1") this.framing.set(file, frame);
      }
    } catch {
      /* Pre-manifest saves remain compatible and use the conservative legacy crop. */
    }
    for (const name of readdirSync(directory)) {
      if (usableArt(join(directory, name))) this.done.add(name);
    }
    this.scene = scene;
    this.update(world, [], scene);
  }

  update(world: World, first: string[] = [], scene?: Scene) {
    this.world = world;
    if (scene) this.scene = scene;
    this.first = new Set(first);
    this.mentioned = new Set(
      world.heroes
        .map((hero) =>
          filename({ kind: "hero", subject: hero.name, variant: "neutral" }),
        )
        .filter((file) => this.first.has(file)),
    );
    this.jobs = pictures(world, this.opening);
    const focused = this.focusedFiles();
    const priority = new Set([...focused, ...this.first]);
    if (priority.size)
      this.jobs.sort(
        (a, b) =>
          this.rank(filename(b), focused, priority) -
          this.rank(filename(a), focused, priority),
      );
    this.recoverFocusedArtwork(focused);
    this.pump();
  }

  close() {
    this.closed = true;
    this.abort.abort();
    for (const controller of this.active.values()) controller.abort();
    clearTimeout(this.timer);
  }

  describe() {
    const backgrounds: Record<string, string> = Object.create(null) as Record<
      string,
      string
    >;
    const heroes: Record<string, Record<string, string>> = Object.create(
      null,
    ) as Record<string, Record<string, string>>;
    const places = Object.fromEntries(
      this.world.places.map((p) => [p.id, p.name]),
    );
    for (const job of this.jobs) {
      const file = filename(job);
      if (!this.done.has(file)) continue;
      const url = "/art/" + file;
      if (job.kind === "place")
        backgrounds[job.subject + "@" + job.variant] = url;
      else
        (heroes[job.subject] ??= Object.create(null) as Record<string, string>)[
          job.variant
        ] = url;
    }
    const sceneBackground = this.sceneBackgroundJob();
    const exactBackground = this.backgroundFor(this.scene);
    const jobs = sceneBackground ? [...this.jobs, sceneBackground] : this.jobs;
    const missing = jobs.filter((j) => !this.done.has(filename(j)));
    const focused = this.focusedFiles();
    const baseBackground = filename({
      kind: "place",
      subject: this.scene.place,
      variant: this.scene.time,
    });
    const sceneReady = this.available(focused);
    return {
      backgrounds,
      heroes,
      portraitStatus: Object.fromEntries(
        this.world.heroes.map((hero) => [
          hero.name,
          this.portraitStatus(hero.name),
        ]),
      ),
      heroFraming: Object.fromEntries(
        Object.entries(heroes).map(([hero, poses]) => [
          hero,
          Object.fromEntries(
            Object.keys(poses).map((pose) => [
              pose,
              this.framing.get(
                filename({ kind: "hero", subject: hero, variant: pose }),
              ) ?? "legacy-full-body",
            ]),
          ),
        ]),
      ),
      places,
      pending: this.enabled ? missing.length : 0,
      failed: this.enabled ? this.failures.size : 0,
      // Kept for clients from earlier saves; this now follows the stage being shown.
      openingReady: sceneReady,
      scene: {
        key: this.scene.place + "@" + this.scene.time,
        ...(this.scene.backgroundLook !== undefined
          ? { backgroundLook: this.scene.backgroundLook }
          : {}),
        ...(exactBackground
          ? { background: exactBackground }
          : this.done.has(baseBackground)
            ? { background: "/art/" + baseBackground }
            : {}),
        ready: sceneReady,
      },
    };
  }

  private portraitStatus(name: string) {
    const file = filename({ kind: "hero", subject: name, variant: "neutral" });
    if (this.done.has(file)) return "ready";
    if (!this.enabled) return "disabled";
    if (this.manualRetries.has(file)) return "retrying";
    if (this.retriesExhausted) return "unavailable";
    return this.failures.has(file) ? "retrying" : "pending";
  }

  /** Retry one neutral portrait without restarting the exhausted global queue. */
  retryPortrait(name: string) {
    if (!this.enabled || this.closed || !this.retriesExhausted) return false;
    const job = this.jobs.find(
      (candidate) =>
        candidate.kind === "hero" &&
        candidate.subject === name &&
        candidate.variant === "neutral",
    );
    if (!job) return false;
    const file = filename(job);
    if (this.done.has(file) || this.active.has(file) || this.active.size >= 3)
      return false;
    const controller = new AbortController();
    this.active.set(file, controller);
    this.manualRetries.add(file);
    void this.draw(
      job,
      file,
      { succeeded: 0, failed: 0, attempted: new Set([file]) },
      undefined,
      controller,
      true,
    );
    return true;
  }

  private focusedFiles() {
    const background =
      this.sceneBackgroundJob() ??
      this.jobs.find(
        (job) =>
          job.kind === "place" &&
          job.subject === this.scene.place &&
          job.variant === this.scene.time,
      );
    const files = background ? [filename(background)] : [];
    for (const hero of this.scene.cast) {
      // A first card may introduce a character before a portrait job exists.
      const portrait = this.jobs.find(
        (job) =>
          job.kind === "hero" &&
          job.subject === hero &&
          job.variant === "neutral",
      );
      if (portrait) files.push(filename(portrait));
    }
    return files;
  }

  private rank(file: string, focused: string[], priority: Set<string>) {
    if (file === focused[0]) return 4;
    if (focused.includes(file)) return 3;
    if (this.mentioned.has(file)) return 2;
    return Number(priority.has(file));
  }

  private sceneBackgroundJob() {
    return this.scene.backgroundLook === undefined
      ? undefined
      : this.backgroundJob(this.scene);
  }

  /** Return only the exact cached image for this scene, never a nearby fallback. */
  backgroundFor(scene: Scene) {
    const job = this.backgroundJob(scene);
    if (!job) return undefined;
    const file = filename(job);
    return this.done.has(file) ? "/art/" + file : undefined;
  }

  private backgroundJob(scene: Scene): Picture | undefined {
    const place = this.world.places.find((p) => p.id === scene.place);
    if (!place) return undefined;
    return scene.backgroundLook === undefined
      ? {
          kind: "place",
          subject: scene.place,
          variant: scene.time,
          description: place.look,
        }
      : dressedBackground(place, scene.time, scene.backgroundLook);
  }

  private available(files: string[]) {
    const missing = files.filter((file) => !this.done.has(file));
    return (
      !this.enabled ||
      missing.length === 0 ||
      (this.active.size === 0 &&
        (this.retriesExhausted ||
          missing.every((file) => this.failures.has(file))))
    );
  }

  /** Keep at most three renders active, making room only for the visible scene and first mentions. */
  private recoverFocusedArtwork(focused: string[]) {
    if (!this.enabled || this.closed) return;
    const desired = [
      ...focused.filter((file) => !this.done.has(file)),
      ...[...this.mentioned].filter(
        (file) => !this.done.has(file) && !focused.includes(file),
      ),
    ].slice(0, 3);
    const wanted = new Set(desired);
    const toStart = desired.filter(
      (file) => !this.done.has(file) && !this.active.has(file),
    );
    let needed = Math.max(0, this.active.size + toStart.length - 3);
    for (const [file, controller] of this.active) {
      if (needed === 0) break;
      if (!wanted.has(file) && !controller.signal.aborted) {
        controller.abort();
        needed--;
      }
    }
  }

  private pump() {
    if (
      this.closed ||
      !this.enabled ||
      this.retriesExhausted ||
      this.retryAt > Date.now()
    )
      return;
    const sceneBackground = this.sceneBackgroundJob();
    const jobs = sceneBackground ? [...this.jobs, sceneBackground] : this.jobs;
    const focused = this.focusedFiles();
    const priority = new Set([...focused, ...this.first]);
    jobs.sort(
      (a, b) =>
        this.rank(filename(b), focused, priority) -
        this.rank(filename(a), focused, priority),
    );
    for (const job of jobs) {
      if (this.active.size >= 3) break;
      const file = filename(job);
      if (
        this.done.has(file) ||
        this.active.has(file) ||
        this.batch?.attempted.has(file)
      )
        continue;
      const heroRef =
        job.kind === "hero" && job.variant !== "neutral"
          ? join(this.directory, filename({ ...job, variant: "neutral" }))
          : undefined;
      const backgroundRef =
        sceneBackground && file === filename(sceneBackground)
          ? join(
              this.directory,
              filename({
                kind: "place",
                subject: this.scene.place,
                variant: this.scene.time,
              }),
            )
          : undefined;
      if (heroRef && !existsSync(heroRef)) continue;
      const ref =
        heroRef ??
        (backgroundRef && existsSync(backgroundRef)
          ? backgroundRef
          : undefined);
      const controller = new AbortController();
      const batch = (this.batch ??= {
        succeeded: 0,
        failed: 0,
        attempted: new Set(),
      });
      batch.attempted.add(file);
      this.active.set(file, controller);
      void this.draw(job, file, batch, ref, controller);
    }
  }

  private async draw(
    job: Picture,
    file: string,
    batch: Batch,
    ref: string | undefined,
    controller: AbortController,
    manual = false,
  ) {
    try {
      const data = await this.render(
        job,
        this.world.style,
        ref,
        AbortSignal.any([this.abort.signal, controller.signal]),
      );
      if (!webp(data)) throw new Error("Illustrator returned an invalid image");
      const temp = join(this.directory, file + "." + randomUUID() + ".tmp");
      await writeFile(temp, data);
      await rename(temp, join(this.directory, file));
      this.done.add(file);
      if (job.kind === "hero") this.rememberFraming(file);
      this.failures.delete(file);
      batch.succeeded += 1;
    } catch {
      if (!controller.signal.aborted && !this.abort.signal.aborted) {
        this.failures.set(file, (this.failures.get(file) ?? 0) + 1);
        batch.failed += 1;
      }
    } finally {
      this.active.delete(file);
      if (manual) {
        this.manualRetries.delete(file);
      } else if (this.active.size === 0) {
        this.batch = undefined;
        if (batch.succeeded + batch.failed === 0) this.pump();
        else this.finishBatch(batch);
      } else this.pump();
    }
  }

  private rememberFraming(file: string) {
    this.framing.set(file, "waist-up-v1");
    const temp = this.manifest + "." + randomUUID() + ".tmp";
    writeFileSync(
      temp,
      JSON.stringify({ framing: Object.fromEntries(this.framing) }),
      { mode: 0o600 },
    );
    renameSync(temp, this.manifest);
  }

  private finishBatch(batch: Batch) {
    if (this.closed || batch.succeeded + batch.failed === 0) return;
    if (batch.succeeded > 0) {
      this.failedBatches = 0;
      this.pump();
      return;
    }
    this.failedBatches += 1;
    if (this.failedBatches >= 3) {
      this.retriesExhausted = true;
      return;
    }
    const backoff = Math.min(
      1_800_000,
      this.retryDelayMs * 2 ** (this.failedBatches - 1),
    );
    this.retryAt = Date.now() + backoff;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.pump();
    }, backoff + 1).unref();
  }
}

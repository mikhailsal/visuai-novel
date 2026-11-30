import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { World, Story } from "../prep/index.js";
import { filename, pictures, required, type Picture } from "./jobs.js";
import type { Renderer } from "./render.js";

type Batch = { succeeded: number; failed: number };

export class Gallery {
  private jobs: Picture[] = [];
  private readonly done = new Set<string>();
  private readonly active = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly abort = new AbortController();
  private retryAt = 0;
  private timer?: NodeJS.Timeout;
  private closed = false;
  private failedBatches = 0;
  private retriesExhausted = false;
  private openingAvailable = false;

  constructor(
    private readonly directory: string,
    private world: World,
    private readonly opening: Story["opening"],
    private readonly render: Renderer,
    private readonly enabled = true,
    private readonly retryDelayMs = 30_000,
  ) {
    mkdirSync(directory, { recursive: true });
    for (const name of readdirSync(directory)) this.done.add(name);
    this.update(world);
  }

  update(world: World, first: string[] = []) {
    this.world = world;
    this.jobs = pictures(world, this.opening);
    if (first.length)
      this.jobs.sort(
        (a, b) =>
          Number(first.includes(filename(b))) -
          Number(first.includes(filename(a))),
      );
    this.pump();
  }

  close() {
    this.closed = true;
    this.abort.abort();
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
    const missing = this.jobs.filter((j) => !this.done.has(filename(j)));
    this.openingAvailable ||=
      !this.enabled ||
      missing.every((j) => !required(j, this.opening)) ||
      (this.failures.size > 0 && this.active.size === 0);
    return {
      backgrounds,
      heroes,
      places,
      pending: this.enabled ? missing.length : 0,
      failed: this.enabled ? this.failures.size : 0,
      openingReady: this.openingAvailable,
    };
  }

  private pump() {
    if (
      this.closed ||
      !this.enabled ||
      this.retriesExhausted ||
      this.retryAt > Date.now() ||
      this.active.size > 0
    )
      return;
    const batch: Batch = { succeeded: 0, failed: 0 };
    for (const job of this.jobs) {
      if (this.active.size >= 3) break;
      const file = filename(job);
      if (this.done.has(file) || this.active.has(file)) continue;
      const ref =
        job.kind === "hero" && job.variant !== "neutral"
          ? join(this.directory, filename({ ...job, variant: "neutral" }))
          : undefined;
      if (ref && !existsSync(ref)) continue;
      this.active.add(file);
      void this.draw(job, file, batch, ref);
    }
  }

  private async draw(job: Picture, file: string, batch: Batch, ref?: string) {
    try {
      const data = await this.render(
        job,
        this.world.style,
        ref,
        this.abort.signal,
      );
      const temp = join(this.directory, file + "." + randomUUID() + ".tmp");
      await writeFile(temp, data);
      await rename(temp, join(this.directory, file));
      this.done.add(file);
      this.failures.delete(file);
      batch.succeeded += 1;
    } catch {
      this.failures.set(file, (this.failures.get(file) ?? 0) + 1);
      batch.failed += 1;
    } finally {
      this.active.delete(file);
      if (this.active.size === 0) this.finishBatch(batch);
    }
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

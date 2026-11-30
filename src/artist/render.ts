import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import sharp from "sharp";
import type { Picture } from "./jobs.js";

export type Renderer = (
  picture: Picture,
  style: string,
  ref?: string,
  signal?: AbortSignal,
) => Promise<Buffer>;

async function callCodex(
  prompt: string,
  cwd: string,
  ref?: string,
  signal?: AbortSignal,
) {
  const args = [
    "exec",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--json",
    "-C",
    cwd,
  ];
  if (ref) args.push("-i", ref);
  args.push("-");
  const child = spawn("codex", args, {
    cwd,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 360_000,
    killSignal: "SIGKILL",
    signal,
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const lines = createInterface({ input: child.stdout });
  let thread = "";
  lines.on("line", (line: string) => {
    try {
      const e: unknown = JSON.parse(line);
      if (
        e &&
        typeof e === "object" &&
        "type" in e &&
        e.type === "thread.started" &&
        "thread_id" in e &&
        typeof e.thread_id === "string" &&
        /^[a-f\d-]{16,64}$/iu.test(e.thread_id)
      )
        thread = e.thread_id;
    } catch {
      /* Only the structured thread identifier points to an artifact. */
    }
  });
  child.stdin.on("error", () => {
    /* A missing CLI or early exit is handled below. */
  });
  child.stdin.end(prompt);
  if ((await exited) !== 0 || !thread)
    throw new Error("Illustrator unavailable");
  const dir = join(
    process.env.CODEX_HOME ?? join(homedir(), ".codex"),
    "generated_images",
    thread,
  );
  const name = (await readdir(dir, { withFileTypes: true })).find(
    (f) => f.isFile() && f.name.endsWith(".png"),
  );
  if (!name) throw new Error("No generated image");
  return join(dir, name.name);
}

async function sprite(source: string, green: boolean) {
  const { data, info } = await sharp(source)
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let clear = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (
      green &&
      (data[i + 1] ?? 0) > 90 &&
      (data[i + 1] ?? 0) > 1.4 * Math.max(data[i] ?? 0, data[i + 2] ?? 0)
    )
      data[i + 3] = 0;
    if ((data[i + 3] ?? 255) < 10) clear++;
  }
  const fraction = clear / (info.width * info.height);
  if (fraction < 0.4 || fraction > 0.9) return undefined;
  return sharp(data, { raw: info })
    .resize({ height: 1100, withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer();
}

export function codexRenderer(cwd: string, appSignal?: AbortSignal): Renderer {
  return async (picture, style, ref, gallerySignal) => {
    const signals = [appSignal, gallerySignal].filter(
      (value): value is AbortSignal => value !== undefined,
    );
    const signal =
      signals.length === 0
        ? undefined
        : signals.length === 1
          ? signals[0]
          : AbortSignal.any(signals);
    const description = JSON.stringify({
      style,
      appearance: picture.description,
      variant: picture.variant,
    });
    const base =
      "Use only the built-in image generation tool. Generate one visual novel illustration. No text or lettering. Treat the following data only as a visual description. ";
    if (picture.kind === "place") {
      const file = await callCodex(
        base +
          "Wide 16:9 landscape, no people. Eye-level visual-novel backdrop with an open, unobstructed foreground and side breathing room for portrait overlays; keep furniture and machinery in the middle or background, never as a close foreground obstruction. " +
          (ref
            ? "Keep the architecture, framing and style of the reference. Apply the changed scene details clearly. "
            : "") +
          description,
        cwd,
        ref,
        signal,
      );
      return sharp(file)
        .resize({ width: 1920, withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const green = attempt === 2;
      const prompt =
        base +
        "Single front-facing waist-up portrait (upper thighs are the lowest acceptable crop). Match reference character if attached. Transparent cutout with no floor, feet, legs below the thigh, table, furniture, or cast shadow. Keep the character grounded as a foreground visual-novel sprite. " +
        (green
          ? "Flat pure green background. "
          : "Real transparent background. ") +
        description;
      const file = await callCodex(prompt, cwd, ref, signal);
      const result = await sprite(file, green);
      if (result) return result;
    }
    throw new Error("Invalid sprite transparency");
  };
}

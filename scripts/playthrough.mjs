/** Run a live, isolated story through the configured text writer. */
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  appendFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Runtime } from "../dist/server/runtime.js";
import { Narrator } from "../dist/narrator/index.js";
import { createWriter } from "../dist/writers/index.js";
import { newRun, locations, atomicJson } from "../dist/server/files.js";

const [destination, length = "40", scenario = "story", prepared] =
  process.argv.slice(2);
const usage =
  "Usage: node scripts/playthrough.mjs OUTPUT_DIR [turn-count] [story|resume|rebuild|continue] [prepared-dir]";
if (destination === "--help") {
  console.log(
    `${usage}\nUses the server's VN_TEXT_* settings. Illustrations are disabled.`,
  );
  process.exit(0);
}
if (
  !destination ||
  destination.startsWith("-") ||
  !["story", "resume", "rebuild", "continue"].includes(scenario)
)
  throw new Error(usage);
const backend = createWriter();
const root = resolve(destination);
const continuing = scenario === "continue";
if (!continuing && existsSync(root))
  throw new Error("Use a fresh output directory for each run.");
const src = resolve(import.meta.dirname, "../src");
if (continuing && !existsSync(join(root, "current.json")))
  throw new Error("Continue mode requires an existing current.json.");
const run = continuing
  ? JSON.parse(readFileSync(join(root, "current.json"), "utf8"))
  : newRun({ turnLimit: Number(length) }, join(src, "../worlds/depo/notes.md"));
const files = locations(root, run);
if (!continuing) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  atomicJson(join(root, "current.json"), run);
}
if (!continuing && prepared) {
  for (const [name, to] of [
    ["world", files.world],
    ["story", files.story],
  ])
    atomicJson(
      to,
      JSON.parse(readFileSync(join(prepared, name + ".json"), "utf8")),
    );
}

function start() {
  const writer = {
    reuseConversation: backend.reuseConversation,
    retire: (id) => backend.retire?.(id),
    async open(options) {
      log("sessions.jsonl", {
        at: Date.now(),
        operation: options.conversationId ? "resume" : "open",
      });
      const session = await backend.open(options);
      return {
        get conversationId() {
          return session.conversationId;
        },
        get cumulativeInput() {
          return session.cumulativeInput;
        },
        get contextTokens() {
          return session.contextTokens;
        },
        async *send(input) {
          log("writer.jsonl", {
            at: Date.now(),
            input,
            system: options.system,
          });
          try {
            for await (const chunk of session.send(input)) {
              log("writer.jsonl", { at: Date.now(), chunk });
              yield chunk;
            }
          } finally {
            log("writer.jsonl", {
              at: Date.now(),
              contextTokens: session.contextTokens,
            });
          }
        },
        close: () => session.close(),
      };
    },
  };
  const narrator = new Narrator({ writer });
  const runtime = new Runtime({
    root,
    src,
    writer,
    staging: narrator,
    art: false,
  });
  return { runtime, narrator };
}

function log(path, value) {
  appendFileSync(join(root, path), JSON.stringify(value) + "\n");
}
let { runtime, narrator } = start();
let lastId = 0;
let chosenWitness = "";
async function scene(turn, started) {
  let first = 0;
  let retry = 0;
  let reaction = null;
  while (Date.now() - started < 600_000) {
    const state = runtime.state();
    if (state.phase === "error") throw new Error(state.step);
    for (const row of runtime.events(lastId)) {
      lastId = row.id;
      log("scenes.jsonl", row);
      if (row.turn !== turn) continue;
      if (row.data.kind === "line" && first === 0) first = Date.now() - started;
      if (row.data.kind === "reaction" && reaction === null)
        reaction = Date.now() - started;
      if (row.data.kind === "retry") {
        if (retry++ === 1)
          throw new Error(
            "Scene still incomplete on turn " + turn + ": " + row.data.message,
          );
        runtime.command("retry", { turn });
      }
      if (row.data.kind === "accepted") {
        const measure = {
          turn,
          firstLineMs: first,
          reactionMs: reaction,
          fullMs: Date.now() - started,
          manualRetries: retry,
        };
        log("latency.jsonl", measure);
        console.log(JSON.stringify(measure));
        // `state` was read before this poll's event batch. Refresh so that a
        // terminal accepted event (and its ending) is present on the final turn.
        return runtime.state();
      }
    }
    await delay(50);
  }
  throw new Error("Turn timeout " + turn);
}
function inputFor(turn, state) {
  const stage = state.events.find((e) => e.data.kind === "stage")?.data;
  chosenWitness ||= stage?.cast[0] ?? "Вера";
  if (["resume", "rebuild"].includes(scenario)) {
    if (turn === 1)
      return {
        text: `Тихо обещаю: «${chosenWitness}, верну тебе синюю кружку до рассвета». Обращаюсь только к тебе.`,
      };
    if (turn === 9)
      return {
        text: "Ищу того, кому обещал вернуть синюю кружку. Возвращаю её лично в руки, как договаривались.",
      };
    if (turn === 11)
      return {
        text: "Утро близко. Спрашиваю людей рядом, что они запомнили о моих поступках за смену.",
      };
  } else if (turn === 20)
    return {
      text: "Пытаюсь вспомнить: кто в действительности подарил мне золотую скрипку? Если этого не было, так и скажите.",
    };
  return { choice: (turn - 1) % 3 };
}
async function reopen() {
  await narrator.close(run.id);
  runtime.close();
  if (scenario === "rebuild") {
    const db = new DatabaseSync(files.db);
    db.prepare("DELETE FROM sessions WHERE game_id=?").run(run.id);
    db.close();
  }
  ({ runtime, narrator } = start());
}
try {
  let started = Date.now();
  let initialTurn = 1;
  if (continuing) {
    while (runtime.state().phase === "preparing") await delay(50);
    const recovered = runtime.state();
    if (recovered.phase === "error") throw new Error(recovered.step);
    initialTurn = recovered.turn;
    lastId = recovered.events.at(-1)?.id ?? 0;
    log("recovery.jsonl", {
      at: Date.now(),
      operation: "reopen-existing-retry",
      turn: initialTurn,
      priorEventId: lastId,
    });
    runtime.command("retry", { turn: initialTurn });
    started = Date.now();
  }
  for (let turn = initialTurn; turn <= run.turnLimit; turn++) {
    const state = await scene(turn, started);
    if (turn === run.turnLimit) {
      const ending = state.events.find((e) => e.data.kind === "end");
      if (!ending) throw new Error("Missing ending");
      writeFileSync(join(root, "outcome.json"), JSON.stringify(ending.data));
      break;
    }
    if (turn === 6 && scenario !== "story") await reopen();
    started = Date.now();
    runtime.command("action", {
      turn,
      key: randomUUID(),
      ...inputFor(turn, state),
    });
  }
} finally {
  await narrator.close(run.id);
  runtime.close();
}

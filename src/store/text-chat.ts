import type { DatabaseSync } from "node:sqlite";
import type { ChatMessage, TurnContext } from "../staging/index.js";
import { transaction } from "./database.js";
import { appendPrivateEvent, readStageEvents } from "./event-rows.js";
import { facts, rebuildContext } from "./rebuild.js";
import { number, parse, text, type Turn } from "./records.js";

const historyBudget = 64 * 1024;

type SavedPrompt = {
  start: number;
  user: string;
  references?: string;
  memory?: string;
};

/** Freeze the request before streaming. Only completed turns join its prefix. */
export function prepareTextChat(
  database: DatabaseSync,
  turn: Turn,
  user: string,
  references: string,
): NonNullable<TurnContext["chat"]> {
  return transaction(database, () => {
    const saved = readPrompt(database, turn.id);
    const anchor = saved ?? readPrompt(database, turn.parentTurnId);
    const prior = anchor
      ? readHistory(database, turn, anchor.start)
      : undefined;
    if (saved) {
      return saved.start === turn.number
        ? { history: [], user: saved.user, references: prefix(saved) }
        : {
            history: prior?.messages ?? [],
            user: saved.user,
            references: prefix(prior?.first),
          };
    }

    const savedFacts =
      turn.parentTurnId === null
        ? ""
        : factNote(database, turn.gameId, turn.id);
    const current = savedFacts + user;
    const updated = references === prior?.references ? undefined : references;
    const withUpdates =
      updated === undefined
        ? current
        : `Обновлённые карточки мира. Используй эту версию.\n${updated}\n${current}`;
    const size = prior?.messages.reduce(
      (bytes, message) => bytes + Buffer.byteLength(message.content),
      Buffer.byteLength(withUpdates),
    );
    if (!prior?.first || size === undefined || size >= historyBudget) {
      const memory =
        turn.parentTurnId === null
          ? undefined
          : rebuildContext(database, turn.gameId, false, 2);
      const prompt: SavedPrompt = {
        start: turn.number,
        user: current,
        references,
        ...(memory === undefined ? {} : { memory }),
      };
      appendPrivateEvent(database, turn.id, "text_chat", prompt);
      return { history: [], user: prompt.user, references: prefix(prompt) };
    }

    const prompt: SavedPrompt = {
      start: prior.first.start,
      user: withUpdates,
      ...(updated === undefined ? {} : { references: updated }),
    };
    appendPrivateEvent(database, turn.id, "text_chat", prompt);
    return {
      history: prior.messages,
      user: prompt.user,
      references: prefix(prior.first),
    };
  });
}

function readPrompt(database: DatabaseSync, turnId: number | null) {
  if (turnId === null) return undefined;
  const row = database
    .prepare(
      "SELECT private_json FROM turn_events WHERE turn_id = ? AND kind = 'text_chat'",
    )
    .get(turnId);
  return row ? (parse(text(row.private_json)) as SavedPrompt) : undefined;
}

function readHistory(database: DatabaseSync, turn: Turn, start: number) {
  const rows = database
    .prepare(
      `
    SELECT t.id, e.private_json FROM turns t JOIN turn_events e ON e.turn_id = t.id
    WHERE t.game_id = ? AND t.number >= ? AND t.number < ?
      AND t.status = 'complete' AND e.kind = 'text_chat' ORDER BY t.number
  `,
    )
    .all(turn.gameId, start, turn.number);
  const messages: ChatMessage[] = [];
  let first: SavedPrompt | undefined;
  let references: string | undefined;
  for (const row of rows) {
    const prompt = parse(text(row.private_json)) as SavedPrompt;
    first ??= prompt;
    references = prompt.references ?? references;
    messages.push(
      { role: "user", content: prompt.user },
      {
        role: "assistant",
        content: playedScene(database, turn.gameId, number(row.id)),
      },
    );
  }
  return { first, references, messages };
}

function prefix(prompt: SavedPrompt | undefined): string {
  return [prompt?.references, prompt?.memory].filter(Boolean).join("\n\n");
}

function playedScene(
  database: DatabaseSync,
  gameId: string,
  turnId: number,
): string {
  const known = sceneFacts(database, gameId, turnId).map(
    ({ text, knownBy, witnesses }) =>
      `${text} (свидетели: ${witnesses.join(", ") || "нет"}; знают: ${knownBy.join(", ") || "нет"})`,
  );
  const rows = ["<played_scene>"];
  for (const event of readStageEvents(database, turnId)) {
    if (event.kind === "portrait" || event.kind === "choices") continue;
    if (event.kind === "memory") {
      rows.push(
        JSON.stringify({
          kind: "memory",
          summary: event.summary,
          facts: known,
          promises: [],
          resolved: [],
        }),
      );
      break; // The separately published terminal event follows memory in SQLite.
    }
    rows.push(JSON.stringify(event));
  }
  rows.push("</played_scene>");
  return rows.join("\n");
}

function factNote(
  database: DatabaseSync,
  gameId: string,
  turnId: number,
): string {
  const entries = sceneFacts(database, gameId, turnId);
  return entries.length
    ? `Зафиксированные факты и кто их знает:\n${JSON.stringify(entries)}\n`
    : "";
}

function sceneFacts(database: DatabaseSync, gameId: string, turnId: number) {
  return facts(database, gameId, turnId).filter((entry) => !entry.secret);
}

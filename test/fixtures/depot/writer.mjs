import { readFileSync } from "node:fs";
const load = (name) => readFileSync(new URL(name, import.meta.url), "utf8");

/** Replay six complete, previously recorded provider responses in arbitrarily split chunks. */
export class RecordedWriter {
  calls = 0;
  turn = 0;
  async open() {
    const recording = this;
    return {
      conversationId: "recorded",
      contextTokens: 2000,
      async *send() {
        const call = recording.calls++;
        const output =
          call === 0
            ? load("prep-world.json")
            : call === 1
              ? load("prep-story.json")
              : load("arc-turn" + ++recording.turn + ".jsonl");
        for (let i = 0; i < output.length; i += 137)
          yield output.slice(i, i + 137);
      },
      async close() {},
    };
  }
}

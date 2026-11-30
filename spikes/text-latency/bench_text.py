#!/usr/bin/env python3
"""Text turn latency for three harnesses: a process per turn vs one persistent session.

Writes results-text.tsv, the generated scenes to out/<harness>-<mode>-turn<N>.json
and the raw event streams to logs/text-<harness>-<mode>.jsonl.
Usage: bench_text.py [claude-sonnet|claude-opus|agy|agy:<model-id>|codex ...]   (default: all, in parallel)
"""
import json
import os
import pathlib
import subprocess
import sys
import threading
import time
import traceback
from collections.abc import Callable

D = pathlib.Path(__file__).resolve().parent
SYSTEM = (D / "prompt-system.txt").read_text()
TURN1 = (D / "prompt-turn1.txt").read_text()
TURN2 = (D / "prompt-turn2.txt").read_text()
RESULTS = D / "results-text.tsv"
# agy keeps its login in the desktop keyring and skips it when it sees an SSH session.
ENV = {k: v for k, v in os.environ.items() if k != "SSH_CONNECTION"}
LOCK = threading.Lock()

CLAUDE = ["claude", "-p", "--tools", "", "--setting-sources", "", "--strict-mcp-config",
          "--no-session-persistence", "--system-prompt", SYSTEM, "--output-format", "stream-json",
          "--verbose", "--include-partial-messages"]
AGY_OUT = ["--output-format", "stream-json", "--print-timeout", "300s"]
CODEX = ["codex", "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--json", "-C", str(D)]


def check_format(text):
    """Return 'ok lines/choices' or the reason the scene JSON is not usable."""
    body = text.strip()
    if body.startswith("```"):
        body = body.strip("`").split("\n", 1)[-1].rsplit("```", 1)[0]
    try:
        scene = json.loads(body)
        lines, choices = scene["lines"], scene["choices"]
        reactions_ok = all(2 <= len(c["reaction"]) <= 3 for c in choices)
        ok = 8 <= len(lines) <= 10 and len(choices) == 3 and reactions_ok
        return f"{'ok' if ok else 'off-spec'} {len(lines)}/{len(choices)}"
    except (ValueError, KeyError, TypeError) as err:
        return f"bad-json {type(err).__name__}"


def record(harness, mode, turn, wall, first, text):
    (D / "out" / f"{harness}-{mode}-turn{turn}.json").write_text(text)
    first_s = f"{first:.1f}" if first is not None else "-"
    row = [harness, mode, str(turn), f"{wall:.1f}", first_s, str(len(text)), check_format(text)]
    with LOCK:
        with RESULTS.open("a") as fh:
            fh.write("\t".join(row) + "\n")
        print(" ".join(row), flush=True)


def read_turn(proc, parse, started, raw):
    """Read stdout until the harness reports the end of the turn."""
    first = None
    for line in proc.stdout:
        raw.write(f"{time.time() - started:.2f}\t{line}")
        try:
            event = json.loads(line)
        except ValueError:
            continue
        got_text, final = parse(event)
        if got_text and first is None:
            first = time.time() - started
        if final is not None:
            return time.time() - started, first, final
    return time.time() - started, first, ""


def parse_claude(event):
    if event.get("type") == "stream_event":
        delta = event.get("event", {}).get("delta", {})
        return delta.get("type") == "text_delta", None
    if event.get("type") == "result":
        return False, event.get("result") or ""
    return False, None


def parse_agy(event):
    if event.get("event") == "step_update":
        step = event["step_update"]
        return step.get("step_type") == "agent_response" and bool(step.get("text_delta")), None
    if event.get("event") == "result":
        return False, event.get("result", {}).get("response") or ""
    return False, None


class CodexParser:
    """Codex emits whole messages, not deltas; the last agent message is the scene."""

    def __init__(self):
        self.thread_id, self.text = None, ""

    def __call__(self, event):
        if event.get("type") == "thread.started":
            self.thread_id = event.get("thread_id")
        item = event.get("item", {})
        if event.get("type") == "item.completed" and item.get("type") == "agent_message":
            self.text = item.get("text", "")
            return True, None
        if event.get("type") == "turn.completed":
            return False, self.text
        return False, None


def spawn(name, argv, stdin=subprocess.DEVNULL):
    err = (D / "logs" / f"text-{name}.err").open("a")
    return subprocess.Popen(argv, stdin=stdin, stdout=subprocess.PIPE, stderr=err,
                            text=True, env=ENV, cwd=D)


def finish(proc):
    try:
        proc.wait(timeout=60)
    except subprocess.TimeoutExpired:
        proc.kill()


def one_shot(harness, mode, turn, argv, parse):
    """One process per turn: the wall time includes process start and exit."""
    with (D / "logs" / f"text-{harness}-{mode}.jsonl").open("a") as raw:
        started = time.time()
        proc = spawn(f"{harness}-{mode}", argv)
        _, first, text = read_turn(proc, parse, started, raw)
        finish(proc)
        record(harness, mode, turn, time.time() - started, first, text)


def persistent(harness, argv, make_message, parse, first_prompt):
    """One process for the whole game: each turn is a line written to its stdin."""
    with (D / "logs" / f"text-{harness}-session.jsonl").open("a") as raw:
        boot = time.time()
        proc = spawn(f"{harness}-session", argv, stdin=subprocess.PIPE)
        for turn, prompt in ((1, first_prompt), (2, TURN2)):
            started = boot if turn == 1 else time.time()  # turn 1 pays for the process start
            proc.stdin.write(json.dumps(make_message(prompt), ensure_ascii=False) + "\n")
            proc.stdin.flush()
            wall, first, text = read_turn(proc, parse, started, raw)
            record(harness, "session", turn, wall, first, text)
        proc.stdin.close()
        finish(proc)


def bench_claude(model):
    name = f"claude-{model}"
    one_shot(name, "spawn", 1, CLAUDE + ["--model", model, TURN1], parse_claude)
    persistent(name, CLAUDE + ["--model", model, "--input-format", "stream-json"],
               lambda p: {"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": p}]}},
               parse_claude, TURN1)


def bench_agy(model=None):
    """Default model: spawn and session. A named model: session only, to spare the quota."""
    name = f"agy-{model}" if model else "agy"
    pick = ["--model", model] if model else []
    if not model:
        one_shot(name, "spawn", 1, ["agy", "-p", SYSTEM + "\n\n" + TURN1] + AGY_OUT, parse_agy)
    persistent(name, ["agy"] + AGY_OUT + pick + ["--input-format", "stream-json"],
               lambda p: {"event": "user", "message": {"content": p}}, parse_agy, SYSTEM + "\n\n" + TURN1)


def bench_codex():
    parser = CodexParser()
    one_shot("codex", "spawn", 1, CODEX + [SYSTEM + "\n\n" + TURN1], parser)
    if parser.thread_id:  # codex exec has no stdin session; resume keeps the thread's context
        one_shot("codex", "resume", 2, ["codex", "exec", "resume", parser.thread_id, TURN2,
                                        "--skip-git-repo-check", "--json"], CodexParser())


BENCHES: dict[str, Callable[[], None]] = {
    "claude-sonnet": lambda: bench_claude("sonnet"),
    "claude-opus": lambda: bench_claude("opus"),
    "agy": bench_agy,
    "codex": bench_codex,
}


def guarded(name):
    try:
        if name.startswith("agy:"):
            bench_agy(name.split(":", 1)[1])
        else:
            BENCHES[name]()
    except Exception:  # a spike: report the failure and let the other harnesses finish
        with LOCK:
            print(f"{name} FAILED\n{traceback.format_exc()}", flush=True)


if __name__ == "__main__":
    wanted = sys.argv[1:] or list(BENCHES)
    (D / "out").mkdir(exist_ok=True)
    (D / "logs").mkdir(exist_ok=True)
    if not RESULTS.exists():
        RESULTS.write_text("harness\tmode\tturn\twall_s\tfirst_text_s\tchars\tformat lines/choices\n")
    threads = [threading.Thread(target=guarded, args=(name,)) for name in wanted]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    print("done")

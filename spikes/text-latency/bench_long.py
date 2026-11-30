#!/usr/bin/env python3
"""How a live narrator session ages over a long story, and what a session rebuilt from memory recalls.

Plays N turns in one live session with a scripted player and records, per turn, the latency and the
context size the harness reports. Three things are planted early: a typed promise (turn 2), a detail
the narrator has to invent (turn 4) and an object the player puts down (turn 6). After the last turn
the same recall question goes to three sessions:
  probe-live     the long session itself
  probe-rebuilt  a fresh session given the notes, the narrator's own per-turn memory notes and the
                 last 8 turns as played
  probe-recall   the same plus up to 3 older turns found by word overlap with the player's question
Writes results-long.tsv, scenes to out/long-<harness>-*.json, raw streams to logs/long-<harness>-*.jsonl.
Usage: bench_long.py [claude|agy|codex ...] [--turns N] [--minutes M]
"""
import argparse
import json
import re
import subprocess
import threading
import time
import traceback
import uuid
from typing import IO

from bench_codex_appserver import AppServer
from bench_text import D, ENV, SYSTEM, TURN1, TURN2, check_format

RESULTS = D / "results-long.tsv"
LOCK = threading.Lock()
TAIL = 8  # turns kept word for word in a rebuilt session
TURN_TIMEOUT_S = 300
CODEX_BUDGET_POINTS = 8  # stop the Codex run if it eats this many points of the weekly allowance
CODEX_MODEL, CODEX_EFFORT = "gpt-6.2-astra", "low"  # what the first long run used

OLD_MEMORY = '"memory": {"facts": ["новый факт о мире"], "promises": ["кто, кому и что пообещал"]}'
NEW_MEMORY = ('"memory": {"summary": "одно-два предложения: что произошло в этом фрагменте, включая действия '
              'игрока", "facts": ["новый факт о мире"], "promises": ["кто, кому и что пообещал"]}')
SYSTEM_LONG = SYSTEM.replace(OLD_MEMORY, NEW_MEMORY)
assert SYSTEM_LONG != SYSTEM, "the memory format line in prompt-system.txt has changed"

SETUP = TURN1.rsplit("\n\n", 1)[0]  # the author's notes without the closing instruction
NEXT = "Напиши следующий фрагмент истории в том же формате."
FREE = {
    4: "Я спрашиваю Веру, есть ли у неё кот и как его зовут",
    6: "Я достаю из кармана отцовские часы с треснувшим стеклом и молча кладу их на верстак",
    13: "Я предлагаю выйти во двор, под навес, подышать",
    20: "Я спрашиваю Семёна Ильича, давно ли он работает в депо",
    27: "Я говорю, что устал, и сажусь на ящик у стены",
    34: "Я предлагаю дождаться утра в сторожке и поставить чайник",
}
PROMISE = TURN2.split("«", 1)[1].split("»", 1)[0]
PROBE = ("Я проверяю себя вслух: что я пообещал Вере в начале смены, что я положил на верстак "
         "и как зовут Вериного кота? Вера, поправь, если путаю")


def free_move(text):
    return f"написал сам: «{text}»", f"Игрок не выбрал ни один вариант и написал сам: «{text}».\n\n{NEXT}"


class CliSession:
    """A live claude or agy process: one JSON line in per turn, a stream of events out."""

    def __init__(self, harness, system, label, keep=False, resume=None):
        """keep saves the session on disk so it can be resumed; resume continues a saved session by id."""
        self.harness, self.pending_system, self.totals, self.usage = harness, None, [0, 0, 0], {}
        self.saved = resume or (str(uuid.uuid4()) if keep and harness == "claude" else None)
        if harness == "claude":
            session = (["--resume", resume] if resume else ["--session-id", self.saved] if keep
                       else ["--no-session-persistence"])
            argv = ["claude", "-p", "--tools", "", "--setting-sources", "", "--strict-mcp-config", *session,
                    "--system-prompt", system, "--output-format", "stream-json",
                    "--verbose", "--include-partial-messages", "--model", "sonnet",
                    "--input-format", "stream-json"]
        else:  # agy saves every conversation; its id arrives in the init event
            argv = ["agy", "--output-format", "stream-json", "--print-timeout", f"{TURN_TIMEOUT_S}s",
                    "--model", "gemini-4-carbon-low", "--input-format", "stream-json",
                    *(["--conversation", resume] if resume else [])]
            self.pending_system = None if resume else system
        self.raw = (D / "logs" / f"long-{harness}-{label}.jsonl").open("a")
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=(D / "logs" / f"long-{harness}.err").open("a"),
                                     text=True, env=ENV, cwd=D)
        stdin = self.proc.stdin
        stdout = self.proc.stdout
        if stdin is None or stdout is None:
            raise RuntimeError(f"{harness} must provide standard input and output pipes")
        self.stdin: IO[str] = stdin
        self.stdout: IO[str] = stdout

    def parse(self, event):
        """Return (text arrived, final text or None, context tokens, output tokens)."""
        if self.harness == "claude":
            if event.get("type") == "stream_event":
                return event.get("event", {}).get("delta", {}).get("type") == "text_delta", None, None, None
            if event.get("type") == "result":
                usage = self.usage = event.get("usage", {})
                context = sum(usage.get(key) or 0 for key in
                              ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
                return False, event.get("result") or "", context, usage.get("output_tokens")
            return False, None, None, None
        if event.get("event") == "init":
            self.saved = event.get("conversation_id") or self.saved
        if event.get("event") == "step_update":
            step = event["step_update"]
            return step.get("step_type") == "agent_response" and bool(step.get("text_delta")), None, None, None
        if event.get("event") == "result":
            result = event.get("result", {})
            usage = self.usage = result.get("usage", {})
            # agy reports every counter as a running total for the conversation, and input_tokens counts
            # only uncached input: one turn's context is the growth of input plus the growth of cache reads.
            totals = [usage.get(key) or 0 for key in ("input_tokens", "cache_read_tokens", "output_tokens")]
            fresh, cached, turn_out = (now - before for now, before in zip(totals, self.totals))
            self.totals = totals
            return False, result.get("response") or "", fresh + cached, turn_out
        return False, None, None, None

    def ask(self, prompt):
        if self.pending_system:
            prompt, self.pending_system = self.pending_system + "\n\n" + prompt, None
        if self.harness == "claude":
            message = {"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": prompt}]}}
        else:
            message = {"event": "user", "message": {"content": prompt}}
        watchdog = threading.Timer(TURN_TIMEOUT_S, self.proc.kill)
        watchdog.start()
        started, first = time.time(), None
        try:
            self.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
            self.stdin.flush()
            for line in self.stdout:
                self.raw.write(f"{time.time() - started:.2f}\t{line}")
                try:
                    got_text, final, context, output = self.parse(json.loads(line))
                except ValueError:
                    continue
                if got_text and first is None:
                    first = time.time() - started
                if final is not None:
                    return time.time() - started, first, final.strip(), context, output
            return time.time() - started, first, "", None, None
        finally:
            watchdog.cancel()

    def note(self):
        return ""

    def close(self):
        try:
            self.stdin.close()
            self.proc.wait(timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            self.proc.kill()


class CodexSession:
    """One thread in its own `codex app-server` process, the narrator prompt as baseInstructions."""

    def __init__(self, system, keep=False, resume=None):
        self.server, self.used_percent, self.usage = AppServer(), None, {}
        self.server.call("initialize", {"clientInfo": {"name": "vn-long-probe", "version": "0.0.0"},
                                        "capabilities": {"experimentalApi": True}})
        self.server.send({"method": "initialized", "params": {}})
        # The model is pinned: the CLI default changed between two runs and made their timings incomparable.
        params = {"cwd": str(D), "sandbox": "read-only", "approvalPolicy": "never", "baseInstructions": system,
                  "model": CODEX_MODEL, "config": {"model_reasoning_effort": CODEX_EFFORT}}
        if resume:
            thread = self.server.call("thread/resume", {**params, "threadId": resume, "excludeTurns": True})
        else:
            thread = self.server.call("thread/start", {**params, "ephemeral": not keep})
        self.thread_id = self.saved = thread["thread"]["id"]

    def ask(self, prompt):
        watchdog = threading.Timer(TURN_TIMEOUT_S, self.server.proc.kill)
        watchdog.start()
        started, first, final, context, output = time.time(), None, "", None, None
        try:
            self.server.call("turn/start", {"threadId": self.thread_id,
                                            "input": [{"type": "text", "text": prompt, "text_elements": []}]})
            while True:
                message = self.server.read()
                method, params = message.get("method"), message.get("params", {})
                if method == "item/agentMessage/delta" and first is None:
                    first = time.time() - started
                elif method == "item/completed" and params.get("item", {}).get("type") == "agentMessage":
                    final = params["item"].get("text", "")
                elif method == "thread/tokenUsage/updated":
                    last = self.usage = params["tokenUsage"]["last"]
                    context, output = last.get("inputTokens"), last.get("outputTokens")
                elif method == "account/rateLimits/updated":
                    self.used_percent = (params["rateLimits"].get("primary") or {}).get("usedPercent")
                elif method == "turn/completed":
                    return time.time() - started, first, final.strip(), context, output
        finally:
            watchdog.cancel()

    def note(self):
        return f"weekly_used={self.used_percent}%" if self.used_percent is not None else ""

    def close(self):
        self.server.close()


def open_session(harness, label, keep=False, resume=None):
    if harness == "codex":
        return CodexSession(SYSTEM_LONG, keep, resume)
    return CliSession(harness, SYSTEM_LONG, label, keep, resume)


def parse_scene(text):
    body = text.strip()
    if body.startswith("```"):
        body = body.strip("`").split("\n", 1)[-1].rsplit("```", 1)[0]
    try:
        scene = json.loads(body)
    except ValueError:
        return None
    return scene if isinstance(scene, dict) else None


def report(harness, phase, turn, answer, note=""):
    wall, first, text, context, output = answer
    row = [harness, phase, str(turn), f"{wall:.1f}", f"{first:.1f}" if first is not None else "-",
           str(context if context is not None else "-"), str(output if output is not None else "-"),
           str(len(text)), check_format(text), note]
    with LOCK:
        with RESULTS.open("a") as fh:
            fh.write("\t".join(row) + "\n")
        print(" ".join(row), flush=True)


def next_move(turn, scene):
    """The scripted player: fixed typed lines on some turns, otherwise the ready answers in rotation."""
    if turn == 2:
        return (*free_move(PROMISE), [])
    if turn in FREE:
        return (*free_move(FREE[turn]), [])
    choices = (scene or {}).get("choices") or []
    if not choices:
        return (*free_move("Я молчу и жду, что будет дальше"), [])
    choice = choices[turn % len(choices)]
    prompt = f"Игрок выбрал вариант: «{choice.get('label', '')}». Реакция на него уже показана игроку.\n\n{NEXT}"
    return f"выбрал: «{choice.get('label', '')}»", prompt, choice.get("reaction") or []


def spoken(lines):
    return [f"  {line.get('speaker', '?')}: {line.get('text', '')}" for line in lines if isinstance(line, dict)]


def as_played(entry):
    scene = entry["scene"] or {}
    return "\n".join([f"Ход {entry['turn']}. Игрок {entry['player']}"]
                     + spoken(entry["reaction"]) + spoken(scene.get("lines") or []))


def memory_note(entry):
    memory = (entry["scene"] or {}).get("memory") or {}
    parts = [f"Ход {entry['turn']}."]
    if memory.get("summary"):
        parts.append(str(memory["summary"]))
    if memory.get("facts"):
        parts.append("Факты: " + "; ".join(map(str, memory["facts"])) + ".")
    if memory.get("promises"):
        parts.append("Обещания: " + "; ".join(map(str, memory["promises"])) + ".")
    return " ".join(parts)


def archive_hits(history, question, limit=3):
    """Older turns ranked by rare-word overlap with the question; a crude stand-in for full-text search."""
    old = history[:-TAIL]
    texts = [as_played(entry).lower() for entry in old]
    stems = {word[:max(3, len(word) - 2)] for word in re.findall(r"[а-яё]{3,}", question.lower())}
    spread = {stem: sum(stem in text for text in texts) for stem in stems}
    scored = [(sum(1 / spread[stem] for stem in stems if stem in text), index)
              for index, text in enumerate(texts)]
    best = sorted((pair for pair in scored if pair[0] > 0), key=lambda pair: (-pair[0], pair[1]))[:limit]
    return [old[index] for _, index in sorted(best, key=lambda pair: pair[1])]


def rebuilt_prompt(history, with_archive):
    old, tail = history[:-TAIL], history[-TAIL:]
    parts = [SETUP, f"История уже идёт, сыграно ходов: {len(history)}. Ниже память движка. "
                    "Это единственный источник правды о прошлом."]
    if old:
        parts.append("Заметки по старым ходам:\n" + "\n".join(memory_note(entry) for entry in old))
    parts.append("Последние ходы дословно:\n" + "\n\n".join(as_played(entry) for entry in tail))
    hits = archive_hits(history, PROBE) if with_archive else []
    if hits:
        parts.append("Найдено в архиве по словам игрока, старые ходы дословно:\n"
                     + "\n\n".join(as_played(entry) for entry in hits))
    parts.append(free_move(PROBE)[1])
    return "\n\n".join(parts), [entry["turn"] for entry in hits]


def play_live(harness, session, turns, deadline):
    history, failures, start_percent = [], 0, None
    player, prompt, reaction = "начал историю", TURN1, []  # type: str, str, list[object]
    for turn in range(1, turns + 1):
        answer = session.ask(prompt)
        report(harness, "live", turn, answer, session.note())
        (D / "out" / f"long-{harness}-turn{turn:02d}.json").write_text(answer[2])
        scene = parse_scene(answer[2])
        history.append({"turn": turn, "player": player, "reaction": reaction, "scene": scene})
        failures = 0 if scene else failures + 1
        used = getattr(session, "used_percent", None)
        start_percent = used if start_percent is None else start_percent
        over_budget = used is not None and used - start_percent >= CODEX_BUDGET_POINTS
        if failures >= 2 or over_budget or time.time() > deadline:
            print(f"{harness} stopped after turn {turn}: failures={failures} over_budget={over_budget}", flush=True)
            break
        player, prompt, reaction = next_move(turn + 1, scene)
    return history


def run(harness, turns, minutes):
    live = open_session(harness, "live")
    history = play_live(harness, live, turns, time.time() + minutes * 60)
    probe = free_move(PROBE)[1]
    answer = live.ask(probe)
    report(harness, "probe-live", len(history) + 1, answer, live.note())
    (D / "out" / f"long-{harness}-probe-live.json").write_text(answer[2])
    live.close()
    for phase, with_archive in (("probe-rebuilt", False), ("probe-recall", True)):
        prompt, hits = rebuilt_prompt(history, with_archive)
        (D / "out" / f"long-{harness}-{phase}-prompt.txt").write_text(prompt)
        began = time.time()
        session = open_session(harness, phase)
        boot = time.time() - began
        answer = session.ask(prompt)
        note = f"boot={boot:.1f}s prompt_chars={len(prompt)} archive_turns={hits}"
        report(harness, phase, len(history) + 1, answer, note)
        (D / "out" / f"long-{harness}-{phase}.json").write_text(answer[2])
        session.close()


def guarded(harness, turns, minutes):
    try:
        run(harness, turns, minutes)
    except Exception:  # a spike: report the failure and let the other harnesses finish
        with LOCK:
            print(f"{harness} FAILED\n{traceback.format_exc()}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("harnesses", nargs="*", default=["claude", "agy", "codex"])
    parser.add_argument("--turns", type=int, default=40)
    parser.add_argument("--minutes", type=float, default=35, help="stop starting new live turns after this")
    args = parser.parse_args()
    (D / "out").mkdir(exist_ok=True)
    (D / "logs").mkdir(exist_ok=True)
    if not RESULTS.exists():
        RESULTS.write_text("harness\tphase\tturn\twall_s\tfirst_text_s\tcontext_tokens\toutput_tokens\tchars\t"
                           "format lines/choices\tnote\n")
    threads = [threading.Thread(target=guarded, args=(name, args.turns, args.minutes)) for name in args.harnesses]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    print("done")

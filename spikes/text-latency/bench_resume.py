#!/usr/bin/env python3
"""Does resuming a saved session after the process exits beat rebuilding it from memory?

play  plays N turns in a saved session, exits the process, resumes the session in a new process and
      asks the recall question (the "closed the game by accident" case)
late  resumes the sessions saved by `play` once more; run it after the provider cache has expired
old   resumes an older saved session by id: `old agy <conversation-id>`
Every row carries the provider's raw usage counters, which show how much of the context was read
from cache. Appends to results-resume.tsv; saved session ids live in out/resume-sessions.json.
Usage: bench_resume.py play|late [claude|agy|codex ...] [--turns N]
       bench_resume.py old <harness> <session-id>
"""
import argparse
import json
import threading
import time
import traceback

from bench_long import D, LOCK, PROBE, TURN1, free_move, next_move, open_session, parse_scene
from bench_text import check_format

RESULTS = D / "results-resume.tsv"
SESSIONS = D / "out" / "resume-sessions.json"


def report(harness, phase, turn, answer, session, note=""):
    wall, first, text, context, _ = answer
    row = [harness, phase, str(turn), f"{wall:.1f}", f"{first:.1f}" if first is not None else "-",
           str(context if context is not None else "-"), str(len(text)), check_format(text), note,
           json.dumps(session.usage, ensure_ascii=False)]
    with LOCK:
        with RESULTS.open("a") as fh:
            fh.write("\t".join(row) + "\n")
        print(" ".join(row), flush=True)


def remember(harness, record):
    with LOCK:
        saved = json.loads(SESSIONS.read_text()) if SESSIONS.exists() else {}
        saved[harness] = record
        SESSIONS.write_text(json.dumps(saved, ensure_ascii=False, indent=1))


def resume(harness, phase, record):
    began = time.time()
    session = open_session(harness, phase, resume=record["id"])
    boot = time.time() - began
    if harness == "agy" and record.get("agy_totals"):
        session.totals = list(record["agy_totals"])  # only right if agy keeps counting across processes
    answer = session.ask(free_move(PROBE)[1])
    report(harness, phase, record.get("turns", 0) + 1, answer, session, f"boot={boot:.1f}s")
    (D / "out" / f"resume-{harness}-{phase}.json").write_text(answer[2])
    session.close()


def play(harness, turns):
    session = open_session(harness, "resume-play", keep=True)
    prompt = TURN1
    for turn in range(1, turns + 1):
        answer = session.ask(prompt)
        report(harness, "play", turn, answer, session)
        _, prompt, _ = next_move(turn + 1, parse_scene(answer[2]))
    record = {"id": session.saved, "turns": turns, "agy_totals": getattr(session, "totals", None),
              "closed_at": time.strftime("%Y-%m-%d %H:%M:%S")}
    session.close()
    remember(harness, record)
    resume(harness, "resume-now", record)


def guarded(job, *args):
    try:
        job(*args)
    except Exception:  # a spike: report the failure and let the other harnesses finish
        with LOCK:
            print(f"{args[0]} FAILED\n{traceback.format_exc()}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["play", "late", "old"])
    parser.add_argument("rest", nargs="*")
    parser.add_argument("--turns", type=int, default=10)
    args = parser.parse_args()
    if not RESULTS.exists():
        RESULTS.write_text("harness\tphase\tturn\twall_s\tfirst_text_s\tcontext_tokens\tchars\t"
                           "format lines/choices\tnote\traw_usage\n")
    if args.mode == "old":
        guarded(resume, args.rest[0], "resume-old", {"id": args.rest[1]})
    else:
        names = args.rest or ["claude", "agy", "codex"]
        if args.mode == "play":
            threads = [threading.Thread(target=guarded, args=(play, name, args.turns)) for name in names]
        else:
            saved = json.loads(SESSIONS.read_text())
            threads = [threading.Thread(target=guarded, args=(resume, name, "resume-late", saved[name]))
                       for name in names]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
    print("done")

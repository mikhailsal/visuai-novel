#!/usr/bin/env python3
"""Does priming hide a session rebuild from the player?

Takes the rebuilt-session prompt saved by bench_long.py, opens a fresh session and sends the memory
with a request to answer with one word (the priming turn the engine would run in the background).
Then sends the player's move and measures how soon the first text arrives.
Appends warm-prime and warm-probe rows to results-long.tsv.
Usage: bench_warm.py [claude|agy|codex ...]   (run bench_long.py first)
"""
import sys
import threading
import traceback

from bench_long import D, LOCK, open_session, report

MARK = "Игрок не выбрал ни один вариант"
PRIME = ("Это память движка для продолжения игры. Сцену пока не пиши. "
         "Ответь одним словом: готов.")


def run(harness):
    prompt = (D / "out" / f"long-{harness}-probe-rebuilt-prompt.txt").read_text()
    cut = prompt.rindex(MARK)
    memory, move = prompt[:cut].rstrip(), prompt[cut:]
    session = open_session(harness, "warm")
    report(harness, "warm-prime", 0, session.ask(memory + "\n\n" + PRIME), f"memory_chars={len(memory)}")
    answer = session.ask(move)
    report(harness, "warm-probe", 1, answer, session.note())
    (D / "out" / f"long-{harness}-warm-probe.json").write_text(answer[2])
    session.close()


def guarded(harness):
    try:
        run(harness)
    except Exception:  # a spike: report the failure and let the other harnesses finish
        with LOCK:
            print(f"{harness} FAILED\n{traceback.format_exc()}", flush=True)


if __name__ == "__main__":
    threads = [threading.Thread(target=guarded, args=(name,)) for name in (sys.argv[1:] or ["claude", "agy", "codex"])]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    print("done")

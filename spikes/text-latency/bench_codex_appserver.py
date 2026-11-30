#!/usr/bin/env python3
"""Text turn latency for Codex through one long-lived `codex app-server` process (stdio JSON-RPC).

Two threads in the same process, two turns each:
  codex-appserver       default Codex instructions, the narrator prompt inside the first message
  codex-appserver-lean  baseInstructions replaced by the narrator prompt
Appends to results-text.tsv; raw events go to logs/text-codex-appserver.jsonl.
"""
import json
import subprocess
import time
from typing import IO

from bench_text import D, ENV, SYSTEM, TURN1, TURN2, record


class AppServer:
    def __init__(self):
        self.proc = subprocess.Popen(
            ["codex", "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=(D / "logs" / "text-codex-appserver.err").open("a"), text=True, env=ENV, cwd=D)
        stdin = self.proc.stdin
        stdout = self.proc.stdout
        if stdin is None or stdout is None:
            raise RuntimeError("app-server must provide standard input and output pipes")
        self.stdin: IO[str] = stdin
        self.stdout: IO[str] = stdout
        self.raw = (D / "logs" / "text-codex-appserver.jsonl").open("a")
        self.boot = time.time()
        self.next_id = 0

    def send(self, message):
        self.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        self.stdin.flush()

    def read(self):
        line = self.stdout.readline()
        if not line:
            raise RuntimeError("app-server closed its output")
        self.raw.write(f"{time.time() - self.boot:.2f}\t{line}")
        return json.loads(line)

    def call(self, method, params):
        """Send a request and return its result; notifications that arrive meanwhile are dropped."""
        self.next_id += 1
        self.send({"id": self.next_id, "method": method, "params": params})
        while True:
            message = self.read()
            if message.get("id") == self.next_id and "method" not in message:
                if "error" in message:
                    raise RuntimeError(f"{method}: {message['error']}")
                return message.get("result", {})

    def turn(self, thread_id, text, started):
        """Run one turn; return (wall seconds, seconds to the first text delta, final text)."""
        self.call("turn/start", {"threadId": thread_id,
                                 "input": [{"type": "text", "text": text, "text_elements": []}]})
        first, final = None, ""
        while True:
            message = self.read()
            method, params = message.get("method"), message.get("params", {})
            if method == "item/agentMessage/delta" and first is None:
                first = time.time() - started
            elif method == "item/completed" and params.get("item", {}).get("type") == "agentMessage":
                final = params["item"].get("text", "")
            elif method == "turn/completed":
                return time.time() - started, first, final

    def close(self):
        self.stdin.close()
        try:
            self.proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def play(server, name, thread_params, first_prompt, started):
    thread = server.call("thread/start", {"cwd": str(D), "sandbox": "read-only",
                                          "approvalPolicy": "never", "ephemeral": True, **thread_params})
    thread_id = thread["thread"]["id"]
    for turn, prompt in ((1, first_prompt), (2, TURN2)):
        began = started if turn == 1 else time.time()
        wall, first, text = server.turn(thread_id, prompt, began)
        record(name, "session", turn, wall, first, text)


if __name__ == "__main__":
    server = AppServer()
    server.call("initialize", {"clientInfo": {"name": "vn-latency-probe", "version": "0.0.0"},
                               "capabilities": {"experimentalApi": True}})
    server.send({"method": "initialized", "params": {}})
    try:
        play(server, "codex-appserver", {}, SYSTEM + "\n\n" + TURN1, server.boot)  # pays for the start
        play(server, "codex-appserver-lean", {"baseInstructions": SYSTEM}, TURN1, time.time())
    finally:
        server.close()
    print("done")

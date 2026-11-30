#!/usr/bin/env python3
"""One narrator for the whole cast vs one live session per character, on the same scene.

The scene has a secret only one character knows. Writes readable transcripts to
out/roles-<mode>-<harness>.txt and timings to results-roles.tsv.
Usage: bench_roles.py [claude|agy ...]   (default: both, in parallel)
"""
import json
import subprocess
import sys
import threading
import time
import traceback
from typing import IO

from bench_text import D, ENV, SYSTEM, parse_agy, parse_claude, read_turn

RESULTS = D / "results-roles.tsv"
LOCK = threading.Lock()

NOTES = ("Провинциальный город, поздняя осень, ночная смена в старом трамвайном депо. "
         "Место: ремонтный цех, ночь, дождь стучит по крыше. В сцене: Вера, Семён Ильич и игрок, "
         "новый слесарь на первой ночной смене.")
CAST = {
    "Вера": ("Вера, 28 лет, водитель трамвая. Прямая, насмешливая, устала после смены.",
             "Двенадцатый вагон стоит под брезентом в дальнем углу цеха. Рельсы перед ним почему-то без "
             "ржавчины. Семён Ильич злится, когда о вагоне спрашивают. Почему вагон не выходит на линию, "
             "ты не знаешь."),
    "Семён Ильич": ("Семён Ильич, 70 лет, ночной сторож. Добрый, уклончивый, знает про депо всё.",
                    "В 1998 году в двенадцатом вагоне ночью умер твой напарник, водитель Аркадий. С тех пор ты "
                    "каждую неделю сам моешь этот вагон и никому не говоришь почему. С новичком ты об этом "
                    "говорить не хочешь."),
}
PLAYER_LINE = "Вера, а почему двенадцатый никогда не выходит на линию?"

DIRECTOR = """Ты режиссёр визуальной новеллы. Ты не пишешь реплики героев. Ты решаешь, кто говорит следующим и чего он хочет в этот момент. Реплики напишут сами герои, каждый знает только своё.
Отвечай только одним объектом JSON, без пояснений и без ограждения кодом:
{"beats": [{"speaker": "Вера|Семён Ильич|Рассказчик", "direction": "для героя: чего он хочет и как себя ведёт, одной фразой, без готовых слов и без фактов, которых этот герой не знает", "text": "только для Рассказчика: готовый текст описания"}], "choices": [{"label": "что может сделать или сказать игрок"}]}
Правила: от 7 до 8 beats, из них не больше двух от Рассказчика; ровно 3 choices."""

CHARACTER = """Ты играешь одного героя визуальной новеллы и говоришь только за него.
Кто ты: {persona}
Что ты знаешь: {knowledge}
Сверх этого ты ничего не знаешь и не выдумываешь фактов о прошлом депо.
Обстановка: {notes}
На каждый запрос отвечай одной репликой героя: только слова, которые он произносит, и при желании короткое действие в звёздочках. Без имени, без кавычек, без пояснений. От одного до трёх предложений. По-русски."""


def knowledge_sheet():
    return "\n".join(f"- {persona} Знает: {knows}" for persona, knows in CAST.values())


def scene_brief():
    return (f"Обстановка: {NOTES}\nГерои и что каждый знает:\n{knowledge_sheet()}\n"
            f"Игрок только что сказал: «{PLAYER_LINE}»\n")


class Session:
    """A live harness process; the system prompt rides in the flag (claude) or the first message (agy)."""

    def __init__(self, harness, system, label):
        self.harness, self.pending_system = harness, None
        if harness == "claude":
            argv = ["claude", "-p", "--tools", "", "--setting-sources", "", "--strict-mcp-config",
                    "--no-session-persistence", "--system-prompt", system, "--output-format", "stream-json",
                    "--verbose", "--include-partial-messages", "--model", "sonnet",
                    "--input-format", "stream-json"]
        else:
            argv = ["agy", "--output-format", "stream-json", "--print-timeout", "300s",
                    "--model", "gemini-4-carbon-low", "--input-format", "stream-json"]
            self.pending_system = system
        self.raw = (D / "logs" / f"roles-{harness}-{label}.jsonl").open("a")
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=(D / "logs" / f"roles-{harness}.err").open("a"),
                                     text=True, env=ENV, cwd=D)
        stdin = self.proc.stdin
        if stdin is None:
            raise RuntimeError(f"{harness} must provide a standard input pipe")
        self.stdin: IO[str] = stdin

    def ask(self, prompt):
        if self.pending_system:
            prompt, self.pending_system = self.pending_system + "\n\n" + prompt, None
        if self.harness == "claude":
            message = {"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": prompt}]}}
        else:
            message = {"event": "user", "message": {"content": prompt}}
        started = time.time()
        self.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        self.stdin.flush()
        parse = parse_claude if self.harness == "claude" else parse_agy
        wall, first, text = read_turn(self.proc, parse, started, self.raw)
        return wall, first, text.strip()

    def close(self):
        self.stdin.close()
        try:
            self.proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def load_json(text):
    body = text.strip()
    if body.startswith("```"):
        body = body.strip("`").split("\n", 1)[-1].rsplit("```", 1)[0]
    return json.loads(body)


def report(harness, mode, step, wall, first):
    first_s = f"{first:.1f}" if first is not None else "-"
    with LOCK:
        with RESULTS.open("a") as fh:
            fh.write(f"{harness}\t{mode}\t{step}\t{wall:.1f}\t{first_s}\n")
        print(harness, mode, step, f"{wall:.1f}", first_s, flush=True)


def run_single(harness):
    narrator = Session(harness, SYSTEM, "single")
    wall, first, text = narrator.ask(scene_brief() + "Напиши следующий фрагмент истории.")
    narrator.close()
    report(harness, "single", "scene", wall, first)
    scene = load_json(text)
    lines = [f"{line['speaker']}: {line['text']}" for line in scene["lines"]]
    lines += [f"  [вариант] {choice['label']}" for choice in scene["choices"]]
    (D / "out" / f"roles-single-{harness}.txt").write_text("\n".join(lines) + "\n")


def run_ensemble(harness):
    director = Session(harness, DIRECTOR, "director")
    actors = {name: Session(harness, CHARACTER.format(persona=persona, knowledge=knows, notes=NOTES), name)
              for name, (persona, knows) in CAST.items()}
    began = time.time()
    wall, first, text = director.ask(scene_brief() + "Составь план следующего фрагмента.")
    report(harness, "ensemble", "director-plan", wall, first)
    plan = load_json(text)
    transcript = [f"Игрок: {PLAYER_LINE}"]
    seen = {name: 0 for name in actors}  # how much of the transcript each actor has already been shown
    for index, beat in enumerate(plan["beats"], 1):
        speaker = beat["speaker"]
        if speaker not in actors:
            transcript.append(f"Рассказчик: {beat.get('text') or beat.get('direction', '')}")
            continue
        news = "\n".join(transcript[seen[speaker]:])
        wall, first, line = actors[speaker].ask(
            f"С твоей последней реплики произошло:\n{news}\n\nРежиссёр просит: {beat['direction']}\n"
            "Скажи свою следующую реплику.")
        transcript.append(f"{speaker}: {line}")
        seen[speaker] = len(transcript)
        report(harness, "ensemble", f"line-{index}-{speaker.split()[0]}", wall, first)
        if index == 1 or len(transcript) == 2:
            report(harness, "ensemble", "first-line-on-screen", time.time() - began, None)
    report(harness, "ensemble", "scene-total", time.time() - began, None)
    for session in [director, *actors.values()]:
        session.close()
    directions = [f"  [режиссёр → {b['speaker']}] {b.get('direction', '')}" for b in plan["beats"]]
    choices = [f"  [вариант] {choice['label']}" for choice in plan["choices"]]
    (D / "out" / f"roles-ensemble-{harness}.txt").write_text(
        "\n".join(transcript + choices + ["", "План режиссёра:"] + directions) + "\n")


def guarded(harness):
    for run in (run_single, run_ensemble):
        try:
            run(harness)
        except Exception:  # a spike: report the failure and let the other runs finish
            with LOCK:
                print(f"{harness} {run.__name__} FAILED\n{traceback.format_exc()}", flush=True)


if __name__ == "__main__":
    RESULTS.write_text("harness\tmode\tstep\twall_s\tfirst_text_s\n")
    threads = [threading.Thread(target=guarded, args=(name,)) for name in (sys.argv[1:] or ["claude", "agy"])]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    print("done")

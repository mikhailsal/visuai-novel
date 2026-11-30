#!/usr/bin/env python3
"""Does the narrator hold the line-by-line protocol of the design doc: one JSON event per line?

Replays the first scene of bench_prep.py with the line format, then a typed promise and one click,
in one live agy session.
For each turn reports when each complete line arrived, so the engine's "show a line as soon as it is
closed" can be timed. Reads out/prep-world.json and out/prep-story.json (run bench_prep.py first).
Saves the answers to out/lines-turn<N>.jsonl and rows to results-lines.tsv.
bench_arc.py reuses the rules and the messages for a whole short story.
"""
import json

from bench_long import D, CliSession, parse_scene
from bench_prep import MUSIC_TAGS, NOTES, cards

LENGTH = 40  # turns the story is paced for
KINDS = {"stage", "line", "choices", "memory", "end"}
HEADER = ("turn\twall_s\tfirst_text_s\tfirst_line_closed_s\tchoices_closed_s\tlines\tvalid\t"
          "line_events\tcontext_tokens\toutput_tokens\n")

RULES = """Ты рассказчик визуальной новеллы. Ты пишешь по-русски, живо и конкретно, без пересказа и без морали.
Игрок это герой, к которому ты обращаешься на «ты». Его самого на экране нет.
Отвечай строками JSON, одно событие на строку, без пояснений, без пустых строк и без ограждения кодом.
Порядок строк в ответе:
{"kind": "stage", "background": "id места", "time": "время суток", "cast": ["кто из героев сейчас в сцене"], "music": ["метки настроения"], "request_image": null}
{"kind": "line", "speaker": "имя или Рассказчик", "expression": "поза героя", "text": "реплика"}
{"kind": "choices", "choices": [{"label": "что может сделать или сказать игрок", "reaction": [{"speaker": "...", "expression": "...", "text": "..."}], "effects": {"facts": [], "promises": [{"who": "игрок", "to": "кому", "what": "что обещано, если вариант это обещание"}]}}]}
{"kind": "memory", "summary": "одно-два предложения: что произошло в этом фрагменте", "facts": ["новый факт о мире"], "promises": [{"who": "кто", "to": "кому", "what": "что обещано в этом фрагменте, в том числе игроком в своём тексте"}], "resolved": [{"id": "номер из списка открытых обещаний", "state": "kept или broken"}]}
Строка "stage" одна и идёт первой. Строк "line" от 8 до 10, по одной реплике в каждой. Строка "choices" одна, за ней одна строка "memory".
Правила:
- Строка "stage": фон и время только из списка готовых мест, "cast" только из героев, музыка только из списка меток.
- Нетипичная сцена. Если сцене нужно место, которого нет в списке, знакомое место в новом времени суток или новый герой, опиши одно из них в "request_image", не больше одного на сцену. Место: {"kind": "place", "id": "латиницей", "name": "название", "look": "описание для художника", "time": "время суток"}. Герой: {"kind": "hero", "name": "имя", "look": "внешность для художника"}. Новое место сразу называй в "background" по его id, нового героя сразу включай в "cast", его поза "neutral". В остальных сценах "request_image" равен null.
- Строки "line": говорят только герои, которые сейчас в сцене. "expression" только из списка поз этого героя.
- Первая сцена истории: первые реплики рассказчика говорят, кто игрок, где он и что происходит.
- "choices": ровно 3 варианта, разных по смыслу. У каждого "reaction" из двух коротких реплик, вместе около 200 знаков. Реакция отвечает, а не решает: ответ героя и жест, без событий, новых фактов и перемещений.
- Тайну не раскрывай сразу. Игрок узнаёт её по частям, через свои поступки и вопросы.
- "memory": только то, что появилось в этом фрагменте. Если обещаний нет, пустой список.
- Обещания. В сообщении о ходе стоит список открытых обещаний с номерами. Если в этом фрагменте обещание сдержано или нарушено, назови его номер в "resolved". Иначе пустой список.
- Концовка. Если в сообщении о ходе сказано, что ход последний, доведи историю до одного из исходов из заметок и вместо строки "choices" напиши строку {"kind": "end", "outcome": "какой исход наступил, одна фраза"}. За ней строка "memory"."""


def tail(turn, promises=(), length=LENGTH):
    """The end of every move message: open promises with their numbers, then the turn counter."""
    listed = "".join(f"\n- {p['id']} ({p['who']}, кому: {p['to']}): {p['what']}" for p in promises)
    block = f"Открытые обещания:{listed}\n" if promises else ""
    if turn >= length:
        return block + f"Ход {turn} из {length}, последний. Напиши заключительную сцену."
    return block + f"Ход {turn} из примерно {length}. Напиши следующую сцену."


def typed(text, turn, promises=(), length=LENGTH):
    return f"Игрок не выбрал ни один вариант и написал сам: «{text}».\n{tail(turn, promises, length)}"


def click(label, turn, promises=(), length=LENGTH):
    return (f"Игрок выбрал вариант: «{label}». Реакция на него уже показана игроку. "
            f"Остальные варианты не случились.\n{tail(turn, promises, length)}")


def first_message(length=LENGTH):
    """What the engine sends after the rules to open the narrator session."""
    world = parse_scene((D / "out" / "prep-world.json").read_text())
    story = parse_scene((D / "out" / "prep-story.json").read_text())
    heroes, places = cards(world)
    secret = "\n".join(f"- {s['fact']} Знают: {', '.join(s['known_by']) or 'никто'}." for s in story["secret"])
    opening = story["opening"]
    return (f"Заметки автора:\n{NOTES}\nГерои:\n{heroes}\n\nГотовые места:\n{places}\n\n"
            f"Метки музыки: {', '.join(MUSIC_TAGS)}\n\nТайна, игроку не показывается:\n{secret}\n\n"
            f"Начало: место {opening['place']}, {opening['time']}. В сцене: {', '.join(opening['cast'])}. "
            f"{opening['situation']}\n\nХод 1 из примерно {length}. Напиши первую сцену.")


def arrivals(raw_path, offset):
    """Replay the raw stream of one turn: (seconds, complete line) for every line the engine could show."""
    buffer, done = "", []
    with raw_path.open() as fh:
        fh.seek(offset)
        for row in fh:
            stamp, _, body = row.partition("\t")
            try:
                event = json.loads(body)
            except ValueError:
                continue
            step = event.get("step_update") or {}
            if step.get("step_type") == "agent_response" and step.get("text_delta"):
                buffer += step["text_delta"]
                while "\n" in buffer:
                    line, buffer = buffer.split("\n", 1)
                    if line.strip():
                        done.append((float(stamp), line.strip()))
            if event.get("event") == "result" and buffer.strip():
                done.append((float(stamp), buffer.strip()))
    return done


def play(session, turn, prompt, label="lines"):
    """One turn in a session opened as CliSession("agy", RULES, label). Returns the valid events."""
    session.raw.flush()
    offset = session.raw.tell()
    wall, first, text, context, output = session.ask(prompt)
    session.raw.flush()
    (D / "out" / f"{label}-turn{turn}.jsonl").write_text(text)
    seen = arrivals(D / "logs" / f"long-agy-{label}.jsonl", offset)
    events = [(at, parse_scene(line)) for at, line in seen]
    good = [(at, e) for at, e in events if e and e.get("kind") in KINDS]
    kinds = [e["kind"] for _, e in good]
    at = {kind: next((f"{t:.1f}" for t, e in good if e["kind"] == kind), "-") for kind in ("line", "choices")}
    row = [str(turn), f"{wall:.1f}", f"{first:.1f}" if first else "-", at["line"], at["choices"], str(len(seen)),
           str(len(good)), str(kinds.count("line")), str(context), str(output)]
    with (D / f"results-{label}.tsv").open("a") as fh:
        fh.write("\t".join(row) + "\n")
    print(f"turn {turn}: wall={row[1]}s first_text={row[2]}s first_line_closed={row[3]}s choices_closed={row[4]}s "
          f"lines={row[5]} valid={row[6]} line_events={row[7]} order={''.join(k[0] for k in kinds)}", flush=True)
    return [e for _, e in good]


def main():
    first = first_message()
    (D / "out" / "lines-turn1-prompt.txt").write_text(RULES + "\n\n" + first)
    (D / "results-lines.tsv").write_text(HEADER)
    session = CliSession("agy", RULES, "lines")
    events = play(session, 1, first)
    choices = next(e for e in events if e["kind"] == "choices")["choices"]
    print("effects of the ready answers:", json.dumps([c.get("effects") for c in choices], ensure_ascii=False), flush=True)
    events = play(session, 2, typed("Вера, обещаю: к утру починю тормоз на твоём вагоне, если покажешь мне двенадцатый", 2))
    memory = next(e for e in events if e["kind"] == "memory")
    print("promises after the typed move:", json.dumps(memory.get("promises"), ensure_ascii=False), flush=True)
    choices = next(e for e in events if e["kind"] == "choices")["choices"]
    play(session, 3, click(choices[0]["label"], 3))
    session.close()


if __name__ == "__main__":
    main()

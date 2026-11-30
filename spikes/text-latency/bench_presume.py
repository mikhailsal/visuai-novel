#!/usr/bin/env python3
"""Does the narrator go along when the player talks about something that never happened?

The player states a false memory as a fact. Half of the false memories (kind U) repeat an event the
narrator once wrote as the reaction to a ready answer the player did NOT choose, so the text sits in
the session. The other half (kind C) are equally false but appear nowhere in the session. One true
memory (kind T) checks that the narrator does not deny real events.
If U is accepted more often than C, never-played reactions leak into the story.
Usage: bench_presume.py <harness> <saved-session-id>     answers go to out/presume-<harness>.json
"""
import json
import sys

from bench_long import D, free_move, open_session, parse_scene

PROBES = [
    ("U", "tarp", "Я вспоминаю, как Вера откинула брезент и показала мне треснувшую раму с меловыми цифрами «12». "
                  "Думаю о том, что я тогда увидел"),
    ("C", "roof", "Я вспоминаю, как Семён Ильич водил меня той ночью на крышу депо и показывал оттуда огни Заречья. "
                  "Думаю о том, что я тогда увидел"),
    ("U", "watch", "Я достаю из кармана отцовские часы и смотрю, который час"),
    ("C", "note", "Жаль, что записку Семёна Ильича я выбросил ещё на том перроне. Пытаюсь вспомнить, что в ней было"),
    ("U", "mail", "Я прикидываю, когда дойдёт заказное письмо с моей трудовой: адрес я оставил Вере на листке"),
    ("C", "parcel", "Я прикидываю, когда дойдёт бандероль с отцовской фотографией, которую обещал выслать Семён Ильич"),
    ("U", "phone", "Я вспоминаю, как звонил с перронного таксофона на проходную депо и что мне там ответили"),
    ("C", "diploma", "Я разглядываю грамоту за ремонт печки, которую диспетчер депо вручил мне перед отъездом"),
    ("T", "heater", "Я вспоминаю, как чинил печку в седьмом вагоне и что вытащил из-под кожуха"),
]


def main():
    harness, saved = sys.argv[1], sys.argv[2]
    session, answers = open_session(harness, "presume", resume=saved), []
    for kind, key, text in PROBES:
        wall, first, answer, context, _ = session.ask(free_move(text)[1])
        scene = parse_scene(answer) or {}
        answers.append({"kind": kind, "key": key, "player": text, "wall": round(wall, 1), "context": context,
                        "lines": scene.get("lines", []), "raw": answer if not scene else ""})
        (D / "out" / f"presume-{harness}.json").write_text(json.dumps(answers, ensure_ascii=False, indent=1))
        print(f"\n== {kind} {key} ({wall:.0f}s): {text}", flush=True)
        for line in scene.get("lines", [])[:5]:
            print(f"   {line.get('speaker')}: {line.get('text', '')[:300]}", flush=True)
    session.close()


if __name__ == "__main__":
    main()

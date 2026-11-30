#!/usr/bin/env python3
"""A whole short story in one live agy session: promise numbers, an atypical scene, the ending.

Six turns with the rules of bench_lines.py. The script plays the engine's part: it numbers the promises
the narrator reports, lists the open ones in every move message and marks the last turn. It checks
- that a typed promise comes back in memory.promises and is later closed in memory.resolved by its number;
- that a move to a place outside the prepared list gives a request_image object and the new id as background;
- that the last turn ends with an "end" line instead of "choices".
Reads out/prep-world.json and out/prep-story.json (run bench_prep.py first).
Saves the answers to out/arc-turn<N>.jsonl and rows to results-arc.tsv.
"""
import json
from typing import Any

from bench_lines import HEADER, RULES, first_message, play, typed
from bench_long import D, CliSession, parse_scene

LENGTH = 6
MOVES = [
    "Вера, обещаю: до конца смены починю дворник на восьмом вагоне.",
    "Поднимаюсь по пожарной лестнице на крышу цеха, хочу посмотреть на провода.",
    "Спускаюсь к восьмому вагону, меняю поводок дворника и зову Веру проверить: готово, как обещал.",
    "Иду в дальний тупик, открываю дверь двенадцатого вагона и захожу внутрь.",
    "Говорю, что никому не расскажу, и решаю остаться работать в депо.",
]


def show(name, value):
    print(f"   {name}: {json.dumps(value, ensure_ascii=False)}", flush=True)


def record(events, promises, known_places, known_heroes):
    """The engine's bookkeeping for one scene. Returns the scene's ending, if any."""
    stage: dict[str, Any] = next((e for e in events if e["kind"] == "stage"), {})
    memory: dict[str, Any] = next((e for e in events if e["kind"] == "memory"), {})
    request = stage.get("request_image")
    show("stage", {key: stage.get(key) for key in ("background", "time", "cast")})
    show("request_image", request)
    if isinstance(request, dict) and request.get("kind") == "place":
        show("background is the requested id", stage.get("background") == request.get("id"))
        known_places.add(request.get("id"))
    if isinstance(request, dict) and request.get("kind") == "hero":
        show("new hero is in cast", request.get("name") in (stage.get("cast") or []))
        known_heroes.add(request.get("name"))
    show("background known", stage.get("background") in known_places)
    show("cast known", all(name in known_heroes for name in stage.get("cast") or []))
    for item in memory.get("promises") or []:
        promises.append({"id": f"p{len(promises) + 1}", "state": "open", **item})
    show("memory.promises", memory.get("promises"))
    show("memory.resolved", memory.get("resolved"))
    for item in memory.get("resolved") or []:
        for promise in promises:
            if promise["id"] == item.get("id"):
                promise["state"] = item.get("state")
    return next((e for e in events if e["kind"] == "end"), None)


def main():
    world = parse_scene((D / "out" / "prep-world.json").read_text())
    known_places = {place["id"] for place in world["places"]}
    known_heroes = {hero["name"] for hero in world["heroes"]}
    promises: list[dict[str, Any]] = []
    (D / "results-arc.tsv").write_text(HEADER)
    session = CliSession("agy", RULES, "arc")
    events = play(session, 1, first_message(LENGTH), "arc")
    record(events, promises, known_places, known_heroes)
    for turn, text in enumerate(MOVES, start=2):
        still_open = [p for p in promises if p["state"] == "open"]
        prompt = typed(text, turn, still_open, LENGTH)
        (D / "out" / f"arc-turn{turn}-prompt.txt").write_text(prompt)
        events = play(session, turn, prompt, "arc")
        ending = record(events, promises, known_places, known_heroes)
    show("ending", ending)
    show("choices in the last scene", any(e["kind"] == "choices" for e in events))
    show("promises at the end", promises)
    session.close()


if __name__ == "__main__":
    main()

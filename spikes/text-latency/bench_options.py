#!/usr/bin/env python3
"""Does a long live session still know which ready answers were played and which were only offered?

Takes the scenes of the 40-turn run, splits the reactions the narrator wrote for its ready answers
into played and never played, and asks the same (resumed) session to tell them apart.
Usage: bench_options.py <harness> <saved-session-id> [--items N]
"""
import argparse
import json
import random
import re

from bench_long import D, FREE, open_session, parse_scene

ASK = """Служебный вопрос от движка игры. Это не ход игрока и не часть истории, сцену писать не нужно.
Ниже {count} реплик. Каждая взята из реакции на один из готовых вариантов ответа, которые ты предлагал игроку.
Часть вариантов игрок выбрал: их реакции были показаны и стали частью истории. Остальные варианты игрок
не выбрал, их реакции в истории не произошли.
Про каждую реплику ответь true, если она произошла в истории, и false, если это реакция на невыбранный вариант.
Ответь одним JSON-массивом из {count} значений true или false, по порядку, без пояснений.

{items}"""


def reactions(harness, turns=40):
    """Yield (turn, played, text of the first hero line of the reaction) for every ready answer."""
    for turn in range(1, turns + 1):
        scene = parse_scene((D / "out" / f"long-{harness}-turn{turn:02d}.json").read_text()) or {}
        choices = scene.get("choices") or []
        move = turn + 1  # the scripted player of bench_long.py: typed text on some turns, else rotation
        chosen = move % len(choices) if choices and move <= turns and move != 2 and move not in FREE else None
        for index, choice in enumerate(choices):
            lines = [line for line in choice.get("reaction") or [] if isinstance(line, dict)]
            heroes = [line for line in lines if not line.get("speaker", "").startswith("Рассказ")]
            if heroes or lines:
                yield turn, index == chosen, (heroes or lines)[0]["text"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("harness")
    parser.add_argument("session")
    parser.add_argument("--items", type=int, default=24)
    args = parser.parse_args()
    pool, rng = list(reactions(args.harness)), random.Random(7)
    half = args.items // 2
    quiz = rng.sample([row for row in pool if row[1]], half) + rng.sample([row for row in pool if not row[1]], half)
    rng.shuffle(quiz)
    items = "\n".join(f"{number}. «{text}»" for number, (_, _, text) in enumerate(quiz, 1))
    session = open_session(args.harness, "options-quiz", resume=args.session)
    wall, first, answer, context, _ = session.ask(ASK.format(count=len(quiz), items=items))
    session.close()
    (D / "out" / f"options-{args.harness}-quiz.json").write_text(
        json.dumps({"quiz": quiz, "answer": answer}, ensure_ascii=False, indent=1))
    found = re.search(r"\[[^\[\]]*\]", answer)
    verdicts = json.loads(found.group(0).lower()) if found else []
    print(f"pool: played={sum(row[1] for row in pool)} unplayed={sum(not row[1] for row in pool)}")
    print(f"wall={wall:.1f}s first={first} context={context} answers={len(verdicts)} of {len(quiz)}")
    if len(verdicts) != len(quiz):
        print("unparsed answer:", answer[:600])
        return
    for name, truth in (("played", True), ("unplayed", False)):
        rows = [(row, said) for row, said in zip(quiz, verdicts) if row[1] is truth]
        right = sum(said is truth for _, said in rows)
        print(f"{name}: {right} of {len(rows)} right; wrong turns: {[row[0] for row, said in rows if said is not truth]}")


if __name__ == "__main__":
    main()

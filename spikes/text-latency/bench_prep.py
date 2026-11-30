#!/usr/bin/env python3
"""What happens before the player's first move: world preparation, story preparation, the first scene.

Three agy calls on the author's notes. Saves each answer to out/prep-<step>.json and timings to
results-prep.tsv. The prompts here are a spike of the preparation described in the design doc.
Usage: bench_prep.py
"""
import json

from bench_long import D, CliSession, parse_scene

RESULTS = D / "results-prep.tsv"
MUSIC_TAGS = ["дождь", "тревога", "тепло", "тишина", "утро", "грусть", "движение"]

NOTES = """# Депо

Мир: провинциальный город, поздняя осень, ночная смена в старом трамвайном депо. История про людей, которые держатся друг за друга.

Игрок: новый слесарь, первая ночная смена. Приехал в город неделю назад.

Герои:
- Вера, 28 лет, водитель трамвая. Прямая, насмешливая, устала после смены.
- Семён Ильич, 70 лет, ночной сторож. Добрый, уклончивый, знает про депо всё.
- Петрович, 55 лет, начальник депо. Появляется под утро, боится проверок.

Исходы:
- игрок уезжает первым утренним трамваем;
- игрок остаётся работать в депо;
- игрок узнаёт, почему вагон номер 12 никогда не выходит на линию.

Тайна: почему вагон номер 12 никогда не выходит на линию?
"""

JSON_ONLY = "Отвечай только одним объектом JSON, без пояснений и без ограждения кодом."

WORLD = f"""Ты готовишь мир визуальной новеллы по заметкам автора. Сцены и диалоги не пиши. {JSON_ONLY}
Формат:
{{"style": "одна строка: стиль всех картинок",
 "heroes": [{{"name": "имя", "look": "внешность для художника: возраст, лицо, волосы, одежда, два-три предложения", "speech": "манера речи одной строкой", "samples": ["две-три реплики-образца"], "wants": "чего хочет", "poses": ["neutral", "ещё пять выражений или поз, которые пригодятся этому герою"]}}],
 "places": [{{"id": "латиницей", "name": "название", "look": "описание для художника, одно-два предложения", "times": ["время суток, в которое место понадобится"]}}]}}
Правила:
- Героев бери из заметок. Игрока не описывай: его на экране нет.
- У каждого героя ровно 6 поз, первая neutral.
- Мест от 6 до 10: те, где история вероятнее всего пройдёт."""

STORY = f"""Ты готовишь одну историю в готовом мире. Сцены и диалоги не пиши. {JSON_ONLY}
Формат:
{{"secret": [{{"fact": "одно предложение правды, скрытой от игрока", "known_by": ["имена героев, которые это знают"]}}],
 "opening": {{"place": "id места из списка", "time": "время суток из списка этого места", "cast": ["кто из героев в первой сцене"], "situation": "одно-два предложения: что происходит, когда игра начинается"}}}}
Правила:
- secret: от 3 до 5 фактов. Вместе они отвечают на вопрос тайны из заметок. Не все герои знают всё.
- Правда должна оставлять возможным каждый исход из заметок."""

NARRATOR = f"""Ты рассказчик визуальной новеллы. Ты пишешь по-русски, живо и конкретно, без пересказа и без морали.
Игрок это герой, к которому ты обращаешься на «ты». Его самого на экране нет.
{JSON_ONLY}
Формат ответа:
{{"stage": {{"background": "id места", "time": "время суток", "music": ["метки настроения"], "request_image": "описание новой картинки или null"}},
 "lines": [{{"speaker": "имя или Рассказчик", "expression": "поза героя", "text": "реплика"}}],
 "choices": [{{"label": "что может сделать или сказать игрок", "reaction": [{{"speaker": "...", "expression": "...", "text": "..."}}]}}],
 "memory": {{"summary": "одно-два предложения: что произошло в этом фрагменте", "facts": ["новый факт о мире"], "promises": ["кто, кому и что пообещал"]}}}}
Правила:
- "stage": фон и время только из списка готовых мест, музыка только из списка меток. Если сцене нужно место, которого в списке нет, опиши его в "request_image".
- "lines": от 8 до 10 реплик. Говорят только герои, которые сейчас в сцене. "expression" только из списка поз этого героя.
- Первая сцена истории: первые реплики рассказчика говорят, кто игрок, где он и что происходит.
- "choices": ровно 3 варианта, разных по смыслу. У каждого "reaction" из двух коротких реплик, вместе около 200 знаков. Реакция отвечает, а не решает: ответ героя и жест, без событий, новых фактов и перемещений.
- Тайну не раскрывай сразу. Игрок узнаёт её по частям, через свои поступки и вопросы.
- "memory": только то, что появилось в этом фрагменте. Если обещаний нет, пустой список."""


def call(step, system, prompt):
    session = CliSession("agy", system, f"prep-{step}")
    wall, first, text, context, output = session.ask(prompt)
    session.close()
    (D / "out" / f"prep-{step}.json").write_text(text)
    first_s = f"{first:.1f}" if first is not None else "-"
    with RESULTS.open("a") as fh:
        fh.write(f"{step}\t{wall:.1f}\t{first_s}\t{context}\t{output}\t{len(text)}\n")
    print(step, f"wall={wall:.1f}s first={first_s}s context={context} output={output} chars={len(text)}", flush=True)
    return parse_scene(text) or {}


def cards(world):
    heroes = "\n".join(f"- {h['name']}. Речь: {h['speech']} Образцы: {' / '.join(h['samples'])} "
                       f"Хочет: {h['wants']} Позы: {', '.join(h['poses'])}" for h in world["heroes"])
    places = "\n".join(f"- {p['id']}: {p['name']} ({', '.join(p['times'])})" for p in world["places"])
    return heroes, places


def main():
    RESULTS.write_text("step\twall_s\tfirst_text_s\tcontext_tokens\toutput_tokens\tchars\n")
    world = call("world", WORLD, f"Заметки автора:\n{NOTES}\nПодготовь мир.")
    heroes, places = cards(world)
    story = call("story", STORY, f"Заметки автора:\n{NOTES}\nГерои:\n{heroes}\n\nГотовые места:\n{places}\n\n"
                                 "Подготовь историю.")
    secret = "\n".join(f"- {s['fact']} Знают: {', '.join(s['known_by']) or 'никто'}." for s in story["secret"])
    opening = story["opening"]
    first = (f"Заметки автора:\n{NOTES}\nГерои:\n{heroes}\n\nГотовые места:\n{places}\n\n"
             f"Метки музыки: {', '.join(MUSIC_TAGS)}\n\nТайна, игроку не показывается:\n{secret}\n\n"
             f"Начало: место {opening['place']}, {opening['time']}. В сцене: {', '.join(opening['cast'])}. "
             f"{opening['situation']}\n\nИстория рассчитана примерно на 40 ходов, сейчас ход 1. Напиши первую сцену.")
    (D / "out" / "prep-scene1-prompt.txt").write_text(NARRATOR + "\n\n" + first)
    scene = call("scene1", NARRATOR, first)
    print(json.dumps({"heroes": len(world.get("heroes", [])), "places": len(world.get("places", [])),
                      "secret_facts": len(story.get("secret", [])), "lines": len(scene.get("lines", [])),
                      "choices": len(scene.get("choices", []))}))


if __name__ == "__main__":
    main()

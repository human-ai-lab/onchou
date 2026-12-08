"""Stage 1 logic: where each phrase of a sentence falls in pitch.

A practice sentence is written in `data/sentences.json` as its text (kanji
and kana, which is what VOICEVOX reads best) plus its accent phrases in
hiragana. This module decides, for each phrase, where the pitch falls. The
result -- the plan -- is what every voice is then rendered or checked
against, whichever source it comes from.

Who decides a phrase's accent, in order:

1. `accent` written on the phrase in data/sentences.json (a manual override,
   VOICEVOX notation: the 1-based mora the pitch falls after, or the
   phrase's length for no fall);
2. Kanjium, through data/words.json, when the phrase is a known word
   followed only by particles (or, for a noun or na-adjective, by
   です/でした), the same authority the word drill uses;
3. the engine's own estimate (OpenJTalk), read from the kanji text.

Every phrase where 2 and 3 disagree is reported, so the person building the
data can check it and pin the right answer with 1.

Pure functions only; stages.plan() does the engine calls.
"""

from __future__ import annotations

from typing import Any

from server.accent import mora_split

# What may follow a word for its Kanjium accent to carry over unchanged:
# particles do not move the fall, and after a heiban word they stay high.
PARTICLES = (
    "から", "まで", "より", "だけ", "しか", "には", "では", "とは", "にも", "でも",
    "へは", "は", "が", "を", "に", "で", "と", "も", "の", "へ", "や", "か", "ね", "よ",
)
# The copula has an accent of its own (で), which surfaces only after a
# heiban word: がくせいで\\す. After an accented word the word's fall wins.
# Limited to nouns and na-adjectives: for an i-adjective (あかいです) the
# engine and the references disagree, so those are left to the engine.
COPULA = ("です", "でした")
COPULA_CLASSES = ("noun", "adj-na")
# Particles with an accent of their own, which likewise surfaces only after
# a heiban word: くうこうま\\で, がっこうよ\\り. Unaccented ones (が, から, ...)
# leave a heiban word flat.
ACCENTED_PARTICLES = ("まで", "より", "だけ", "しか", "でも")

def _particles_only(rest: str) -> bool:
    """Whether `rest` is a run of particles (or empty)."""
    if not rest:
        return True
    return any(rest.startswith(p) and _particles_only(rest[len(p):]) for p in PARTICLES)


def kanjium_accent(phrase_kana: str, entry: dict[str, Any]) -> int | None:
    """VOICEVOX nucleus for a phrase made of `entry`'s word plus a tail.

    None when the tail is something this rule does not cover (a verb ending,
    an adjective plus です), so the caller falls back to the engine.
    """
    reading = entry["reading"]
    if not phrase_kana.startswith(reading):
        return None
    n_word = len(mora_split(reading))
    n_phrase = len(mora_split(phrase_kana))
    accent = int(entry["accentNum"])
    rest = phrase_kana[len(reading):]
    if _particles_only(rest):
        if accent > 0:
            return accent
        # Heiban: flat through unaccented particles; an accented one falls
        # after its own first mora, the one right after the word.
        if any(rest.startswith(p) for p in ACCENTED_PARTICLES):
            return n_word + 1
        return n_phrase
    for copula in COPULA:
        if rest.startswith(copula) and _particles_only(rest[len(copula):]):
            if entry.get("wordClass") not in COPULA_CLASSES:
                return None
            # The で of です is the mora right after the word.
            return accent if accent > 0 else n_word + 1
    return None


def find_entry(phrase: dict[str, Any], index: dict[str, list[dict[str, Any]]]) -> dict[str, Any] | None:
    """The words.json entry a phrase is built on, or None.

    `phrase["word"]` names the entry by its written form, which is required
    when a reading has several (はな: 花 2, 鼻 0). Without it, the longest
    reading the phrase starts with is used, but only when it is unambiguous.
    """
    kana = phrase["kana"]
    word = phrase.get("word")
    if word:
        for entries in index.values():
            for entry in entries:
                if entry.get("word") == word and kana.startswith(entry["reading"]):
                    return entry
        raise ValueError(f"phrase {kana!r}: word {word!r} is not in data/words.json with a matching reading")
    for end in range(len(kana), 0, -1):
        entries = index.get(kana[:end])
        if entries:
            accents = {e["accentNum"] for e in entries}
            return entries[0] if len(accents) == 1 else None
    return None


def word_index(words: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    index: dict[str, list[dict[str, Any]]] = {}
    for entry in words:
        index.setdefault(entry["reading"], []).append(entry)
    return index


def regroup(engine_phrases: list[dict[str, Any]], phrase_lengths: list[int]) -> tuple[list[dict[str, Any]], list[int | None]]:
    """Cut the engine's accent phrases at the sentence's own phrase borders.

    OpenJTalk may join two of our phrases into one or split one of ours in
    two. The moras are flattened (pauses remembered against the mora they
    follow) and cut by `phrase_lengths`. Returns the new phrases, each with
    the engine's own accent where it can be read, and that accent (or None
    when the engine's fall does not land inside the phrase).

    Raises ValueError when the mora counts differ: the engine read the kanji
    differently from the kana given, and the data must be fixed.
    """
    moras: list[dict[str, Any]] = []
    pause_after: dict[int, dict[str, Any]] = {}
    falls: set[int] = set()   # index of the mora each engine fall comes after
    for phrase in engine_phrases:
        start = len(moras)
        moras.extend(phrase["moras"])
        n = len(phrase["moras"])
        accent = int(phrase.get("accent") or n)
        # A nucleus at the phrase's last mora is a fall onto whatever comes
        # next, which matters only when the next mora is in the same group.
        falls.add(start + accent - 1)
        if phrase.get("pause_mora"):
            pause_after[len(moras) - 1] = phrase["pause_mora"]
    total = sum(phrase_lengths)
    if total != len(moras):
        heard = "".join(m.get("text", "") for m in moras)
        raise ValueError(f"engine read {len(moras)} morae ({heard}), the phrases have {total}")

    out: list[dict[str, Any]] = []
    engine_accents: list[int | None] = []
    cursor = 0
    for length in phrase_lengths:
        group = moras[cursor:cursor + length]
        last = cursor + length - 1
        inner = sorted(i for i in falls if cursor <= i < last)
        if inner:
            engine_accent = inner[0] - cursor + 1
        elif last in falls:
            engine_accent = length
        else:
            engine_accent = None
        out.append({
            "moras": group,
            "accent": engine_accent or length,
            # Only a pause at the group's end is kept: one inside a phrase
            # would put silence in the middle of a word.
            "pause_mora": pause_after.get(last),
            "is_interrogative": False,
        })
        engine_accents.append(engine_accent)
        cursor += length
    return out, engine_accents


def decide_accents(
    phrases: list[dict[str, Any]],
    engine_accents: list[int | None],
    index: dict[str, list[dict[str, Any]]],
) -> tuple[list[int], list[str], list[str]]:
    """Accent, its source and any warnings, phrase by phrase."""
    accents: list[int] = []
    sources: list[str] = []
    warnings: list[str] = []
    for phrase, engine in zip(phrases, engine_accents):
        kana = phrase["kana"]
        n = len(mora_split(kana))
        engine_value = engine or n
        entry = find_entry(phrase, index)
        kanjium = kanjium_accent(kana, entry) if entry else None
        manual = phrase.get("accent")
        if manual is not None:
            manual = int(manual)
            if not 1 <= manual <= n:
                raise ValueError(f"phrase {kana!r}: accent {manual} is outside 1..{n}")
            accents.append(manual)
            sources.append("manual")
            # Report only an override that contradicts the dictionary: a
            # manual accent that only corrects the engine is why it exists.
            if kanjium is not None and kanjium != manual:
                warnings.append(f"{kana}: manual {manual} overrides Kanjium {kanjium}")
        elif kanjium is not None:
            accents.append(kanjium)
            sources.append("kanjium")
            if kanjium != engine_value:
                warnings.append(f"{kana}: Kanjium {kanjium}, engine {engine_value} (Kanjium used)")
        else:
            accents.append(engine_value)
            sources.append("engine")
    return accents, sources, warnings


def sentence_level(n_moras: int) -> str:
    """短い / 普通 / 長い, by how many morae are spoken."""
    if n_moras <= 9:
        return "short"
    if n_moras <= 14:
        return "medium"
    return "long"

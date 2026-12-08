"""Tests for tools/sentence_pipeline/accents.py: who decides a phrase's accent.

    .venv/bin/python tools/sentence_pipeline/tests/test_accents.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

from server.accent import mora_split
from sentence_pipeline.accents import (
    decide_accents,
    kanjium_accent,
    regroup,
    sentence_level,
    word_index,
)

WORDS = [
    {"word": "雨", "reading": "あめ", "accentNum": 1, "wordClass": "noun"},
    {"word": "学生", "reading": "がくせい", "accentNum": 0, "wordClass": "noun"},
    {"word": "空港", "reading": "くうこう", "accentNum": 0, "wordClass": "noun"},
    {"word": "赤い", "reading": "あかい", "accentNum": 0, "wordClass": "adj-i"},
    {"word": "花", "reading": "はな", "accentNum": 2, "wordClass": "noun"},
    {"word": "鼻", "reading": "はな", "accentNum": 0, "wordClass": "noun"},
]
INDEX = word_index(WORDS)


def entry(word):
    return next(e for e in WORDS if e["word"] == word)


def mora(text, vowel="a", pitch=5.5, consonant=None):
    return {"text": text, "consonant": consonant, "consonant_length": 0.05 if consonant else None,
            "vowel": vowel, "vowel_length": 0.1, "pitch": pitch}


def phrase(n, accent, pause=False):
    return {"moras": [mora("ア") for _ in range(n)], "accent": accent,
            "pause_mora": mora("、", "pau", 0.0) if pause else None, "is_interrogative": False}


def test_kanjium_rules():
    # An accented word keeps its fall whatever follows.
    assert kanjium_accent("あめです", entry("雨")) == 1
    assert kanjium_accent("あめが", entry("雨")) == 1
    # Heiban: flat through a plain particle...
    assert kanjium_accent("がくせいが", entry("学生")) == 5
    # ...but です and an accented particle fall after their own first mora.
    assert kanjium_accent("がくせいです", entry("学生")) == 5
    assert kanjium_accent("くうこうまで", entry("空港")) == 5
    # Not covered: an i-adjective plus です, or a verb-like tail.
    assert kanjium_accent("あかいです", entry("赤い")) is None
    assert kanjium_accent("あめなので", entry("雨")) is None


def test_homographs_need_the_word():
    accents, sources, _ = decide_accents(
        [{"kana": "はなが"}, {"kana": "はなが", "word": "鼻"}], [1, 1], INDEX)
    # Ambiguous reading -> engine; named -> Kanjium heiban.
    assert sources == ["engine", "kanjium"], sources
    assert accents == [1, 3], accents


def test_precedence_and_warnings():
    accents, sources, warnings = decide_accents(
        [{"kana": "あめが"}, {"kana": "がくせいです", "accent": 2}, {"kana": "とても"}],
        [2, 5, None], INDEX)
    assert accents == [1, 2, 3], accents
    assert sources == ["kanjium", "manual", "engine"], sources
    # Kanjium vs engine disagreement, and a manual accent against Kanjium.
    assert any("あめが" in w for w in warnings), warnings
    assert any("がくせいです" in w for w in warnings), warnings


def test_regroup_splits_and_joins():
    # The engine joined two of our phrases and put a pause after the first.
    grouped, engine = regroup([phrase(3, 1, pause=True), phrase(5, 2)], [3, 2, 3])
    assert [len(p["moras"]) for p in grouped] == [3, 2, 3]
    assert grouped[0]["pause_mora"] is not None and grouped[1]["pause_mora"] is None
    assert engine == [1, 2, None], engine
    # A count mismatch (the kanji read differently) is an error.
    try:
        regroup([phrase(3, 1)], [4])
    except ValueError:
        pass
    else:
        raise AssertionError("mismatch not raised")


def test_levels():
    assert sentence_level(8) == "short"
    assert sentence_level(12) == "medium"
    assert sentence_level(20) == "long"


def test_data_file():
    """data/sentences.json is well formed and its words resolve."""
    sentences = json.loads((ROOT / "data" / "sentences.json").read_text(encoding="utf-8"))
    index = word_index(json.loads((ROOT / "data" / "words.json").read_text(encoding="utf-8")))
    ids = [s["id"] for s in sentences]
    assert len(ids) == len(set(ids)), "duplicate ids"
    for s in sentences:
        assert s["text"] and s["phrases"], s["id"]
        for p in s["phrases"]:
            assert all("ぁ" <= ch <= "ゟ" or ch == "ー" for ch in p["kana"]), (s["id"], p["kana"])
            if "accent" in p:
                assert 1 <= p["accent"] <= len(mora_split(p["kana"])), (s["id"], p)
        # Raises on a `word` that is not in words.json.
        decide_accents(s["phrases"], [None] * len(s["phrases"]), index)
    manifest = ROOT / "data" / "sentences" / "manifest.json"
    if manifest.exists():
        built = {e["id"] for e in json.loads(manifest.read_text(encoding="utf-8"))["sentences"]}
        assert built == set(ids), "data/sentences/ is out of date: run tools/build-sentences.py"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"ok {name}")

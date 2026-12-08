"""Tests for the pipeline's source-independent parts: the model, VOICEVOX
timing, the accent notation for other TTS, the voices config, and measuring
an untimed voice against a guide (on synthetic speech).

    .venv/bin/python tools/sentence_pipeline/tests/test_pipeline.py
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

import soundfile as sf  # noqa: E402

from sentence_pipeline.measure import accent_check, measure  # noqa: E402
from sentence_pipeline.model import Mora, Voice, pitch_row, reference, relative  # noqa: E402
from sentence_pipeline.sources.command import kana_accent  # noqa: E402
from sentence_pipeline.sources.voicevox import moras_from_query  # noqa: E402
from sentence_pipeline.stages import Pipeline  # noqa: E402
from server.tests import synth  # noqa: E402


def vv_mora(text, vowel="a", pitch=5.5, consonant=None):
    return {"text": text, "consonant": consonant, "consonant_length": 0.05 if consonant else None,
            "vowel": vowel, "vowel_length": 0.1, "pitch": pitch}


def test_voicevox_timing_and_roles():
    query = {
        "accent_phrases": [
            {"moras": [vv_mora("ア"), vv_mora("メ", consonant="m")], "accent": 1,
             "pause_mora": vv_mora("、", "pau", 0.0)},
            {"moras": [vv_mora("デ", "e", 5.4, "d"), vv_mora("ス", "U", 0.0, "s")], "accent": 2,
             "pause_mora": None},
        ],
        "prePhonemeLength": 0.1, "postPhonemeLength": 0.1, "speedScale": 1.0,
    }
    moras, duration = moras_from_query(query, ["あ", "め", "、", "で", "す"])
    assert moras[0].start_s == 0.1 and abs(moras[1].vowel_start_s - 0.25) < 1e-9
    assert moras[2].pause and moras[2].pitch_st is None
    assert moras[4].devoiced and moras[4].pitch_st is None
    ref = reference(moras, duration, "voicevox:1")
    # The pause and the final whispered す are shown, never judged.
    assert [m["is_scored"] for m in ref["moras"]] == [True, True, False, True, False]
    assert ref["reading"] == "あめです"
    assert ref["moras"][2]["rel_semitones"] is None


def test_relative_and_rows():
    assert relative([10.0, None, 14.0, 12.0]) == [-2.0, None, 2.0, 0.0]
    m = Mora("あ", None, "a", False, 0, 0, 0.1, 50.0)
    pause = Mora("、", None, "pau", False, 0.1, 0.1, 0.2, None)
    assert pitch_row([m, pause]) == [0.0, None]


def test_kana_accent_notation():
    plan = {
        "phrases": [
            {"morae": ["あ", "し", "た", "は"], "accent": 3, "pause_after": True},
            {"morae": ["あ", "め"], "accent": 2, "pause_after": False},
        ],
        # The engine's pronunciation: the particle は is ワ.
        "accent_phrases": [
            {"moras": [{"text": t} for t in "アシタワ"]},
            {"moras": [{"text": t} for t in "アメ"]},
        ],
    }
    assert kana_accent(plan) == "アシタ'ワ、アメ'", kana_accent(plan)


def test_accent_check():
    pitches = [50.0, 55.0, 50.0, 50.0]
    moras = [Mora("x", None, "a", False, i, i, i + 1, p) for i, p in enumerate(pitches)]
    falls = [{"kana": "abcd", "start": 0, "end": 4, "drop": 2}]
    assert accent_check(moras, falls) == []
    flat = [{"kana": "abcd", "start": 0, "end": 4, "drop": 3}]
    assert len(accent_check(moras, flat)) == 1


def _wav(samples):
    buf = io.BytesIO()
    sf.write(buf, samples, synth.SR, format="WAV")
    return buf.getvalue()


def test_measure_a_slower_voice_against_the_guide():
    """An untimed voice saying the same thing more slowly: the guide's morae
    land on its timeline, and its own pitch pattern is what is measured."""
    spec = [("a", "L"), ("i", "H"), ("u", "H"), ("e", "L"), ("o", "L")]
    guide_audio, guide_bounds = synth.word(spec, mora_duration_s=0.14)
    voice_audio, voice_bounds = synth.word(spec, mora_duration_s=0.14, rate=0.75, base_f0=120.0)
    guide = [Mora(k, None, v, False, s, s, e, None)
             for (v, _), (s, e), k in zip(spec, guide_bounds, "あいうえお")]
    moras, report = measure(_wav(voice_audio), _wav(guide_audio), guide)
    assert report["method"] in ("dtw", "linear"), report
    for m, (s, e) in zip(moras, voice_bounds):
        assert abs(m.start_s - s) < 0.06 and abs(m.end_s - e) < 0.06, (m, s, e)
    rows = pitch_row(moras)
    # L H H L L, about 4 st apart.
    assert rows[1] - rows[0] > 2 and rows[2] - rows[3] > 2, rows
    assert accent_check(moras, [{"kana": "あいうえお", "start": 0, "end": 5, "drop": 3}]) == []


class _Source:
    def __init__(self, timed):
        self.timed = timed


def test_voices_config():
    config = {
        "sources": {},
        "guide": {"female": "vv:1", "male": "vv:3"},
        "heard": {"female": ["rec:sato", "vv:1"], "male": ["vv:3"]},
        "range": {"female": ["vv:*", "rec:sato"], "male": ["vv:*"]},
        "exclude_from_range": ["vv:2"],
    }
    p = Pipeline(root=ROOT, work=ROOT, config=config, sentences=[], words=[], out=ROOT)
    for v in [Voice("vv:1", "vv", "1", "female"), Voice("vv:2", "vv", "2", "female"),
              Voice("vv:3", "vv", "3", "male"), Voice("rec:sato", "rec", "sato", "female")]:
        p.voices[v.id] = v
    p.sources = {"vv": _Source(True), "rec": _Source(False)}
    assert [v.id for v in p.heard("female")] == ["rec:sato", "vv:1"]
    assert [v.id for v in p.ranged("female")] == ["vv:1", "rec:sato"]
    want = p.wanted()
    # Heard and guide voices need audio; a timed range-only voice does not.
    assert want == {"rec:sato": True, "vv:1": True, "vv:3": True}, want
    try:
        p.expand(["vv:3"], "female")
    except ValueError:
        pass
    else:
        raise AssertionError("a male voice was accepted for female")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"ok {name}")

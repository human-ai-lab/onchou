"""Stage 3 logic: timing and pitch for a voice that does not report them.

A human recording or a TTS without timestamps is aligned to the VOICEVOX
guide of the same sentence -- whose every mora boundary is known -- with
the coach's own aligner (server/agents/align.py: MFCC DTW, so the transfer
does not depend on the voice's pitch). Each mora's pitch is then the median
of the Praat F0 (server/agents/analyze.py) over its vowel.

Also checks every voice, timed or not, against the plan (`accent_check`): a
recording that does not fall where the plan says would teach the learner
the wrong accent while the bars judge them against another.
"""

from __future__ import annotations

import numpy as np

from server.agents.align import align
from server.agents.analyze import FRAME_S, decode_audio, extract, smooth_f0

from .model import Mora, st_from_hz

# A mora needs this many voiced F0 frames (10 ms) on its vowel to carry a pitch.
MIN_VOICED_FRAMES = 3
# A devoiceable mora (the guide whispers it) counts as whispered here too
# when less than this share of its vowel is voiced.
DEVOICED_SHARE = 0.3
# A planned fall smaller than this (semitones, the mora before vs after) is
# reported as missing.
MIN_FALL_ST = 1.0


def _features(wav: bytes):
    return extract(decode_audio(wav))


def measure(wav: bytes, guide_wav: bytes, guide: list[Mora]) -> tuple[list[Mora], dict]:
    """`guide`'s morae placed on `wav`'s timeline, with `wav`'s own pitch.

    Returns the morae and a report: the alignment method, its cost, and
    whether it was confident (a non-confident one is the linear fallback).
    """
    target = _features(wav)
    reference = _features(guide_wav)
    boundaries = [(m.start_s, m.end_s) for m in guide]
    result = align(target, reference, boundaries)
    f0 = smooth_f0(target.f0)
    times = target.frame_times

    out: list[Mora] = []
    for g, (start, end) in zip(guide, result.boundaries):
        # The consonant takes the same share of the mora as in the guide.
        g_len = max(g.end_s - g.start_s, 1e-6)
        vowel_start = start + (g.vowel_start_s - g.start_s) / g_len * (end - start)
        if g.pause:
            out.append(Mora(g.kana, g.consonant, g.vowel, False, start, vowel_start, end, None))
            continue
        window = (times >= vowel_start) & (times < end)
        values = f0[window]
        voiced = values[~np.isnan(values)]
        share = voiced.size / max(int(window.sum()), 1)
        # Only i and u devoice. One the guide whispers counts as whispered
        # here when mostly unvoiced; one the guide voices, only when this
        # voice gave it no voicing at all.
        high = g.vowel.lower() in ("i", "u")
        whispered = high and (share < DEVOICED_SHARE if g.devoiced else voiced.size == 0)
        pitch = None
        if not whispered and voiced.size >= MIN_VOICED_FRAMES:
            pitch = float(np.median([st_from_hz(v) for v in voiced]))
        vowel = g.vowel.upper() if whispered else (g.vowel.lower() if high else g.vowel)
        out.append(Mora(g.kana, g.consonant, vowel, whispered, start, vowel_start, end, pitch))
    report = {
        "method": result.method,
        "cost": round(result.cost, 3) if np.isfinite(result.cost) else None,
        "confident": result.confident,
        "frame_s": FRAME_S,
    }
    return out, report


def accent_check(moras: list[Mora], phrases: list[dict]) -> list[str]:
    """Phrases whose planned fall this voice does not make.

    `phrases` are the plan's spans (start/end mora index, drop). Only a fall
    both of whose morae carry pitch can be checked; a whispered mora at the
    fall is skipped, not reported.
    """
    problems = []
    for p in phrases:
        drop = p.get("drop")
        if not drop:
            continue
        before, after = p["start"] + drop - 1, p["start"] + drop
        if after >= p["end"]:
            continue
        a, b = moras[before].pitch_st, moras[after].pitch_st
        if a is None or b is None:
            continue
        if a - b < MIN_FALL_ST:
            problems.append(f"{p['kana']}: no fall after {moras[before].kana} ({a - b:+.1f} st)")
    return problems

"""Mend an accent phrase the engine gives no usable pitch.

VOICEVOX plans a pitch for every voiced vowel, but for a few words it plans one
no voice has: 男声1 is given 1 Hz for つ in つくこと and 21 Hz for ち in ちちです.
The synthesizer then whispers that mora, so the reference has no high pitch to
imitate where the accent is, and the plan it is scored against is wrong too.
The morae next to it are often pulled off as well, so the phrase is mended as a
whole.

The mended pitch is the voice's own plan for the same phrase with its voiceless
consonants voiced (づぐ for つく), which the engine does not stumble over, plus
what the real consonants change in the voices that say the phrase soundly. On
130 words 男声1 says soundly, that predicts its real pitch steps to 0.6
semitones rms.
"""

from __future__ import annotations

import copy
import logging
import math
from statistics import mean, median
from typing import Any

from .. import phonemes
from ..voices import describe_voices

log = logging.getLogger(__name__)

# Bump when a mended pitch would come out differently: it is part of the key
# of everything cached from a plan.
REVISION = "mended1"

# ln Hz, like `mora.pitch`. The same 60 Hz floor the coach tracks pitch from.
FLOOR = math.log(60.0)

VOICED = {
    "k": "g", "ky": "gy", "kw": "gw", "s": "z", "sh": "j", "t": "d", "ts": "z",
    "ch": "j", "ty": "dy", "h": "b", "hy": "by", "f": "b", "p": "b", "py": "by",
}


def _pitches(phrase: dict[str, Any]) -> list[float]:
    return [float(m.get("pitch") or 0.0) for m in phrase["moras"]]


def is_broken(phrase: dict[str, Any], judged: int | None = None) -> bool:
    """Whether a voiced mora among the first `judged` has an impossible pitch."""
    return any(
        0.0 < pitch < FLOOR and not phonemes.is_devoiced(mora["vowel"])
        for mora, pitch in list(zip(phrase["moras"], _pitches(phrase)))[:judged]
    )


def _voiced_twin(phrases: list[dict[str, Any]], indexes: list[int]) -> list[dict[str, Any]]:
    twin = copy.deepcopy(phrases)
    for index in indexes:
        for mora in twin[index]["moras"]:
            mora["consonant"] = VOICED.get(mora.get("consonant"), mora.get("consonant"))
    return twin


async def mend_pitch(
    engine, phrases: list[dict[str, Any]], style_id: int, judged: int | None = None,
) -> list[dict[str, Any]]:
    """`phrases`, planned by `style_id`, with every broken one mended.

    `judged` limits the check to the first morae of each phrase; a word's
    carrier frame goes on past what the learner is scored on. Sound phrases,
    which is nearly all of them, cost nothing.
    """
    broken = [i for i, phrase in enumerate(phrases) if is_broken(phrase, judged)]
    if not broken:
        return phrases

    voices = describe_voices(await engine.speakers())
    gender = next((v["gender"] for v in voices if v["styleId"] == style_id), "unknown")
    twin = _voiced_twin(phrases, broken)
    own = await engine.mora_data(copy.deepcopy(twin), style_id)
    peers = []
    for voice in voices:
        if voice["styleId"] == style_id:
            continue
        said = await engine.mora_data(copy.deepcopy(phrases), voice["styleId"])
        voiced = await engine.mora_data(copy.deepcopy(twin), voice["styleId"])
        peers.append((voice["gender"], said, voiced))

    mended = copy.deepcopy(phrases)
    for i in broken:
        sound = [(g, _pitches(said[i]), _pitches(voiced[i]))
                 for g, said, voiced in peers if not is_broken(said[i], judged)]
        # Voices of the same gender predict each other best, but one alone may
        # be half-broken itself; the median of all of them is not.
        same = [p for p in sound if p[0] == gender]
        pool, average = (same, mean) if len(same) >= 2 else (sound, median)
        if not pool:
            log.warning("no voice says %s soundly; style %d keeps its broken pitch",
                        "".join(m.get("text", "") for m in phrases[i]["moras"]), style_id)
            continue
        for k, (mora, base) in enumerate(zip(mended[i]["moras"], _pitches(own[i]))):
            if mora.get("pitch") and base:
                mora["pitch"] = base + average([said[k] - voiced[k] for _, said, voiced in pool])
    return mended

"""The data every stage passes on, independent of where the audio came from.

A voice's rendition of a sentence is a list of `Mora` -- timing plus one
pitch value -- whether VOICEVOX reported it (exact), or it was measured from
a recording by aligning it to a VOICEVOX guide (stages.measure). The browser
reference (`reference()`) is built from that list alone, so js/karaoke.js
cannot tell which source a voice came from.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass, field
from typing import Any

PAUSE_VOWEL = "pau"


@dataclass
class Mora:
    kana: str                 # the label the learner reads (、 for a pause)
    consonant: str | None     # OpenJTalk phoneme, None for a bare vowel
    vowel: str                # OpenJTalk vowel; upper case = devoiced; 'pau' = pause
    devoiced: bool
    start_s: float
    vowel_start_s: float
    end_s: float
    pitch_st: float | None    # absolute pitch, semitones (12*log2 Hz); None = no pitch

    @property
    def pause(self) -> bool:
        return self.vowel == PAUSE_VOWEL

    @staticmethod
    def from_json(data: dict[str, Any]) -> "Mora":
        return Mora(**data)


@dataclass
class Voice:
    """One voice of one source: `id` is `<source>:<name>`."""

    id: str
    source: str
    name: str
    gender: str               # 'female' | 'male'
    label: str = ""
    options: dict[str, Any] = field(default_factory=dict)

    @property
    def slug(self) -> str:
        """Safe as a directory name."""
        return self.id.replace(":", "__").replace("/", "_")


@dataclass
class Rendition:
    """What a source hands back for one sentence in one voice.

    `moras` is None when the source cannot say where each mora is (a human
    recording, most TTS engines): stages.measure then aligns the audio to
    the guide. `wav` is None for a voice used only for its pitch plan (the
    range), which needs no audio. `speeds` is the same sentence spoken at
    other speeds, from a source that can; the rest are stretched.
    """

    voice_id: str
    wav: bytes | None
    moras: list[Mora] | None
    duration_s: float | None
    meta: dict[str, Any] = field(default_factory=dict)
    speeds: dict[float, bytes] = field(default_factory=dict)


def st_from_hz(hz: float) -> float:
    return 12.0 * math.log2(hz)


def st_from_log_hz(log_hz: float) -> float:
    """VOICEVOX's mora pitch is natural-log Hz."""
    return log_hz * 12.0 / math.log(2.0)


def relative(pitches: list[float | None]) -> list[float | None]:
    """Each pitch relative to the median of the voiced ones, 2 decimals.

    Normalising to the voice's own median removes its absolute pitch and
    keeps only the shape -- the same normalisation as the word references.
    """
    voiced = sorted(p for p in pitches if p is not None)
    if not voiced:
        return [None] * len(pitches)
    mid = len(voiced) // 2
    median = voiced[mid] if len(voiced) % 2 else (voiced[mid - 1] + voiced[mid]) / 2.0
    return [None if p is None else round(p - median, 2) for p in pitches]


def _round(value: float | None, places: int = 3) -> float | None:
    return None if value is None else round(float(value), places)


def reference(moras: list[Mora], duration_s: float, voice_id: str) -> dict[str, Any]:
    """The reference js/karaoke.js scores, in the word references' shape.

    Every mora is scored and counted except a pause (、) and a final
    whispered mora (the す of です or ます): spoken, but with no pitch to
    judge -- the word drill leaves the same す out.
    """
    rels = relative([None if m.devoiced or m.pause else m.pitch_st for m in moras])
    last_spoken = max((i for i, m in enumerate(moras) if not m.pause), default=-1)
    out = []
    for i, m in enumerate(moras):
        out.append({
            "kana": m.kana,
            "consonant": m.consonant,
            "vowel": m.vowel,
            "devoiced": m.devoiced,
            "is_particle": False,
            "is_scored": not m.pause and not (i == last_spoken and m.devoiced),
            "start_s": _round(m.start_s),
            "vowel_start_s": _round(m.vowel_start_s),
            "end_s": _round(m.end_s),
            "rel_semitones": rels[i],
        })
    text = "".join(m.kana for m in moras if not m.pause)
    return {
        "reading": text,
        "carrier_text": text,
        "voice": voice_id,
        "scored_moras": sum(1 for m in out if m["is_scored"]),
        "duration_s": _round(duration_s),
        "speed": 1.0,
        "moras": out,
    }


def pitch_row(moras: list[Mora]) -> list[float | None]:
    """One row of the range: this voice's relative pitch per mora."""
    return relative([None if m.devoiced or m.pause else m.pitch_st for m in moras])


def digest(*parts: Any) -> str:
    """Short stable hash of JSON-able parts, for stage staleness checks."""
    raw = json.dumps(parts, ensure_ascii=False, sort_keys=True, default=str)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def dump(obj: Any) -> Any:
    if isinstance(obj, list):
        return [dump(o) for o in obj]
    if hasattr(obj, "__dataclass_fields__"):
        return asdict(obj)
    return obj

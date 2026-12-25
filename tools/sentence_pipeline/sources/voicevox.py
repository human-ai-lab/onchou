"""VOICEVOX / Nemo engine source: exact accent, exact timing, exact pitch.

Also the analyser behind stage 1 (`estimate`): the engine's own accent
phrases for a sentence's text, which the plan regroups and corrects.
"""

from __future__ import annotations

import copy
from typing import Any

from server.agents.pitch import REVISION, mend_pitch
from server.config import Config
from server.engine import VoicevoxEngine
from server.voices import describe_voices

from ..model import Mora, Rendition, Voice, st_from_log_hz
from . import SAMPLE_RATE, Source
from server import phonemes
from tools.ref_clips import SPEEDS


class VoicevoxSource(Source):
    kind = "voicevox"
    timed = True

    def __init__(self, name, config, root) -> None:
        super().__init__(name, config, root)
        cfg = Config()
        if config.get("url"):
            cfg.voicevox_url = config["url"]
        if not cfg.voicevox_url:
            raise ValueError("the voicevox source needs VOICEVOX_URL (or \"url\" in its config)")
        self.engine = VoicevoxEngine(cfg)
        self._voices: list[Voice] = []

    async def start(self) -> None:
        await self.engine.start()
        await self.engine.ensure_ready()
        for v in describe_voices(await self.engine.speakers()):
            self._voices.append(Voice(
                id=f"{self.name}:{v['styleId']}", source=self.name, name=str(v["styleId"]),
                gender=v["gender"], label=f"{v['name']} {v['style']}".strip(),
                options={"style_id": v["styleId"]},
            ))

    async def stop(self) -> None:
        await self.engine.stop()

    def voices(self) -> list[Voice]:
        return list(self._voices)

    def fingerprint(self, voice, plan) -> str:
        return f"{self.engine.version or ''}+{REVISION}"

    async def estimate(self, text: str, style_id: int) -> dict[str, Any]:
        """The engine's own query for `text`: its accent phrases and timings."""
        return await self.engine.audio_query(text, style_id)

    async def render(self, voice: Voice, plan: dict[str, Any], *, audio: bool) -> Rendition:
        style = int(voice.options["style_id"])
        phrases = await self.engine.mora_data(copy.deepcopy(plan["accent_phrases"]), style)
        phrases = await mend_pitch(self.engine, phrases, style)
        query = dict(plan["query_base"])
        query.update({
            "accent_phrases": phrases,
            "speedScale": 1.0,
            "outputStereo": False,
            "outputSamplingRate": SAMPLE_RATE,
        })
        moras, duration = moras_from_query(query, plan["labels"])
        wav = await self.engine.synthesis(query, style) if audio else None
        speeds = {s: await self.engine.synthesis({**query, "speedScale": s}, style)
                  for s in SPEEDS if audio and s != 1.0}
        return Rendition(voice.id, wav, moras, duration, {"engine": self.engine.version}, speeds)


def moras_from_query(query: dict[str, Any], labels: list[str]) -> tuple[list[Mora], float]:
    """Every mora's timing and pitch, as the engine will render the query."""
    speed = float(query.get("speedScale", 1.0)) or 1.0
    flat: list[dict[str, Any]] = []
    for phrase in query["accent_phrases"]:
        flat.extend(phrase["moras"])
        if phrase.get("pause_mora"):
            flat.append(phrase["pause_mora"])
    if len(flat) != len(labels):
        raise ValueError(f"query has {len(flat)} morae, the plan {len(labels)}")
    # The waveform opens with prePhonemeLength of silence; every length is
    # divided by speedScale (see server/agents/reference.py).
    cursor = float(query.get("prePhonemeLength", 0.0)) / speed
    out = []
    for label, m in zip(labels, flat):
        consonant_s = float(m.get("consonant_length") or 0.0) / speed
        start = cursor
        vowel_start = start + consonant_s
        end = vowel_start + float(m["vowel_length"]) / speed
        cursor = end
        pitch = float(m.get("pitch") or 0.0)
        out.append(Mora(
            kana=label, consonant=m.get("consonant"), vowel=m["vowel"],
            devoiced=phonemes.is_devoiced(m["vowel"]),
            start_s=start, vowel_start_s=vowel_start, end_s=end,
            pitch_st=st_from_log_hz(pitch) if pitch > 0 else None,
        ))
    return out, cursor + float(query.get("postPhonemeLength", 0.0)) / speed

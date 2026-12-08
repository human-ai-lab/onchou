"""Any other TTS, driven through its command line.

Config (in data/sentences.voices.json):

    "mytts": {
      "type": "command",
      "command": ["python", "tools/my_tts.py", "--speaker", "{speaker}",
                  "--text", "{text}", "--out", "{out}"],
      "voices": {"a": {"gender": "female", "speaker": "3"}}
    }

The command runs once per sentence and voice, and must write an audio file
(any format ffmpeg reads) to {out}. Placeholders: {text} the sentence's
written text, {kana} its reading, {id} the sentence id, {out} the output
path, {voice} the voice name, plus every option given on the voice
({speaker} above). Arguments are passed as a list, never through a shell.

A TTS that takes an accent notation can be handed {kana_accent}: the
phrases in AquesTalk-style katakana with ' after the accent nucleus and /
between phrases (e.g. アシタ'ワ/ア'メデス), the notation VOICEVOX itself
reads with is_kana. Most TTS ignore accent marks; stage 3 reports any voice
whose pitch does not fall where the plan says.
"""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

from ..model import Rendition
from . import Source, to_wav, wav_duration


def kana_accent(plan) -> str:
    """The plan in AquesTalk-style notation (アシタ'ワ/ア'メデス).

    Spelled as the engine pronounces it (the plan's accent phrases): the
    particle は is ワ, 学生 is ガクセエ -- a TTS reading this notation reads
    it literally.
    """
    parts = []
    for phrase, grouped in zip(plan["phrases"], plan["accent_phrases"]):
        morae = [m["text"] for m in grouped["moras"]]
        accent = phrase["accent"]
        parts.append("".join(morae[:accent]) + "'" + "".join(morae[accent:]))
        if phrase.get("pause_after"):
            parts[-1] += "、"
    return "/".join(parts).replace("、/", "、")


class CommandSource(Source):
    kind = "command"
    timed = False

    def __init__(self, name, config, root) -> None:
        super().__init__(name, config, root)
        command = config.get("command")
        if not isinstance(command, list) or not command:
            raise ValueError(f"source {name!r} needs \"command\" as a list of arguments")
        self.command = command
        self._voices = self._voices_from_config()

    def voices(self):
        return list(self._voices)

    def fingerprint(self, voice, plan) -> str:
        return " ".join(self.command) + repr(sorted(voice.options.items()))

    async def render(self, voice, plan, *, audio):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "out.wav"
            values = {
                "text": plan["text"],
                "kana": "".join(p["kana"] for p in plan["phrases"]),
                "kana_accent": kana_accent(plan),
                "id": plan["id"],
                "out": str(out),
                "voice": voice.name,
                **{k: str(v) for k, v in voice.options.items()},
            }
            args = [arg.format(**values) for arg in self.command]
            subprocess.run(args, cwd=self.root, check=True, capture_output=True)
            produced = out if out.exists() else next(Path(tmp).glob("out.*"), None)
            if produced is None:
                raise RuntimeError(f"{voice.id}: the command wrote nothing to {out}")
            wav = to_wav(path=produced)
        return Rendition(voice.id, wav, None, wav_duration(wav), {"command": args[0]})

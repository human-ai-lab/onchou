"""Human recordings: one audio file per sentence per speaker.

Config (in data/sentences.voices.json):

    "studio": {
      "type": "recordings",
      "dir": "recordings/sentences",
      "voices": {"sato": {"gender": "female", "label": "佐藤さん"}}
    }

Files are <dir>/<voice>/<sentence id>.<ext>, any format ffmpeg reads
(wav, flac, mp3, m4a, ogg, webm), e.g. recordings/sentences/sato/s001.wav.
Read the sentence as its kana phrases show it -- the plan's accent is what
the learner is judged against, and stage 3 reports a recording whose pitch
does not fall where the plan says.

Leading and trailing silence is fine; stage 3 finds the speech.
"""

from __future__ import annotations

from pathlib import Path

from ..model import Rendition
from . import Source, to_wav, wav_duration

EXTENSIONS = (".wav", ".flac", ".mp3", ".m4a", ".ogg", ".webm")


class RecordingSource(Source):
    kind = "recordings"
    timed = False

    def __init__(self, name, config, root) -> None:
        super().__init__(name, config, root)
        directory = config.get("dir")
        if not directory:
            raise ValueError(f"source {name!r} needs \"dir\"")
        self.dir = (root / directory) if not Path(directory).is_absolute() else Path(directory)
        self._voices = self._voices_from_config()

    def voices(self):
        return list(self._voices)

    def file_for(self, voice, sentence_id: str) -> Path | None:
        for ext in EXTENSIONS:
            path = self.dir / voice.name / f"{sentence_id}{ext}"
            if path.exists():
                return path
        return None

    def fingerprint(self, voice, plan) -> str:
        path = self.file_for(voice, plan["id"])
        if path is None:
            return "missing"
        stat = path.stat()
        return f"{path.name}:{stat.st_size}:{int(stat.st_mtime)}"

    async def render(self, voice, plan, *, audio):
        path = self.file_for(voice, plan["id"])
        if path is None:
            return None
        wav = to_wav(path=path)
        return Rendition(voice.id, wav, None, wav_duration(wav), {"file": str(path)})

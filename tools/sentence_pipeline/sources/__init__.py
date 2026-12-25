"""Audio sources: where a voice's rendition of a sentence comes from.

Every source implements the same small interface (`Source`), so a voice is
named the same way whatever produces it -- `<source>:<name>` -- and the
voices config (data/sentences.voices.json) mixes them freely:

  voicevox    VOICEVOX / Nemo engine. Speaks the plan's accent exactly and
              reports every mora's timing and pitch (timed = True). It is
              also the guide that untimed sources are aligned to.
  recordings  Human recordings on disk, <dir>/<voice>/<sentence id>.<ext>.
              A sentence with no file is simply not available in that voice.
  command     Any other TTS with a command line: the command is run once per
              sentence with {text}, {kana}, {id}, {out} and the voice's own
              options substituted, and writes an audio file to {out}.

To add another kind (an HTTP TTS API, say), subclass Source, implement
voices() and render(), and register it in KINDS below.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from ..model import Rendition, Voice

SAMPLE_RATE = 24000


class Source:
    """One audio source. Subclasses set `kind` and implement the methods."""

    kind = ""
    # True when render() reports each mora's timing and pitch itself.
    timed = False

    def __init__(self, name: str, config: dict[str, Any], root: Path) -> None:
        self.name = name
        self.config = config
        self.root = root

    async def start(self) -> None:
        """Connect, load, check. Called once before any render."""

    async def stop(self) -> None:
        """Release whatever start() acquired."""

    def voices(self) -> list[Voice]:
        raise NotImplementedError

    async def render(self, voice: Voice, plan: dict[str, Any], *, audio: bool) -> Rendition | None:
        """The sentence `plan` in `voice`, or None when this voice has none.

        `audio` is False when only the pitch plan is wanted (a range-only
        voice); a source that cannot do without audio may ignore it.
        """
        raise NotImplementedError

    def fingerprint(self, voice: Voice, plan: dict[str, Any]) -> str:
        """What a rendition depends on beyond the plan (a file's size and
        time, an engine version). A change re-renders it."""
        return ""

    def _voices_from_config(self) -> list[Voice]:
        """Voices listed in the config as {name: {gender, label, ...}}."""
        out = []
        for name, spec in (self.config.get("voices") or {}).items():
            spec = dict(spec)
            gender = spec.pop("gender", None)
            if gender not in ("female", "male"):
                raise ValueError(f"voice {self.name}:{name} needs gender 'female' or 'male'")
            out.append(Voice(id=f"{self.name}:{name}", source=self.name, name=name,
                             gender=gender, label=spec.pop("label", name), options=spec))
        return out


def to_wav(data: bytes | None = None, path: Path | None = None) -> bytes:
    """Any audio file ffmpeg reads, as mono 24 kHz 16-bit WAV bytes."""
    src = str(path) if path is not None else "pipe:0"
    result = subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-i", src, "-ac", "1", "-ar", str(SAMPLE_RATE),
         "-sample_fmt", "s16", "-f", "wav", "pipe:1"],
        input=data, capture_output=True, check=True,
    )
    return result.stdout


def stretch(wav: bytes, speed: float) -> bytes:
    """`wav` slowed to `speed`, pitch kept: for a voice nobody can ask to
    speak slowly (a recording). Audibly worse than speech at that speed."""
    return subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-f", "wav", "-i", "pipe:0", "-af", f"atempo={speed}",
         "-f", "wav", "pipe:1"], input=wav, capture_output=True, check=True).stdout


def wav_duration(wav: bytes) -> float:
    import io

    import soundfile as sf

    info = sf.info(io.BytesIO(wav))
    return info.frames / info.samplerate


def make_source(name: str, config: dict[str, Any], root: Path) -> Source:
    from .command import CommandSource
    from .recordings import RecordingSource
    from .voicevox import VoicevoxSource

    kinds = {cls.kind: cls for cls in (VoicevoxSource, RecordingSource, CommandSource)}
    kind = config.get("type", name)
    if kind not in kinds:
        raise ValueError(f"source {name!r}: unknown type {kind!r} (known: {', '.join(sorted(kinds))})")
    return kinds[kind](name, config, root)

"""The model-voice clips both reference builders write, one file per speed.

A clip is `<key>_<speed>.mp3` (ねこ.1.desu_1.0.mp3, s001_0.5.mp3). VOICEVOX
speaks each speed itself: slowing the 1.0x clip down in the browser sounded
broken. Speeds and names must match js/karaoke.js SPEEDS and
StaticRefs.clipName in js/static-refs.js.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

SPEEDS = (1.0, 0.75, 0.5)


def clip_name(key: str, speed: float) -> str:
    return f"{key}_{float(speed)}.mp3"


def encode_mp3(wav: bytes, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Written aside, then moved: the builders skip files that exist, so an
    # interrupted run must not leave half a clip under the final name.
    part = path.with_name(path.name + ".part")
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-f", "wav", "-i", "pipe:0",
         "-ac", "1", "-ar", "24000", "-codec:a", "libmp3lame", "-b:a", "40k", "-f", "mp3", str(part)],
        input=wav, check=True,
    )
    part.replace(path)

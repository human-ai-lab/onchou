#!/usr/bin/env python3
"""Build the speaking session's sentence references in data/sentences/.

The sentence counterpart of tools/build-references.py, as a staged pipeline
(tools/sentence_pipeline/) so the voices can come from VOICEVOX, another
TTS or human recordings, as data/sentences.voices.json says:

    docker run -d -p 127.0.0.1:50121:50121 voicevox/voicevox_nemo_engine:cpu-latest
    VOICEVOX_URL=http://127.0.0.1:50121 .venv/bin/python tools/build-sentences.py

    # one stage, or a few, e.g. after adding recordings:
    ... tools/build-sentences.py --stages render,measure,export
    # only some sentences (export then writes just their files, no manifest):
    ... tools/build-sentences.py --only s001,s002

A VOICEVOX engine is always needed: it analyses each sentence for the plan
and is the timing guide every recording is aligned to. Needs ffmpeg.
Intermediate output goes to build/sentences/ (not committed); the result,
data/sentences/, is. Lines starting "check" are worth a listen.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

from sentence_pipeline.stages import STAGES, Pipeline, require_ffmpeg  # noqa: E402


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--stages", default=",".join(STAGES),
                        help=f"comma-separated, in order (default: {','.join(STAGES)})")
    parser.add_argument("--only", help="comma-separated sentence ids")
    parser.add_argument("--force", action="store_true", help="redo work even when its inputs are unchanged")
    parser.add_argument("--sentences", default="data/sentences.json")
    parser.add_argument("--voices", default="data/sentences.voices.json")
    parser.add_argument("--work", default="build/sentences")
    parser.add_argument("--out", default="data/sentences")
    args = parser.parse_args()

    stages = [s.strip() for s in args.stages.split(",") if s.strip()]
    unknown = [s for s in stages if s not in STAGES]
    if unknown:
        parser.error(f"unknown stage(s) {', '.join(unknown)}; stages are {', '.join(STAGES)}")
    require_ffmpeg()

    sentences = json.loads((ROOT / args.sentences).read_text(encoding="utf-8"))
    ids = [s["id"] for s in sentences]
    if len(ids) != len(set(ids)):
        print("duplicate sentence ids in", args.sentences, file=sys.stderr)
        return 1
    if args.only:
        only = set(args.only.split(","))
        missing = only - set(ids)
        if missing:
            parser.error(f"no such sentence(s): {', '.join(sorted(missing))}")
        sentences = [s for s in sentences if s["id"] in only]

    pipeline = Pipeline(
        root=ROOT,
        work=ROOT / args.work,
        config=json.loads((ROOT / args.voices).read_text(encoding="utf-8")),
        sentences=sentences,
        words=json.loads((ROOT / "data" / "words.json").read_text(encoding="utf-8")),
        out=ROOT / args.out,
        force=args.force,
    )
    await pipeline.start()
    try:
        for stage in STAGES:
            if stage not in stages:
                continue
            if stage == "export":
                pipeline.export(prune=not args.only)
            else:
                await getattr(pipeline, stage)()
    finally:
        await pipeline.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

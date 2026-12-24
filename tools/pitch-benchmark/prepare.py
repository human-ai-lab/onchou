#!/usr/bin/env python3
"""Build the test set for tools/pitch-benchmark/run.js: speech with a KNOWN F0.

    pip install numpy scipy soundfile pyworld praat-parselmouth 'setuptools<80'
    python tools/pitch-benchmark/prepare.py OUT_DIR [--human DIR_OF_WAVS]

No extractor's output is a safe ground truth for another extractor. So each
clip is taken apart with WORLD and resynthesised from the F0 contour WORLD
found: the result still sounds like the speaker, but its F0 is exactly the
contour that was put in. Harvest also calls near-silence voiced, so frames
where Praat disagrees with it on the original clip are left out. Sources are the committed VOICEVOX clips
(data/refs/, data/sentences/) and, with --human, a folder of recordings of
people, one subfolder deep; Google's mini_speech_commands (CC BY 4.0) was used:
https://storage.googleapis.com/download.tensorflow.org/data/mini_speech_commands.zip

The untouched clips are written too ("natural"), with Praat's F0 kept only
where WORLD's Harvest agrees within half a semitone.

Everything is 48 kHz mono float32, which is what the browser's mic tap gives.
Needs ffmpeg. Evaluation only: neither the app nor its server uses this.
"""
import argparse
import json
import multiprocessing
import random
import subprocess
from pathlib import Path

import numpy as np
import parselmouth
import pyworld
from scipy.signal import resample_poly

SR = 48000
STEP_MS = 5.0
ROOT = Path(__file__).resolve().parent.parent.parent


def decode(path):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def level(x, dbfs=-23.0):
    """Scales the loud part of a clip (its 95th percentile frame) to a mic-like level."""
    n = len(x) // 480 * 480
    rms = np.sqrt((x[:n].reshape(-1, 480) ** 2).mean(axis=1))
    top = np.percentile(rms, 95)
    return x * (10 ** (dbfs / 20) / top) if top > 0 else x


def praat_f0(x, times):
    sound = parselmouth.Sound(x, sampling_frequency=SR)
    pitch = sound.to_pitch_ac(time_step=0.005, pitch_floor=60, pitch_ceiling=600)
    f0 = np.array([pitch.get_value_at_time(t) for t in times])
    return np.nan_to_num(f0)


def noise(kind, n, rng, others):
    if kind == "white":
        return rng.standard_normal(n)
    if kind == "hum":
        t = np.arange(n) / SR
        return sum(a * np.sin(2 * np.pi * 60 * k * t) for k, a in ((1, 1), (2, .5), (3, .3), (5, .2)))
    if kind == "babble":  # six other clips at once
        out = np.zeros(n)
        for x in (others[i] for i in rng.integers(0, len(others), 6)):
            out += np.resize(x, n)
        return out
    raise ValueError(kind)


CONDITIONS = [("clean", None, None), ("white20", "white", 20), ("white10", "white", 10),
              ("babble15", "babble", 15), ("hum15", "hum", 15)]


def build(job):
    group, files, count_each, seed, out = job
    rng = np.random.default_rng(seed)
    items = []
    count = count_each * (2 if group == "human" else 1)
    chosen = random.Random(seed).sample(files, min(count, len(files)))
    clips = [level(decode(p)) for p in chosen]
    for i, x in enumerate(clips):
        if not np.any(x):
            continue
        low = resample_poly(x, 1, 2)  # WORLD at 24 kHz: enough for F0, and much faster
        f0, t = pyworld.harvest(low, 24000, f0_floor=65, f0_ceil=500, frame_period=STEP_MS)
        if (f0 > 0).sum() < 20:
            continue
        spec = pyworld.cheaptrick(low, f0, t, 24000)
        aper = pyworld.d4c(low, f0, t, 24000)
        synth = pyworld.synthesize(f0, spec, aper, 24000, STEP_MS)
        synth = level(resample_poly(synth, 2, 1)[:len(x)])
        praat = praat_f0(x, t)
        agree = (praat > 0) & (f0 > 0) & (np.abs(12 * np.log2(np.maximum(praat, 1) / np.maximum(f0, 1))) < .5)
        # -1: the two references disagree, so the frame is left out.
        natural = np.where(agree, praat, np.where((praat == 0) & (f0 == 0), 0, -1))

        known = np.where(natural < 0, -1, f0)
        jobs = [(f"known/{c}", synth, known, kind, snr) for c, kind, snr in CONDITIONS]
        jobs.append(("natural/clean", x, natural, None, None))
        for cond, sig, ref, kind, snr in jobs:
            y = sig
            if kind:
                v = noise(kind, len(sig), rng, clips)
                p = np.mean(sig[np.abs(sig) > 1e-3] ** 2)
                y = sig + v * np.sqrt(p / np.mean(v ** 2) / 10 ** (snr / 10))
            name = f"{group}-{i}-{cond.replace('/', '-')}.f32"
            y.astype(np.float32).tofile(out / name)
            items.append({"file": name, "group": group, "condition": cond, "clip": i,
                          "stepMs": STEP_MS, "f0": [round(float(v), 2) for v in ref]})
    print(group, len(clips), flush=True)
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--human", type=Path)
    ap.add_argument("--count", type=int, default=60, help="clips per voice group")
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    groups = {}
    for g in "fm":
        groups[f"voicevox-{g}"] = (sorted((ROOT / f"data/refs/audio/{g}").glob("*.mp3"))
                                   + sorted((ROOT / f"data/sentences/audio/{g}").glob("*.mp3")))
    if args.human:
        groups["human"] = sorted(p for p in args.human.glob("*/*.wav"))

    jobs = [(g, files, args.count, args.seed, args.out) for g, files in groups.items()]
    with multiprocessing.Pool(len(jobs)) as pool:
        items = [item for part in pool.map(build, jobs) for item in part]
    (args.out / "index.json").write_text(json.dumps({"sampleRate": SR, "items": items}))


if __name__ == "__main__":
    main()

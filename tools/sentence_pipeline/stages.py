"""The four stages, each reading the one before from the work directory.

  plan     data/sentences.json + data/words.json + the guide engine's
           analysis -> work/plan/<id>.json: the accent phrases and where
           each falls (accents.py). Source-independent: every voice is
           rendered or checked against this.
  render   plan -> work/render/<voice>/<id>.json (+ .wav): every voice the
           voices config names, from its source. A voice with no rendition
           of a sentence (a recording not made yet) is recorded as missing.
  measure  render -> work/measure/<voice>/<id>.json: per-mora timing and
           pitch. Timed sources (VOICEVOX) pass straight through; untimed
           ones are aligned to their gender's guide (measure.py). Every voice
           is checked against the plan's falls.
  export   measure -> data/sentences/: the heard voice per gender (the first
           available in its list), the range rows, mp3s, details and the
           manifest the speaking page loads.

Each stage skips work whose inputs have not changed (a digest of them is
stored with the output); --force redoes it. Stages run in order, and any
subset can be run on its own once the earlier ones have output.
"""

from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path
from typing import Any

from server.accent import mora_split
from tools.ref_clips import SPEEDS, clip_name, encode_mp3

from . import accents
from .measure import accent_check, measure
from .model import Mora, Voice, digest, pitch_row, reference
from .sources import Source, make_source, stretch

STAGES = ("plan", "render", "measure", "export")
CONCURRENCY = 4


def _read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


class Pipeline:
    def __init__(self, *, root: Path, work: Path, config: dict, sentences: list[dict],
                 words: list[dict], out: Path, force: bool = False, log=print) -> None:
        self.root = root
        self.work = work
        self.config = config
        self.sentences = sentences
        self.index = accents.word_index(words)
        self.out = out
        self.force = force
        self.log = log
        self.sources: dict[str, Source] = {}
        self.voices: dict[str, Voice] = {}

    # ---- setup ----

    async def start(self) -> None:
        for name, cfg in self.config["sources"].items():
            if name.startswith("_"):
                continue
            source = make_source(name, cfg, self.root)
            await source.start()
            self.sources[name] = source
            for voice in source.voices():
                self.voices[voice.id] = voice
        for gender in ("female", "male"):
            guide = self.guide(gender)
            if not self.sources[guide.source].timed:
                raise ValueError(f"guide {guide.id} must be a timed source (voicevox)")

    async def stop(self) -> None:
        for source in self.sources.values():
            await source.stop()

    def voice(self, voice_id: str) -> Voice:
        if voice_id not in self.voices:
            raise ValueError(f"unknown voice {voice_id!r} (sources: {', '.join(self.sources)})")
        return self.voices[voice_id]

    def guide(self, gender: str) -> Voice:
        return self.voice(self.config["guide"][gender])

    def expand(self, patterns: list[str], gender: str) -> list[Voice]:
        """Voice ids, with `<source>:*` meaning every voice of that gender."""
        out: list[Voice] = []
        for pattern in patterns:
            if pattern.endswith(":*"):
                source = pattern[:-2]
                matches = [v for v in self.voices.values() if v.source == source and v.gender == gender]
            else:
                matches = [self.voice(pattern)]
            for v in matches:
                if v.gender != gender:
                    raise ValueError(f"{v.id} is {v.gender}, listed for {gender}")
                if v not in out:
                    out.append(v)
        return out

    def heard(self, gender: str) -> list[Voice]:
        return self.expand(self.config["heard"][gender], gender)

    def ranged(self, gender: str) -> list[Voice]:
        excluded = set(self.config.get("exclude_from_range", []))
        return [v for v in self.expand(self.config["range"][gender], gender) if v.id not in excluded]

    def wanted(self) -> dict[str, bool]:
        """Every voice to render, and whether its audio is needed."""
        want: dict[str, bool] = {}
        for gender in ("female", "male"):
            for v in self.heard(gender) + [self.guide(gender)]:
                want[v.id] = True
            for v in self.ranged(gender):
                want.setdefault(v.id, not self.sources[v.source].timed)
        return want

    # ---- stage 1: plan ----

    async def plan(self) -> None:
        guide = self.guide("female")
        source = self.sources[guide.source]
        sem = asyncio.Semaphore(CONCURRENCY)

        async def one(sentence):
            async with sem:
                return await self._plan_one(sentence, source, int(guide.options["style_id"]))

        results = await asyncio.gather(*(one(s) for s in self.sentences), return_exceptions=True)
        failed = [r for r in results if isinstance(r, Exception)]
        for r in results:
            if isinstance(r, Exception):
                self.log(f"FAILED plan: {r}")
            else:
                for w in r:
                    self.log(f"  check {w}")
        if failed:
            raise SystemExit(1)
        self.log(f"plan: {len(results)} sentences")

    async def _plan_one(self, sentence: dict, source, style_id: int) -> list[str]:
        sid = sentence["id"]
        phrases = sentence["phrases"]
        lengths = [len(mora_split(p["kana"])) for p in phrases]
        query = await source.estimate(sentence["text"], style_id)
        try:
            grouped, engine = accents.regroup(query["accent_phrases"], lengths)
        except ValueError as exc:
            raise ValueError(f"{sid} {sentence['text']}: {exc}") from None
        chosen, sources, warnings = accents.decide_accents(phrases, engine, self.index)
        labels: list[str] = []
        spans = []
        for p, g, accent, src in zip(phrases, grouped, chosen, sources):
            g["accent"] = accent
            morae = mora_split(p["kana"])
            start = len(labels)
            labels.extend(morae)
            pause = g.get("pause_mora") is not None
            spans.append({
                "kana": p["kana"], "morae": morae, "accent": accent, "source": src,
                "drop": accent if accent < len(morae) else None,
                "start": start, "end": start + len(morae), "pause_after": pause,
            })
            if pause:
                labels.append(g["pause_mora"].get("text") or "、")
        base = {k: v for k, v in query.items() if k != "accent_phrases"}
        spoken = sum(lengths)
        plan = {
            "id": sid,
            "text": sentence["text"],
            "en": sentence.get("en"),
            "phrases": spans,
            "labels": labels,
            "accent_phrases": grouped,
            "query_base": base,
            "moras": spoken,
            "level": accents.sentence_level(spoken),
            "warnings": warnings,
        }
        plan["hash"] = digest(plan["text"], spans, [[m.get("text") for m in g["moras"]] for g in grouped])
        _write(self.work / "plan" / f"{sid}.json", plan)
        return [f"{sid} {w}" for w in warnings]

    def plans(self) -> list[dict]:
        out = []
        for s in self.sentences:
            path = self.work / "plan" / f"{s['id']}.json"
            if not path.exists():
                raise SystemExit(f"no plan for {s['id']}: run the plan stage first")
            out.append(_read(path))
        return out

    # ---- stage 2: render ----

    def _render_path(self, voice: Voice, sid: str) -> Path:
        return self.work / "render" / voice.slug / f"{sid}.json"

    @staticmethod
    def _speed_path(path: Path, speed: float) -> Path:
        """The WAV of a rendition at `speed`, beside its json."""
        return path.with_suffix(".wav") if speed == 1.0 else path.with_name(f"{path.stem}_{speed}.wav")

    async def render(self) -> None:
        plans = self.plans()
        want = self.wanted()
        sem = asyncio.Semaphore(CONCURRENCY)
        counts = {"rendered": 0, "kept": 0, "missing": 0}

        async def one(plan, voice, audio):
            async with sem:
                counts[await self._render_one(plan, voice, audio)] += 1

        jobs = [one(p, self.voice(vid), audio) for p in plans for vid, audio in want.items()]
        results = await asyncio.gather(*jobs, return_exceptions=True)
        errors = [r for r in results if isinstance(r, Exception)]
        for e in errors:
            self.log(f"FAILED render: {e!r}")
        if errors:
            raise SystemExit(1)
        self.log(f"render: {counts['rendered']} rendered, {counts['kept']} unchanged, "
                 f"{counts['missing']} not available, over {len(want)} voices")

    async def _render_one(self, plan: dict, voice: Voice, audio: bool) -> str:
        source = self.sources[voice.source]
        path = self._render_path(voice, plan["id"])
        key = {"plan": plan["hash"], "source": source.fingerprint(voice, plan), "audio": audio,
               "speeds": list(SPEEDS)}
        if path.exists() and not self.force:
            old = _read(path)
            if old.get("key") == key:
                return "missing" if old.get("missing") else "kept"
        try:
            rendition = await source.render(voice, plan, audio=audio)
        except Exception as exc:
            raise RuntimeError(f"{voice.id} {plan['id']}: {exc}") from exc
        if rendition is None:
            _write(path, {"voice": voice.id, "key": key, "missing": True})
            return "missing"
        if rendition.wav is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.with_suffix(".wav").write_bytes(rendition.wav)
            for speed in SPEEDS:
                if speed != 1.0:
                    wav = rendition.speeds.get(speed)
                    if wav is None:
                        self.log(f"  check {plan['id']} {voice.id}: {speed}x is stretched, "
                                 "this source cannot speak at a speed -- listen to it")
                        wav = stretch(rendition.wav, speed)
                    self._speed_path(path, speed).write_bytes(wav)
        _write(path, {
            "voice": voice.id,
            "key": key,
            "timed": rendition.moras is not None,
            "moras": [m.__dict__ for m in rendition.moras] if rendition.moras else None,
            "duration_s": rendition.duration_s,
            "has_wav": rendition.wav is not None,
            "meta": rendition.meta,
        })
        return "rendered"

    # ---- stage 3: measure ----

    def _measure_path(self, voice: Voice, sid: str) -> Path:
        return self.work / "measure" / voice.slug / f"{sid}.json"

    async def measure(self) -> None:
        plans = self.plans()
        want = self.wanted()
        counts = {"measured": 0, "kept": 0, "missing": 0}
        for plan in plans:
            for vid in want:
                counts[await asyncio.to_thread(self._measure_one, plan, self.voice(vid))] += 1
        self.log(f"measure: {counts['measured']} measured, {counts['kept']} unchanged, "
                 f"{counts['missing']} not available")

    def _measure_one(self, plan: dict, voice: Voice) -> str:
        sid = plan["id"]
        rpath = self._render_path(voice, sid)
        if not rpath.exists():
            raise SystemExit(f"no rendition of {sid} in {voice.id}: run the render stage first")
        render = _read(rpath)
        path = self._measure_path(voice, sid)
        if render.get("missing"):
            if path.exists():
                path.unlink()
            return "missing"
        guide = self.guide(voice.gender)
        gpath = self._render_path(guide, sid)
        key = {"render": digest(render), "guide": digest(_read(gpath)) if not render["timed"] else None}
        if path.exists() and not self.force and _read(path).get("key") == key:
            return "kept"

        report: dict = {"method": "native"}
        if render["timed"]:
            moras = [Mora.from_json(m) for m in render["moras"]]
        else:
            g = _read(gpath)
            guide_moras = [Mora.from_json(m) for m in g["moras"]]
            moras, report = measure(rpath.with_suffix(".wav").read_bytes(),
                                    gpath.with_suffix(".wav").read_bytes(), guide_moras)
            if not report["confident"]:
                self.log(f"  check {sid} {voice.id}: alignment not confident "
                         f"({report['method']}, cost {report['cost']}) -- listen to it")
        problems = accent_check(moras, plan["phrases"])
        for p in problems:
            self.log(f"  check {sid} {voice.id}: {p}")
        _write(path, {
            "voice": voice.id, "key": key, "moras": [m.__dict__ for m in moras],
            "duration_s": render["duration_s"], "has_wav": render["has_wav"],
            "report": report, "accent_problems": problems,
        })
        return "measured"

    # ---- stage 4: export ----

    def export(self, *, prune: bool = True) -> None:
        plans = self.plans()
        entries = []
        for plan in plans:
            entries.append(self._export_one(plan))
        if prune:
            keep = {f"{p['id']}.json" for p in plans} | {
                clip_name(p["id"], speed) for p in plans for speed in SPEEDS}
            for folder in [self.out / "detail", self.out / "audio" / "f", self.out / "audio" / "m"]:
                for f in folder.glob("*") if folder.exists() else []:
                    if f.name not in keep:
                        f.unlink()
            manifest = {
                "version": 2,
                "sources": {n: s.kind for n, s in self.sources.items()},
                "sentences": entries,
            }
            _write(self.out / "manifest.json", manifest)
        self.log(f"export: {len(entries)} sentences to {self.out.relative_to(self.root)}")

    def _measured(self, voice: Voice, sid: str) -> dict | None:
        path = self._measure_path(voice, sid)
        return _read(path) if path.exists() else None

    def _export_one(self, plan: dict) -> dict:
        sid = plan["id"]
        voices, ranges, heard_ids = {}, {}, {}
        for gender in ("female", "male"):
            heard = None
            for v in self.heard(gender):
                m = self._measured(v, sid)
                if m and m["has_wav"]:
                    heard, data = v, m
                    break
            if heard is None:
                raise SystemExit(f"{sid}: no {gender} voice available (heard: "
                                 f"{', '.join(self.config['heard'][gender])})")
            moras = [Mora.from_json(x) for x in data["moras"]]
            ref = reference(moras, data["duration_s"], heard.id)
            voices[gender] = ref
            heard_ids[gender] = heard.id
            for speed in SPEEDS:
                encode_mp3(self._speed_path(self._render_path(heard, sid), speed).read_bytes(),
                           self.out / "audio" / gender[0] / clip_name(sid, speed))
            rows = [pitch_row(moras)]
            for v in self.ranged(gender):
                if v.id == heard.id:
                    continue
                m = self._measured(v, sid)
                if m:
                    rows.append(pitch_row([Mora.from_json(x) for x in m["moras"]]))
            ranges[gender] = rows
        devoiced = [i for i, m in enumerate(voices["female"]["moras"]) if m["devoiced"]]
        phrases = [{k: p[k] for k in ("kana", "start", "end", "accent", "drop", "source")}
                   for p in plan["phrases"]]
        _write(self.out / "detail" / f"{sid}.json", {
            "id": sid, "voices": voices, "range": ranges, "devoiced": devoiced, "phrases": phrases,
        })
        entry = {
            "id": sid,
            "text": plan["text"],
            "phrases": [{"kana": p["kana"], "drop": p["drop"]} for p in plan["phrases"]],
            "moras": plan["moras"],
            "level": plan["level"],
            "voices": heard_ids,
        }
        if plan.get("en"):
            entry["en"] = plan["en"]
        return entry


def require_ffmpeg() -> None:
    if not shutil.which("ffmpeg"):
        raise SystemExit("ffmpeg is required on PATH")

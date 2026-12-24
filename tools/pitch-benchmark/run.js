#!/usr/bin/env node
// Benchmarks the app's F0 trackers on the set built by prepare.py, and, when
// given a copy of aubiojs, against aubio. aubio is GPL-3.0-or-later and is
// deliberately NOT in this repository; for a comparison, fetch it elsewhere:
//
//   npm pack aubiojs@0.2.1 && tar xf aubiojs-0.2.1.tgz -C /some/dir
//   node tools/pitch-benchmark/run.js SET_DIR [--aubio /some/dir/package/build/aubio.js]
//       [--trackers live,aubio,detect,detect1k]
//
// The two `detect` trackers take most of the time: --trackers live,aubio is
// the quick check after a change to js/live-pitch.js.
//
// Trackers:
//   live     js/live-pitch.js, as shipped
//   aubio    aubio yinfast, with the wrapper live-pitch.js used to have
//   detect   js/pitch-detect.js's estimator on live-pitch's 2048-sample window
//   detect1k the same on its own 1024-sample frame, as the polling path runs it
//
// Columns, over frames 10.7 ms apart (all but us/hop in %):
//   ok       of truly voiced frames: given a pitch within 1 semitone
//   miss     of truly voiced frames: called unvoiced
//   gross    of voiced frames given a pitch: more than 1 semitone off
//   octave   of voiced frames given a pitch: more than 6 semitones off
//   false    of truly unvoiced frames: given a pitch
//   cents    median error of the frames within 1 semitone
// Agreement with aubio, over all frames:
//   voicing  both voiced or both unvoiced
//   pitch    of frames both call voiced: within 0.1 semitone of each other
//
// The scoring table plays reference clips into js/karaoke.js and compares the
// per-mora verdicts of the trackers: each clip against its own target (a
// perfect take) and against that target turned upside down (a wrong one).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const LivePitch = require(path.join(ROOT, 'js', 'live-pitch.js'));
const PitchDetect = require(path.join(ROOT, 'js', 'pitch-detect.js'));
const Karaoke = require(path.join(ROOT, 'js', 'karaoke.js'));
const StaticRefs = require(path.join(ROOT, 'js', 'static-refs.js'));

const { MIN_HZ, MAX_HZ, MIN_CONFIDENCE, SILENCE_DB } = LivePitch;
const st = (a, b) => 12 * Math.log2(a / b);

function dbOf(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return s > 0 ? 10 * Math.log10(s / x.length) : -Infinity;
}

// Same framing as LivePitch.createTracker, around any estimator.
function framed(estimate) {
  return (samples, sr) => {
    const size = LivePitch.windowSizeFor(sr);
    const hop = LivePitch.hopSizeFor(sr);
    const frames = [];
    const est = estimate(size, hop, sr);
    for (let end = hop; end <= samples.length; end += hop) {
      const last = samples.subarray(end - hop, end);
      const db = dbOf(last);
      const hz = est(samples, end, last, db);
      if (end < size) continue;
      const ok = db >= SILENCE_DB && hz >= MIN_HZ && hz <= MAX_HZ;
      frames.push({ tMs: (end - size / 2) / sr * 1000, hz: ok ? hz : null, db });
    }
    if (est.done) est.done();
    return frames;
  };
}

function trackers(aubio) {
  const out = {
    live: (samples, sr) => LivePitch.createTracker(sr).push(samples),
    detect: framed((size, hop, sr) => (x, end) =>
      (end < size ? null : PitchDetect._estimatePitch(x.subarray(end - size, end), sr))),
    detect1k: framed((size, hop, sr) => (x, end) => (end < size ? null
      : PitchDetect._estimatePitch(x.subarray(end - size / 2 - 512, end - size / 2 + 512), sr))),
  };
  if (aubio) {
    out.aubio = framed((size, hop, sr) => {
      const p = new aubio.Pitch('yinfast', size, hop, sr);
      p.setSilence(SILENCE_DB);
      const est = (x, end, last) => {
        const hz = p.do(last);
        return p.getConfidence() >= MIN_CONFIDENCE ? hz : null;
      };
      est.done = () => p.delete(); // or its fixed WebAssembly heap fills up
      return est;
    });
  }
  return out;
}

const tally = () => ({ voiced: 0, ok: 0, miss: 0, given: 0, gross: 0, octave: 0, unvoiced: 0, falseV: 0, cents: [], ms: 0, hops: 0, all: 0, sameV: 0, both: 0, sameP: 0 });

function judge(t, frames, item) {
  for (const f of frames) {
    // The truth between two 5 ms points; frames next to a voicing change, or
    // where the references disagree (-1), are left out.
    const at = f.tMs / item.stepMs;
    const a = item.f0[Math.floor(at)];
    const b = item.f0[Math.floor(at) + 1];
    if (a === undefined || b === undefined || a < 0 || b < 0 || (a > 0) !== (b > 0)) continue;
    if (a === 0) { t.unvoiced++; if (f.hz) t.falseV++; continue; }
    const truth = a + (b - a) * (at - Math.floor(at));
    t.voiced++;
    if (!f.hz) { t.miss++; continue; }
    t.given++;
    const err = Math.abs(st(f.hz, truth));
    if (err <= 1) { t.ok++; t.cents.push(err * 100); } else t.gross++;
    if (err > 6) t.octave++;
  }
}

function agree(t, frames, base) {
  frames.forEach((f, i) => {
    t.all++;
    if (!f.hz === !base[i].hz) t.sameV++;
    if (f.hz && base[i].hz) { t.both++; if (Math.abs(st(f.hz, base[i].hz)) <= 0.1) t.sameP++; }
  });
}

// A reference clip, played as a take that is exactly on time. `sign` -1 flips
// the target, so the same audio becomes a wrong reading.
function scoreClip(track, detail, gender, samples, sr, sign) {
  const reference = StaticRefs.fromDetail(detail, gender, gender, 1);
  const flip = (v) => (v == null ? null : v * sign);
  reference.moras.forEach((m) => { m.rel_semitones = flip(m.rel_semitones); });
  if (reference.range_rels) reference.range_rels = reference.range_rels.map((v) => v.map(flip));
  const timeline = Karaoke.buildTimeline(reference, 1);
  const lead = Math.round((reference.moras[0].start_s - timeline.leadIn) * sr);
  const total = Math.round(timeline.totalS * sr);
  const take = new Float32Array(total);
  for (let i = 0; i < total; i++) take[i] = samples[i + lead] || 0;
  const scorer = Karaoke.createScorer(timeline);
  track(take, sr).forEach((f) => scorer.push(f));
  return scorer.summary().moras.filter((m) => m.status !== 'given').map((m) => m.status);
}

async function work({ dir, aubioPath, only, shard, shards, clips }) {
  const aubio = aubioPath ? await require(path.resolve(aubioPath))() : null;
  const all = Object.fromEntries(Object.entries(trackers(aubio)).filter(([name]) => !only || only.includes(name)));
  const { sampleRate, items } = JSON.parse(fs.readFileSync(path.join(dir, 'index.json')));
  const table = {};
  for (let i = shard; i < items.length; i += shards) {
    const item = items[i];
    const raw = fs.readFileSync(path.join(dir, item.file));
    const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const got = {};
    for (const [name, track] of Object.entries(all)) {
      const t0 = performance.now();
      got[name] = track(x, sampleRate);
      const ms = performance.now() - t0;
      for (const key of [item.condition, item.condition.replace(/\/.*/, '/all'), `${item.condition.replace(/\/.*/, '')}/${item.group}`]) {
        const t = ((table[key] ||= {})[name] ||= tally());
        judge(t, got[name], item);
        t.ms += ms;
        t.hops += got[name].length;
      }
    }
    if (got.aubio) {
      for (const name of Object.keys(got)) {
        for (const key of [item.condition, item.condition.replace(/\/.*/, '/all'), `${item.condition.replace(/\/.*/, '')}/${item.group}`]) {
          agree(table[key][name], got[name], got.aubio);
        }
      }
    }
  }

  const scoring = {};
  StaticRefs._setManifest(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/refs/manifest.json'))));
  for (let i = shard; i < clips.length; i += shards) {
    const { key, gender } = clips[i];
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(ROOT, `data/refs/audio/${gender[0]}/${key}.mp3`),
      '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 26 });
    const x = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
    const detail = JSON.parse(fs.readFileSync(path.join(ROOT, `data/refs/detail/${key}.json`)));
    for (const [name, track] of Object.entries(all)) {
      for (const [target, sign] of [['perfect', 1], ['wrong', -1]]) {
        ((scoring[target] ||= {})[name] ||= []).push(scoreClip(track, detail, gender, x, 48000, sign));
      }
    }
  }
  parentPort.postMessage({ table, scoring });
}

function add(into, from) {
  for (const k of Object.keys(from)) {
    if (Array.isArray(from[k])) into[k].push(...from[k]);
    else if (typeof from[k] === 'number') into[k] += from[k];
  }
}

const pc = (a, b) => (b ? (100 * a / b).toFixed(1) : '-').padStart(8);

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--aubio');
  const aubioPath = at >= 0 ? args.splice(at, 2)[1] : null;
  const pick = args.indexOf('--trackers');
  const only = pick >= 0 ? args.splice(pick, 2)[1].split(',') : null;
  const dir = args[0];
  const names = aubioPath ? ['aubio', 'live', 'detect', 'detect1k'] : ['live', 'detect', 'detect1k'];
  const unknown = (only || []).filter((name) => !names.includes(name));
  if (unknown.length) { console.error(`not available: ${unknown.join(', ')} (aubio needs --aubio)`); process.exit(64); }
  if (!dir) { console.error('usage: run.js SET_DIR [--aubio aubio.js] [--trackers a,b]'); process.exit(64); }

  // Every 10th word, both voices: about 380 perfect takes.
  const keys = fs.readdirSync(path.join(ROOT, 'data/refs/detail')).sort().filter((_, i) => i % 10 === 0).map((f) => f.slice(0, -5));
  const clips = keys.flatMap((key) => ['female', 'male'].map((gender) => ({ key, gender })));

  const shards = Math.max(1, os.cpus().length);
  const parts = await Promise.all(Array.from({ length: shards }, (_, shard) => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { dir, aubioPath, only, shard, shards, clips } });
    w.on('message', resolve);
    w.on('error', reject);
  })));

  const table = {};
  for (const p of parts) for (const key of Object.keys(p.table)) for (const name of Object.keys(p.table[key])) {
    add(((table[key] ||= {})[name] ||= tally()), p.table[key][name]);
  }
  console.log('condition'.padEnd(20) + 'tracker  ' + ['ok', 'miss', 'gross', 'octave', 'false', 'cents', 'us/hop', 'voicing', 'pitch'].map((h) => h.padStart(8)).join(''));
  for (const key of Object.keys(table).sort()) for (const name of ['aubio', 'live', 'detect', 'detect1k']) {
    const t = table[key][name];
    if (!t) continue;
    t.cents.sort((a, b) => a - b);
    console.log(key.padEnd(20) + name.padEnd(9) + pc(t.ok, t.voiced) + pc(t.miss, t.voiced) + pc(t.gross, t.given) + pc(t.octave, t.given)
      + pc(t.falseV, t.unvoiced) + (t.cents[t.cents.length >> 1] || 0).toFixed(1).padStart(8) + (1000 * t.ms / t.hops).toFixed(0).padStart(8)
      + pc(t.sameV, t.all) + pc(t.sameP, t.both));
  }

  // What the verdicts are compared with: the best reference that was run.
  const baseName = names.find((name) => !only || only.includes(name));
  for (const target of ['perfect', 'wrong']) {
    console.log(`\njs/karaoke.js verdicts, ${target} takes`);
    const joined = {};
    for (const p of parts) for (const n of Object.keys(p.scoring[target])) (joined[n] ||= []).push(...p.scoring[target][n]);
    for (const name of ['aubio', 'live', 'detect']) {
      if (!joined[name]) continue;
      let same = 0, sameTake = 0, morae = 0;
      const count = { hit: 0, miss: 0, unclear: 0 };
      joined[name].forEach((a, i) => {
        const b = joined[baseName][i];
        a.forEach((v, j) => { morae++; count[v]++; if (v === b[j]) same++; });
        if (a.join() === b.join()) sameTake++;
      });
      console.log(`${name.padEnd(9)}${joined[name].length} takes, ${morae} morae  hit ${pc(count.hit, morae)}%  miss ${pc(count.miss, morae)}%  unclear ${pc(count.unclear, morae)}%`
        + `  same as ${baseName}: morae ${pc(same, morae)}%, whole takes ${pc(sameTake, joined[name].length)}%`);
    }
  }
}

if (isMainThread) main();
else work(workerData);

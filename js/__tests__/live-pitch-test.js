// Tests for js/live-pitch.js's streaming tracker, against synthetic voiced
// tones, and against readings recorded from aubio, which it replaced.
//
//   node js/__tests__/live-pitch-test.js
const assert = require('assert');
const path = require('path');

const LivePitch = require(path.join(__dirname, '..', 'live-pitch.js'));

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

const SR = 48000;

// A vowel-like tone: fundamental plus two harmonics and a little noise.
function voiced(f0, seconds, startSample = 0) {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (startSample + i) / SR;
    out[i] = 0.4 * Math.sin(2 * Math.PI * f0 * t)
      + 0.2 * Math.sin(2 * Math.PI * 2 * f0 * t)
      + 0.1 * Math.sin(2 * Math.PI * 3 * f0 * t)
      + 0.01 * (Math.random() - 0.5);
  }
  return out;
}

function concat(...parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

// Pushes in uneven chunk sizes, like the worklet (512) and ScriptProcessor
// (1024) paths do -- the tracker must not care.
function run(tracker, samples) {
  const frames = [];
  const sizes = [512, 128, 1024, 300];
  let offset = 0;
  let k = 0;
  while (offset < samples.length) {
    const size = sizes[k++ % sizes.length];
    frames.push(...tracker.push(samples.subarray(offset, offset + size)));
    offset += size;
  }
  return frames;
}

function medianHz(frames, fromMs, toMs) {
  const hz = frames.filter((f) => f.tMs >= fromMs && f.tMs < toMs && f.hz != null)
    .map((f) => f.hz).sort((a, b) => a - b);
  return hz.length ? hz[hz.length >> 1] : null;
}

function semitoneError(got, expected) {
  return Math.abs(12 * Math.log2(got / expected));
}

test('window and hop sizes follow the sample rate', () => {
  assert.strictEqual(LivePitch.windowSizeFor(48000), 2048);
  assert.strictEqual(LivePitch.windowSizeFor(44100), 2048);
  assert.strictEqual(LivePitch.windowSizeFor(16000), 1024);
  assert.strictEqual(LivePitch.hopSizeFor(48000), 512);
});

test('tracks a step from 150 Hz to 220 Hz within 0.5 st', () => {
  const a = voiced(150, 0.4);
  const b = voiced(220, 0.4, a.length);
  const frames = run(LivePitch.createTracker(SR), concat(a, b));
  const low = medianHz(frames, 100, 350);
  const high = medianHz(frames, 500, 750);
  assert.ok(low && semitoneError(low, 150) < 0.5, `low ${low}`);
  assert.ok(high && semitoneError(high, 220) < 0.5, `high ${high}`);
});

test('silence is unvoiced', () => {
  const frames = run(LivePitch.createTracker(SR), new Float32Array(SR / 2));
  assert.ok(frames.length > 0);
  assert.ok(frames.every((f) => f.hz === null), 'every silent hop should be unvoiced');
});

test('every frame carries its level in dB', () => {
  const loud = run(LivePitch.createTracker(SR), voiced(200, 0.5));
  const quiet = run(LivePitch.createTracker(SR), new Float32Array(SR / 2));
  assert.ok(loud.every((f) => typeof f.db === 'number'), 'voiced frames carry db');
  assert.ok(quiet.every((f) => f.db === -Infinity || f.db < -90), 'digital silence is far below speech');
  const tail = loud.slice(5);
  assert.ok(tail.every((f) => f.db > -40), 'a voiced tone is loud: ' + tail.map((f) => f.db.toFixed(0)).join(','));
});

test('frame times come from the sample count', () => {
  const frames = run(LivePitch.createTracker(SR), voiced(200, 1.0));
  const hopMs = LivePitch.hopSizeFor(SR) / SR * 1000;
  // One frame per hop, evenly spaced, regardless of chunking.
  const hop = LivePitch.hopSizeFor(SR);
  const windowSize = LivePitch.windowSizeFor(SR);
  assert.strictEqual(frames.length, Math.floor(SR / hop) - (windowSize / hop - 1));
  // The first frame is centred on the first full window.
  assert.ok(Math.abs(frames[0].tMs - (windowSize / 2) / SR * 1000) < 1e-6);
  for (let i = 1; i < frames.length; i++) {
    assert.ok(Math.abs(frames[i].tMs - frames[i - 1].tMs - hopMs) < 1e-6);
  }
});

test('white noise is mostly rejected by the confidence gate', () => {
  const tracker = LivePitch.createTracker(SR);
  const noise = new Float32Array(SR / 2);
  for (let i = 0; i < noise.length; i++) noise[i] = 0.2 * (Math.random() - 0.5);
  const frames = run(tracker, noise);
  const voicedShare = frames.filter((f) => f.hz !== null).length / frames.length;
  assert.ok(voicedShare < 0.1, `voiced share on noise ${voicedShare}`);
});

// What aubio's yinfast (aubiojs 0.2.1) reported for this signal: a glide
// with harmonics, buried in more and more noise. The thresholds in
// live-pitch.js and karaoke.js were tuned on aubio's readings,
// so a change that moves these is a change to the scoring. Re-measure on real
// audio before editing the numbers; see the 2026-12-24 spec.
function glide() {
  const n = SR;
  const out = new Float32Array(n);
  let phase = 0;
  let seed = 7;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    phase += 2 * Math.PI * (180 + 90 * Math.sin(2 * Math.PI * 1.5 * t)) / SR;
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const noise = seed / 0x7fffffff * 2 - 1;
    out[i] = 0.2 * Math.sin(phase) + 0.15 * Math.sin(2 * phase + 1) + 0.1 * Math.sin(3 * phase + 2) + 0.6 * t * t * noise;
  }
  return out;
}

// [frame, Hz, confidence]
const AUBIO = [
  [0, 192.46, 0.9609],
  [6, 239.80, 0.9854],
  [12, 267.24, 0.9972],
  [18, 264.07, 0.9912],
  [24, 231.99, 0.9658],
  [30, 181.20, 0.9168],
  [36, 128.30, 0.8547],
  [42, 97.34, 0.8534],
  [48, 93.58, 0.7903],
  [54, 121.81, 0.6979],
  [60, 170.38, 0.6119],
  [66, 220.30, 0.5439],
  [72, 257.22, 0.4966],
  [78, 276.21, 0.4059],
  [84, 250.94, 0.3123],
];

test('reads the same as aubio yinfast, which the scoring was tuned on', () => {
  const frames = run(LivePitch.createTracker(SR), glide());
  AUBIO.forEach(([i, hz, confidence]) => {
    const f = frames[i];
    assert.ok(Math.abs(f.confidence - confidence) < 0.001, `frame ${i}: confidence ${f.confidence}, aubio ${confidence}`);
    const voiced = confidence >= LivePitch.MIN_CONFIDENCE && hz >= LivePitch.MIN_HZ && hz <= LivePitch.MAX_HZ;
    assert.strictEqual(f.hz !== null, voiced, `frame ${i}: voicing`);
    if (voiced) assert.ok(semitoneError(f.hz, hz) < 0.01, `frame ${i}: ${f.hz} Hz, aubio ${hz}`);
  });
});

// A muted or noise-gated microphone sends exact zeros. While the first half of
// the window is still zeros there is nothing to compare, and the FFT's rounding
// must not be read as a pitch. aubio gives no wrong pitch on any of these.
test('no false pitch as a voice starts after digital silence', () => {
  let voicedFrames = 0;
  for (const f0 of [90, 120, 150, 200, 250, 330, 450]) {
    for (let offset = 0; offset < 2048; offset += 61) {
      const tone = voiced(f0, 0.17);
      const frames = LivePitch.createTracker(SR)
        .push(concat(new Float32Array(6000 + offset), tone, new Float32Array(3000), tone));
      frames.forEach((f, i) => {
        if (f.hz === null) return;
        voicedFrames++;
        assert.ok(semitoneError(f.hz, f0) < 1, `${f0} Hz, offset ${offset}, frame ${i}: ${f.hz} Hz at confidence ${f.confidence}`);
      });
    }
  }
  assert.ok(voicedFrames > 4000, `only ${voicedFrames} voiced frames`);
});

// Pages cached before 2026-12-24 call it before every take.
test('load() still resolves for older cached pages', () => {
  assert.ok(LivePitch.load() instanceof Promise);
});

// aubio's WebAssembly heap filled up after about 136 takes on one page.
test('many takes on one page keep working', () => {
  const tone = voiced(200, 0.1);
  for (let i = 0; i < 300; i++) {
    const frames = LivePitch.createTracker(SR).push(tone);
    assert.ok(frames[0].hz && semitoneError(frames[0].hz, 200) < 0.1);
  }
});

console.log(`\nlive-pitch-test: ${passed} passed, ${failed} failed`);

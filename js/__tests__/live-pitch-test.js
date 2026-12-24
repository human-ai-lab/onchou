// Tests for js/live-pitch.js's streaming tracker, against synthetic signals
// whose pitch is known.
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
  // The first frame is the first full window's, stamped STAMP_LEAD_S before
  // its middle.
  assert.ok(Math.abs(frames[0].tMs - ((windowSize / 2) / SR - LivePitch.STAMP_LEAD_S) * 1000) < 1e-6);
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

// A vowel-like glide whose pitch is known at every moment, in `noise` more.
// pitch(t) in Hz, t in seconds.
function glide(pitch, seconds, noise = 0) {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  let phase = 0;
  let seed = 7;
  for (let i = 0; i < n; i++) {
    phase += 2 * Math.PI * pitch(i / SR) / SR;
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const hiss = seed / 0x7fffffff * 2 - 1;
    out[i] = 0.2 * Math.sin(phase) + 0.15 * Math.sin(2 * phase + 1) + 0.1 * Math.sin(3 * phase + 2) + noise * hiss;
  }
  return out;
}

// The scoring compares pitch with a mora's own time window, so a late stamp
// puts one mora's pitch into the next. Stamped at the window's middle, these
// glides read 8 ms late: 0.8 st here.
test('a pitch is stamped with the time it belongs to', () => {
  for (const [from, to] of [[110, 220], [220, 110], [180, 360], [360, 180]]) {
    const at = (t) => from * Math.pow(to / from, t / 0.12);
    const off = run(LivePitch.createTracker(SR), glide(at, 0.12))
      .filter((f) => f.hz !== null).map((f) => 12 * Math.log2(f.hz / at(f.tMs / 1000)));
    const mean = off.reduce((a, b) => a + b, 0) / off.length;
    assert.ok(off.length >= 5, `${from}->${to}: ${off.length} voiced frames`);
    assert.ok(Math.abs(mean) < 0.35, `${from}->${to} Hz: ${mean.toFixed(2)} st off on average`);
  }
});

test('follows a glide through noise, and never jumps an octave', () => {
  const at = (t) => 180 + 90 * Math.sin(2 * Math.PI * 1.5 * t);
  const frames = run(LivePitch.createTracker(SR), glide(at, 1, 0.12));
  const heard = frames.filter((f) => f.hz !== null);
  assert.ok(heard.length > 0.95 * frames.length, `${heard.length} of ${frames.length} voiced`);
  heard.forEach((f) => assert.ok(semitoneError(f.hz, at(f.tMs / 1000)) < 1, `${f.tMs.toFixed(0)} ms: ${f.hz} Hz, sung ${at(f.tMs / 1000)}`));
});

// A voice whose every second period is weaker looks like a voice an octave
// down: the longer period fits better, and only LAG_COST speaks for the true one.
test('a creaky voice is not read an octave down', () => {
  const f0 = 200;
  const out = new Float32Array(SR / 2);
  for (let i = 0; i < out.length; i++) {
    const cycle = Math.floor(i * f0 / SR);
    const t = i / SR;
    out[i] = (cycle % 2 ? 0.75 : 1) * (0.25 * Math.sin(2 * Math.PI * f0 * t) + 0.12 * Math.sin(4 * Math.PI * f0 * t));
  }
  const heard = run(LivePitch.createTracker(SR), out).filter((f) => f.hz !== null);
  assert.ok(heard.length > 30, `${heard.length} voiced frames`);
  heard.forEach((f) => assert.ok(semitoneError(f.hz, f0) < 0.5, `${f.hz} Hz`));
});

// The other way round: a start so creaky that it IS read an octave down must
// not drag the clear voice after it down too.
test('a pitch read an octave down is let go once the voice clears', () => {
  const f0 = 200;
  const creak = 0.1;
  const out = new Float32Array(0.4 * SR);
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const weak = t < creak ? 0.25 : 0.86; // every second period, against the others
    const cycle = Math.floor(i * f0 / SR);
    out[i] = (cycle % 2 ? weak : 1) * (0.25 * Math.sin(2 * Math.PI * f0 * t) + 0.12 * Math.sin(4 * Math.PI * f0 * t));
  }
  const heard = run(LivePitch.createTracker(SR), out).filter((f) => f.hz !== null);
  assert.ok(heard.filter((f) => f.tMs < 1000 * creak - 20).some((f) => f.hz < 110), 'the start is read an octave down');
  heard.filter((f) => f.tMs > 1000 * creak + 30).forEach((f) => assert.ok(semitoneError(f.hz, f0) < 0.5, `${f.tMs.toFixed(0)} ms: ${f.hz} Hz`));
});

// The two gates: a voice needs MIN_CONFIDENCE to start, KEEP_CONFIDENCE to go on.
test('a voice is held through a stretch too noisy to start in', () => {
  const steady = () => 200;
  const clean = glide(steady, 0.2);
  const noisy = glide(steady, 0.4, 0.42);
  const share = (frames, from) => {
    const part = frames.filter((f) => f.tMs >= from);
    return part.filter((f) => f.hz !== null).length / part.length;
  };
  const alone = run(LivePitch.createTracker(SR), noisy);
  const confident = alone.map((f) => f.confidence).sort((a, b) => a - b)[alone.length >> 1];
  assert.ok(confident > LivePitch.KEEP_CONFIDENCE && confident < LivePitch.MIN_CONFIDENCE, `the noisy stretch reads ${confident}`);
  const after = share(run(LivePitch.createTracker(SR), concat(clean, noisy)), 250);
  assert.ok(after > 0.9, `held on ${after} of the noisy hops`);
  assert.ok(after > share(alone, 50) + 0.1, `against ${share(alone, 50)} without a voice before it`);
});

test('only the voice range is reported, at any sample rate', () => {
  for (const rate of [16000, 44100, 48000]) {
    for (const f0 of [80, 200, 480]) {
      const n = Math.round(rate * 0.3);
      const tone = new Float32Array(n);
      for (let i = 0; i < n; i++) tone[i] = 0.3 * Math.sin(2 * Math.PI * f0 * i / rate) + 0.1 * Math.sin(4 * Math.PI * f0 * i / rate);
      const frames = LivePitch.createTracker(rate).push(tone);
      assert.ok(frames.length && frames.every((f) => f.hz !== null && semitoneError(f.hz, f0) < 0.2), `${f0} Hz at ${rate}: ${frames.map((f) => f.hz)}`);
    }
  }
  const hum = new Float32Array(SR / 2);
  for (let i = 0; i < hum.length; i++) hum[i] = 0.1 * Math.sin(2 * Math.PI * 50 * i / SR);
  const frames = LivePitch.createTracker(SR).push(hum);
  frames.forEach((f) => assert.ok(f.hz === null || (f.hz >= LivePitch.MIN_HZ && f.hz <= LivePitch.MAX_HZ)));
});

// A muted or noise-gated microphone sends exact zeros. While the first half of
// the window is still zeros there is nothing to compare, and the FFT's rounding
// must not be read as a pitch.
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

// The WebAssembly tracker used before this one ran out of memory after about
// 136 takes on one page.
test('many takes on one page keep working', () => {
  const tone = voiced(200, 0.1);
  for (let i = 0; i < 300; i++) {
    const frames = LivePitch.createTracker(SR).push(tone);
    assert.ok(frames[0].hz && semitoneError(frames[0].hz, 200) < 0.1);
  }
});

console.log(`\nlive-pitch-test: ${passed} passed, ${failed} failed`);

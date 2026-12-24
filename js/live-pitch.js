// live-pitch.js -- streaming F0 tracker for the pitch-accent mode.
//
// Why a second tracker at all, when js/pitch-detect.js already estimates F0:
// the pitch-accent mode colours every hop green or red *while the learner is
// speaking*, so a wrong frame is seen immediately rather than averaged away
// into a per-mora median. That needs a tracker that sees every sample once
// (see js/pcm-tap-worklet.js) and reports a confidence that actually
// separates voice from noise.
//
// The method is YIN, written here from the paper's equations:
//   A. de Cheveigne and H. Kawahara, "YIN, a fundamental frequency estimator
//   for speech and music", J. Acoust. Soc. Am. 111(4), 2002.
// with three changes of our own, each measured in the spec below: a frame is
// stamped with the time its pitch belongs to, the period is chosen by a cost
// that prefers short lags and no jumps instead of by the first deep dip, and
// a voice already being tracked is held at a lower confidence than a new one.
// Until 2026-12-24 this ran aubio's `yinfast` (GPL-3.0-or-later) as
// WebAssembly. Nothing here comes from aubio's source; keep it that way.
// Why each number: docs/superpowers/specs/2026-12-24-onchou-yin-tracker-design.md.
//
// Pure (no DOM, no Web Audio, nothing to load), so it runs in Node as is:
// js/__tests__/live-pitch-test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LivePitch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Same plausible-voice bounds as js/pitch-detect.js, widened slightly at
  // the top: a high female voice on an emphatic H mora reaches 450 Hz, and
  // the pitch-accent mode shows that frame rather than dropping it.
  var MIN_HZ = 70;
  var MAX_HZ = 500;

  // YIN confidence is 1 minus the dip of the normalised difference function.
  // Voiced synthetic vowels sit at 1.00, white noise at about 0.1, speech in
  // between. A voice has to reach MIN_CONFIDENCE to be reported, but once it
  // is, the hops that follow are kept down to KEEP_CONFIDENCE as long as they
  // stay within KEEP_ST of it: glides, the second half of long vowels and ん
  // dip below any gate that keeps noise out, and noise does not carry on at
  // the pitch the voice just had.
  var MIN_CONFIDENCE = 0.65;
  var KEEP_CONFIDENCE = 0.35;
  var KEEP_ST = 1.5;
  // Unvoiced hops after which the last pitch is forgotten: a voice coming
  // back later may start anywhere.
  var MEMORY_HOPS = 3;

  // Below this the window is silence, whatever the tracker thinks.
  var SILENCE_DB = -50;

  // Choosing the period. Every multiple of the period dips about as deep as
  // the period itself, so a dip costs its own depth, plus LAG_COST for each
  // octave it lies above the shortest lag, plus JUMP_COST for each octave it
  // lies from the last pitch (counted up to one octave). The cheapest wins.
  // JUMP_COST must stay below LAG_COST: a voice first read an octave down, as
  // creaky starts are, is otherwise held there (at 0.2, for up to 0.3 s).
  var LAG_COST = 0.08;
  var JUMP_COST = 0.05;

  // How far before the middle of the window the pitch found belongs, in
  // seconds. Only the first half of the window is compared, with a copy of
  // itself one period later, so what is measured lies around
  // (half + period) / 2 samples from the window's start and not around its
  // middle. That is 8 ms earlier for a 200 Hz voice, 3.5-10 ms over the whole
  // range; one figure keeps the frames evenly spaced and does as well.
  var STAMP_LEAD_S = 0.008;

  // Differences below this share of the window's energy are the FFT's rounding
  // (about 1e-15 per lag), not sound. They are all there is while the first
  // half of the window is still digital silence -- a muted, noise-gated or
  // just-connected microphone -- and normalising them by their own sum turned
  // them into a perfect dip at a random lag.
  var ROUNDING_SHARE = 1e-10;

  // The analysis window: at least 40 ms, rounded up to a power of two
  // because the FFT needs one. 2048 at 44.1/48 kHz, which spans two
  // periods of a 50 Hz voice -- enough for YIN to find the lowest male F0.
  function windowSizeFor(sampleRate) {
    var target = sampleRate * 0.04;
    var size = 256;
    while (size < target) size *= 2;
    return size;
  }

  // A quarter-window hop: ~10.7 ms at 48 kHz. Finer than pitch-detect's
  // 20 ms, because here every hop is drawn and a coarse hop makes the live
  // line visibly stair-step through a 120 ms mora.
  function hopSizeFor(sampleRate) {
    return windowSizeFor(sampleRate) / 4;
  }

  function rmsDb(samples) {
    var sum = 0;
    for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    var rms = Math.sqrt(sum / Math.max(samples.length, 1));
    return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  }

  // --- YIN -----------------------------------------------------------------

  // An in-place complex FFT of size n (a power of two), tables precomputed.
  function createFft(n) {
    var cos = new Float64Array(n / 2);
    var sin = new Float64Array(n / 2);
    for (var i = 0; i < n / 2; i++) {
      cos[i] = Math.cos(2 * Math.PI * i / n);
      sin[i] = Math.sin(2 * Math.PI * i / n);
    }
    var reversed = new Uint32Array(n);
    for (i = 1; i < n; i++) reversed[i] = (reversed[i >> 1] >> 1) | (i & 1 ? n >> 1 : 0);

    return function fft(re, im) {
      var i, j, t;
      for (i = 0; i < n; i++) {
        j = reversed[i];
        if (j > i) {
          t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (var half = 1; half < n; half *= 2) {
        var stride = n / (2 * half);
        for (var start = 0; start < n; start += 2 * half) {
          for (var k = 0; k < half; k++) {
            var c = cos[k * stride];
            var s = sin[k * stride];
            var a = start + k;
            var b = a + half;
            var tr = re[b] * c + im[b] * s;
            var ti = im[b] * c - re[b] * s;
            re[b] = re[a] - tr;
            im[b] = im[a] - ti;
            re[a] += tr;
            im[a] += ti;
          }
        }
      }
    };
  }

  // createYin(windowSize, minLag, maxLag) -> analyse(window, lastLag)
  //   -> { lag, confidence }
  //
  // `lag` is the period in (fractional) samples, 0 when there is none, and
  // `lastLag` the one to stay near, 0 for none. The
  // first half of the window is compared with itself moved right by each lag
  // up to half the window, so every lag is judged on the same number of
  // samples. The returned object is reused between calls.
  function createYin(windowSize, minLag, maxLag) {
    var n = windowSize;
    var half = n / 2;
    var fft = createFft(n);
    var re = new Float64Array(n);
    var im = new Float64Array(n);
    var prodRe = new Float64Array(n);
    var prodIm = new Float64Array(n);
    var dips = new Float64Array(half);
    var result = { lag: 0, confidence: 0 };

    return function analyse(x, lastLag) {
      var i, lag;

      // Cross-correlation of the first half with the whole window, by FFT.
      // Two real signals share one complex transform: whole window in the
      // real part, first half (then zeros) in the imaginary part. Lags up to
      // `half` never wrap around, so no extra padding is needed.
      for (i = 0; i < n; i++) {
        re[i] = x[i];
        im[i] = i < half ? x[i] : 0;
      }
      fft(re, im);
      for (i = 0; i < n; i++) {
        var j = (n - i) & (n - 1);
        var wholeRe = (re[i] + re[j]) / 2;
        var wholeIm = (im[i] - im[j]) / 2;
        var halfRe = (im[i] + im[j]) / 2;
        var halfIm = (re[j] - re[i]) / 2;
        // whole * conj(half), conjugated: a forward FFT of the conjugate is
        // the (conjugated, unscaled) inverse, and the answer here is real.
        prodRe[i] = wholeRe * halfRe + wholeIm * halfIm;
        prodIm[i] = -(wholeIm * halfRe - wholeRe * halfIm);
      }
      fft(prodRe, prodIm);

      // Difference function d (paper eq. 6), from the correlation and the
      // energy of the moving half, and its cumulative-mean-normalised form
      // d' (eq. 8), which starts at 1 and dips towards 0 at the period.
      var energy = 0;
      for (i = 0; i < half; i++) energy += x[i] * x[i];
      var total = energy;
      for (i = half; i < n; i++) total += x[i] * x[i];
      var rounding = total * ROUNDING_SHARE;
      var moving = energy;
      var sum = 0;
      dips[0] = 1;
      for (lag = 1; lag < half; lag++) {
        moving += x[lag + half - 1] * x[lag + half - 1] - x[lag - 1] * x[lag - 1];
        var d = Math.max(0, energy + moving - 2 * prodRe[lag] / n);
        sum += d;
        dips[lag] = sum > rounding ? d * lag / sum : 1;
      }

      // The cheapest dip (in place of the paper's step 4).
      var best = 0;
      var bestCost = Infinity;
      for (lag = Math.max(2, minLag); lag <= Math.min(maxLag, half - 2); lag++) {
        if (dips[lag] >= 1 || dips[lag] > dips[lag - 1] || dips[lag] > dips[lag + 1]) continue;
        var cost = dips[lag] + LAG_COST * Math.log2(lag / minLag);
        if (lastLag > 0) cost += JUMP_COST * Math.min(1, Math.abs(Math.log2(lag / lastLag)));
        if (cost < bestCost) { bestCost = cost; best = lag; }
      }

      result.lag = best;
      result.confidence = best > 0 ? 1 - dips[best] : 0;
      // Parabola through the three points around the dip (step 5).
      if (best > 0) {
        var left = dips[best - 1];
        var right = dips[best + 1];
        var curve = left - 2 * dips[best] + right;
        if (curve > 0) result.lag = best + (left - right) / (2 * curve);
      }
      return result;
    };
  }

  // --- tracker -------------------------------------------------------------

  // createTracker(sampleRate) -> { push(Float32Array) -> frame[] }
  //
  // Feed it every captured sample, in order, in chunks of any size. It hands
  // back zero or more frames per push, one per completed hop:
  //   { tMs, hz, confidence, db }
  // `db` is the window's level (dBFS), voiced or not: js/karaoke.js uses it to
  // tell a mora the learner spoke but the tracker could not pitch from one
  // they never reached.
  // `tMs` is the time the pitch belongs to (STAMP_LEAD_S) on the sample clock,
  // measured from the first sample pushed. It is derived from the sample count rather
  // than from wall-clock time, so a busy main thread delays frames but never
  // shifts them in time -- which is what keeps the pitch-accent mode's green/red
  // colouring attached to the right syllable.
  function createTracker(sampleRate) {
    var windowSize = windowSizeFor(sampleRate);
    var hop = hopSizeFor(sampleRate);
    var yin = createYin(windowSize, Math.floor(sampleRate / MAX_HZ), Math.ceil(sampleRate / MIN_HZ));
    var ring = new Float32Array(windowSize); // the trailing window
    var pending = new Float32Array(hop);
    var pendingFilled = 0;
    var consumed = 0;

    var lastLag = 0;   // the last voiced hop's period, 0 once forgotten
    var unvoiced = 0;  // hops since it

    function analyseHop() {
      var db = rmsDb(ring);
      var found = yin(ring, lastLag);
      var hz = found.lag > 0 ? sampleRate / found.lag : 0;
      // Held only while there is still sound: once the newest hop is silent the
      // window's tail pulls the period off.
      var near = lastLag > 0 && found.lag > 0 && rmsDb(pending) >= SILENCE_DB
        && Math.abs(12 * Math.log2(found.lag / lastLag)) <= KEEP_ST;
      var voiced = db >= SILENCE_DB && hz >= MIN_HZ && hz <= MAX_HZ
        && found.confidence >= (near ? KEEP_CONFIDENCE : MIN_CONFIDENCE);
      if (voiced) {
        lastLag = found.lag;
        unvoiced = 0;
      } else if (++unvoiced >= MEMORY_HOPS) {
        lastLag = 0;
      }
      return {
        // The window ends at `consumed`; its middle is half a window back.
        tMs: ((consumed - windowSize / 2) / sampleRate - STAMP_LEAD_S) * 1000,
        hz: voiced ? hz : null,
        confidence: found.confidence,
        db: db,
      };
    }

    function push(samples) {
      var frames = [];
      var offset = 0;
      while (offset < samples.length) {
        var take = Math.min(samples.length - offset, hop - pendingFilled);
        pending.set(samples.subarray(offset, offset + take), pendingFilled);
        pendingFilled += take;
        offset += take;
        if (pendingFilled === hop) {
          consumed += hop;
          ring.copyWithin(0, hop);
          ring.set(pending, windowSize - hop);
          // Nothing is reported until a whole window of real audio exists:
          // before that the window is partly the zeros it was initialised
          // with, and its centre would sit before the first sample.
          if (consumed >= windowSize) frames.push(analyseHop());
          pendingFilled = 0;
        }
      }
      return frames;
    }

    return { push: push, windowSize: windowSize, hop: hop };
  }

  // Nothing needs loading any more. Kept for one release because the service
  // worker revalidates each file on its own: a page can briefly pair this file
  // with a cached js/app.js, speaking-word.js or speaking-sentence.js from
  // before 2026-12-24, which calls it before every take. Remove it, with
  // LEGACY_TRACKER in sw.js, once that version is out of use.
  function load() { return Promise.resolve(null); }

  return {
    load: load,
    createTracker: createTracker,
    windowSizeFor: windowSizeFor,
    hopSizeFor: hopSizeFor,
    MIN_CONFIDENCE: MIN_CONFIDENCE,
    KEEP_CONFIDENCE: KEEP_CONFIDENCE,
    STAMP_LEAD_S: STAMP_LEAD_S,
    SILENCE_DB: SILENCE_DB,
    MIN_HZ: MIN_HZ,
    MAX_HZ: MAX_HZ,
  };
});

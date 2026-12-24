// Tests for js/karaoke.js's pure timeline and scorer.
//
//   node js/__tests__/karaoke-test.js
//
// createView() is canvas/DOM and is browser-verified, matching how
// js/pitch-contour.js's renderSVG is treated.
const assert = require('assert');
const path = require('path');

const Karaoke = require(path.join(__dirname, '..', 'karaoke.js'));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    console.log(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

function near(got, expected, eps = 1e-9) {
  assert.ok(Math.abs(got - expected) <= eps, `${got} != ${expected}`);
}

// さくらです as /api/reference/detail returns it: times include the
// engine's leading silence (0.1 s), す is devoiced, and only さくら + で are
// scored (word plus one mora).
function reference(speed = 1.0) {
  const lengths = [0.15, 0.13, 0.12, 0.12, 0.14].map((d) => d / speed);
  const kana = ['さ', 'く', 'ら', 'で', 'す'];
  const rel = [-1.5, 2.0, 2.0, 1.0, null];
  let cursor = 0.1 / speed;
  const moras = kana.map((k, i) => {
    const start = cursor;
    cursor += lengths[i];
    return {
      kana: k,
      devoiced: i === 4,
      rel_semitones: rel[i],
      start_s: start,
      vowel_start_s: start + lengths[i] / 3,
      end_s: cursor,
      is_particle: i === 3,
      is_scored: i < 4,
    };
  });
  return { reading: 'さくら', carrier_text: 'さくらです', speed, moras, duration_s: cursor + 0.1 / speed };
}

// Synthesises capture frames on the RECORDING clock, every 10 ms across the
// whole window, from a pitch function of pitch-accent time (semitones re 100 Hz,
// or null for unvoiced).
function frames(timeline, stAt) {
  const out = [];
  for (let ms = 0; ms <= timeline.totalS * 1000; ms += 10) {
    const t = ms / 1000 - timeline.leadIn;
    const st = stAt(t);
    out.push({ tMs: ms, hz: st == null ? null : 100 * Math.pow(2, st / 12) });
  }
  return out;
}

// The reference's own contour, shifted into a different voice range, spoken
// `delay` seconds late and `stretch` times slower.
function imitation(timeline, { key = 7, delay = 0, stretch = 1, flat = false } = {}) {
  return (t) => {
    const local = (t - delay) / stretch;
    const mora = timeline.moras.find((m) => local >= m.start && local < m.end);
    if (!mora || mora.rel == null) return null;
    return key + (flat ? 1 : mora.rel);
  };
}

// The same timeline with the bar (and so the recording) widened by `margin`
// seconds either side of the speech, as it was before the bar was cut to the
// speech region. Keeps the margin-dependent timing rules covered.
function withMargin(timeline, margin) {
  return Object.assign({}, timeline, {
    leadIn: margin,
    barStart: -margin,
    barEnd: timeline.span + margin,
    totalS: timeline.span + 2 * margin,
  });
}

function score(timeline, stAt) {
  const scorer = Karaoke.createScorer(timeline);
  frames(timeline, stAt).forEach((f) => scorer.push(f));
  return { summary: scorer.summary(), frames: scorer.frames };
}

test('tolerances scale with 1/speed', () => {
  near(Karaoke.toleranceFor(1), Karaoke.BASE_TOLERANCE_S);
  near(Karaoke.toleranceFor(0.75), Karaoke.BASE_TOLERANCE_S / 0.75);
  near(Karaoke.toleranceFor(1.2), Karaoke.BASE_TOLERANCE_S / 1.2);
  near(Karaoke.slackFor(0.75), Karaoke.BASE_SLACK_S / 0.75);
  // The count-in is the one duration that does NOT scale: it is always 1.0x.
  for (const s of [0.25, 0.5, 1, 1.25]) near(Karaoke.countInFor(s), Karaoke.COUNT_IN_BEATS * 0.5);
  // Garbage in falls back to 1.0 rather than dividing by zero.
  near(Karaoke.toleranceFor(0), Karaoke.BASE_TOLERANCE_S);
  near(Karaoke.toleranceFor('x'), Karaoke.BASE_TOLERANCE_S);
});

test('timeline puts t=0 at the first mora and the bar is the speech region plus 0.2 s', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  near(tl.moras[0].start, 0);
  near(tl.span, 0.66);
  near(tl.barStart, -0.2);
  near(tl.barEnd, tl.span + 0.2);
  // The count-in is a pre-roll, not part of the recording: recording time 0
  // is the bar's start, 0.2 s before speech is due.
  near(tl.leadIn, 0.2);
  near(tl.totalS, tl.span + 0.4);
  assert.ok(tl.countIn > 0);
  // The margin is a duration, so it scales with 1/speed.
  near(Karaoke.buildTimeline(reference(0.75), 0.75).leadIn, 0.2 / 0.75);
  // The timing tolerance is separate from the bar and still applies.
  assert.ok(tl.tolerance > 0);
  assert.strictEqual(tl.text, 'さくらです');
});

test('timeline keeps devoicing and the scored span', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  assert.strictEqual(tl.moras[4].rel, null, 'devoiced す has no pitch target');
  assert.strictEqual(tl.moras[4].devoiced, true);
  // さくら and で are judged; only さくら is counted; す is never judged.
  assert.deepStrictEqual(tl.moras.map((m) => m.scored), [true, true, true, true, false]);
  assert.deepStrictEqual(tl.moras.map((m) => m.counted), [true, true, true, false, false]);
  assert.ok(tl.range.min < -1.5 && tl.range.max > 2.0);
});

test('timeline uses the server-scaled times as given at other speeds', () => {
  const slow = Karaoke.buildTimeline(reference(0.75), 0.75);
  const normal = Karaoke.buildTimeline(reference(1.0), 1.0);
  near(slow.span, normal.span / 0.75, 1e-9);
  near(slow.tolerance, normal.tolerance / 0.75, 1e-9);
});

test('timeline refuses a reference with no morae', () => {
  assert.strictEqual(Karaoke.buildTimeline(null, 1), null);
  assert.strictEqual(Karaoke.buildTimeline({ moras: [] }, 1), null);
});

test('a faithful imitation in another key is all green and on time', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, imitation(tl, { key: 9 }));
  assert.strictEqual(summary.score, 100);
  assert.strictEqual(summary.timing, 'none');
  assert.strictEqual(Karaoke.grade(summary), 'good');
  assert.deepStrictEqual(summary.moras.map((m) => m.status), ['hit', 'hit', 'hit', 'hit', 'given']);
  near(summary.onsetS, 0, 0.011);
});

test('a flat contour cannot be offset into a match', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, imitation(tl, { flat: true }));
  assert.ok(summary.score < 100, `score ${summary.score}`);
  // The reference rises 3.5 st into く and is level after it. A flat reading
  // misses exactly that step -- and must not be rescued by comparing a hop
  // in く with its own level through the next mora's slack window.
  assert.deepStrictEqual(summary.moras.map((m) => m.status), ['hit', 'miss', 'hit', 'hit', 'given']);
  assert.strictEqual(summary.moraHits, 2);
  assert.strictEqual(summary.moraTotal, 3);
  // Not green, however many hops were right: the accent step was missed.
  assert.notStrictEqual(Karaoke.grade(summary), 'good');
  assert.ok(Karaoke.summaryText(summary).includes('2/3拍'), Karaoke.summaryText(summary));
});

test('an octave error from the tracker is folded, not scored as a miss', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const base = imitation(tl, { key: 5 });
  // Every 7th voiced hop jumps an octave, as YIN does on a creaky voice.
  let n = 0;
  const { summary } = score(tl, (t) => {
    const st = base(t);
    if (st == null) return null;
    n += 1;
    return n % 7 === 0 ? st + 12 : st;
  });
  assert.strictEqual(summary.score, 100);
});

test('frames outside the bar are "out", and gaps are "idle"', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { frames: judged } = score(tl, () => 3);
  // The recording starts at the bar, so a normal take has nothing before it.
  assert.ok(judged.every((f) => f.rawT >= tl.barStart - 1e-9));
  // A frame that does land outside the bar (before or after) is 'out'.
  const scorer = Karaoke.createScorer(tl);
  assert.strictEqual(scorer.push({ tMs: -50, hz: 150 }).status, 'out');
  assert.strictEqual(scorer.push({ tMs: (tl.totalS + 0.05) * 1000, hz: 150 }).status, 'out');
  // Inside the devoiced す and the tolerance tail there is no bar to match.
  const inSu = judged.filter((f) => f.t >= tl.moras[4].start + tl.slack && f.t < tl.moras[4].end);
  assert.ok(inSu.length > 0 && inSu.every((f) => f.status === 'idle'), 'devoiced mora is idle');
});

test('starting later than the tolerance reads as late', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, imitation(tl, { delay: tl.tolerance + 0.1 }));
  assert.strictEqual(summary.timing, 'late');
});

test('with a bar margin, voicing already there when the bar opens reads as early', () => {
  // Nothing before the bar is recorded, so an early start shows up as voice
  // present at the bar's first hop. Only meaningful when the bar opens
  // before speech is due; the shipped bar has no margin.
  const tl = withMargin(Karaoke.buildTimeline(reference(), 1.0), 0.5);
  const { summary } = score(tl, imitation(tl, { delay: -(0.5 + 0.15) }));
  assert.strictEqual(summary.timing, 'early');
  const onTime = score(tl, imitation(tl, { key: 6, delay: -0.15 })).summary;
  assert.strictEqual(onTime.timing, 'none');
});

test('voice at the start of a margin-less bar is on time, not early', () => {
  const tl = withMargin(Karaoke.buildTimeline(reference(), 1.0), 0);
  const { summary } = score(tl, imitation(tl, { key: 6 }));
  assert.strictEqual(summary.timing, 'none');
});

test('the shipped 0.2 s margin: a slightly early start is kept, an earlier one is early', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  // 0.1 s early: inside the margin, so recorded whole and on time.
  const slight = score(tl, imitation(tl, { key: 6, delay: -0.1 })).summary;
  assert.strictEqual(slight.score, 100);
  assert.strictEqual(slight.timing, 'none');
  // 0.3 s early: already speaking when the bar opens.
  const before = score(tl, imitation(tl, { key: 6, delay: -0.3 })).summary;
  assert.strictEqual(before.timing, 'early');
});

test('speaking far slower than the reference reads as too slow', () => {
  // 1.6x slower keeps the onset on time but ends ~0.4 s after the reference;
  // with a bar margin the end is still inside the bar.
  const stretched = withMargin(Karaoke.buildTimeline(reference(), 1.0), 0.5);
  stretched.tolerance = 0.2; // the shipped tolerance: 1.6x lands outside it
  const { summary } = score(stretched, imitation(stretched, { stretch: 1.6 }));
  assert.strictEqual(summary.timing, 'too_slow');
});

test('with the shipped margin, speaking far slower runs past the end', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, imitation(tl, { stretch: 1.6 }));
  assert.strictEqual(summary.timing, 'cut_off');
});

test('speech still going at the end of the bar is cut off', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, (t) => (t >= 0 ? 4 : null));
  assert.strictEqual(summary.ranPastEnd, true);
  assert.strictEqual(summary.timing, 'cut_off');
});

test('the same lateness is forgiven at a slower speech rate', () => {
  // 0.25 s late is outside 1.0x's 0.2 s tolerance but inside 0.75x's 0.27 s.
  const fast = Karaoke.buildTimeline(reference(1.0), 1.0);
  const slow = Karaoke.buildTimeline(reference(0.75), 0.75);
  assert.strictEqual(score(fast, imitation(fast, { delay: 0.25 })).summary.timing, 'late');
  assert.notStrictEqual(score(slow, imitation(slow, { delay: 0.25 })).summary.timing, 'late');
});

test('every scored mora counts, including ones never reached', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  // Perfect, but stopped after the first syllable: the three unreached
  // scored morae are misses, not left out. This read "100% (1/1)" before.
  const base = imitation(tl, { key: 4 });
  const { summary } = score(tl, (t) => (t < tl.moras[0].end ? base(t) : null));
  assert.deepStrictEqual(summary.moras.map((m) => m.status), ['hit', 'miss', 'miss', 'miss', 'given']);
  assert.strictEqual(summary.moraTotal, 3);
  assert.strictEqual(summary.score, 33);
  assert.ok(Karaoke.summaryText(summary).includes('1/3拍'), 'never 1/1');
  assert.strictEqual(Karaoke.grade(summary), 'poor');
});

test('the rest of the frame is drawn but never judged', () => {
  // たべること: た べ る are the word (counted), こ is judged but not
  // counted, と is never judged.
  const lengths = [0.13, 0.13, 0.12, 0.12, 0.13];
  const kana = ['た', 'べ', 'る', 'こ', 'と'];
  const rel = [-1.0, 2.0, -1.0, -2.0, -2.5];
  let cursor = 0.1;
  const moras = kana.map((k, i) => {
    const start = cursor;
    cursor += lengths[i];
    return { kana: k, devoiced: false, rel_semitones: rel[i], start_s: start, end_s: cursor,
      is_particle: i === 3, is_scored: i < 4 };
  });
  const tl = Karaoke.buildTimeline({ moras }, 1.0);
  const base = imitation(tl, { key: 3 });
  // Correct everywhere except と, which is 8 semitones too high.
  const { summary, frames: judged } = score(tl, (t) => {
    const st = base(t);
    return st != null && t >= tl.moras[4].start ? st + 8 : st;
  });
  assert.strictEqual(summary.score, 100, 'と must not cost anything');
  assert.strictEqual(summary.moraTotal, 3, 'こ is judged but not counted');
  assert.strictEqual(summary.moras[3].status, 'hit');
  assert.strictEqual(summary.moras[4].status, 'given');
  const inTo = judged.filter((f) => f.t >= tl.moras[4].start + 0.05 && f.t < tl.moras[4].end && f.st != null);
  assert.ok(inTo.length > 0 && inTo.every((f) => f.status === 'context'), 'と hops are context');
  assert.ok(inTo.every((f) => f.mapped != null), 'と hops are still placed on the lane');
});

test('a correct reading started late (within tolerance) still scores 100%', () => {
  // Measured in Chrome: a 0.15 s offset, normal when reading along, put every
  // hop over the previous mora's bar and scored 1 of 4 before the take was
  // aligned to the reference.
  // Early starts need a bar margin to be recorded at all; late ones are
  // covered by the shipped, margin-less bar too.
  const tl = withMargin(Karaoke.buildTimeline(reference(), 1.0), 0.5);
  for (const delay of [-0.18, -0.1, 0.1, 0.18]) {
    const { summary } = score(tl, imitation(tl, { key: 6, delay }));
    assert.strictEqual(summary.score, 100, `delay ${delay}: ${summary.score}`);
    assert.strictEqual(summary.timing, 'none', `delay ${delay}`);
  }
  const shipped = Karaoke.buildTimeline(reference(), 1.0);
  for (const delay of [0.05, 0.15]) {
    const { summary } = score(shipped, imitation(shipped, { key: 6, delay }));
    assert.strictEqual(summary.score, 100, `shipped, delay ${delay}: ${summary.score}`);
  }
});

test('the snapshot exposes the mapping its hops are drawn with', () => {
  // The live cursor follows the newest hop through this mapping, so it sits
  // exactly where the current pitch is drawn.
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const scorer = Karaoke.createScorer(tl);
  const all = frames(tl, imitation(tl, { key: 6, delay: 0.15 }));
  const half = all.slice(0, Math.floor(all.length * 0.7));
  half.forEach((f) => scorer.push(f));
  const snap = scorer.snapshot();
  assert.strictEqual(typeof snap.map, 'function');
  const newest = snap.frames[snap.frames.length - 1];
  near(snap.map(scorer.frames[scorer.frames.length - 1].rawT), newest.t);
  // A late start is drawn shifted back onto the reference.
  assert.ok(snap.map(0.3) < 0.3);
});

test('a correct reading at a clearly different pace still scores 100%', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  for (const stretch of [0.75, 1.3]) {
    const { summary } = score(tl, imitation(tl, { key: 2, stretch }));
    assert.strictEqual(summary.score, 100, `stretch ${stretch}: ${summary.score}`);
  }
});

test('an onset glitch does not turn a correct reading red, live or final', () => {
  // Measured in Chrome: five hops ~10 semitones low just before the vowel
  // set the detected start 0.1 s early, and the live colours showed two red
  // syllables on a correct reading.
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const base = imitation(tl, { key: 8 });
  const glitchy = (t) => (t >= -0.06 && t < 0 ? 8 - 10 : base(t));
  const scorer = Karaoke.createScorer(tl);
  const all = frames(tl, glitchy);
  // Live, halfway through the sentence: everything already spoken is green.
  const half = all.filter((f) => f.tMs / 1000 - tl.leadIn < tl.moras[2].end);
  half.forEach((f) => scorer.push(f));
  const live = scorer.snapshot();
  assert.deepStrictEqual(live.moras.slice(0, 3).map((m) => m.status), ['hit', 'hit', 'hit']);
  // And at the end.
  all.slice(half.length).forEach((f) => scorer.push(f));
  assert.strictEqual(scorer.summary().score, 100);
});

test('alignment does not rescue a wrong contour', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, imitation(tl, { flat: true, delay: 0.2 }));
  assert.strictEqual(summary.moras[1].status, 'miss', 'the missed rise into く stays red');
});

test('no hop is ever judged against, or painted on, a frame mora', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, imitation(tl, { flat: true }));
  const onFrame = summary.frames.filter((f) => f.moraIndex != null && !tl.moras[f.moraIndex].scored
    && (f.status === 'hit' || f.status === 'miss'));
  assert.strictEqual(onFrame.length, 0, `${onFrame.length} judged hops on frame morae`);
});

test('a wrong pitch after the word is shown but does not change the count', () => {
  // さくらです said with a drop onto で (odaka for a heiban word).
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const base = imitation(tl, { key: 5 });
  const { summary } = score(tl, (t) => {
    const st = base(t);
    return st != null && t >= tl.moras[3].start ? st - 6 : st;
  });
  assert.strictEqual(summary.moraHits, 3);
  assert.strictEqual(summary.moraTotal, 3, "still out of the word's 3");
  assert.deepStrictEqual(summary.afterWord, { kana: 'で', status: 'miss' });
  assert.notStrictEqual(Karaoke.grade(summary), 'good', 'not green with a wrong drop after the word');
  assert.ok(Karaoke.summaryText(summary).includes('「で」の高さが違います'), Karaoke.summaryText(summary));
});

test('two of three right reads 2/3, never 2/2', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  // さ and く right, ら never voiced at all.
  const base = imitation(tl, { key: 4 });
  const { summary } = score(tl, (t) => (t < tl.moras[1].end ? base(t) : null));
  assert.strictEqual(summary.moraHits, 2);
  assert.strictEqual(summary.moraTotal, 3);
  assert.ok(Karaoke.summaryText(summary).includes('2/3拍'), Karaoke.summaryText(summary));
});

test('a devoiced word mora counts, and is right when kept quiet', () => {
  // あした-like: あ し(devoiced) た + です. し has no pitch target.
  const lengths = [0.13, 0.12, 0.13, 0.12, 0.14];
  const kana = ['あ', 'し', 'た', 'で', 'す'];
  const rel = [-1.0, null, 2.0, -2.0, null];
  let cursor = 0.1;
  const moras = kana.map((k, i) => {
    const start = cursor;
    cursor += lengths[i];
    return { kana: k, devoiced: rel[i] === null, rel_semitones: rel[i], start_s: start, end_s: cursor,
      is_particle: i === 3, is_scored: i < 4 };
  });
  const tl = Karaoke.buildTimeline({ moras }, 1.0);
  const base = imitation(tl, { key: 2 });
  const quiet = score(tl, base).summary;
  assert.strictEqual(quiet.moraTotal, 3, "し is one of the word's morae");
  assert.deepStrictEqual(quiet.moras.slice(0, 3).map((m) => m.status), ['hit', 'hit', 'hit']);
  // Voicing し (at any pitch) where it should be whispered is a miss.
  const sung = score(tl, (t) => (t >= tl.moras[1].start && t < tl.moras[1].end ? 5 : base(t))).summary;
  assert.strictEqual(sung.moras[1].status, 'miss');
  assert.strictEqual(sung.moraHits, 2);
  // ...and that voice is drawn, red, on し's dashed outline (the level of
  // the pitched mora before it), not left as an invisible gap.
  const drawn = score(tl, (t) => (t >= tl.moras[1].start && t < tl.moras[1].end ? 5 : base(t))).frames
    .filter((f) => f.status === 'voiced');
  assert.ok(drawn.length > 0, 'voice on the devoiced mora is drawn');
  assert.ok(drawn.every((f) => f.moraIndex === 1 && f.mapped === tl.moras[1].outlineLevel));
  near(tl.moras[1].outlineLevel, -1.0);
});

test('a devoiced first mora is outlined at the next pitched mora', () => {
  // しけん-like: し(devoiced) け ん + です.
  const lengths = [0.14, 0.15, 0.09, 0.1, 0.1];
  const kana = ['し', 'け', 'ん', 'で', 'す'];
  const rel = [null, 1.7, 0.0, -5.1, null];
  let cursor = 0.1;
  const moras = kana.map((k, i) => {
    const start = cursor;
    cursor += lengths[i];
    return { kana: k, devoiced: rel[i] === null, rel_semitones: rel[i], start_s: start, end_s: cursor,
      is_particle: i === 3, is_scored: i < 4 };
  });
  const tl = Karaoke.buildTimeline({ moras }, 1.0);
  near(tl.moras[0].outlineLevel, 1.7);

  // Whispered し (only け onward voiced): all three word morae are right.
  const base = imitation(tl, { key: 4 });
  const quiet = score(tl, base);
  assert.deepStrictEqual(quiet.summary.moras.slice(0, 3).map((m) => m.status), ['hit', 'hit', 'hit']);
  assert.ok(!quiet.frames.some((f) => f.status === 'voiced'));

  // し said aloud: its onset is aligned to し, not slid onto け, so し is a
  // miss drawn as red dots while け and ん stay right.
  const inShi = (t) => t >= tl.moras[0].start && t < tl.moras[0].end;
  const sung = score(tl, (t) => (inShi(t) ? 4 + 2 : base(t)));
  assert.deepStrictEqual(sung.summary.moras.slice(0, 3).map((m) => m.status), ['miss', 'hit', 'hit']);
  assert.ok(sung.frames.filter((f) => f.status === 'voiced').length >= 5, 'voiced し is drawn');
});

// しけんです as the reference voices say it (data/refs/detail), with
// consonants. The devoiced し is ~100 ms of "sh" and only 35 ms of whispered
// vowel, and け's voice is due just 69-93 ms after し's would be.
const SHIKEN = {
  female: [
    ['し', 'sh', true, 0.1, 0.207, 0.242, null],
    ['け', 'k', false, 0.242, 0.3, 0.388, 1.74],
    ['ん', null, false, 0.388, 0.388, 0.474, 0.0],
    ['で', 'd', false, 0.474, 0.503, 0.57, -5.11],
    ['す', 's', true, 0.57, 0.761, 0.791, null],
  ],
  male: [
    ['し', 'sh', true, 0.1, 0.186, 0.221, null],
    ['け', 'k', false, 0.221, 0.255, 0.329, 0.8],
    ['ん', null, false, 0.329, 0.329, 0.383, 0.0],
    ['で', 'd', false, 0.383, 0.413, 0.467, -6.9],
    ['す', 's', true, 0.467, 0.604, 0.633, null],
  ],
};
function shikenReference(speed = 1.0, voice = 'female') {
  const raw = SHIKEN[voice];
  const moras = raw.map(([kana, consonant, devoiced, start, vowel, end, rel], i) => ({
    kana, consonant, devoiced, rel_semitones: rel,
    start_s: start / speed, vowel_start_s: vowel / speed, end_s: end / speed,
    is_particle: i === 3, is_scored: i < 4,
  }));
  return { reading: 'しけん', carrier_text: 'しけんです', speed, moras };
}

// A learner reading along, `delay` seconds off: voice on each pitched mora's
// voiced part (silent through voiceless consonants), and on the devoiced
// first mora's vowel only when `voiceFirst`.
function readAlong(timeline, { voiceFirst = false, delay = 0, key = 4 } = {}) {
  return (t) => {
    const local = t - delay;
    for (let i = 0; i < timeline.moras.length; i++) {
      const m = timeline.moras[i];
      if (local < m.voiceStart || local >= m.end) continue;
      if (m.rel != null) return key + m.rel;
      return i === 0 && voiceFirst ? key + m.outlineLevel : null;
    }
    return null;
  };
}

const wordStatus = (summary) => summary.moras.filter((m) => m.counted).map((m) => m.status);

test('a devoiced first mora said aloud is a miss, at any start within the tolerance', () => {
  // Was: voice on the 35 ms whispered し sat inside け's slack, so it was
  // judged as an early け, and し (never judged) read correct -- 3/3 for a
  // learner who said し aloud. Started a little late, the onset was slid onto
  // け and every mora was judged against the next one's bar.
  for (const voice of ['female', 'male']) for (const speed of [1.0, 0.5]) {
    const tl = Karaoke.buildTimeline(shikenReference(speed, voice), speed);
    for (const delay of [-0.1, -0.05, 0, 0.05, 0.1, 0.15]) {
      // summary.frames: what the view draws once the take is judged.
      const { summary } = score(tl, readAlong(tl, { voiceFirst: true, delay }));
      const judged = summary.frames;
      assert.deepStrictEqual(wordStatus(summary), ['miss', 'hit', 'hit'], `${voice} ${speed}x, ${delay} s`);
      assert.ok(judged.some((f) => f.status === 'voiced' && f.moraIndex === 0), `voiced し drawn, ${voice} ${speed}x ${delay} s`);
      assert.ok(!judged.some((f) => f.status === 'voiced' && f.moraIndex !== 0), 'no other mora flagged');
    }
  }
});

test('a whispered devoiced first mora is right, at any start within the tolerance', () => {
  // Was: started 50 ms early, the onset (け's vowel) sat nearer to where a
  // voiced し would start, so the take was aligned onto し and け was drawn
  // red on し's outline.
  for (const voice of ['female', 'male']) for (const speed of [1.0, 0.5]) {
    const tl = Karaoke.buildTimeline(shikenReference(speed, voice), speed);
    for (const delay of [-0.1, -0.05, 0, 0.05, 0.1, 0.15]) {
      const { summary } = score(tl, readAlong(tl, { delay }));
      const judged = summary.frames;
      assert.deepStrictEqual(wordStatus(summary), ['hit', 'hit', 'hit'], `${voice} ${speed}x, ${delay} s`);
      assert.ok(!judged.some((f) => f.status === 'voiced'), `nothing drawn on し, ${voice} ${speed}x ${delay} s`);
    }
  }
});

test("voice on a devoiced mora is never handed to the next mora's slack", () => {
  const tl = Karaoke.buildTimeline(shikenReference(), 1.0);
  const shi = tl.moras[0];
  // Judged from its vowel to halfway into け's voiceless k, not over its "sh".
  near(shi.silentStart, shi.voiceStart);
  assert.ok(shi.silentEnd > shi.end && shi.silentEnd < tl.moras[1].voiceStart);
  const scorer = Karaoke.createScorer(tl);
  // One voiced hop inside し's vowel, where け's slack also reaches.
  const t = (shi.voiceStart + shi.end) / 2;
  assert.ok(t >= tl.moras[1].start - tl.slack, 'inside け\'s slack');
  const judged = scorer.push({ tMs: (t + tl.leadIn) * 1000, hz: 140 });
  assert.strictEqual(judged.status, 'voiced');
  assert.strictEqual(judged.moraIndex, 0);
});

test('silence scores nothing rather than zero', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const { summary } = score(tl, () => null);
  assert.strictEqual(summary.score, null);
  assert.strictEqual(summary.onsetS, null);
  assert.strictEqual(summary.timing, 'none');
  assert.ok(Karaoke.summaryText(summary).includes('no voice'));
});

test('summaryText names the score and the timing in both languages', () => {
  const text = Karaoke.summaryText({ score: 82, timing: 'late' });
  assert.ok(text.includes('82%'));
  assert.ok(text.includes('遅い') && text.includes('late'), text);
});

// A contour that follows `rels` (one value per mora, null = unvoiced) in a
// key `key` semitones up.
function following(timeline, rels, key = 7) {
  return (t) => {
    const mora = timeline.moras.find((m) => t >= m.start && t < m.end);
    if (!mora || rels[mora.index] == null) return null;
    return key + rels[mora.index];
  };
}

test('a step another reference voice makes is green, not red', () => {
  // The heard voice rises on く; a second voice of the same gender rises a
  // mora later, on ら. A learner who rises late is inside the range.
  const lateRise = [-1.5, -1.5, 2.0, 1.0, null];
  const single = Karaoke.buildTimeline(reference(), 1.0);
  assert.strictEqual(single.voiceRels, null);
  const alone = score(single, following(single, lateRise)).summary;
  assert.strictEqual(alone.moras[1].status, 'miss', 'judged against one voice, the late rise is wrong');

  const withRange = Object.assign(reference(), { range_rels: [[-1.5, 2.0, 2.0, 1.0, null], lateRise] });
  const ranged = Karaoke.buildTimeline(withRange, 1.0);
  assert.deepStrictEqual(Karaoke.stepRange(ranged, 0, 1), [0, 3.5]);
  const { summary } = score(ranged, following(ranged, lateRise));
  assert.strictEqual(summary.moras[1].status, 'hit', JSON.stringify(summary.moras[1]));
  assert.strictEqual(summary.score, 100);
});

test('a step no reference voice makes stays red', () => {
  const withRange = Object.assign(reference(), { range_rels: [[-1.5, -1.5, 2.0, 1.0, null]] });
  const tl = Karaoke.buildTimeline(withRange, 1.0);
  // Falls on く where every voice stays level or rises.
  const { summary } = score(tl, following(tl, [-1.5, -6.0, -6.0, -7.0, null]));
  assert.strictEqual(summary.moras[1].status, 'miss');
});

test('stepDeviation: inside the span is 0, outside it the distance to the edge', () => {
  near(Karaoke.stepDeviation(1.0, [0.0, 3.0]), 0);
  near(Karaoke.stepDeviation(4.0, [0.0, 3.0]), 1.0);
  near(Karaoke.stepDeviation(-1.0, [-0.2, 3.0]), -0.8);
});

test('stepDeviation: a step against the direction every voice agrees on is a miss', () => {
  const tol = Karaoke.PITCH_TOLERANCE_ST;
  // Every voice rises at least 0.54 st (いたみ's い -> た): flat is a miss,
  // on the low side, though the span widened by the tolerance would hold it.
  const flatRise = Karaoke.stepDeviation(0.0, [0.54, 7.39]);
  assert.ok(flatRise < -tol, String(flatRise));
  // A small rise in the right direction still passes.
  near(Karaoke.stepDeviation(0.4, [0.54, 7.39]), -0.14);
  // Every voice falls (み -> で): staying level is a miss on the high side.
  assert.ok(Karaoke.stepDeviation(0.0, [-7.7, -1.45]) > tol);
  // Voices that do not agree (one level, one rising) keep the plain span.
  near(Karaoke.stepDeviation(0.0, [0.0, 3.5]), 0);
  near(Karaoke.stepDeviation(-1.0, [0.2, 3.5]), -1.2);
});

test('one soft voice in the range no longer lets a flat reading pass', () => {
  // The heard voice rises 3.5 st into く; a soft voice only 0.6 st, as Nemo
  // 10007 does into the た of いたみ. Both fall into で.
  const soft = [-0.3, 0.3, 0.5, -1.0, null];
  const tl = Karaoke.buildTimeline(Object.assign(reference(), { range_rels: [[-1.5, 2.0, 2.0, 1.0, null], soft] }), 1.0);
  const flat = score(tl, imitation(tl, { flat: true })).summary;
  assert.strictEqual(flat.moras[1].status, 'miss', JSON.stringify(flat.moras[1]));
  assert.strictEqual(flat.afterWord.status, 'miss', 'staying level into で is wrong too');
  assert.ok(flat.score < 100, String(flat.score));
  // The reference's own contour, in another key, still scores in full.
  const right = score(tl, imitation(tl)).summary;
  assert.strictEqual(right.score, 100, JSON.stringify(right.moras));
});

test('the range is masked to the morae the timeline gives a pitch', () => {
  const withRange = Object.assign(reference(), { range_rels: [[-1.0, 2.5, 2.0, 0.5, -3.0]] });
  const tl = Karaoke.buildTimeline(withRange, 1.0);
  // す is devoiced in the heard voice, so no voice may give it a step.
  assert.strictEqual(tl.voiceRels[0][4], null);
  assert.strictEqual(Karaoke.stepRange(tl, 3, 4), null);
  // A voice array that is too short is ignored rather than misaligned.
  const short = Karaoke.buildTimeline(Object.assign(reference(), { range_rels: [[1, 2]] }), 1.0);
  assert.strictEqual(short.voiceRels, null);
});

// Frames like frames(), plus each hop's level: `db` per mora index, and the
// pitch dropped (hz null) on the morae in `unpitched` -- what the tracker does
// on a glide or a long vowel it cannot pitch with confidence.
function framesWithDb(timeline, stAt, { unpitched = [], dbFor = () => -20 } = {}) {
  return frames(timeline, stAt).map((f) => {
    const t = f.tMs / 1000 - timeline.leadIn;
    const mora = timeline.moras.find((m) => t >= m.start && t < m.end);
    const idx = mora ? mora.index : -1;
    const db = f.hz == null && idx === -1 ? -80 : dbFor(idx, t);
    return { tMs: f.tMs, hz: unpitched.includes(idx) ? null : f.hz, db };
  });
}

test('a mora spoken but not pitched is unjudged, not wrong, and leaves the count', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const scorer = Karaoke.createScorer(tl);
  // く (index 1) is said as loudly as the rest, but the tracker gives no pitch.
  framesWithDb(tl, imitation(tl), { unpitched: [1] }).forEach((f) => scorer.push(f));
  const s = scorer.summary();
  assert.strictEqual(s.moras[1].status, 'unclear', JSON.stringify(s.moras[1]));
  assert.strictEqual(s.unclearMoras, 1);
  assert.strictEqual(s.moraTotal, 2, 'さ and ら are judged; く is left out');
  assert.strictEqual(s.score, 100);
  const parts = Karaoke.summaryText(s);
  assert.ok(parts.includes('1拍は判定できず') && parts.includes('1 mora not judged'), parts);
});

test('a mora the take never reached is still a miss (quiet there), so a cut-short take cannot read 100%', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const scorer = Karaoke.createScorer(tl);
  // The learner stops after さ: く and ら have no pitch and only room noise.
  framesWithDb(tl, imitation(tl), { unpitched: [1, 2, 3], dbFor: (i) => (i >= 1 ? -60 : -20) }).forEach((f) => scorer.push(f));
  const s = scorer.summary();
  assert.strictEqual(s.moras[1].status, 'miss');
  assert.strictEqual(s.moras[2].status, 'miss');
  assert.strictEqual(s.unclearMoras, 0);
  assert.ok(s.score < 100, String(s.score));
});

test('frames without db keep the old rule: a starved mora is a miss', () => {
  const tl = Karaoke.buildTimeline(reference(), 1.0);
  const scorer = Karaoke.createScorer(tl);
  framesWithDb(tl, imitation(tl), { unpitched: [1] }).forEach((f) => scorer.push({ tMs: f.tMs, hz: f.hz }));
  const s = scorer.summary();
  assert.strictEqual(s.moras[1].status, 'miss');
  assert.strictEqual(s.unclearMoras, 0);
});

test('smoothing evens out jitter and never changes voicing', () => {
  const input = [];
  for (let i = 0; i < 40; i++) {
    const voiced = i < 15 || i >= 25;
    const st = 10 + (i % 2 ? 0.6 : -0.6);
    input.push({ tMs: i * 10, hz: voiced ? 100 * Math.pow(2, st / 12) : null });
  }
  const out = Karaoke.smoothFrames(input);
  assert.strictEqual(out.length, input.length);
  out.forEach((f, i) => assert.strictEqual(f.hz == null, input[i].hz == null, `voicing changed at ${i}`));
  const st = (f) => 12 * Math.log2(f.hz / 100);
  const jitterIn = Math.abs(st(input[6]) - st(input[7]));
  const jitterOut = Math.abs(st(out[6]) - st(out[7]));
  assert.ok(jitterOut < jitterIn / 2, `${jitterOut} vs ${jitterIn}`);
  near(st(out[6]), 10, 0.5);
  assert.strictEqual(Karaoke.smoothFrames(input, 0), input, 'sigma 0 is a no-op');
});

// --- Paging a long sentence (segmentsFor / segmentAt) ---------------------

// A sentence timeline from phrase kana strings, each mora 0.1 s long; '、'
// is a pause mora (vowel 'pau', unscored) between two phrases. Returns the
// timeline and the phrase spans ({start, end}, end exclusive) the sentence
// detail carries.
function sentence(parts) {
  const moras = [];
  const phrases = [];
  let t = 0.1;
  parts.forEach((part) => {
    if (part === '、') {
      moras.push({ kana: '、', vowel: 'pau', rel_semitones: null, start_s: t, end_s: t + 0.1, is_scored: false });
      t += 0.1;
      return;
    }
    const start = moras.length;
    Array.from(part).forEach((k, i) => {
      moras.push({ kana: k, vowel: 'a', rel_semitones: i ? 1 : 0, start_s: t, end_s: t + 0.1, is_scored: true });
      t += 0.1;
    });
    phrases.push({ kana: part, start, end: moras.length });
  });
  return { timeline: Karaoke.buildTimeline({ moras, speed: 1.0 }, 1.0), phrases };
}

function pageText(timeline, segs) {
  return segs.map((s) => timeline.moras.slice(s.start, s.end).map((m) => m.kana).join(''));
}

// Every mora on exactly one page, pages in order, times from the timeline.
function assertCovers(timeline, segs) {
  assert.strictEqual(segs[0].start, 0);
  assert.strictEqual(segs[segs.length - 1].end, timeline.moras.length);
  segs.forEach((s, i) => {
    assert.ok(s.end > s.start, `page ${i} is empty`);
    if (i) assert.strictEqual(s.start, segs[i - 1].end, `page ${i} does not follow page ${i - 1}`);
    near(s.t0, timeline.moras[s.start].start);
    near(s.t1, timeline.moras[s.end - 1].end);
  });
}

test('segmentsFor: a sentence that fits is one page covering every mora', () => {
  const { timeline, phrases } = sentence(['あしたは', 'あめです']);
  const segs = Karaoke.segmentsFor(timeline, phrases);
  assert.strictEqual(segs.length, 1);
  assertCovers(timeline, segs);
  near(segs[0].t0, 0);
  near(segs[0].t1, timeline.span);
});

test('segmentsFor: a medium sentence (up to 14 morae) is never paged', () => {
  // (One character per mora in these fixtures, so no small kana.)
  const { timeline, phrases } = sentence(['いもうとは', 'あめが', 'すきです']);
  assert.strictEqual(Karaoke.segmentsFor(timeline, phrases).length, 1);
  // ...unless the caller asks for paging from fewer morae.
  assert.ok(Karaoke.segmentsFor(timeline, phrases, { maxMorae: 6, minMorae: 0 }).length > 1);
});

test('segmentsFor: one phrase is one page however long', () => {
  const { timeline, phrases } = sentence(['あいうえおかきくけこさしすせそたち']);
  assert.strictEqual(Karaoke.segmentsFor(timeline, phrases).length, 1);
  assert.strictEqual(Karaoke.segmentsFor(timeline, phrases, { maxMorae: 4, minMorae: 0 }).length, 1);
});

test('segmentsFor: no phrases is one page', () => {
  const { timeline } = sentence(['あいうえおかきくけこさしすせそたち']);
  const segs = Karaoke.segmentsFor(timeline, []);
  assert.strictEqual(segs.length, 1);
  assertCovers(timeline, segs);
  assert.deepStrictEqual(Karaoke.segmentsFor(null, []), []);
});

test('segmentsFor: a long sentence pages at its pause, pause ending the page', () => {
  // s046: あしたは あめなので 、 いえで ほんを よみます (19 spoken morae)
  const { timeline, phrases } = sentence(['あしたは', 'あめなので', '、', 'いえで', 'ほんを', 'よみます']);
  const segs = Karaoke.segmentsFor(timeline, phrases);
  assertCovers(timeline, segs);
  assert.deepStrictEqual(pageText(timeline, segs), ['あしたはあめなので、', 'いえでほんをよみます']);
});

test('segmentsFor: never splits a phrase and keeps each page within the max', () => {
  const { timeline, phrases } = sentence(['しゅうまつは', 'ともだちと', 'うみに', 'いきます']);
  [4, 6, 8, 10, 12].forEach((max) => {
    const segs = Karaoke.segmentsFor(timeline, phrases, { maxMorae: max, minMorae: 0 });
    assertCovers(timeline, segs);
    const bounds = new Set(phrases.map((p) => p.start));
    segs.forEach((s) => assert.ok(bounds.has(s.start), `max ${max}: page starts inside a phrase at ${s.start}`));
    segs.forEach((s) => {
      const spoken = timeline.moras.slice(s.start, s.end).filter((m) => !m.pause).length;
      const onePhrase = phrases.filter((p) => p.start >= s.start && p.end <= s.end).length === 1;
      assert.ok(spoken <= max || onePhrase, `max ${max}: page of ${spoken}`);
    });
  });
});

test('segmentsFor: fewest pages, then even ones', () => {
  // 3 x 5 = 15 at max 10: two pages, not three.
  const { timeline, phrases } = sentence(['あいう', 'えおか', 'きくけ', 'こさし', 'すせそ']);
  const segs = Karaoke.segmentsFor(timeline, phrases, { maxMorae: 10, minMorae: 0 });
  assert.strictEqual(segs.length, 2);
  // 2 x 5 = 10 at max 8: 6+4 or 4+6, rather than 8+2.
  const b = sentence(['あい', 'うえ', 'おか', 'きく', 'けこ']);
  const even = Karaoke.segmentsFor(b.timeline, b.phrases, { maxMorae: 8, minMorae: 0 });
  const sizes = even.map((s) => s.end - s.start);
  assert.strictEqual(sizes.length, 2);
  assert.ok(Math.abs(sizes[0] - sizes[1]) <= 2, `lopsided ${sizes}`);
});

test('segmentsFor: a pause is the break when that costs no extra page', () => {
  // 4 、 5 3 at max 10: a page boundary at the 、 (4 | 8) and one after
  // the 5 (9 | 3) are both two pages: the pause wins, though 9 | 3 is
  // closer to a full first page.
  const { timeline, phrases } = sentence(['ふゆはさ', '、', 'むいですが', 'なつは']);
  const segs = Karaoke.segmentsFor(timeline, phrases, { maxMorae: 10, minMorae: 0 });
  assert.strictEqual(segs.length, 2);
  assert.strictEqual(timeline.moras[segs[0].end - 1].kana, '、');
});

test('segmentsFor: a pause does not force an extra page', () => {
  // まいあさ しちじに おきて 、 がっこうへ いきます at max 8: three pages
  // are needed anyway; a fourth just to end one at the 、 is not taken.
  const { timeline, phrases } = sentence(['まいあさ', 'しちじに', 'おきて', '、', 'がっこうへ', 'いきます']);
  const segs = Karaoke.segmentsFor(timeline, phrases, { maxMorae: 8, minMorae: 0 });
  assertCovers(timeline, segs);
  assert.strictEqual(segs.length, 3);
});

test('segmentsFor: morae outside every phrase join the page before them', () => {
  const { timeline, phrases } = sentence(['あしたは', 'あめなので', '、', 'いえで', 'ほんを', 'よみます']);
  // Drop the last phrase's final mora from its span, and start the first
  // phrase late: the strays still land on a page, exactly once.
  const trimmed = phrases.map((p) => ({ ...p }));
  trimmed[0].start = 1;
  trimmed[trimmed.length - 1].end -= 1;
  const segs = Karaoke.segmentsFor(timeline, trimmed);
  assertCovers(timeline, segs);
  assert.ok(segs.length >= 2);
});

test('segmentsFor: unsorted and overlapping phrase spans are tolerated', () => {
  const { timeline, phrases } = sentence(['しゅうまつは', 'ともだちと', 'うみに', 'いきます']);
  const messy = phrases.slice().reverse().concat([{ start: 2, end: 4 }, { start: 5, end: 5 }]);
  const segs = Karaoke.segmentsFor(timeline, messy);
  assertCovers(timeline, segs);
  assert.deepStrictEqual(segs, Karaoke.segmentsFor(timeline, phrases));
});

test('segmentsFor: page times scale with the speech rate', () => {
  const { phrases } = sentence(['あしたは', 'あめなので', '、', 'いえで', 'ほんを', 'よみます']);
  const make = (speed) => {
    const moras = [];
    let t = 0.1 / speed;
    'あしたはあめなので、いえでほんをよみます'.split('').forEach((k) => {
      moras.push({ kana: k, vowel: k === '、' ? 'pau' : 'a', rel_semitones: k === '、' ? null : 0, start_s: t, end_s: t + 0.1 / speed });
      t += 0.1 / speed;
    });
    return Karaoke.buildTimeline({ moras, speed }, speed);
  };
  const fast = Karaoke.segmentsFor(make(1.0), phrases);
  const slow = Karaoke.segmentsFor(make(0.5), phrases);
  assert.deepStrictEqual(slow.map((s) => [s.start, s.end]), fast.map((s) => [s.start, s.end]));
  slow.forEach((s, i) => { near(s.t0, fast[i].t0 * 2, 1e-9); near(s.t1, fast[i].t1 * 2, 1e-9); });
});

test('segmentAt: the page whose window holds t', () => {
  const segs = [
    { start: 0, end: 4, t0: 0, t1: 1 },
    { start: 4, end: 8, t0: 1, t1: 2 },
    { start: 8, end: 12, t0: 2.5, t1: 3 },
  ];
  assert.strictEqual(Karaoke.segmentAt(segs, -5), 0, 'before the sentence: the first');
  assert.strictEqual(Karaoke.segmentAt(segs, 0), 0);
  assert.strictEqual(Karaoke.segmentAt(segs, 0.99), 0);
  assert.strictEqual(Karaoke.segmentAt(segs, 1), 1, 'a boundary belongs to the page it opens');
  assert.strictEqual(Karaoke.segmentAt(segs, 1.5), 1);
  assert.strictEqual(Karaoke.segmentAt(segs, 2.2), 2, 'in a gap: the next page');
  assert.strictEqual(Karaoke.segmentAt(segs, 2.7), 2);
  assert.strictEqual(Karaoke.segmentAt(segs, 3), 2, 'after the sentence: the last');
  assert.strictEqual(Karaoke.segmentAt(segs, 99), 2);
  assert.strictEqual(Karaoke.segmentAt([], 1), 0);
  assert.strictEqual(Karaoke.segmentAt(null, 1), 0);
});

test('segmentAt over segmentsFor: every mora is on the page shown while it is due', () => {
  const { timeline, phrases } = sentence(['まいあさ', 'しちじに', 'おきて', '、', 'がっこうへ', 'いきます']);
  const segs = Karaoke.segmentsFor(timeline, phrases);
  assert.ok(segs.length >= 2);
  timeline.moras.forEach((m, i) => {
    const page = Karaoke.segmentAt(segs, (m.start + m.end) / 2);
    assert.ok(i >= segs[page].start && i < segs[page].end, `mora ${i} shown on page ${page}`);
  });
});

test('segmentsFor: an explicit maxMorae alone pages anything longer than one page', () => {
  // The default never pages up to 14 spoken morae; a caller asking for
  // pages of 6 gets them from 7 on, without also passing minMorae.
  const { timeline, phrases } = sentence(['いもうとは', 'あめが', 'すきです']);
  assert.strictEqual(Karaoke.segmentsFor(timeline, phrases).length, 1);
  assert.ok(Karaoke.segmentsFor(timeline, phrases, { maxMorae: 6 }).length > 1);
  // ...and a sentence within it is still one page.
  assert.strictEqual(Karaoke.segmentsFor(timeline, phrases, { maxMorae: 12 }).length, 1);
});

test('segmentsFor: the shipped long sentences merge a short phrase rather than flash it', () => {
  // まいあさ (4) | しちじにおきて、 (7) | がっこうへいきます (9) at the old
  // max of 10 opened on a 0.4 s page; at the default it is two pages.
  const { timeline, phrases } = sentence(['まいあさ', 'しちじに', 'おきて', '、', 'がっこうへ', 'いきます']);
  const segs = Karaoke.segmentsFor(timeline, phrases);
  assertCovers(timeline, segs);
  assert.deepStrictEqual(pageText(timeline, segs), ['まいあさしちじにおきて、', 'がっこうへいきます']);
});

// A timeline from [kana, seconds per mora] phrases, one character a mora.
function timedSentence(parts) {
  const moras = [];
  const phrases = [];
  let t = 0.1;
  parts.forEach(([kana, dur]) => {
    const start = moras.length;
    Array.from(kana).forEach((k) => {
      moras.push({ kana: k, vowel: 'a', rel_semitones: 0, start_s: t, end_s: t + dur, is_scored: true });
      t += dur;
    });
    phrases.push({ kana, start, end: moras.length });
  });
  return { timeline: Karaoke.buildTimeline({ moras, speed: 1.0 }, 1.0), phrases };
}

test('segmentsFor: of two splits with as many pages, not the one with a flash page', () => {
  // 4 slow | 3 fast | 5 fast at max 8. By fill alone 7 | 5 wins, but its
  // second page lasts 0.25 s; 4 | 8 keeps both pages on screen long enough.
  const { timeline, phrases } = timedSentence([['あいうえ', 0.3], ['かきく', 0.05], ['さしすせそ', 0.05]]);
  const segs = Karaoke.segmentsFor(timeline, phrases, { maxMorae: 8 });
  assert.deepStrictEqual(pageText(timeline, segs), ['あいうえ', 'かきくさしすせそ']);
  // The same phrases at an even pace: fill decides, 7 | 5.
  const even = timedSentence([['あいうえ', 0.1], ['かきく', 0.1], ['さしすせそ', 0.1]]);
  const evenSegs = Karaoke.segmentsFor(even.timeline, even.phrases, { maxMorae: 8 });
  assert.deepStrictEqual(pageText(even.timeline, evenSegs), ['あいうえかきく', 'さしすせそ']);
});

test('segmentsFor: a phrase span past the last mora is ignored, not thrown on', () => {
  // A voice with fewer morae than the phrase plan (a recording, another TTS).
  const { timeline, phrases } = sentence(['あしたは', 'あめなので', '、', 'いえで', 'ほんを', 'よみます']);
  const n = timeline.moras.length;
  [[{ start: n + 2, end: n + 5 }], [{ start: n, end: n + 1 }], [{ start: n - 1, end: n + 3 }]].forEach((extra) => {
    const segs = Karaoke.segmentsFor(timeline, phrases.concat(extra));
    assertCovers(timeline, segs);
    const within = Karaoke.segmentsFor(timeline, phrases.concat(extra), { maxMorae: 4 });
    assertCovers(timeline, within);
  });
  const only = Karaoke.segmentsFor(timeline, [{ start: n + 1, end: n + 4 }]);
  assert.strictEqual(only.length, 1);
  assertCovers(timeline, only);
});

test('segmentsFor: a page turns a fade early, in the pause, but not before the last mora is said', () => {
  const { timeline, phrases } = sentence(['あしたは', 'あめなので', '、', 'いえで', 'ほんを', 'よみます']);
  const segs = Karaoke.segmentsFor(timeline, phrases);
  assert.strictEqual(segs.length, 2);
  near(segs[0].turn, segs[0].t0);
  const prev = segs[0];
  const lastSpoken = timeline.moras[prev.end - 2]; // the mora before the 、
  assert.ok(timeline.moras[prev.end - 1].pause);
  // 0.1 s pause, 0.25 s fade: the middle of the last spoken mora wins.
  near(segs[1].turn, (lastSpoken.start + lastSpoken.end) / 2);
  assert.ok(segs[1].turn < segs[1].t0);
  // A long pause: the turn is a fade before the page, inside the pause.
  const moras = timeline.moras.map((m) => ({ ...m }));
  const longPause = { ...timeline, moras: moras.map((m, i) => (i >= prev.end - 1
    ? { ...m, start: m.start + (i === prev.end - 1 ? 0 : 0.5), end: m.end + 0.5 } : m)) };
  const segs2 = Karaoke.segmentsFor(longPause, phrases);
  near(segs2[1].turn, segs2[1].t0 - 0.25);
  assert.ok(segs2[1].turn > longPause.moras[prev.end - 1].start, 'inside the pause');
  // Without a pause the last mora is seen at least until its middle.
  const plain = sentence(['しゅうまつは', 'ともだちと', 'うみに', 'いきます']);
  const segs3 = Karaoke.segmentsFor(plain.timeline, plain.phrases, { maxMorae: 8 });
  segs3.slice(1).forEach((s, k) => {
    const last = plain.timeline.moras[segs3[k].end - 1];
    assert.ok(s.turn >= (last.start + last.end) / 2 - 1e-9);
    assert.ok(s.turn <= s.t0);
  });
});

test('pageAt: turns at each page\'s turn, segmentAt\'s windows otherwise', () => {
  const segs = [
    { start: 0, end: 4, t0: 0, t1: 1, turn: 0 },
    { start: 4, end: 8, t0: 1, t1: 2, turn: 0.8 },
    { start: 8, end: 12, t0: 2.5, t1: 3, turn: 2.3 },
  ];
  assert.strictEqual(Karaoke.pageAt(segs, -5), 0);
  assert.strictEqual(Karaoke.pageAt(segs, 0.79), 0);
  assert.strictEqual(Karaoke.pageAt(segs, 0.8), 1, 'from its turn');
  assert.strictEqual(Karaoke.pageAt(segs, 2.2), 1);
  assert.strictEqual(Karaoke.pageAt(segs, 2.3), 2);
  assert.strictEqual(Karaoke.pageAt(segs, 99), 2);
  assert.strictEqual(Karaoke.pageAt([], 1), 0);
  assert.strictEqual(Karaoke.pageAt(null, 1), 0);
  // No turn: as segmentAt, a gap showing the next page.
  const bare = segs.map(({ turn, ...s }) => s);
  [-5, 0, 0.99, 1, 1.5, 2.2, 2.7, 3, 99].forEach((t) => {
    assert.strictEqual(Karaoke.pageAt(bare, t), Karaoke.segmentAt(bare, t), `t ${t}`);
  });
});

test('pageAt over segmentsFor: every mora is on the page shown when it starts', () => {
  const { timeline, phrases } = sentence(['まいあさ', 'しちじに', 'おきて', '、', 'がっこうへ', 'いきます']);
  [undefined, { maxMorae: 8 }, { maxMorae: 5 }].forEach((opts) => {
    const segs = Karaoke.segmentsFor(timeline, phrases, opts);
    assert.ok(segs.length >= 2);
    timeline.moras.forEach((m, i) => {
      if (m.pause) return;
      const page = Karaoke.pageAt(segs, m.start);
      assert.ok(i >= segs[page].start && i < segs[page].end, `mora ${i} not on page ${page} at its start`);
    });
  });
});

// The verdict on a finished take: one pitch per mora, then each accent phrase
// as a whole. たまごです-like: three word morae, the judged で, then す.
const SHAPES = {
  heiban: [-1.9, 1.9, 0.6, -0.7, -1.0],
  atamadaka: [2.5, 3.4, -2.1, -5.1, -6.0],
  nakadaka: [-1.0, 2.8, 0.4, -5.1, -6.0],
};
const ACCENTS = { heiban: 0, atamadaka: 1, nakadaka: 2 };
function tamago(type, { accent = ACCENTS[type], range } = {}) {
  const moras = ['た', 'ま', 'ご', 'で', 'す'].map((kana, i) => ({
    kana, devoiced: false, rel_semitones: SHAPES[type][i],
    start_s: 0.1 + i * 0.13, vowel_start_s: 0.14 + i * 0.13, end_s: 0.23 + i * 0.13,
    is_particle: i === 3, is_scored: i < 4,
  }));
  return Karaoke.buildTimeline({ moras, accent_num: accent, range_rels: range }, 1.0);
}
const statuses = (summary) => summary.moras.slice(0, 4).map((m) => m.status);

test('the timeline knows the accent phrases: the word, or a sentence\'s own', () => {
  assert.deepStrictEqual(tamago('nakadaka').phrases, [{ start: 0, end: 4, moras: 3, accent: 2 }]);
  assert.deepStrictEqual(tamago('nakadaka', { accent: null }).phrases, [], 'no accent, no check');
  assert.deepStrictEqual(tamago('nakadaka', { accent: 7 }).phrases, [], 'an accent the word cannot have');
  const moras = Array.from({ length: 6 }, (_, i) => ({
    kana: 'あ', devoiced: false, rel_semitones: 0, start_s: i * 0.1, end_s: (i + 1) * 0.1,
  }));
  const phrases = [{ start: 0, end: 4, accent: 3 }, { start: 4, end: 5, accent: 1 }, { start: 5, end: 6, accent: null }];
  assert.deepStrictEqual(Karaoke.buildTimeline({ moras, phrases }, 1.0).phrases, [{ start: 0, end: 4, moras: 4, accent: 3 }],
    'one-mora phrases have no shape to check');
});

test('another accent is wrong even when every step is within tolerance', () => {
  // たまご said with no fall at all: each step is less than 2 st off, so step
  // by step the word read 3/3.
  const tl = tamago('nakadaka');
  const flatFall = SHAPES.heiban.map((v) => v * 0.7);
  const unchecked = tamago('nakadaka', { accent: null });
  assert.deepStrictEqual(statuses(score(unchecked, following(unchecked, flatFall)).summary), ['hit', 'hit', 'hit', 'miss']);
  const { summary } = score(tl, following(tl, flatFall));
  assert.deepStrictEqual(statuses(summary), ['hit', 'hit', 'miss', 'miss'], 'the mora the pitch should have fallen on');
  assert.strictEqual(summary.moraHits, 2);
  // Its hops are drawn in the verdict's colour.
  assert.ok(summary.frames.filter((f) => f.moraIndex === 2 && (f.status === 'hit' || f.status === 'miss'))
    .every((f) => f.status === 'miss'));
});

test('a take in progress is never turned red by the whole-phrase check', () => {
  const tl = tamago('nakadaka');
  const scorer = Karaoke.createScorer(tl);
  frames(tl, following(tl, SHAPES.heiban.map((v) => v * 0.7))).forEach((f) => {
    scorer.push(f);
    assert.notStrictEqual(scorer.snapshot().moras[2].status === 'miss' && f.tMs / 1000 - tl.leadIn > tl.moras[2].end, true);
  });
});

test('its own accent, said with a bigger movement than any voice makes, is right', () => {
  // The rise into ま is 7.5 st where the reference makes 3.8.
  const lively = [-4.6, 2.9, 0.5, -6.2, -7.0];
  const unchecked = tamago('nakadaka', { accent: null });
  assert.strictEqual(statuses(score(unchecked, following(unchecked, lively)).summary)[1], 'miss');
  const tl = tamago('nakadaka');
  const { summary } = score(tl, following(tl, lively));
  assert.deepStrictEqual(statuses(summary), ['hit', 'hit', 'hit', 'hit']);
  assert.ok(!summary.frames.some((f) => f.moraIndex === 1 && f.status === 'miss'), 'and ま is not drawn red');
});

test('each accent passes as itself and fails as the others, and flat fails all', () => {
  for (const target of Object.keys(SHAPES)) {
    const tl = tamago(target);
    for (const said of Object.keys(SHAPES)) {
      const { summary } = score(tl, following(tl, SHAPES[said]));
      assert.strictEqual(summary.moraHits === 3, said === target, `${target} said as ${said}: ${statuses(summary)}`);
    }
    const flat = score(tl, following(tl, [0, 0, 0, 0, 0])).summary;
    assert.ok(flat.moraHits < 3, `${target} said flat: ${statuses(flat)}`);
  }
});

test('the whole-phrase check never forgives a mora that was not said', () => {
  const tl = tamago('nakadaka');
  const { summary } = score(tl, following(tl, [-1.0, 2.8, null, -5.1, -6.0]));
  assert.strictEqual(summary.moras[2].status, 'miss');
});

test('the low morae of a wide fall are heard, not dropped as tracker errors', () => {
  // A man's 頭高: で sits 9.5 st under the take's median.
  const deep = [4.0, 4.5, -2.0, -5.5, -6.0];
  const moras = ['た', 'ま', 'ご', 'で', 'す'].map((kana, i) => ({
    kana, devoiced: false, rel_semitones: deep[i], start_s: i * 0.13, end_s: (i + 1) * 0.13,
    is_particle: i === 3, is_scored: i < 4,
  }));
  const tl = Karaoke.buildTimeline({ moras, accent_num: 1 }, 1.0);
  const { summary } = score(tl, following(tl, deep.map((v, i) => (i < 2 ? v : v - 0.5))));
  assert.deepStrictEqual(statuses(summary), ['hit', 'hit', 'hit', 'hit'], JSON.stringify(summary.moras));
});

test('a voice\'s plan for a mora it left nearly voiceless is not a pitch', () => {
  // Nemo 10001 plans つ of つく at -72 st; taken as a pitch, any step passed.
  const tl = tamago('atamadaka', { range: [[-72.33, 3.4, -2.1, -5.1, -6.0]] });
  assert.strictEqual(tl.voiceRels[0][0], null);
  assert.deepStrictEqual(Karaoke.stepRange(tl, 0, 1).map((v) => Math.round(v * 10) / 10), [0.9, 0.9]);
});

// つきです as the reference voices say it (data/refs/detail). つ is voiced for
// only 45-55 ms, and many Tokyo speakers whisper it.
const TSUKI = {
  female: { moras: [
    ['つ', 'ts', 'u', false, 0.1, 0.222, 0.277, 0.0],
    ['き', 'k', 'i', false, 0.277, 0.357, 0.406, 2.55],
    ['で', 'd', 'e', false, 0.406, 0.449, 0.531, -0.64],
    ['す', 's', 'U', true, 0.531, 0.737, 0.769, null],
  ], range: [[-0.66, 1.42, 0.0, null], [-2.11, 2.21, 0.0, null], [-0.95, 3.63, 0.0, null]] },
  male: { moras: [
    ['つ', 'ts', 'u', false, 0.1, 0.18, 0.225, -1.56],
    ['き', 'k', 'i', false, 0.225, 0.265, 0.308, 5.54],
    ['で', 'd', 'e', false, 0.308, 0.342, 0.409, 0.0],
    ['す', 's', 'U', true, 0.409, 0.552, 0.582, null],
  ], range: [[0.0, 6.71, -0.63, null], [-1.26, 6.22, 0.0, null]] },
};
function tsuki(voice, speed = 1.0, change = {}) {
  const moras = TSUKI[voice].moras.map(([kana, consonant, vowel, devoiced, start, vowelStart, end, rel], i) => Object.assign({
    kana, consonant, vowel, devoiced, rel_semitones: rel,
    start_s: start / speed, vowel_start_s: vowelStart / speed, end_s: end / speed,
    is_particle: i === 2, is_scored: i < 3,
  }, change[i]));
  return Karaoke.buildTimeline({ moras, speed, accent_num: 2, range_rels: TSUKI[voice].range }, speed);
}
// Voice on each mora's voiced part, `delay` s off, at `rels`. A null is
// whispered: no pitch, but the noise of its consonant 8 dB under the vowels.
function sayTsuki(tl, rels, { delay = 0, silent = false } = {}) {
  const scorer = Karaoke.createScorer(tl);
  frames(tl, () => null).forEach((f) => {
    const t = f.tMs / 1000 - tl.leadIn - delay;
    const m = tl.moras.find((x) => t >= x.start && t < x.end);
    const voiced = m && t >= m.voiceStart && rels[m.index] != null;
    const said = m && (rels[m.index] != null || !silent);
    scorer.push({ tMs: f.tMs, hz: voiced ? 100 * Math.pow(2, (5 + rels[m.index]) / 12) : null, db: voiced ? -22 : said ? -30 : -70 });
  });
  return scorer.summary().moras.slice(0, 3).map((m) => m.status);
}

// [ms, Hz, dB] as js/live-pitch.js reads the male reference clip of つきです
// from つ to the end of で. つ is two hops, a lost one, and a third, 7 st
// under き.
const TSUKI_CLIP = [
  [155, 0, -33], [165, 0, -30], [176, 0, -29], [187, 137, -28], [197, 135, -30], [208, 0, -33], [219, 131, -38],
  [229, 0, -39], [240, 0, -29], [251, 0, -25], [261, 199, -23], [272, 198, -22], [283, 190, -23], [293, 181, -26],
  [304, 164, -30], [315, 164, -28], [325, 0, -25], [336, 0, -22], [347, 149, -21], [357, 143, -21], [368, 135, -21],
  [379, 130, -23], [389, 127, -25], [400, 120, -29], [411, 120, -33], [421, 0, -37],
];

test('the reference clip of つき, played back as a take, is right', () => {
  // Was: き and で wrong. The lost hop hid the start of the voice, which took
  // three hops in a row, so the word was taken to start at き.
  const tl = tsuki('male');
  for (const delay of [-50, 0, 50, 100]) {
    const scorer = Karaoke.createScorer(tl);
    // The clip has 100 ms of silence before つ, as the reference's times do.
    TSUKI_CLIP.forEach(([ms, hz, db]) => scorer.push({ tMs: ms - 100 + tl.leadIn * 1000 + delay, hz: hz || null, db }));
    const { moras, onsetS } = scorer.summary();
    assert.deepStrictEqual(moras.slice(0, 3).map((m) => m.status), ['hit', 'hit', 'hit'], `${delay} ms`);
    near(onsetS, 0.087 + delay / 1000);
  }
});

test('whispering a first mora the reference says aloud does not shift the word', () => {
  // Was: the first voice heard was taken for つ, so き was judged against つ
  // and で against き.
  for (const voice of ['female', 'male']) for (const speed of [1.0, 0.75]) {
    const tl = tsuki(voice, speed);
    near(tl.whisperedStart, tl.moras[1].voiceStart);
    const [tsu, ki, plan] = TSUKI[voice].moras.map((m) => m[7]);
    // で a little lower than planned: smoothing blurs a fall this sudden.
    const de = plan - (voice === 'male' ? 2.5 : 1);
    for (const delay of [-0.05, 0, 0.05, 0.1]) {
      const at = `${voice} ${speed}x, ${delay} s`;
      // No pitch to judge on つ: neither right nor wrong.
      assert.deepStrictEqual(sayTsuki(tl, [null, ki, de], { delay }), ['unclear', 'hit', 'hit'], at);
      // The accent is still judged: with no fall after き, で is wrong.
      assert.deepStrictEqual(sayTsuki(tl, [null, ki, ki + 0.5], { delay }), ['unclear', 'hit', 'miss'], `no fall, ${at}`);
      // And つ left out altogether is not the same as whispered.
      assert.deepStrictEqual(sayTsuki(tl, [null, ki, de], { delay, silent: true }), ['miss', 'hit', 'hit'], `left out, ${at}`);
      assert.deepStrictEqual(sayTsuki(tl, [tsu, ki, de], { delay }), ['hit', 'hit', 'hit'], `aloud, ${at}`);
    }
  }
});

test('only an i or u between voiceless consonants, at the very start, may be whispered', () => {
  assert.strictEqual(tsuki('male', 1.0, { 0: { vowel: 'a' } }).whisperedStart, null, 'たき');
  assert.strictEqual(tsuki('male', 1.0, { 0: { consonant: 'z' } }).whisperedStart, null, 'ずき');
  assert.strictEqual(tsuki('male', 1.0, { 1: { consonant: 'g' } }).whisperedStart, null, 'つぎ');
  assert.strictEqual(tsuki('male', 1.0, { 0: { devoiced: true, vowel: 'U', rel_semitones: null } }).whisperedStart, null,
    'already whispered in the reference');
  // ちしき, whose し the reference whispers: the voice starts on the next mora.
  const tl = tsuki('male', 1.0, { 1: { devoiced: true, vowel: 'I', rel_semitones: null } });
  near(tl.whisperedStart, tl.moras[2].voiceStart);
});

test('a whispered first mora is not a late start', () => {
  for (const voice of ['female', 'male']) {
    const tl = tsuki(voice);
    const [, ki, de] = TSUKI[voice].moras.map((m) => m[7]);
    const timing = (delay) => score(tl, (t) => {
      const m = tl.moras.find((x) => t - delay >= x.voiceStart && t - delay < x.end);
      return m && m.index > 0 && m.rel != null ? 5 + [0, ki, de][m.index] : null;
    }).summary.timing;
    // Was: き's voice, 0.17-0.26 s in, read as つ said late.
    for (const delay of [-0.05, 0, 0.05]) assert.strictEqual(timing(delay), 'none', `${voice}, ${delay} s`);
    assert.strictEqual(timing(0.16), 'late', `${voice}: a late start is still late`);
  }
});

console.log(`\nkaraoke-test: ${passed} passed`);

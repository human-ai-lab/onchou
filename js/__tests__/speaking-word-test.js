// Tests for js/speaking-word.js's pure helpers: the ten-word draw, the
// per-word outcome and session totals, and the report's feedback lines.
// The page itself (playback, the take, the report DOM) is browser-verified.
//
//   node js/__tests__/speaking-word-test.js
const assert = require('assert');
const path = require('path');

const SW = require(path.join(__dirname, '..', 'speaking-word.js'));
const PitchDiagram = require(path.join(__dirname, '..', 'pitch-diagram.js'));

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

// A vocabulary with plenty of every length, and devoicing words marked by a
// set (as StaticRefs.hasDevoicing would from the manifest).
const KANA = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめも';
function wordOf(n, i, accentNum) {
  let reading = '';
  for (let k = 0; k < n; k++) reading += KANA[(i + k * 11) % KANA.length];
  return { word: `w${n}-${i}`, reading, accentNum: accentNum == null ? i % (n + 1) : accentNum, pos: 'other' };
}
function vocab(perLength) {
  const words = [];
  [1, 2, 3, 4, 5, 6, 7].forEach((n) => {
    for (let i = 0; i < perLength; i++) words.push(wordOf(n, i));
  });
  return words;
}
const keyFor = (w) => `${w.reading}.${w.accentNum}`;

const WORDS = vocab(12);
// Every third word of each length devoices.
const DEVOICED = new Set(WORDS.filter((w) => Number(w.word.split('-')[1]) % 3 === 0).map(keyFor));
const hasDevoicing = (w) => DEVOICED.has(keyFor(w));

function draw(seed, words = WORDS, extra = {}) {
  return SW.drawSession(words, Object.assign({ rng: SW.makeRng(seed), keyFor, hasDevoicing }, extra));
}

// ---- the draw ----

test('bucketOf: 2/3/4 exact, 5 and up together, 1 mora out', () => {
  assert.strictEqual(SW.bucketOf(1), null);
  assert.strictEqual(SW.bucketOf(2), '2');
  assert.strictEqual(SW.bucketOf(4), '4');
  assert.strictEqual(SW.bucketOf(5), '5+');
  assert.strictEqual(SW.bucketOf(9), '5+');
});

test('moraCountOf follows the diagram\'s mora split (small kana join, っ and ー count)', () => {
  assert.strictEqual(SW.moraCountOf({ reading: 'きょう' }), 2);
  assert.strictEqual(SW.moraCountOf({ reading: 'がっこう' }), 4);
  assert.strictEqual(SW.moraCountOf({ reading: 'コーヒー' }), 4);
});

test('draw: ten words, two per length bucket, then two devoicing words', () => {
  const problems = draw(1);
  assert.strictEqual(problems.length, 10);
  assert.deepStrictEqual(problems.map((p) => p.category),
    ['2', '2', '3', '3', '4', '4', '5+', '5+', 'devoicing', 'devoicing']);
  problems.forEach((p) => {
    assert.strictEqual(p.moraCount, PitchDiagram.moraSplit(p.reading).length);
    if (p.category === 'devoicing') {
      assert.ok(hasDevoicing(p.word), `${p.reading} should devoice`);
      assert.ok(p.moraCount >= 2);
    } else {
      assert.ok(!hasDevoicing(p.word), `${p.reading} should not devoice`);
      assert.strictEqual(SW.bucketOf(p.moraCount), p.category);
    }
  });
});

test('draw: no duplicates, also when two spellings share one key', () => {
  const twin = (w) => Object.assign({}, w, { word: w.word + '-alt' });
  const words = WORDS.concat(WORDS.map(twin));
  for (let seed = 1; seed <= 40; seed++) {
    const keys = draw(seed, words).map((p) => p.key);
    assert.strictEqual(new Set(keys).size, keys.length, `seed ${seed}: ${keys}`);
  }
});

test('draw: deterministic for a seed, different across seeds', () => {
  const a = draw(7).map((p) => p.key);
  const b = draw(7).map((p) => p.key);
  assert.deepStrictEqual(a, b);
  const others = [8, 9, 10].map((s) => draw(s).map((p) => p.key).join());
  assert.ok(others.some((o) => o !== a.join()));
});

test('draw: 1-mora words are never drawn', () => {
  for (let seed = 1; seed <= 20; seed++) {
    draw(seed).forEach((p) => assert.ok(p.moraCount >= 2));
  }
});

test('draw: a short bucket is made up from the other lengths, still ten', () => {
  // One 2-mora word only (and it does not devoice).
  const words = WORDS.filter((w) => PitchDiagram.moraSplit(w.reading).length !== 2)
    .concat([wordOf(2, 1)]);
  const problems = draw(3, words);
  assert.strictEqual(problems.length, 10);
  assert.strictEqual(problems.filter((p) => p.category === '2').length, 1);
  const length = problems.slice(0, 8).map((p) => p.category);
  assert.deepStrictEqual(length.slice().sort((x, y) => SW.LENGTH_BUCKETS.indexOf(x) - SW.LENGTH_BUCKETS.indexOf(y)), length);
  assert.strictEqual(problems.filter((p) => p.category === 'devoicing').length, 2);
});

test('draw: no devoicing words at all -> plain words fill in, no duplicates', () => {
  const problems = SW.drawSession(WORDS, { rng: SW.makeRng(5), keyFor, hasDevoicing: () => false });
  assert.strictEqual(problems.length, 10);
  assert.strictEqual(problems.filter((p) => p.category === 'devoicing').length, 0);
  assert.strictEqual(new Set(problems.map((p) => p.key)).size, 10);
});

test('draw: a tiny vocabulary returns what it can without throwing', () => {
  const words = [wordOf(2, 0), wordOf(3, 1), wordOf(1, 2)];
  const problems = SW.drawSession(words, { rng: SW.makeRng(2), keyFor, hasDevoicing: () => false });
  assert.strictEqual(problems.length, 2);
  assert.deepStrictEqual(SW.drawSession([], {}), []);
});

// ---- outcome and totals ----

function mora(index, kana, status, extra = {}) {
  return Object.assign({ index, kana, status, counted: true, scored: true, hits: 0, misses: 0 }, extra);
}
function summary(moras, extra = {}) {
  const counted = moras.filter((m) => m.counted);
  const judged = counted.filter((m) => m.status !== 'unclear');
  const hits = judged.filter((m) => m.status === 'hit').length;
  return Object.assign({
    score: judged.length ? Math.round((100 * hits) / judged.length) : null,
    moraHits: hits,
    moraTotal: judged.length,
    unclearMoras: counted.length - judged.length,
    afterWord: null,
    moras,
    timing: 'none',
  }, extra);
}
function problem(category, reading, accentNum) {
  return { category, reading, accentNum, moraCount: PitchDiagram.moraSplit(reading).length, word: { reading, accentNum } };
}
function result(category, reading, accentNum, statuses, extra = {}) {
  const kana = PitchDiagram.moraSplit(reading);
  const moras = kana.map((k, i) => mora(i, k, statuses[i]));
  return Object.assign({
    problem: problem(category, reading, accentNum),
    summary: summary(moras, extra.summary || {}),
    scored: true,
    devoiced: extra.devoiced || [],
  }, extra.result || {});
}

test('neutralFrames: every hop idle, positions kept', () => {
  const out = SW.neutralFrames([{ t: 0.1, mapped: 2, status: 'hit', moraIndex: 0 }, { t: 0.2, mapped: null, status: 'miss', moraIndex: 1 }]);
  assert.deepStrictEqual(out, [{ t: 0.1, mapped: 2, status: 'idle', moraIndex: null }, { t: 0.2, mapped: null, status: 'idle', moraIndex: null }]);
  assert.deepStrictEqual(SW.neutralFrames(null), []);
});

test('devoicedIndices: counted devoiced morae only', () => {
  const timeline = { moras: [
    { index: 0, devoiced: true, counted: true },
    { index: 1, devoiced: false, counted: true },
    { index: 2, devoiced: true, counted: false },
  ] };
  assert.deepStrictEqual(SW.devoicedIndices(timeline), [0]);
});

test('outcomeOf: scored, no voice, not scored', () => {
  const ok = SW.outcomeOf(result('3', 'さくら', 0, ['hit', 'hit', 'hit']));
  assert.strictEqual(ok.state, 'scored');
  assert.strictEqual(ok.full, true);
  assert.strictEqual(ok.hits, 3);
  const unclear = SW.outcomeOf(result('3', 'さくら', 0, ['hit', 'unclear', 'hit']));
  assert.strictEqual(unclear.full, false, 'an unjudged mora is not proof the word was right');
  const silent = SW.outcomeOf(result('2', 'はし', 1, ['miss', 'miss'], { summary: { score: null } }));
  assert.strictEqual(silent.state, 'no-voice');
  const hidden = SW.outcomeOf({ problem: problem('2', 'はし', 1), summary: null, scored: false });
  assert.strictEqual(hidden.state, 'not-scored');
});

test('accentType', () => {
  assert.strictEqual(SW.accentType(3, 0), 'heiban');
  assert.strictEqual(SW.accentType(2, 1), 'atamadaka');
  assert.strictEqual(SW.accentType(3, 2), 'nakadaka');
  assert.strictEqual(SW.accentType(2, 2), 'odaka');
});

const SESSION = [
  result('2', 'はし', 1, ['hit', 'hit']),
  result('2', 'はな', 2, ['hit', 'miss']),
  result('3', 'さくら', 0, ['hit', 'hit', 'hit']),
  result('3', 'たまご', 2, ['hit', 'hit', 'unclear']),
  result('4', 'おとうと', 4, ['hit', 'miss', 'miss', 'hit']),
  result('4', 'ともだち', 0, ['hit', 'hit', 'hit', 'hit']),
  result('5+', 'としょかんいん', 3, ['hit', 'hit', 'hit', 'hit', 'hit', 'hit']),
  // No voice: out of the percentage, counted apart.
  result('5+', 'けいざいがく', 3, ['miss', 'miss', 'miss', 'miss', 'miss', 'miss'], { summary: { score: null } }),
  // Devoicing: き in きした... kept quiet; し voiced.
  result('devoicing', 'きかい', 2, ['hit', 'hit', 'hit'], { devoiced: [0] }),
  result('devoicing', 'したく', 0, ['miss', 'hit', 'hit'], { devoiced: [0] }),
];

test('aggregate: totals, percentage and words all right', () => {
  const agg = SW.aggregate(SESSION);
  // Judged morae: 2+2+3+2+4+4+6+3+3 = 29 (the no-voice word excluded).
  assert.strictEqual(agg.correct, 25);
  assert.strictEqual(agg.incorrect, 4);
  assert.strictEqual(agg.unclear, 1);
  assert.strictEqual(agg.percent, 86);
  assert.strictEqual(agg.noVoice, 1);
  assert.strictEqual(agg.notScored, 0);
  assert.strictEqual(agg.judgedWords, 9);
  // はし, さくら, ともだち, としょかんいん, きかい
  assert.strictEqual(agg.fullWords, 5);
  assert.strictEqual(agg.words, 10);
});

test('aggregate: per category and per accent type', () => {
  const agg = SW.aggregate(SESSION);
  assert.deepStrictEqual(agg.byCategory['2'], { words: 2, judged: 2, correct: 3, incorrect: 1 });
  assert.deepStrictEqual(agg.byCategory['5+'], { words: 2, judged: 1, correct: 6, incorrect: 0 });
  assert.deepStrictEqual(agg.byCategory.devoicing, { words: 2, judged: 2, correct: 5, incorrect: 1 });
  assert.deepStrictEqual(agg.byType.odaka, { words: 2, judged: 2, full: 0, missed: 2 });
  // A word right apart from one unjudged mora is neither full nor missed.
  const one = SW.aggregate([result('3', 'たまご', 2, ['hit', 'hit', 'unclear'])]);
  assert.deepStrictEqual(one.byType.nakadaka, { words: 1, judged: 1, full: 0, missed: 0 });
  assert.strictEqual(agg.byType.heiban.full, 2);
});

test('aggregate: devoiced morae kept quiet or voiced', () => {
  const agg = SW.aggregate(SESSION);
  assert.deepStrictEqual(agg.devoiced, { total: 2, kept: 1, voiced: 1, voicedKana: ['し'] });
});

test('aggregate: nothing judged -> null percentage', () => {
  const agg = SW.aggregate([
    { problem: problem('2', 'はし', 1), summary: null, scored: false },
    result('2', 'はな', 2, ['miss', 'miss'], { summary: { score: null } }),
  ]);
  assert.strictEqual(agg.percent, null);
  assert.strictEqual(agg.notScored, 1);
  assert.strictEqual(agg.noVoice, 1);
});

test('laneNeedPx: about KANA_PX a mora, margins in proportion', () => {
  const tl = (n, moraS, marginS) => ({
    moras: Array.from({ length: n }, (_, i) => ({ start: i * moraS, end: (i + 1) * moraS })),
    span: n * moraS, barStart: -marginS, barEnd: n * moraS + marginS,
  });
  // No margins: exactly KANA_PX per mora plus the padding.
  assert.strictEqual(SW.laneNeedPx(tl(4, 0.15, 0)), 4 * SW.KANA_PX + 26);
  // Longer words need more; the same word at a slower pace needs the same
  // (every time divides by the speed alike).
  assert.ok(SW.laneNeedPx(tl(8, 0.15, 0.2)) > SW.laneNeedPx(tl(4, 0.15, 0.2)));
  assert.strictEqual(SW.laneNeedPx(tl(4, 0.3, 0.4)), SW.laneNeedPx(tl(4, 0.15, 0.2)));
  assert.strictEqual(SW.laneNeedPx(null), 0);
  assert.strictEqual(SW.laneNeedPx({ moras: [], span: 0 }), 0);
});

// ---- feedback ----

test('feedback: 2-4 bilingual lines, naming strongest/weakest, devoicing, a missed type', () => {
  const lines = SW.feedback(SW.aggregate(SESSION));
  assert.ok(lines.length >= 2 && lines.length <= 4, `${lines.length} lines`);
  lines.forEach((l) => assert.ok(l.ja && l.en));
  const en = lines.map((l) => l.en).join('\n');
  assert.ok(/Strongest: 3-mora words \(100%\); weakest: 2-mora words \(75%\)/.test(en), en);
  assert.ok(/1 of 2 devoiced morae/.test(en), en);
  assert.ok(lines.some((l) => /「し」/.test(l.ja)));
  // Heiban and odaka are one group (alone they are the same shape), and
  // the heiban words were right, so no accent-type line.
  assert.ok(!/heiban\/odaka/.test(en), en);
});

test('feedback: an accent-type group missed in every word', () => {
  const session = [
    result('2', 'はし', 1, ['hit', 'miss']),
    result('3', 'たまご', 2, ['hit', 'hit', 'miss']),
    result('3', 'さくら', 0, ['hit', 'hit', 'hit']),
  ];
  const en = SW.feedback(SW.aggregate(session)).map((l) => l.en).join('\n');
  assert.ok(!/atamadaka|nakadaka/.test(en), 'one word per type is not enough: ' + en);
  const twice = session.concat([result('4', 'おとうと', 4, ['hit', 'miss', 'miss', 'hit'])]);
  const en2 = SW.feedback(SW.aggregate(twice)).map((l) => l.en).join('\n');
  // おとうと (4 morae, accent 4) is odaka: with さくら (heiban, right) the
  // group was not missed in every word.
  assert.ok(!/heiban\/odaka/.test(en2), en2);
  const flat = [
    result('3', 'さくら', 0, ['hit', 'miss', 'hit']),
    result('4', 'おとうと', 4, ['hit', 'miss', 'miss', 'hit']),
  ];
  const en3 = SW.feedback(SW.aggregate(flat)).map((l) => l.en).join('\n');
  assert.ok(/Both heiban\/odaka \(no fall inside the word\) words had at least one mora off/.test(en3), en3);
});

test('feedback: all devoiced kept quiet, similar across lengths', () => {
  const session = [
    result('2', 'はし', 1, ['hit', 'hit']),
    result('3', 'さくら', 0, ['hit', 'hit', 'hit']),
    result('devoicing', 'きかい', 2, ['hit', 'hit', 'hit'], { devoiced: [0] }),
  ];
  const en = SW.feedback(SW.aggregate(session)).map((l) => l.en).join('\n');
  assert.ok(/Well done/.test(en), en);
  assert.ok(/about the same for every word length/.test(en), en);
  assert.ok(/kept the devoiced mora quiet/.test(en), en);
});

test('feedback: timing named only when most takes share it', () => {
  const late = (r) => { r.summary.timing = 'late'; return r; };
  const most = [
    late(result('2', 'はし', 1, ['hit', 'hit'])),
    late(result('3', 'さくら', 0, ['hit', 'hit', 'hit'])),
    result('4', 'ともだち', 0, ['hit', 'hit', 'hit', 'hit']),
  ];
  assert.ok(SW.feedback(SW.aggregate(most)).some((l) => /started late/.test(l.en)));
  const one = [
    late(result('2', 'はし', 1, ['hit', 'hit'])),
    result('3', 'さくら', 0, ['hit', 'hit', 'hit']),
    result('4', 'ともだち', 0, ['hit', 'hit', 'hit', 'hit']),
  ];
  assert.ok(!SW.feedback(SW.aggregate(one)).some((l) => /late/.test(l.en)));
});

test('feedback: no voice anywhere -> one line about the microphone', () => {
  const lines = SW.feedback(SW.aggregate([
    result('2', 'はな', 2, ['miss', 'miss'], { summary: { score: null } }),
  ]));
  assert.strictEqual(lines.length, 1);
  assert.ok(/microphone/.test(lines[0].en));
});

test('feedback: everything skipped -> says nothing was scored, not that the mic was silent', () => {
  const lines = SW.feedback(SW.aggregate([{ problem: problem('2', 'はし', 1), summary: null, scored: false }]));
  assert.strictEqual(lines.length, 1);
  assert.ok(/could be scored/.test(lines[0].en));
});

test('snapSpeed snaps to an offered speed', () => {
  assert.strictEqual(SW.snapSpeed('0.8', [0.5, 0.75, 1, 1.25]), 0.75);
  assert.strictEqual(SW.snapSpeed('x', [0.5, 1]), 1.0);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);

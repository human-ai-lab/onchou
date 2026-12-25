// Tests for js/speaking-sentence.js's pure helpers: a phrase's H/L target,
// the per-phrase result and its headline, and the speech-rate snap. The
// page itself (playback, takes, paging) is browser-verified.
//
//   node js/__tests__/speaking-sentence-test.js
const assert = require('assert');
const path = require('path');

const SpeakingSentence = require(path.join(__dirname, '..', 'speaking-sentence.js'));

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

const { phraseLevels, phraseFeedback, phraseSummary, snapSpeed } = SpeakingSentence;

test('phraseLevels: the four Tokyo shapes', () => {
  // atamadaka: high, then low
  assert.deepStrictEqual(phraseLevels(3, 1), ['H', 'L', 'L']);
  // nakadaka: low, high up to the drop, low after
  assert.deepStrictEqual(phraseLevels(4, 3), ['L', 'H', 'H', 'L']);
  // a drop after the last mora (odaka within the phrase): low, then high
  assert.deepStrictEqual(phraseLevels(3, 3), ['L', 'H', 'H']);
  // no drop (heiban): low, then high
  assert.deepStrictEqual(phraseLevels(4, null), ['L', 'H', 'H', 'H']);
  assert.deepStrictEqual(phraseLevels(4, 0), ['L', 'H', 'H', 'H']);
});

test('phraseLevels: one mora and none', () => {
  assert.deepStrictEqual(phraseLevels(1, 1), ['H']);
  assert.deepStrictEqual(phraseLevels(1, null), ['L']);
  assert.deepStrictEqual(phraseLevels(0, 2), []);
});

// Scorer summary morae: counted ones judged hit / miss / unclear.
function mora(kana, status, counted = true) {
  return { kana, status, counted };
}

test('phraseFeedback: per phrase, counted morae only', () => {
  const phrases = [
    { kana: 'あしたは', start: 0, end: 4 },
    { kana: 'あめです', start: 4, end: 8 },
  ];
  const moras = [
    mora('あ', 'hit'), mora('し', 'hit'), mora('た', 'hit'), mora('は', 'hit'),
    mora('あ', 'miss'), mora('め', 'hit'), mora('で', 'unclear'), mora('す', 'miss', false),
  ];
  const fb = phraseFeedback(phrases, moras);
  assert.deepStrictEqual(fb[0], { kana: 'あしたは', judged: 4, hits: 4, missed: [], status: 'good' });
  // で is unclear and す is not counted: two judged, one wrong.
  assert.deepStrictEqual(fb[1], { kana: 'あめです', judged: 2, hits: 1, missed: ['あ'], status: 'miss' });
});

test('phraseFeedback: a phrase with nothing judged is unclear', () => {
  const phrases = [{ kana: 'ねこが', start: 0, end: 3 }];
  const fb = phraseFeedback(phrases, [mora('ね', 'unclear'), mora('こ', 'unclear'), mora('が', 'hit', false)]);
  assert.strictEqual(fb[0].status, 'unclear');
  assert.strictEqual(fb[0].judged, 0);
});

test('phraseFeedback: spans past the summary and missing input are tolerated', () => {
  const fb = phraseFeedback([{ kana: 'えきは', start: 0, end: 6 }], [mora('え', 'hit'), null, mora('き', 'hit')]);
  assert.strictEqual(fb[0].judged, 2);
  assert.strictEqual(fb[0].status, 'good');
  assert.deepStrictEqual(phraseFeedback(null, []), []);
});

test('phraseSummary: right phrases out of the judged ones', () => {
  const head = phraseSummary([
    { status: 'good' }, { status: 'miss' }, { status: 'unclear' }, { status: 'good' },
  ]);
  assert.deepStrictEqual(head, {
    ja: 'アクセント句 2/3 正しい',
    en: '2 of 3 accent phrases right',
    all: false,
  });
  assert.strictEqual(phraseSummary([{ status: 'good' }, { status: 'good' }]).all, true);
});

test('phraseSummary: nothing judged is no headline', () => {
  assert.strictEqual(phraseSummary([]), null);
  assert.strictEqual(phraseSummary([{ status: 'unclear' }]), null);
});

test('snapSpeed: nearest offered rate, 1.0 for nonsense', () => {
  const speeds = [0.5, 0.75, 1.0];
  assert.strictEqual(snapSpeed(0.75, speeds), 0.75);
  assert.strictEqual(snapSpeed('1.25', speeds), 1.0, 'a saved 1.25, no longer offered');
  assert.strictEqual(snapSpeed(0.8, speeds), 0.75);
  assert.strictEqual(snapSpeed(2, speeds), 1.0);
  assert.strictEqual(snapSpeed(0.1, speeds), 0.5);
  [undefined, null, 'fast', NaN, 0, -1].forEach((v) => assert.strictEqual(snapSpeed(v, speeds), 1.0, String(v)));
});

console.log(`\nspeaking-sentence-test: ${passed} passed`);

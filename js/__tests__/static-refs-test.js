// Tests for js/static-refs.js: keys, URLs, speed scaling and the voice and
// range choice. Fetches are faked; the real files are browser-verified.
//
//   node js/__tests__/static-refs-test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const StaticRefs = require(path.join(__dirname, '..', 'static-refs.js'));

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`ok   ${name}`); })
    .catch((err) => { console.log(`FAIL ${name}: ${err.message}`); process.exitCode = 1; });
}

const neko = { word: '猫', reading: 'ねこ', accentNum: 1, pos: 'other' };
const taberu = { word: '食べる', reading: 'たべる', accentNum: 2, pos: 'verb' };

function moras(kana, start = 0.1, len = 0.1) {
  return kana.map((k, i) => ({
    kana: k, start_s: start + i * len, vowel_start_s: start + i * len + 0.03,
    end_s: start + (i + 1) * len, rel_semitones: i, devoiced: false,
  }));
}

const detail = {
  key: 'ねこ.1.desu',
  voices: {
    female: { reading: 'ねこ', speed: 1, duration_s: 0.6, style_id: 10005, moras: moras(['ね', 'こ', 'で', 'す']) },
    male: { reading: 'ねこ', speed: 1, duration_s: 0.7, style_id: 10001, moras: moras(['ね', 'こ', 'で', 'す'], 0.1, 0.12) },
  },
  range: { female: [[1, 2, 3, null], [1, 3, 2, null]], male: [[0, 1, 2, null]] },
  devoiced: [],
};

function fakeFetch(map) {
  return (url) => Promise.resolve(url in map
    ? { ok: true, json: () => Promise.resolve(map[url]) }
    : { ok: false, json: () => Promise.resolve(null) });
}

(async () => {
  await test('keys match tools/build-references.py: reading.accent.frame', () => {
    assert.strictEqual(StaticRefs.keyFor(neko), 'ねこ.1.desu');
    assert.strictEqual(StaticRefs.keyFor(taberu), 'たべる.2.koto');
    assert.strictEqual(StaticRefs.keyFor({ reading: 'おおきな', accentNum: 1, pos: 'prenominal' }), 'おおきな.1.koto');
  });

  await test('audio URLs pick the voice folder and encode the key', () => {
    assert.strictEqual(StaticRefs.audioUrl(neko, 'male', 1),
      'data/refs/audio/m/' + encodeURIComponent('ねこ.1.desu') + '_1.0.mp3');
    assert.ok(StaticRefs.audioUrl(neko, 'female').startsWith('data/refs/audio/f/'));
    assert.ok(StaticRefs.audioUrl(neko, 'anything').startsWith('data/refs/audio/f/'), 'unknown falls back to female');
  });

  await test('every offered speed of every word and sentence has a stored clip', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..', '..');
    const SentenceRefs = require('../sentence-refs.js');
    const { SPEEDS } = require('../karaoke.js');
    const words = JSON.parse(fs.readFileSync(path.join(root, 'data/words.json'), 'utf8'));
    const { sentences } = JSON.parse(fs.readFileSync(path.join(root, 'data/sentences/manifest.json'), 'utf8'));
    const urls = [];
    for (const speed of SPEEDS) {
      for (const gender of StaticRefs.GENDERS) {
        words.forEach((w) => {
          urls.push(StaticRefs.audioUrl(w, gender, speed));
          urls.push(StaticRefs.audioUrl(StaticRefs.bare(w), gender, speed));
        });
        sentences.forEach((s) => urls.push(SentenceRefs.audioUrl(s, gender, speed)));
      }
    }
    const missing = urls.filter((u) => !fs.existsSync(path.join(root, decodeURIComponent(u))));
    assert.deepStrictEqual(missing.slice(0, 5), [], missing.length + ' clips missing');
  });

  await test('a slower speed stretches every time and keeps the pitch', () => {
    const slow = StaticRefs.scaleReference(detail.voices.female, 0.5);
    assert.strictEqual(slow.speed, 0.5);
    assert.ok(Math.abs(slow.moras[1].start_s - 0.4) < 1e-9);
    assert.ok(Math.abs(slow.moras[1].vowel_start_s - 0.46) < 1e-9);
    assert.ok(Math.abs(slow.duration_s - 1.2) < 1e-9);
    assert.strictEqual(slow.moras[1].rel_semitones, 1);
    assert.strictEqual(detail.voices.female.moras[1].start_s, 0.2, 'the source is not mutated');
  });

  await test('the voice heard and the range voices are chosen independently', () => {
    const ref = StaticRefs.fromDetail(detail, 'female', 'male', 1);
    assert.strictEqual(ref.style_id, 10005);
    assert.deepStrictEqual(ref.range_rels, detail.range.male);
    const other = StaticRefs.fromDetail(detail, 'male', 'female', 1);
    assert.strictEqual(other.style_id, 10001);
    assert.strictEqual(other.range_rels.length, 2);
  });

  await test('load() reads the manifest, and a missing one is a quiet false', async () => {
    const manifest = { version: 1, devoiced: { 'たべる.2.koto': [] , 'すき.2.desu': [0] } };
    assert.strictEqual(await StaticRefs.load(fakeFetch({ 'data/refs/manifest.json': manifest })), true);
    assert.strictEqual(StaticRefs.hasDevoicing({ reading: 'すき', accentNum: 2, pos: 'other' }), true);
    assert.deepStrictEqual(StaticRefs.devoicedIndices({ reading: 'すき', accentNum: 2, pos: 'other' }), [0]);
    assert.strictEqual(StaticRefs.hasDevoicing(neko), false);
    assert.strictEqual(await StaticRefs.load(fakeFetch({})), false);
    assert.strictEqual(StaticRefs.state.available, false);
    assert.strictEqual(StaticRefs.devoicedIndices(neko), null, 'unknown without a manifest');
  });

  await test('detail() fetches once per word and scales to the speed', async () => {
    let calls = 0;
    const get = (url) => { calls++; return fakeFetch({ ['data/refs/detail/' + encodeURIComponent('ねこ.1.desu') + '.json']: detail })(url); };
    const a = await StaticRefs.detail(neko, 'female', 'female', 1.2, get);
    const b = await StaticRefs.detail(neko, 'male', 'male', 1.0, get);
    assert.strictEqual(calls, 1);
    assert.strictEqual(a.speed, 1.2);
    assert.strictEqual(b.style_id, 10001);
    await assert.rejects(StaticRefs.detail(taberu, 'female', 'female', 1, fakeFetch({})));
  });

  await test('bare() reads the word-alone files, never the sentence ones', async () => {
    const word = StaticRefs.bare(taberu);
    assert.strictEqual(StaticRefs.keyFor(word), 'たべる.2.word');
    assert.strictEqual(StaticRefs.audioUrl(word, 'male', 0.5),
      'data/refs/audio/m/' + encodeURIComponent('たべる.2.word') + '_0.5.mp3');
    StaticRefs._setManifest({ version: 1, devoiced: { 'たべる.2.koto': [2] } });
    assert.strictEqual(StaticRefs.hasDevoicing(taberu), true);
    assert.strictEqual(StaticRefs.hasDevoicing(word), false);
    StaticRefs._setManifest(null);
  });

  await test('the range leaves out RANGE_EXCLUDED voices (10007) when the manifest names the voices', () => {
    const six = { range: { female: [[0, 1], [0, 0.2], [0, 2], [0, 3], [0, 4], [0, 5]], male: [[0, 2], [0, 3], [0, 4]] } };
    StaticRefs._setManifest(null);
    assert.strictEqual(StaticRefs.rangeRels(six, 'female').length, 6, 'without voice ids the rows are used as they are');
    StaticRefs._setManifest({ version: 1, groups: { female: [10005, 10007, 10004, 10003, 10008, 10006], male: [10001, 10000, 10002] }, devoiced: {} });
    const female = StaticRefs.rangeRels(six, 'female');
    assert.strictEqual(female.length, 5);
    assert.ok(!female.some((row) => row[1] === 0.2), '10007 (the second row) is gone');
    assert.strictEqual(StaticRefs.rangeRels(six, 'male').length, 3, 'no male voice is excluded');
    const twice = { range: { female: six.range.female.concat(six.range.female) } };
    const both = StaticRefs.rangeRels(twice, 'female');
    assert.strictEqual(both.length, 10, 'a word-alone reference: each voice twice, 10007 out both times');
    assert.ok(!both.some((row) => row[1] === 0.2));
    assert.deepStrictEqual(StaticRefs.RANGE_EXCLUDED, [10007]);
    StaticRefs._setManifest(null);
  });

  // VOICEVOX plans an impossible pitch for a few words (つく, ちち and つき in the
  // male voice once shipped with つ at 1-51 Hz) and then whispers the mora, so
  // the learner hears no accent. server/agents/pitch.py mends them at build time.
  await test('no voice the learner hears ships with an impossible pitch', () => {
    const wrong = [];
    ['refs', 'sentences'].forEach((set) => {
      const dir = path.join(__dirname, '..', '..', 'data', set, 'detail');
      fs.readdirSync(dir).forEach((file) => {
        const { voices } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        Object.keys(voices).forEach((gender) => voices[gender].moras.forEach((m) => {
          if (m.is_scored && m.rel_semitones !== null && Math.abs(m.rel_semitones) > 14) wrong.push(`${file} ${gender} ${m.kana} ${m.rel_semitones}`);
        }));
      });
    });
    assert.deepStrictEqual(wrong, []);
  });

  console.log(`\nstatic-refs-test: ${passed} passed`);
})();

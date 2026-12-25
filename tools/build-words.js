#!/usr/bin/env node
// Builds data/words.json for onchou: the intersection of the Kanjium
// pitch-accent database with kotoba's curated vocab.
//
// Usage:
//   node tools/build-words.js                # rebuild from every input
//   node tools/build-words.js --extra-only   # keep words.json, only add the
//                                            # words extra-words.json has and it lacks
// Then run tools/annotate-pos.py, and tools/build-references.py for the audio.
//
// Inputs (read from disk, not fetched at runtime):
//   - vendor/kanji-data/compounds/accents_kanjium.txt
//       Each line: word<TAB>reading<TAB>accentNum[,accentNum...]
//   - ../kotoba/data/words/*.json  (sibling checkout)
//       Flat arrays of {word, reading, meaning, frequencyRank, ...}.
//
//   - tools/extra-words.json
//       Hand-picked words, grouped by what they practise (geminate っ, long
//       vowels) and chosen to cover all four accent types. Each accentNum
//       must be the first one Kanjium lists for that reading, or the build stops.
//
// jed's data/words/*.json was considered too (per the original design
// spec) but turned out to be an essentially-unfiltered JMdict dump rather
// than a curated list, so unioning it in made the intersection almost a
// no-op (107k of ~108k Kanjium entries). kotoba's vocab alone carries
// frequencyRank and reads like an actual study list, so it's used alone
// here — see the 2026-09-05 follow-up note in the design spec.
//
// Output: data/words.json, a flat array of {word, reading, accentNum}.
//
// This script is run manually at data-build time; it is never loaded by
// the browser (see sw.js / index.html, which only reference data/words.json).

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KANJIUM_PATH = path.join(ROOT, 'vendor/kanji-data/compounds/accents_kanjium.txt');
const KOTOBA_WORDS_DIR = path.join(ROOT, '..', 'kotoba', 'data', 'words');
const EXTRA_PATH = path.join(__dirname, 'extra-words.json');
const OUT_PATH = path.join(ROOT, 'data', 'words.json');

// Separator used to build "word+reading" set keys. Tab is safe (it's the
// accents_kanjium.txt field delimiter, so it can never appear inside a
// word/reading value), unlike a space, which could in principle collide.
const SEP = '\t';

// --- Pure logic (exported for tests) --------------------------------------

// Parses accents_kanjium.txt content into {word, reading, accentNum} records.
// accentNum is a comma-separated list in the source; only the first value
// is kept for v1.
function parseKanjium(text) {
  const out = [];
  const lines = text.split('\n');
  for (const line of lines) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [word, reading, accentField] = parts;
    if (!word || !reading || !accentField) continue;
    const first = accentField.split(',')[0].trim();
    const accentNum = parseInt(first, 10);
    if (Number.isNaN(accentNum)) continue;
    out.push({ word, reading, accentNum });
  }
  return out;
}

// Builds a Set of "word reading" keys from kotoba's flat word-array
// shape: [{word, reading, ...}, ...].
function kotobaPairsFromEntries(entries) {
  const pairs = new Set();
  for (const e of entries) {
    if (e && e.word && e.reading) pairs.add(e.word + SEP + e.reading);
  }
  return pairs;
}

// Builds a Set of "word reading" keys from jed's per-seq-id shape:
// {seqId: {k: [{t: ...}], r: [{t: ...}], ...}, ...}. Every k x r
// combination present is a candidate pair. When k is empty (kana-only
// entries), the reading itself is used as the word.
function jedPairsFromEntries(entriesById) {
  const pairs = new Set();
  for (const id of Object.keys(entriesById)) {
    const entry = entriesById[id];
    const kanjiForms = (entry.k || []).map((k) => k.t).filter(Boolean);
    const readings = (entry.r || []).map((r) => r.t).filter(Boolean);
    if (readings.length === 0) continue;
    if (kanjiForms.length === 0) {
      for (const reading of readings) {
        pairs.add(reading + SEP + reading);
      }
    } else {
      for (const word of kanjiForms) {
        for (const reading of readings) {
          pairs.add(word + SEP + reading);
        }
      }
    }
  }
  return pairs;
}

// Intersects Kanjium records against the union of the kotoba/jed vocab
// pair sets, keeping {word, reading, accentNum} for every match.
function intersectWords(kanjiumRecords, vocabPairSets) {
  const union = new Set();
  for (const s of vocabPairSets) {
    for (const p of s) union.add(p);
  }
  const seen = new Set();
  const out = [];
  for (const rec of kanjiumRecords) {
    const key = rec.word + SEP + rec.reading;
    if (union.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push({ word: rec.word, reading: rec.reading, accentNum: rec.accentNum });
    }
  }
  return out;
}

// Reading -> Set of the first accentNum of every Kanjium record with it. Unlike
// parseKanjium this keeps records with an empty reading (katakana words, whose
// surface is the reading).
function kanjiumAccents(text) {
  const byReading = new Map();
  for (const line of text.split('\n')) {
    const [word, reading, accents] = line.split('\t');
    const accentNum = parseInt(accents, 10);
    if (!word || Number.isNaN(accentNum)) continue;
    const key = reading || word;
    if (!byReading.has(key)) byReading.set(key, new Set());
    byReading.get(key).add(accentNum);
  }
  return byReading;
}

// Appends the extra words `words` does not have yet (same word and reading).
// Throws on an accent Kanjium does not support, so a typo cannot ship.
function addExtraWords(words, extraGroups, accents) {
  const seen = new Set(words.map((w) => w.word + SEP + w.reading));
  const out = words.slice();
  for (const { word, reading, accentNum } of Object.values(extraGroups).flat()) {
    const known = accents.get(reading);
    if (!known || !known.has(accentNum)) {
      throw new Error(`extra-words.json: Kanjium does not list ${word} (${reading}) with accent ${accentNum}`);
    }
    const key = word + SEP + reading;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ word, reading, accentNum });
  }
  return out;
}

module.exports = {
  kanjiumAccents,
  addExtraWords,
  parseKanjium,
  kotobaPairsFromEntries,
  jedPairsFromEntries,
  intersectWords,
};

// --- CLI runner (file I/O; not exercised by tests) -------------------------

function readJSON(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function main() {
  const kanjiumText = fs.readFileSync(KANJIUM_PATH, 'utf8');
  const extraWords = readJSON(EXTRA_PATH);
  const accents = kanjiumAccents(kanjiumText);

  if (process.argv.includes('--extra-only')) {
    const current = readJSON(OUT_PATH);
    const result = addExtraWords(current, extraWords, accents);
    fs.writeFileSync(OUT_PATH, JSON.stringify(result), 'utf8');
    console.log(`Added ${result.length - current.length} words; ${result.length} in total.`);
    return;
  }

  const kanjiumRecords = parseKanjium(kanjiumText);

  const vocabPairSets = [];

  const kotobaFiles = fs.existsSync(KOTOBA_WORDS_DIR)
    ? fs.readdirSync(KOTOBA_WORDS_DIR).filter((f) => f.endsWith('.json'))
    : [];
  for (const f of kotobaFiles) {
    const entries = readJSON(path.join(KOTOBA_WORDS_DIR, f));
    vocabPairSets.push(kotobaPairsFromEntries(entries));
  }

  console.log(`Read ${kanjiumRecords.length} Kanjium records.`);
  console.log(`Read ${kotobaFiles.length} kotoba word files.`);

  const result = addExtraWords(
    intersectWords(kanjiumRecords, vocabPairSets), extraWords, accents);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(result), 'utf8');

  console.log(`Wrote ${result.length} entries to ${path.relative(ROOT, OUT_PATH)}`);
  console.log('Example entries:', JSON.stringify(result.slice(0, 5), null, 2));
}

if (require.main === module) {
  main();
}

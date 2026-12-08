// sentence-refs.js -- the speaking session's pre-generated sentence references.
//
// tools/build-sentences.py renders every sentence in data/sentences.json
// with the VOICEVOX Nemo engine and commits the result under
// data/sentences/, in the same shape as the word references (see
// js/static-refs.js), so js/karaoke.js scores a sentence exactly as it
// scores a word:
//
//   data/sentences/manifest.json        the sentence list: id, text, en,
//                                       phrases [{kana, drop}], moras, level
//   data/sentences/audio/{f,m}/<id>.mp3 the two heard voices
//   data/sentences/detail/<id>.json     { voices, range, devoiced, phrases }
//
// Only speed 1.0 is rendered; other speeds play the same clip at a
// pitch-preserving playbackRate, with the timeline divided to match
// (StaticRefs.scaleReference).
//
// UMD-style global (SentenceRefs) so the pure helpers are Node-testable.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./static-refs.js'));
  else root.SentenceRefs = factory(root.StaticRefs);
})(typeof self !== 'undefined' ? self : this, function (StaticRefs) {
  'use strict';

  var BASE = 'data/sentences/';
  var LEVELS = ['short', 'medium', 'long'];

  var state = { manifest: null, available: false, base: BASE };
  var details = {};

  function genderOf(value) {
    return value === 'male' ? 'male' : 'female';
  }

  // `base` is where data/sentences/ is relative to the page: the speaking
  // page lives one folder down, so it passes '../data/sentences/'.
  function load(base, fetchImpl) {
    if (base) state.base = base;
    var get = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!get) return Promise.resolve(false);
    return get(state.base + 'manifest.json')
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (manifest) {
        state.manifest = manifest && manifest.version && Array.isArray(manifest.sentences) ? manifest : null;
        state.available = !!state.manifest;
        return state.available;
      })
      .catch(function () {
        state.available = false;
        return false;
      });
  }

  function sentences() {
    return state.manifest ? state.manifest.sentences : [];
  }

  // Sentences of one level ('short' / 'medium' / 'long'), or all of them.
  function byLevel(list, level) {
    if (!level || level === 'all') return list.slice();
    return list.filter(function (s) { return s.level === level; });
  }

  // A random sentence from `list`, never `exclude` (compared by id) unless it
  // is the only one there is. `rng` is injectable for tests.
  function pick(list, exclude, rng) {
    if (!list.length) return null;
    var random = rng || Math.random;
    var pool = exclude && list.length > 1
      ? list.filter(function (s) { return s.id !== exclude.id; })
      : list;
    return pool[Math.floor(random() * pool.length) % pool.length];
  }

  function audioUrl(sentence, gender) {
    return state.base + 'audio/' + genderOf(gender).charAt(0) + '/' + encodeURIComponent(sentence.id) + '.mp3';
  }

  function rawDetail(sentence, fetchImpl) {
    var id = sentence.id;
    if (!details[id]) {
      var get = fetchImpl || fetch;
      details[id] = get(state.base + 'detail/' + encodeURIComponent(id) + '.json')
        .then(function (res) {
          if (!res.ok) throw new Error('no reference for ' + id);
          return res.json();
        })
        .catch(function (err) {
          delete details[id];
          throw err;
        });
    }
    return details[id];
  }

  // The range voices' pitch plans for `gender`, minus the voices the word
  // drill also leaves out (StaticRefs.RANGE_EXCLUDED).
  function rangeRels(detail, gender) {
    var rows = detail.range && detail.range[gender];
    if (!rows) return null;
    var ids = state.manifest && state.manifest.groups && state.manifest.groups[gender];
    if (!ids || ids.length !== rows.length) return rows;
    var excluded = (StaticRefs && StaticRefs.RANGE_EXCLUDED) || [];
    var kept = rows.filter(function (row, i) { return excluded.indexOf(ids[i]) === -1; });
    return kept.length ? kept : null;
  }

  // The reference js/karaoke.js reads: the heard voice's morae scaled to
  // `speed`, the range of the learner's gender, and the phrase spans.
  function fromDetail(detail, voiceGender, learnerGender, speed) {
    var heard = detail.voices[genderOf(voiceGender)];
    if (!heard) throw new Error('reference has no ' + voiceGender + ' voice');
    var reference = StaticRefs.scaleReference(heard, speed);
    reference.range_rels = rangeRels(detail, genderOf(learnerGender));
    reference.devoiced_word_moras = detail.devoiced || [];
    reference.phrases = detail.phrases || [];
    return reference;
  }

  function detail(sentence, voiceGender, learnerGender, speed, fetchImpl) {
    return rawDetail(sentence, fetchImpl).then(function (raw) {
      return fromDetail(raw, voiceGender, learnerGender, speed);
    });
  }

  return {
    LEVELS: LEVELS,
    state: state,
    load: load,
    sentences: sentences,
    byLevel: byLevel,
    pick: pick,
    audioUrl: audioUrl,
    detail: detail,
    fromDetail: fromDetail,
    rangeRels: rangeRels,
    _setManifest: function (manifest) {
      state.manifest = manifest;
      state.available = !!manifest;
    },
  };
});

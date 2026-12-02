// static-refs.js -- pre-generated VOICEVOX references, served as static files.
//
// tools/build-references.py renders every word once with the VOICEVOX Nemo
// engine and commits the result under data/refs/. This module is how the
// browser reads it, so the natural-voice reference, the pitch-accent mode and the
// same-gender pitch range all work on a static host (GitHub Pages) with no
// server at all.
//
// Per word key `<reading>.<accentNum>.<frame>` (frame `desu` / `koto`):
//   data/refs/audio/f/<key>.mp3, data/refs/audio/m/<key>.mp3
//   data/refs/detail/<key>.json  { voices: { female, male }, range: { female,
//                                  male }, devoiced: [word mora index, ...] }
// and data/refs/manifest.json, which also lists every word with devoicing.
//
// Only speed 1.0 is rendered. Slower and faster speech is the same audio at a
// pitch-preserving playbackRate, so the timeline is scaled here to match --
// VOICEVOX's own speedScale divides every length by the speed the same way.
//
// Exposed as a UMD-style global (StaticRefs) so the pure helpers can be
// required from Node tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StaticRefs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var BASE = 'data/refs/';
  // Same frames as server/accent.py's FRAMES and js/coach.js.
  var FRAMES = { verb: 'こと', prenominal: 'こと', other: 'です' };
  var FRAME_KEYS = { 'です': 'desu', 'こと': 'koto' };
  var GENDERS = ['female', 'male'];
  // Voices left out of the pitch range a learner is judged against (they can
  // still be heard). Nemo 10007 is a markedly soft voice -- its largest pitch
  // step is ~2 st against 3.4-4.9 st for the other female voices -- and its
  // steps pulled the range's edge to "no movement": with it, a flat reading
  // passed the direction rule far more often. Without it (2026-12-02, full
  // vocabulary leave-one-voice-out): flat readings caught 51% -> 59% in the
  // browser, AUC flat 0.67 -> 0.72, for +2 points of correct readings
  // flagged. Same list as server/voices.py's RANGE_EXCLUDED_STYLE_IDS.
  var RANGE_EXCLUDED = [10007];

  var state = { manifest: null, available: false };
  var details = {};

  function frameFor(word) {
    return FRAMES[word && word.pos] || FRAMES.other;
  }

  // Must match word_key() in tools/build-references.py.
  function keyFor(word) {
    return word.reading + '.' + word.accentNum + '.' + FRAME_KEYS[frameFor(word)];
  }

  function genderOf(value) {
    return value === 'male' ? 'male' : 'female';
  }

  // Resolves true once the manifest loads. A missing data/refs/ (an older
  // checkout, or a build that was never run) is a normal false, not an
  // error: the app then falls back to the browser voice exactly as before.
  function load(fetchImpl) {
    var get = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!get) return Promise.resolve(false);
    return get(BASE + 'manifest.json')
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (manifest) {
        state.manifest = manifest && manifest.version ? manifest : null;
        state.available = !!state.manifest;
        return state.available;
      })
      .catch(function () {
        state.available = false;
        return false;
      });
  }

  function audioUrl(word, gender) {
    return BASE + 'audio/' + genderOf(gender).charAt(0) + '/' + encodeURIComponent(keyFor(word)) + '.mp3';
  }

  function rawDetail(word, fetchImpl) {
    var key = keyFor(word);
    if (!details[key]) {
      var get = fetchImpl || fetch;
      details[key] = get(BASE + 'detail/' + encodeURIComponent(key) + '.json')
        .then(function (res) {
          if (!res.ok) throw new Error('no reference for ' + word.reading);
          return res.json();
        })
        .catch(function (err) {
          delete details[key];   // a transient failure may be retried
          throw err;
        });
    }
    return details[key];
  }

  // A reference rendered at 1.0x, as heard at `speed`: every time divided by
  // the speed, the pitch untouched.
  function scaleReference(reference, speed) {
    var s = speed > 0 ? speed : 1;
    var out = {};
    Object.keys(reference).forEach(function (k) { out[k] = reference[k]; });
    out.speed = s;
    out.duration_s = reference.duration_s / s;
    out.moras = reference.moras.map(function (m) {
      var copy = {};
      Object.keys(m).forEach(function (k) { copy[k] = m[k]; });
      copy.start_s = m.start_s / s;
      copy.end_s = m.end_s / s;
      if (m.vowel_start_s != null) copy.vowel_start_s = m.vowel_start_s / s;
      return copy;
    });
    return out;
  }

  // The reference for the pitch-accent mode and the target diagram, in the shape
  // /api/reference/detail returns, plus `range_rels`: the pitch plan of
  // every voice of the LEARNER's gender, which js/karaoke.js judges each
  // pitch step against. The voice heard and the learner's own voice type are
  // independent choices, so a man can practise against a female model voice
  // and still be judged against how men say the word.
  function fromDetail(detail, voiceGender, learnerGender, speed) {
    var heard = detail.voices[genderOf(voiceGender)];
    if (!heard) throw new Error('reference has no ' + voiceGender + ' voice');
    var reference = scaleReference(heard, speed);
    reference.range_rels = rangeRels(detail, genderOf(learnerGender));
    reference.devoiced_word_moras = detail.devoiced || [];
    return reference;
  }

  // The range voices' pitch plans for `gender`, without RANGE_EXCLUDED. The
  // rows follow manifest.groups[gender]; without the manifest's voice ids the
  // rows are used as they are.
  function rangeRels(detail, gender) {
    var rows = detail.range && detail.range[gender];
    if (!rows) return null;
    var ids = state.manifest && state.manifest.groups && state.manifest.groups[gender];
    if (!ids || ids.length !== rows.length) return rows;
    var kept = rows.filter(function (row, i) { return RANGE_EXCLUDED.indexOf(ids[i]) === -1; });
    return kept.length ? kept : null;
  }

  function detail(word, voiceGender, learnerGender, speed, fetchImpl) {
    return rawDetail(word, fetchImpl).then(function (raw) {
      return fromDetail(raw, voiceGender, learnerGender, speed);
    });
  }

  // The reference cut down to the word alone, for practice without the
  // carrier frame (助詞つき練習 off): its first `wordMoraCount` morae, the
  // pitch range of each voice cut the same way, and `audio_end_s`, where the
  // word ends in the clip -- the caller stops playback there. Times stay as
  // they are (still on the clip's clock, scaled or not), so the timeline and
  // the audio keep matching. Null when the reference is shorter than the word.
  function wordOnly(reference, wordMoraCount) {
    var n = wordMoraCount;
    if (!reference || !reference.moras || !(n > 0) || reference.moras.length < n) return null;
    var out = {};
    Object.keys(reference).forEach(function (k) { out[k] = reference[k]; });
    out.moras = reference.moras.slice(0, n);
    out.audio_end_s = out.moras[n - 1].end_s;
    out.duration_s = out.audio_end_s;
    out.scored_moras = n;
    out.word_only = true;
    if (reference.carrier_text != null) out.carrier_text = reference.reading;
    if (Array.isArray(reference.range_rels)) {
      out.range_rels = reference.range_rels.map(function (v) {
        return Array.isArray(v) ? v.slice(0, n) : v;
      });
    }
    if (Array.isArray(reference.devoiced_word_moras)) {
      out.devoiced_word_moras = reference.devoiced_word_moras.filter(function (i) { return i < n; });
    }
    return out;
  }

  // Word-mora indices that the reference devoices, or null when unknown.
  function devoicedIndices(word) {
    if (!state.manifest || !word) return null;
    return state.manifest.devoiced[keyFor(word)] || [];
  }

  function hasDevoicing(word) {
    var idx = devoicedIndices(word);
    return !!(idx && idx.length);
  }

  return {
    GENDERS: GENDERS,
    state: state,
    load: load,
    keyFor: keyFor,
    frameFor: frameFor,
    audioUrl: audioUrl,
    detail: detail,
    fromDetail: fromDetail,
    scaleReference: scaleReference,
    wordOnly: wordOnly,
    rangeRels: rangeRels,
    RANGE_EXCLUDED: RANGE_EXCLUDED,
    devoicedIndices: devoicedIndices,
    hasDevoicing: hasDevoicing,
    // Test hook: seed the manifest without a fetch.
    _setManifest: function (manifest) {
      state.manifest = manifest;
      state.available = !!manifest;
    },
  };
});

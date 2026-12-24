// karaoke.js -- the pitch-accent practice mode: the learner reads the carrier
// sentence's hiragana off a moving lyric line while their live pitch is drawn
// against the reference's per-mora pitch bars, each hop turning the bar it
// lands on green (within tolerance) or red (outside it).
//
// The reference comes from the coach's /api/reference/detail: per-mora
// timing, devoicing and the pitch the engine actually rendered
// (rel_semitones, relative to the reference's own median). So the mode only
// exists when the coach does -- a browser voice reports no timing at all.
//
// Split like js/pitch-contour.js: the timeline and scorer are pure and
// Node-tested (js/__tests__/karaoke-test.js); createView() is a thin canvas
// and DOM renderer left to manual verification.
//
// Timeline, in seconds, with t = 0 where the reference starts speaking:
//
//   mic open:   |-- count-in --|-m-|====== speech ======|-m-|
//   recording:                 |-m-|====== speech ======|-m-|
//   bar t:      -countIn-m     -m  0                    span span+m
//
// The bar and the recording are the reference's speech region plus a small
// margin m either side (BASE_BAR_MARGIN_S, 0.2 s at 1.0x).
// The mic opens at the count-in but nothing is kept until the cursor enters
// the bar (PitchDetect's preRollMs): count-in audio is neither judged nor
// sent. It used to be both, and the mic's own start-up click in it was
// tracked as voice, read as the learner's start, and shifted the whole take.
// The timing tolerance (early/late, alignment shift) is separate from the
// bar and still applies.
//
// The time bar runs from -m to span+m: "zero minus the margin" to "the
// TTS audio's end plus the margin". Every tolerance is a duration, so each one
// scales with 1/speed. A learner practising at 0.75x is speaking every mora
// 1.33x longer, and holding them to the 1.0x slack would penalise exactly
// the slowed-down practice the speed setting exists for.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Karaoke = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The speeds the settings panel offers. The server snaps any speed to a
  // 0.05 grid and accepts 0.25-2.0; these four are all on that grid.
  var SPEEDS = [0.5, 0.75, 1.0, 1.25];

  // Timing tolerance either side of the reference speech, at 1.0x: how early
  // or late a start may be before it is called early/late, and how far the
  // final alignment may shift the take.
  var BASE_TOLERANCE_S = 0.2;
  // How far the time bar -- and so the recording -- extends either side of
  // the reference speech, at 1.0x (scaled by 1/speed like every duration).
  // Small: the bar is essentially the speech region, with just enough either
  // side that a slightly early start or a trailing last mora is not cut off.
  // (It was the tolerance, which recorded and showed 0.5 s on each side.)
  var BASE_BAR_MARGIN_S = 0.2;
  // An onset this close to the bar's opening is voice that was already there
  // when recording began. ~3 tracker hops; the onset is back-dated to the
  // first hop of its run, so a voice present from the start lands in the
  // first one. Kept well under the margin so a start inside it is not early.
  var EARLY_EDGE_S = 0.03;
  // How far a hop may sit from its mora's window and still be judged against
  // it. Learners rarely land a mora boundary to within one 10 ms hop, and a
  // frame scored against the neighbouring mora's pitch would flash red on
  // speech that was actually right.
  var BASE_SLACK_S = 0.12;
  // ...but never more than this share of the mora itself. A fixed 120 ms is
  // most of a short mora, and a hop that may be judged against its
  // neighbour's pitch for most of its length lets a flat contour score green
  // across a real step -- which is the one error this mode exists to show.
  var MAX_SLACK_SHARE = 0.35;
  // Same number as the server's MATCH_TOLERANCE_SEMITONES, so a hop that is
  // green here is a mora the server would also call matched.
  var PITCH_TOLERANCE_ST = 2.0;
  // Direction rule, on top of the voices' span (stepRange). Where every
  // voice moves the same way by at least DIRECTION_AGREE_ST, the learner's
  // step must go that way by at least DIRECTION_MIN_ST, whatever the
  // tolerance would allow. Without it, one soft voice (Nemo 10007 rises only
  // 0.5 st into the た of いたみ) pulled the span's edge near zero, and the
  // 2.0 st tolerance then let a completely flat reading pass every step of
  // 51% of the female sentences (1% of the male). Measured leave-one-voice-
  // out on the shipped pitch plans: flat now passes 3%, and correct plans
  // flagged went from 3.7% to 10.6% (female) and 4.6% to 9.5% (male).
  // Same numbers as the server's DIRECTION_*_SEMITONES.
  var DIRECTION_AGREE_ST = 0.5;
  var DIRECTION_MIN_ST = 0.3;
  // A count-in before the bar starts, because 0.5 s of lead-in is not enough
  // time to look from the Record button to the first syllable. It always
  // runs at the 1.0x pace, whatever the speech rate: it only gives the
  // learner time to get ready, and at 0.5x a speed-scaled count-in took 3 s.
  var COUNT_IN_BEATS = 3;
  var BASE_BEAT_S = 0.5;
  // Share of a mora's scored hops that must be green for its lyric to turn
  // green. Not 100%: the first hops of a voiced mora are often the pitch
  // still gliding out of the previous one. Only for the hop-by-hop pass; a
  // take is judged on one pitch per mora (verdicts() in createScorer), and by
  // this where a mora has no step to judge.
  var MORA_HIT_RATIO = 0.6;
  // How late in a mora its pitch is read when the finished take is judged:
  // accent pitch movements are realised a little after the mora they belong
  // to. Same 20 ms as js/mora-segment.js's PEAK_DELAY_MS, and like it a
  // property of speech, so it does not scale with the practice speed.
  var PITCH_DELAY_S = 0.02;
  // ...but at most this share of the mora's voiced part: a 54 ms ん read 20 ms
  // late is half the next mora.
  var MAX_DELAY_SHARE = 0.25;
  // The whole-phrase check (phraseVerdict): how much closer, in semitones
  // rms, the take must be to its own accent than to every other accent for a
  // step outside the voices' range to be let through, and how much closer to
  // another accent for the phrase to be wrong even with every step in range.
  // Chosen on one half of the words, checked on the other half and on human
  // speech; see docs/superpowers/specs/2026-12-24-onchou-pitch-verdict-design.md.
  var ACCENT_FORGIVE_ST = 0.25;
  var ACCENT_CONVICT_ST = 1.25;
  // Two accents whose shapes differ by less than this on the morae heard
  // cannot be told apart there (heiban and odaka without the mora after the
  // word, or a take that stopped early), so neither speaks against the other.
  var ACCENT_DISTINCT_ST = 0.5;
  // The average step into a mora, in semitones, by where it stands to the
  // accent: the shapes the other accents of a phrase are given. Means over
  // every word of data/refs/, both genders, without Nemo 10007.
  var STEP_ST = {
    rise: 3.8,      // into the 2nd mora, when the 1st is not accented
    level: -1.3,    // before the fall, or in a word with none
    first: 0.9,     // into the mora after an accented 1st: the fall comes late
    fall: -2.4,     // into the mora after any other accented one
    drop: -5.5,     // the mora after that, where most of the fall is heard
    low: -3.0,      // everything later
  };
  // A pitch plan further than this from its own median is the engine's value
  // for a mora it left nearly voiceless (つ of つく: -72 st), not a pitch.
  var MAX_PLAN_ST = 15;
  // Hops that only count once enough of them have been heard. Fewer than this
  // inside a mora means "not enough voice to judge", not a miss.
  var MIN_MORA_FRAMES = 3;
  // A mora with fewer judged hops than that is UNJUDGED rather than wrong
  // when the learner evidently spoke it: at least MIN_MORA_FRAMES of its hops
  // (pitched or not) within VOICE_GATE_DB of the take's loudest voiced hop.
  // The tracker drops glides, the second half of long vowels and ん below its
  // confidence gate, and calling those morae wrong flagged 75% of correct male
  // readings. A mora the take never reached is quiet there, so it stays a
  // miss: "stopped after one syllable" must not read 100%. 20 dB, not
  // js/mora-segment.js's 15: a creaky final mora is quieter than the rest of
  // the word, and at 15 dB it stayed a miss on correct readings (correct
  // flagged 21.6% vs 20.2% at 20 dB and 20.0% at 25 dB, women, 2,800 TTS
  // takes). A room's noise floor sits well below 20 dB under speech. Frames
  // without `db` (older callers) are never sounded, which keeps the old rule.
  var VOICE_GATE_DB = 20;
  // Consecutive voiced hops that mark the start of speech. One stray voiced
  // hop in the count-in (a cough, a chair) must not read as starting early.
  var ONSET_RUN = 3;
  // ...give or take this many unvoiced hops among them, after the first two:
  // the tracker drops hops in a vowel as short as つ's in つき, and a take must
  // not start a mora late for it. A single hop before a gap is still stray, as
  // in the murmur before ま or ご.
  var ONSET_GAPS = 1;
  // Pace difference (as a fraction) below which the final alignment only
  // shifts the take instead of also stretching it. See finalMap().
  var MIN_STRETCH = 0.15;
  // A hop further than this from the take's own median pitch is a tracker
  // error (a subharmonic at a vowel's onset, a consonant burst), not speech:
  // Japanese accent steps are a few semitones. Dropped before the final
  // alignment, so it can neither set the detected start nor anchor a step.
  // 10, not 7: the low morae of a man's word sit up to 9 st under its median,
  // and dropping them left the fall to be read off the glide into it.
  var OUTLIER_ST = 10;
  // The same for a hop this far from the voiced hops around it (SPIKE_HOPS
  // either side): an octave jump the wider limit above would let through.
  var SPIKE_ST = 6;
  var SPIKE_HOPS = 3;
  // The learner's pitch is smoothed before it is judged: a Gaussian over
  // this many seconds, on voiced hops only (voicing itself is never changed,
  // so a whispered mora stays whispered). Same 20 ms as the server's
  // analyze.SMOOTH_SIGMA_S, measured there to trim cross-voice false alarms
  // slightly without blunting a real drop; 40 ms blurred drops and was worse.
  var SMOOTH_SIGMA_S = 0.02;

  // OpenJTalk consonants with no voicing, so the tracker hears nothing until
  // the vowel.
  var VOICELESS = ['k', 'ky', 's', 'sh', 't', 'ts', 'ch', 'h', 'hy', 'f', 'p', 'py', 'cl'];

  function isVoiceless(consonant) {
    return !!consonant && VOICELESS.indexOf(consonant) !== -1;
  }

  // Whether Tokyo speech may whisper this mora: i or u between two voiceless
  // consonants.
  function isWhisperable(mora, next) {
    return (mora.vowel === 'i' || mora.vowel === 'u') && isVoiceless(mora.consonant) && isVoiceless(next.consonant);
  }

  function speedOf(speed) {
    var value = Number(speed);
    return isFinite(value) && value > 0 ? value : 1.0;
  }

  function toleranceFor(speed) { return BASE_TOLERANCE_S / speedOf(speed); }
  function slackFor(speed) { return BASE_SLACK_S / speedOf(speed); }
  // Takes the speed only to keep the call shape of the other *For helpers;
  // the count-in does not scale with it (see COUNT_IN_BEATS).
  function countInFor(speed) { return COUNT_IN_BEATS * BASE_BEAT_S; }

  function hzToSemitones(hz) {
    return 12 * Math.log2(hz / 100);
  }

  function round3(value) {
    return Math.round(value * 1000) / 1000;
  }

  // Builds the pitch-accent timeline from the server's Reference JSON. The
  // reference's times are already scaled for its speed by the server, so
  // only the tolerances are derived here.
  function buildTimeline(reference, speed) {
    if (!reference || !reference.moras || !reference.moras.length) return null;
    var s = speedOf(speed != null ? speed : reference.speed);
    var origin = reference.moras[0].start_s;
    var moras = reference.moras.map(function (m, index) {
      var rel = (m.devoiced || m.rel_semitones == null) ? null : m.rel_semitones;
      // Where voicing begins in this mora: at its start when the consonant
      // is voiced (or absent), at its vowel when the consonant is voiceless
      // -- the tracker cannot hear た's t, only its a.
      var voicelessOnset = isVoiceless(m.consonant);
      var vowelStart = m.vowel_start_s != null ? m.vowel_start_s : m.start_s;
      return {
        index: index,
        kana: m.kana,
        start: m.start_s - origin,
        end: m.end_s - origin,
        voiceStart: (voicelessOnset ? vowelStart : m.start_s) - origin,
        rel: rel,
        devoiced: !!m.devoiced,
        // A pause (、) inside a sentence (js/speaking-sentence.js): never scored, and
        // drawn as a gap rather than as a devoiced mora's outline.
        pause: m.vowel === 'pau',
        // Three roles (2026-11-22, the "middle option"):
        //   the word          judged (green/red) and COUNTED
        //   the mora after it judged (green/red), NOT counted -- it is the
        //                     only place heiban and odaka differ, and where
        //                     the engine often lands a word's drop, so not
        //                     judging it hid 40% of wrong accents
        //   the rest of frame never judged, always shown correct ('given')
        // So たまごです reads out of 3, while a wrong drop into で still shows.
        scored: m.is_scored !== false,
        counted: m.is_scored !== false && !m.is_particle,
        particle: !!m.is_particle,
      };
    });
    // The level a mora with no pitch (devoiced, or っ) is drawn at: the last
    // pitched mora before it, or -- when it comes first, like the し of
    // しけん -- the next one. Its dashed outline and any voice heard on it
    // are both drawn here, so the two always line up.
    moras.forEach(function (m, i) {
      if (m.rel != null) return;
      for (var b = i - 1; b >= 0; b--) if (moras[b].rel != null) { m.outlineLevel = moras[b].rel; return; }
      for (var a = i + 1; a < moras.length; a++) if (moras[a].rel != null) { m.outlineLevel = moras[a].rel; return; }
      m.outlineLevel = 0;
    });
    // Where a mora with no pitch (devoiced, or っ) is judged for voice. A
    // devoiced vowel is only 22-57 ms long in the references, shorter than
    // the next mora's slack, so voice on it used to be judged as an early
    // next mora and was never flagged. Now:
    //   silentStart..end         its vowel. Silence here is the evidence it
    //                            was whispered. Its consonant is voiceless
    //                            for everyone, so it says nothing either way.
    //   end..silentEnd           the first half of the next consonant, which
    //                            is voiceless too (that is what devoices the
    //                            vowel). A vowel said aloud runs on into it,
    //                            so voice here counts against the mora, but
    //                            silence is no evidence: everyone is silent.
    // Voice anywhere in silentStart..silentEnd belongs to this mora, never to
    // a neighbour's slack.
    moras.forEach(function (m, i) {
      if (m.rel != null) return;
      var next = i + 1 < moras.length ? Math.max(m.end, moras[i + 1].voiceStart) : m.end;
      m.silentStart = Math.min(m.voiceStart, m.end);
      m.silentEnd = m.end + (next - m.end) / 2;
    });
    var span = moras[moras.length - 1].end;
    // Where voicing should stop: the end of the last mora that carries pitch.
    // A final devoiced mora (the す of です) is whispered, so the live tracker
    // never hears it, and comparing the learner's last voiced hop with the
    // sentence end would call every correct です "too fast".
    var voicedEnd = span;
    for (var v = moras.length - 1; v >= 0; v--) {
      if (moras[v].rel != null) { voicedEnd = moras[v].end; break; }
    }
    var voiceStart = 0;
    // Where voicing would start if a devoiced word mora before the first
    // pitched one were said aloud -- the し of しけん. A learner who voices it
    // starts there, not at voiceStart; aligning that onset to voiceStart
    // would slide the voiced し onto け and hide the very error the red dots
    // exist to show. See expectedOnset() in createScorer.
    var voicedDevoicedStart = null;
    for (var f = 0; f < moras.length; f++) {
      if (moras[f].rel != null) { voiceStart = moras[f].voiceStart; break; }
      if (voicedDevoicedStart === null && moras[f].scored) voicedDevoicedStart = moras[f].voiceStart;
    }
    // The other way round: where voicing starts for a learner who whispers a
    // first mora the reference says aloud. An i or u between voiceless
    // consonants (つ of つき) is whispered by many Tokyo speakers, whatever
    // the reference voice does. They start on the next mora with a pitch, and
    // taking that for the first one judged every mora against the one before.
    // Only a word's very first mora: two in a row are not whispered.
    var whisperedStart = null;
    if (moras.length > 1 && moras[0].rel != null && moras[0].scored && isWhisperable(reference.moras[0], reference.moras[1])) {
      for (var w = 1; w < moras.length && whisperedStart === null; w++) {
        if (moras[w].rel != null) whisperedStart = moras[w].voiceStart;
      }
    }
    var tolerance = toleranceFor(s);
    var countIn = countInFor(s);
    var margin = BASE_BAR_MARGIN_S / s;

    var rels = moras.filter(function (m) { return m.rel != null; }).map(function (m) { return m.rel; });
    var lo = rels.length ? Math.min.apply(null, rels) : -3;
    var hi = rels.length ? Math.max.apply(null, rels) : 3;
    // Headroom for the tolerance band plus room to show a miss above or
    // below it; a range that only just fits the bars would clip every red
    // hop to the edge, which hides how far off it was.
    var pad = PITCH_TOLERANCE_ST + 3;

    // The pitch plans of every reference voice of the learner's gender
    // (js/static-refs.js), one array per voice, masked to the morae this
    // timeline gives a pitch. Each step is judged against the span of steps
    // those voices produce rather than against the one voice heard -- two
    // natural voices shape the same accent differently, and judging against
    // only one flagged correct speech far too often. See the design doc's
    // "Judging against a range of same-gender voices".
    var voiceRels = null;
    if (Array.isArray(reference.range_rels) && reference.range_rels.length) {
      voiceRels = reference.range_rels
        .filter(function (v) { return Array.isArray(v) && v.length >= moras.length; })
        .map(function (v) {
          return moras.map(function (m, i) {
            return m.rel == null || v[i] == null || Math.abs(v[i]) > MAX_PLAN_ST ? null : v[i];
          });
        });
      if (!voiceRels.length) voiceRels = null;
    }

    return {
      speed: s,
      tolerance: tolerance,
      slack: slackFor(s),
      // The count-in runs before the recording starts: the caller passes it
      // to PitchDetect as preRollMs, so recording time 0 is the bar's start.
      countIn: countIn,
      beat: countIn / COUNT_IN_BEATS,
      // Where reference speech is cued, in recording seconds. Sent to the
      // server as karaokeLeadInS (plus the recorder's own start offset).
      leadIn: margin,
      span: span,
      voiceStart: voiceStart,
      voicedDevoicedStart: voicedDevoicedStart,
      whisperedStart: whisperedStart,
      voicedEnd: voicedEnd,
      barStart: -margin,
      barEnd: span + margin,
      // Length of the recording, count-in excluded.
      totalS: margin + span + margin,
      moras: moras,
      range: { min: lo - pad, max: hi + pad },
      voiceRels: voiceRels,
      phrases: accentPhrases(reference, moras),
      text: moras.map(function (m) { return m.kana; }).join(''),
    };
  }

  // The accent phrases to check as a whole: [{ start, end, moras, accent }],
  // `end` exclusive. A sentence lists its own; a word is one phrase, with the
  // judged mora after it (the only place heiban and odaka differ) included in
  // start..end but not in `moras`. Empty when the accent is unknown.
  function accentPhrases(reference, moras) {
    var known = function (accent, n) { return accent >= 0 && accent <= n && accent === Math.floor(accent); };
    if (Array.isArray(reference.phrases)) {
      return reference.phrases.filter(function (p) {
        return p && p.start >= 0 && p.end <= moras.length && p.end - p.start >= 2
          && typeof p.accent === 'number' && known(p.accent, p.end - p.start);
      }).map(function (p) {
        return { start: p.start, end: p.end, moras: p.end - p.start, accent: p.accent };
      });
    }
    var word = moras.filter(function (m) { return m.counted; }).length;
    if (typeof reference.accent_num !== 'number' || word < 1 || !known(reference.accent_num, word)) return [];
    return [{
      start: 0, end: word + (moras[word] && moras[word].scored ? 1 : 0),
      moras: word, accent: reference.accent_num,
    }];
  }

  // The average contour of a phrase of `length` morae with this accent, in
  // semitones from its first mora.
  function accentShape(length, accent) {
    var shape = [0];
    for (var i = 1; i < length; i++) {
      var step;
      if (accent === 0 || i < accent) step = i === 1 ? STEP_ST.rise : STEP_ST.level;
      else if (i === accent) step = accent === 1 ? STEP_ST.first : STEP_ST.fall;
      else step = i === accent + 1 ? STEP_ST.drop : STEP_ST.low;
      shape.push(shape[i - 1] + step);
    }
    return shape;
  }

  // How far two contours are apart once each is taken from its own mean, over
  // the morae listed in `at`: the rms and the largest difference. Null when
  // either lacks a value there.
  function shapeDistance(a, b, at) {
    var diffs = [];
    for (var i = 0; i < at.length; i++) {
      if (a[at[i]] == null || b[at[i]] == null) return null;
      diffs.push(a[at[i]] - b[at[i]]);
    }
    var mean = diffs.reduce(function (sum, d) { return sum + d; }, 0) / diffs.length;
    var squares = 0;
    var max = 0;
    diffs.forEach(function (d) {
      squares += (d - mean) * (d - mean);
      max = Math.max(max, Math.abs(d - mean));
    });
    return { rms: Math.sqrt(squares / diffs.length), max: max };
  }

  // How much further the take is from its own accent than from the nearest
  // other one, in semitones: negative when its own accent fits best. `levels`
  // is the learner's pitch per mora of the timeline (null where unknown). Its
  // own accent is every reference voice's plan of this very phrase; the others
  // are the average shapes, plus a flat reading. Null when nothing can be told
  // apart on the morae heard.
  function accentMargin(timeline, phrase, levels) {
    var at = [];
    for (var i = phrase.start; i < phrase.end; i++) {
      if (levels[i] != null && timeline.moras[i].rel != null) at.push(i);
    }
    if (at.length < 2) return null;
    var own = Infinity;
    [timeline.moras.map(function (m) { return m.rel; })].concat(timeline.voiceRels || []).forEach(function (plan) {
      var d = shapeDistance(levels, plan, at);
      if (d && d.rms < own) own = d.rms;
    });
    var length = phrase.end - phrase.start;
    var place = function (shape) {
      var out = [];
      shape.forEach(function (v, k) { out[phrase.start + k] = v; });
      return out;
    };
    var target = place(accentShape(length, phrase.accent));
    var others = [target.map(function () { return 0; })];
    for (var a = 0; a <= phrase.moras; a++) if (a !== phrase.accent) others.push(place(accentShape(length, a)));
    var nearest = Infinity;
    others.forEach(function (shape) {
      if (shapeDistance(shape, target, at).max < ACCENT_DISTINCT_ST) return;
      nearest = Math.min(nearest, shapeDistance(levels, shape, at).rms);
    });
    return isFinite(own) && isFinite(nearest) ? own - nearest : null;
  }

  // [lowest, highest] step from mora `from` to mora `to` across the reference
  // voices, always including the heard voice's own step. Null without a range.
  function stepRange(timeline, from, to) {
    var a = timeline.moras[from];
    var b = timeline.moras[to];
    if (!timeline.voiceRels || a.rel == null || b.rel == null) return null;
    var lo = b.rel - a.rel;
    var hi = lo;
    timeline.voiceRels.forEach(function (v) {
      if (v[from] == null || v[to] == null) return;
      var step = v[to] - v[from];
      if (step < lo) lo = step;
      if (step > hi) hi = step;
    });
    return [lo, hi];
  }

  // How far the learner's `step` is from the voices' `span` ([lo, hi], from
  // stepRange), signed: 0 inside the span, else the distance to the nearer
  // edge. Where every voice agrees on the direction (DIRECTION_AGREE_ST), a
  // step that does not go that way by DIRECTION_MIN_ST is a miss: it is
  // placed just past the tolerance on the side it should have moved to, so
  // the sign still says which way to go.
  function stepDeviation(step, span) {
    var miss = directionMiss(step, span);
    if (miss !== null) return miss;
    return step - Math.max(span[0], Math.min(span[1], step));
  }

  // The deviation of a step against the direction every voice agrees on,
  // or null when the direction rule does not apply or is met.
  function directionMiss(step, span) {
    if (span[0] >= DIRECTION_AGREE_ST && step < DIRECTION_MIN_ST) {
      return step - DIRECTION_MIN_ST - PITCH_TOLERANCE_ST;
    }
    if (span[1] <= -DIRECTION_AGREE_ST && step > -DIRECTION_MIN_ST) {
      return step + DIRECTION_MIN_ST + PITCH_TOLERANCE_ST;
    }
    return null;
  }

  // Gaussian smoothing of a take's voiced hops, in semitones. Unvoiced hops
  // stay unvoiced and voiced ones stay voiced; only the pitch of each voiced
  // hop is replaced by the weighted mean of its voiced neighbours, so a
  // single jittery hop cannot flip a mora between green and red.
  function smoothFrames(frames, sigmaS) {
    var sigma = sigmaS != null ? sigmaS : SMOOTH_SIGMA_S;
    if (!(sigma > 0)) return frames;
    var voiced = [];
    frames.forEach(function (f, i) {
      if (f.hz > 0) voiced.push({ i: i, t: f.tMs / 1000, st: hzToSemitones(f.hz) });
    });
    if (voiced.length < 3) return frames;
    var reach = 3 * sigma;
    var out = frames.slice();
    var lo = 0;
    for (var k = 0; k < voiced.length; k++) {
      var t = voiced[k].t;
      while (voiced[lo].t < t - reach) lo++;
      var sum = 0;
      var weight = 0;
      for (var j = lo; j < voiced.length && voiced[j].t <= t + reach; j++) {
        var d = (voiced[j].t - t) / sigma;
        var w = Math.exp(-0.5 * d * d);
        sum += w * voiced[j].st;
        weight += w;
      }
      var st = sum / weight;
      out[voiced[k].i] = { tMs: frames[voiced[k].i].tMs, hz: 100 * Math.pow(2, st / 12), db: frames[voiced[k].i].db };
    }
    return out;
  }

  function median(values) {
    if (!values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // The mora whose own window holds t (no slack), or null.
  function moraAt(timeline, t) {
    for (var i = 0; i < timeline.moras.length; i++) {
      var m = timeline.moras[i];
      if (t >= m.start && t < m.end) return m;
    }
    return null;
  }

  // Scored moras with a pitch target whose slack-widened window holds t.
  // The rest of the carrier frame (the す of です, the と of こと) is drawn
  // but never judged: it is there so the sentence sounds natural, and the
  // server does not score it either.
  function candidatesAt(timeline, t) {
    var out = [];
    for (var i = 0; i < timeline.moras.length; i++) {
      var m = timeline.moras[i];
      if (m.rel == null || !m.scored) continue;
      var slack = Math.min(timeline.slack, MAX_SLACK_SHARE * (m.end - m.start));
      if (t >= m.start - slack && t < m.end + slack) out.push(m);
    }
    return out;
  }

  // The scored mora with no pitch whose silent window holds t, or null.
  function silentAt(timeline, t) {
    for (var i = 0; i < timeline.moras.length; i++) {
      var m = timeline.moras[i];
      if (m.rel != null || !m.scored) continue;
      if (t >= m.silentStart && t < m.silentEnd) return m;
    }
    return null;
  }

  // Whether a reading has voice at t (reference time). `reading` is how its
  // first mora is said: as the reference says it ('same'), 'aloud' where the
  // reference whispers it, as a learner who voices the し of しけん, or
  // 'whispered' where the reference says it aloud, the つ of つき.
  function voicedInReading(timeline, t, reading) {
    var beforePitch = true;
    for (var i = 0; i < timeline.moras.length; i++) {
      var m = timeline.moras[i];
      if (m.rel != null) beforePitch = false;
      if (t < m.voiceStart || t >= m.end) continue;
      if (m.rel != null) return !(reading === 'whispered' && i === 0);
      return reading === 'aloud' && beforePitch && m.scored;
    }
    return false;
  }

  // Undo octave errors, the classic failure of every YIN-family tracker on a
  // creaky or breathy voice: a jump of ~12 st against the target is a tracker
  // error, not a pitch-accent error, because Japanese accent steps are a few
  // semitones. Singing games fold the same way for the same reason.
  function foldOctave(diff) {
    while (diff > 9) diff -= 12;
    while (diff < -9) diff += 12;
    return diff;
  }

  // createScorer(timeline) -> { push(frame), summary(), frames }
  //
  // push() takes one capture frame { tMs, hz } on the RECORDING clock and
  // returns the judged frame:
  //   { t, hz, st, mapped, status, moraIndex }
  // where status is one of
  //   'hit'      within PITCH_TOLERANCE_ST of a reference bar
  //   'miss'     voiced over a bar, but outside tolerance
  //   'voiced'   voiced on a word mora that should be silent (devoiced, っ):
  //              drawn red on its dashed outline
  //   'idle'     voiced inside the time bar with no bar to judge against
  //              (a gap, or a devoiced mora, which carries no pitch)
  //   'out'      outside the time bar altogether (count-in, after the end)
  //   'unvoiced' no pitch in this hop
  //
  // What is judged is the STEP into each mora, not its level -- the same
  // choice the server makes, for the same reason. Matching levels needs an
  // offset between the two voices, and any offset estimated from the take
  // itself (a running median, say) lands between the two halves of a real
  // drop: measured in the browser, a completely flat reading of a 4-semitone
  // fall sat exactly +-2 st from both bars and scored 100%. A step is immune
  // to the offset, and pitch accent is a pattern of steps anyway.
  //
  // So a hop in mora k is compared with the learner's own level on the last
  // earlier mora that carries pitch (the running median of the hops heard
  // there), plus the reference's step between the two. A devoiced mora in
  // between is skipped on both sides, as the server's _deltas does. The first
  // pitched mora has nothing before it; it is judged against a running
  // offset, which only places it -- it cannot fail on its own.
  //
  // Judging is done on the REFERENCE's timeline, after aligning the take to
  // it -- the same thing the coach does (a linear stretch, then DTW) before it
  // compares anything. Without it, a correct reading started 0.15 s late
  // (well inside the timing tolerance, and normal for someone reading along)
  // put every hop over the previous mora's bar and scored 1 of 4 in the
  // browser, while the coach scored the same take 4 of 4. Live, the bars are
  // shifted by the learner's measured start once it is known; at the end the
  // take is re-judged with its start AND end mapped onto the reference's, so
  // a slightly slow or fast reading is not mistaken for a wrong pitch.
  // Timing itself is still judged on the raw times, by timingIssue().
  //
  // opts.map (used internally for that final pass) fixes the raw -> reference
  // time mapping instead of deriving it live.
  function createScorer(timeline, opts) {
    opts = opts || {};
    var fixedMap = typeof opts.map === 'function' ? opts.map : null;
    var inputs = [];
    var offsets = [];
    var frames = [];
    // hits/misses: judged hops on a mora with pitch. quiet/loud: unvoiced and
    // voiced hops on a scored mora with none (devoiced, or the silence of っ),
    // which is right when it is kept quiet.
    // seen: every hop inside a silent mora's window, voiced or not, to tell
    // a mora the take reached from one it never got to.
    // unpitched: the level (dB) of each hop inside a pitched mora that the
    // tracker gave no pitch, to tell "spoken but not pitched" from "not reached".
    var perMora = timeline.moras.map(function () { return { hits: 0, misses: 0, quiet: 0, loud: 0, seen: 0, unpitched: [] }; });
    // The loudest voiced hop so far, in dB: the reference for VOICE_GATE_DB.
    var maxDb = null;
    // Voiced semitone values heard inside each mora's own window.
    var heard = timeline.moras.map(function () { return []; });
    // The same, read PITCH_DELAY_S late: what the finished take is judged on.
    var levels = timeline.moras.map(function () { return []; });
    // Raw times of the latest voiced hops, and the unvoiced ones among them.
    var run = [];
    var runGaps = 0;
    var onset = null;
    var lastVoiced = null;

    // The learner's level on the last pitched mora before `index` that has
    // been heard enough to have one, with the reference's level there.
    function anchorBefore(index) {
      for (var j = index - 1; j >= 0; j--) {
        var m = timeline.moras[j];
        if (m.rel == null) continue;
        if (heard[j].length >= MIN_MORA_FRAMES) return { level: median(heard[j]), rel: m.rel, index: j };
        // A pitched mora the learner did not voice breaks the chain: the step
        // would be measured across a mora they skipped.
        return null;
      }
      return null;
    }

    // Signed distance, in semitones, between this hop and where the learner
    // should be on mora m. `inside` is the mora the hop actually falls in.
    // When the slack offers the NEXT mora as a candidate, the anchor must
    // still come from before `inside`: anchoring on `inside` itself compares
    // the hop with its own mora, which a flat contour always passes -- in
    // testing that turned half of every missed drop green.
    function deviation(st, m, inside) {
      var from = inside != null ? Math.min(m.index, inside) : m.index;
      var anchor = anchorBefore(from);
      if (anchor) {
        var span = stepRange(timeline, anchor.index, m.index);
        if (span) {
          // Inside the span the voices produce is no error; outside it, the
          // distance to the nearer edge -- and a step against the direction
          // every voice agrees on is wrong (stepDeviation).
          var step = st - anchor.level;
          var against = directionMiss(foldOctave(step), span);
          if (against !== null) return against;
          return foldOctave(step - Math.max(span[0], Math.min(span[1], step)));
        }
        return foldOctave(st - (anchor.level + (m.rel - anchor.rel)));
      }
      var offset = offsets.length ? median(offsets) : st - m.rel;
      return foldOctave(st - offset - m.rel);
    }

    function clampTol(value) {
      return Math.max(-timeline.tolerance, Math.min(timeline.tolerance, value));
    }

    // Where in the reference the learner's onset should be aligned to.
    // Normally the first voiced sound (timeline.voiceStart). But whether a
    // first mora like し is whispered varies, and the learner need not do as
    // the reference does. Saying a whispered one aloud, they start on it
    // (timeline.voicedDevoicedStart); whispering one the reference voices,
    // they start on the next (timeline.whisperedStart). These are mostly
    // about 0.1 s from voiceStart in the references, so picking whichever is
    // nearest the onset flipped on ordinary timing error. A voiced し
    // started 50 ms late was slid onto け, so every mora was judged against
    // the next one's bar and し itself was never judged. Instead, each
    // reading is tried on the take's voicing (`source`, raw frames), and the
    // one whose voiced and silent stretches fit best wins. A voiced し leaves
    // a gap at け's k, where a whispered one has voice. Nearest onset breaks
    // a tie, e.g. while too little of the take has been heard.
    function expectedOnset(start, source) {
      var readings = [{ name: 'same', at: timeline.voiceStart }];
      if (timeline.voicedDevoicedStart != null) readings.push({ name: 'aloud', at: timeline.voicedDevoicedStart });
      if (timeline.whisperedStart != null) readings.push({ name: 'whispered', at: timeline.whisperedStart });
      if (readings.length === 1 || start === null) return timeline.voiceStart;
      // The same raw stretch for all: from the onset, as long as the longest
      // of the readings.
      var length = timeline.voicedEnd - Math.min.apply(null, readings.map(function (r) { return r.at; }));
      var heardIn = (source || inputs).filter(function (f) {
        var rawT = f.tMs / 1000 - timeline.leadIn;
        return rawT >= start && rawT < start + length;
      });
      readings.forEach(function (r) {
        var shift = clampTol(start - r.at);
        r.cost = heardIn.filter(function (f) {
          return (f.hz > 0) !== voicedInReading(timeline, f.tMs / 1000 - timeline.leadIn - shift, r.name);
        }).length;
      });
      return readings.reduce(function (best, r) {
        if (r.cost !== best.cost) return r.cost < best.cost ? r : best;
        return Math.abs(start - r.at) < Math.abs(start - best.at) ? r : best;
      }).at;
    }

    function toReference(rawT) {
      if (fixedMap) return fixedMap(rawT);
      if (onset === null) return rawT;
      return rawT - clampTol(onset - expectedOnset(onset));
    }

    function push(frame) {
      inputs.push(frame);
      var rawT = frame.tMs / 1000 - timeline.leadIn;
      // Drawn and judged on the reference's timeline; see above.
      var judged = { t: rawT, rawT: rawT, hz: frame.hz, st: null, mapped: null, status: 'unvoiced', moraIndex: null };

      if (frame.hz == null || !(frame.hz > 0)) {
        runGaps += 1;
        if (runGaps > ONSET_GAPS || run.length < 2) run = [];
        if (rawT >= timeline.barStart && rawT <= timeline.barEnd) {
          judged.t = toReference(rawT);
          var silentIn = silentAt(timeline, judged.t);
          if (silentIn) {
            perMora[silentIn.index].seen += 1;
            if (judged.t < silentIn.end) perMora[silentIn.index].quiet += 1;
          } else if (typeof frame.db === 'number' && isFinite(frame.db)) {
            var spoken = moraAt(timeline, judged.t);
            if (spoken && spoken.rel != null && spoken.scored) perMora[spoken.index].unpitched.push(frame.db);
          }
        }
        frames.push(judged);
        return judged;
      }

      var st = hzToSemitones(frame.hz);
      judged.st = st;
      if (typeof frame.db === 'number' && isFinite(frame.db) && (maxDb === null || frame.db > maxDb)) maxDb = frame.db;

      if (onset === null) {
        if (!run.length) runGaps = 0;
        run.push(rawT);
        // Back-date to the first hop of the run, which is where speech began.
        if (run.length >= ONSET_RUN) onset = run[0];
      }
      lastVoiced = rawT;

      // The bar is real time: outside it is outside it, however aligned.
      if (rawT < timeline.barStart || rawT > timeline.barEnd) {
        frames.push(judged);
        judged.status = 'out';
        return judged;
      }
      var t = toReference(rawT);
      judged.t = t;

      var exact = moraAt(timeline, t);
      var silent = silentAt(timeline, t);
      if (silent) {
        // Voice on a word mora that should carry none -- a devoiced vowel
        // said aloud, or sound through the silence of っ. That is the
        // error, so it is drawn red on the mora's dashed outline rather
        // than left as an invisible gap, and never handed to a neighbour's
        // slack. Its height is the outline's: the point is that there was
        // voice at all, not what pitch it had.
        judged.status = 'voiced';
        judged.mapped = silent.outlineLevel;
        judged.moraIndex = silent.index;
        perMora[silent.index].loud += 1;
        perMora[silent.index].seen += 1;
        frames.push(judged);
        return judged;
      }
      timeline.moras.forEach(function (m) {
        if (m.rel == null) return;
        var delay = Math.min(PITCH_DELAY_S, MAX_DELAY_SHARE * (m.end - m.voiceStart));
        if (t >= m.voiceStart + delay && t < m.end + delay) levels[m.index].push(st);
      });
      var candidates = candidatesAt(timeline, t);
      if (!candidates.length) {
        if (exact && !exact.scored && exact.rel != null) {
          // Unscored frame mora: placed against its bar so the learner sees
          // the whole sentence's shape, but with no verdict either way.
          judged.status = 'context';
          judged.mapped = exact.rel + deviation(st, exact, exact.index);
        } else if (exact && exact.scored && exact.rel == null) {
          // Voice in the consonant of a mora with no pitch, before its
          // silent window: drawn and counted the same way.
          judged.status = 'voiced';
          judged.mapped = exact.outlineLevel;
          perMora[exact.index].loud += 1;
          perMora[exact.index].seen += 1;
        } else {
          judged.status = 'idle';
        }
        judged.moraIndex = exact ? exact.index : null;
        frames.push(judged);
        return judged;
      }

      var best = null;
      var bestDiff = Infinity;
      candidates.forEach(function (m) {
        var diff = deviation(st, m, exact ? exact.index : null);
        if (Math.abs(diff) < Math.abs(bestDiff)) { bestDiff = diff; best = m; }
      });

      // Attribute the hop to the mora it is actually inside when that mora
      // has a target, so a slack-matched hop does not inflate a neighbour.
      // Never an unscored frame mora: a hop just inside で that the slack
      // matched against the word's last mora belongs to that mora, or it
      // would paint red on a bar that is always treated as correct.
      var owner = (exact && exact.rel != null && exact.scored) ? exact : best;
      var ownerDiff = owner === best ? bestDiff : deviation(st, owner, exact ? exact.index : null);
      var hit = Math.abs(bestDiff) <= PITCH_TOLERANCE_ST;

      if (exact && exact.rel != null && exact.scored) {
        heard[exact.index].push(st);
        offsets.push(st - exact.rel);
      }

      // Drawn where the hop sits relative to the bar it was judged against,
      // so "inside the bar" on screen is exactly "green".
      judged.mapped = owner.rel + ownerDiff;
      judged.status = hit ? 'hit' : 'miss';
      judged.moraIndex = owner.index;
      if (hit) perMora[owner.index].hits += 1;
      else perMora[owner.index].misses += 1;

      frames.push(judged);
      return judged;
    }

    // Every scored mora with a pitch target gets a verdict, including one the
    // learner never reached: too little voice there is a miss, not a mora
    // left out of the count. Leaving unreached morae out made a take stopped
    // after the first syllable read "100% (1/1)".
    // The carrier frame (です, こと) is always 'given': treated as correct,
    // shown green, never counted. Whatever the learner does on it is not
    // judged -- including the drop after the word, which is the only place
    // heiban and odaka differ, so the pitch-accent mode does not tell those two apart.
    // That is a deliberate choice (2026-11-22): a frame syllable can never
    // turn red, so it can never be a false alarm either.
    function moraStatus(counts, mora) {
      if (!mora.scored) return 'given';
      if (mora.rel == null) {
        // Devoiced, or っ: right when kept quiet, wrong when voiced, and a
        // miss when never reached -- it is still one of the word's morae.
        if (counts.seen < MIN_MORA_FRAMES) return 'miss';
        var heardHops = counts.quiet + counts.loud;
        return heardHops && counts.loud / heardHops >= 0.5 ? 'miss' : 'hit';
      }
      var total = counts.hits + counts.misses;
      if (total < MIN_MORA_FRAMES) return spokenUnpitched(counts, total) ? 'unclear' : 'miss';
      return counts.hits / total >= MORA_HIT_RATIO ? 'hit' : 'miss';
    }

    // The finished take's verdict on every mora. A mora's hops decide whether
    // it was said at all; whether it was RIGHT is decided on one pitch per
    // mora, its median, because a vote of hops was won by the glides at the
    // mora's edges and by hops the slack matched to a neighbour. At the same
    // rate of false alarms the median catches more wrong accents, and clearly
    // more flat readings. Then each accent phrase is looked at as a whole
    // (accentMargin):
    //   its own accent clearly fits best    a step outside the voices' range
    //                                       is a way of saying it, not an error
    //   another one, or flat, clearly does  it is wrong even though every step
    //                                       is within tolerance: the mora
    //                                       furthest off is marked
    // While a take is in progress (opts.live) only the first applies, so a
    // mora cannot turn red for a phrase that is not finished.
    function verdicts() {
      var level = levels.map(function (hops) { return hops.length >= MIN_MORA_FRAMES ? median(hops) : null; });
      var status = timeline.moras.map(function (mora, i) { return moraStatus(perMora[i], mora); });
      // How far each step is outside the voices' range, where it was judged.
      var off = {};
      var before = null;
      timeline.moras.forEach(function (mora, i) {
        if (mora.rel == null) return;
        var from = before;
        before = i;
        if (!mora.scored || perMora[i].hits + perMora[i].misses < MIN_MORA_FRAMES || level[i] === null) return;
        // Nothing before the first mora to step from: it cannot fail alone.
        if (from === null) { status[i] = 'hit'; return; }
        if (level[from] === null) return;
        var step = level[i] - level[from];
        var span = stepRange(timeline, from, i);
        off[i] = Math.abs(span ? stepDeviation(step, span) : step - (mora.rel - timeline.moras[from].rel));
        status[i] = off[i] <= PITCH_TOLERANCE_ST ? 'hit' : 'miss';
        // Inside the range every step is 0 off; the heard voice breaks the tie.
        off[i] += Math.abs(step - (mora.rel - timeline.moras[from].rel)) / 1000;
      });
      timeline.phrases.forEach(function (phrase) {
        var margin = accentMargin(timeline, phrase, level);
        if (margin === null) return;
        var judged = Object.keys(off).map(Number).filter(function (i) { return i >= phrase.start && i < phrase.end; });
        if (margin < -ACCENT_FORGIVE_ST) {
          // The step into the phrase from the one before it is not part of its
          // shape, so it keeps its own verdict.
          judged.forEach(function (i) { if (i > phrase.start) status[i] = 'hit'; });
        } else if (margin > ACCENT_CONVICT_ST && !opts.live) {
          var counted = judged.filter(function (i) { return i > phrase.start && timeline.moras[i].counted; });
          if (!counted.length || counted.some(function (i) { return status[i] === 'miss'; })) return;
          var worst = counted.reduce(function (a, b) { return off[b] > off[a] ? b : a; });
          status[worst] = 'miss';
        }
      });
      return status;
    }

    // Too few judged hops, but the learner evidently said this mora: enough
    // of its hops are within VOICE_GATE_DB of the take's loudest voiced hop.
    function spokenUnpitched(counts, judged) {
      if (maxDb === null) return false;
      var loud = counts.unpitched.filter(function (db) { return db >= maxDb - VOICE_GATE_DB; }).length;
      return judged + loud >= MIN_MORA_FRAMES;
    }

    // Same classification order as the server's pitch-accent timing check, on the
    // live frames: so the karaoke's own verdict and the coach's agree on
    // whether the learner was early, late, slow or fast. The onset comes
    // first because it is usually the cause: a start later than the
    // tolerance necessarily runs past the end of the bar, and "cut off"
    // would describe the symptom instead.
    function timingIssue(onsetS, endS, ranPastEnd) {
      var tol = timeline.tolerance;
      if (onsetS === null) return 'none';
      // Nothing before the bar is recorded, so with a margin before the
      // speech, voice already present when the bar opens -- within the first
      // few hops -- means the learner started before the bar, i.e. early.
      // With no margin the bar opens exactly where speech is due, so voice
      // there is on time and an early start cannot be told apart from it.
      if (onsetS < -tol) return 'early';
      if (timeline.leadIn > EARLY_EDGE_S && onsetS <= timeline.barStart + EARLY_EDGE_S) return 'early';
      if (onsetS > tol) return 'late';
      if (ranPastEnd) return 'cut_off';
      if (endS - timeline.voicedEnd > tol) return 'too_slow';
      if (endS - timeline.voicedEnd < -tol) return 'too_fast';
      return 'none';
    }

    // The final alignment: the learner's voiced span mapped onto the
    // reference's. Falls back to a start-only shift when the two spans are
    // too different to be the same sentence at a different pace (a take
    // stopped after one syllable must not be stretched over the whole bar).
    function finalMap(start, end, stretch, target) {
      if (start === null) return null;
      if (!stretch) {
        var only = clampTol(start - target);
        return function (rawT) { return rawT - only; };
      }
      var rawSpan = end - start;
      var refSpan = timeline.voicedEnd - target;
      var shift = clampTol(start - target);
      if (rawSpan > 0 && refSpan > 0) {
        var scale = refSpan / rawSpan;
        // Only a clear difference in pace is stretched. The end anchor is the
        // weaker of the two: a voice trails off at the end of a sentence, and
        // the tracker loses the last ~50 ms of it. On the engine's own たべること
        // that alone read as a 10% pace difference, and stretching by it
        // pushed こ out of its own window. Small differences are left to the
        // slack instead.
        if (Math.abs(scale - 1) > MIN_STRETCH && scale >= 0.67 && scale <= 1.5
            && Math.abs(start - target) <= timeline.tolerance) {
          return function (rawT) { return target + (rawT - start) * scale; };
        }
      }
      return function (rawT) { return rawT - shift; };
    }

    // The take with tracker errors removed: hops far from its median pitch.
    function cleanedInputs() {
      var sts = [];
      inputs.forEach(function (f) {
        var rawT = f.tMs / 1000 - timeline.leadIn;
        if (f.hz > 0 && rawT >= timeline.barStart && rawT <= timeline.barEnd) sts.push(hzToSemitones(f.hz));
      });
      var mid = median(sts);
      if (mid === null) return inputs;
      return smoothFrames(inputs.map(function (f, i) {
        if (!(f.hz > 0)) return f;
        var st = hzToSemitones(f.hz);
        var around = [];
        for (var k = Math.max(0, i - SPIKE_HOPS); k <= i + SPIKE_HOPS && k < inputs.length; k++) {
          if (inputs[k].hz > 0) around.push(hzToSemitones(inputs[k].hz));
        }
        if (Math.abs(st - mid) <= OUTLIER_ST && Math.abs(st - median(around)) <= SPIKE_ST) return f;
        return { tMs: f.tMs, hz: null, db: f.db };
      }));
    }

    // summary() judges the finished take. snapshot() is the same judgement
    // for a take still in progress: start-aligned only, because the end is
    // not known yet. The live view redraws from snapshots, so what turns
    // green or red while the learner speaks is what the final result says,
    // rather than a cruder live pass that disagreed with it -- in Chrome a
    // correct reading flashed two red syllables that the end-of-take
    // judgement then turned green.
    function summary() { return judge(true); }
    function snapshot() { return judge(false); }

    function judge(stretch) {
      if (!fixedMap) {
        // Re-derive the start and end from the cleaned take, then judge it
        // again on the reference's timeline.
        var cleaned = cleanedInputs();
        var probe = createScorer(timeline, { map: function (t) { return t; } });
        cleaned.forEach(function (frame) { probe.push(frame); });
        var bounds = probe.bounds();
        var target = expectedOnset(bounds.onset, cleaned);
        var map = finalMap(bounds.onset, bounds.lastVoiced, stretch, target);
        if (map) {
          var pass = createScorer(timeline, {
            map: map,
            live: !stretch,
            // A learner who whispers the first mora is heard this much after
            // they started.
            whispered: target === timeline.whisperedStart ? target - timeline.voiceStart : 0,
          });
          cleaned.forEach(function (frame) { pass.push(frame); });
          var result = pass.summary();
          result.frames = pass.frames;
          // The raw -> reference mapping the frames were drawn with, so the
          // view can put its cursor where the newest hop is drawn.
          result.map = map;
          return result;
        }
      }
      var hits = 0;
      var misses = 0;
      var status = verdicts();
      var moras = timeline.moras.map(function (mora, i) {
        var counts = perMora[i];
        // Hop totals over every judged mora (word + the mora after it), kept
        // for diagnostics; the score itself is per mora, below.
        if (mora.scored) { hits += counts.hits; misses += counts.misses; }
        return {
          index: i,
          kana: mora.kana,
          hits: counts.hits,
          misses: counts.misses,
          scored: mora.scored,
          counted: mora.counted,
          status: status[i],
        };
      });
      // The hops of a mora whose verdict is not the one most of them had are
      // drawn in the verdict's colour, at the height they were heard.
      frames.forEach(function (f) {
        if (f.status !== 'hit' && f.status !== 'miss') return;
        var verdict = status[f.moraIndex];
        if ((verdict === 'hit' || verdict === 'miss') && verdict !== moraStatus(perMora[f.moraIndex], timeline.moras[f.moraIndex])) f.status = verdict;
      });
      var scoredTotal = hits + misses;
      // The score is over ALL scored morae that carry pitch -- the word plus
      // the frame's first -- not over the hops that happened to be voiced.
      // Counting hops rewarded the long stretches a learner got right and
      // simply ignored morae they never reached, so a flat reading of a
      // falling word read ~80% and a take stopped after one syllable read
      // 100%. Devoiced morae have no pitch to judge and are left out.
      // Every scored mora is hit or miss, so this is always the word's mora
      // count: 2 of 3 right reads 2/3, never 2/2.
      // An unjudged ('unclear') mora is left out of the count entirely: it is
      // neither right nor wrong, and is reported separately.
      var judgedMoras = moras.filter(function (m) { return m.counted && m.status !== 'unclear'; });
      var unclearMoras = moras.filter(function (m) { return m.counted && m.status === 'unclear'; }).length;
      var moraHits = judgedMoras.filter(function (m) { return m.status === 'hit'; }).length;
      // The mora after the word: judged, not counted. Reported separately so
      // a wrong drop after the word is still said, without changing 3/3.
      var after = moras.filter(function (m) { return m.scored && !m.counted; })[0] || null;
      var anyVoice = frames.some(function (f) { return f.st !== null && f.status !== 'out'; });
      // Voice still present at the very end of the bar: the recording window
      // closed on speech. Same 60 ms margin the server uses.
      var ranPastEnd = lastVoiced !== null && lastVoiced >= timeline.barEnd - 0.06;
      var endS = lastVoiced;
      return {
        // Share of judged hops that were on target, kept for diagnostics.
        hitRatio: scoredTotal ? hits / scoredTotal : null,
        // Null only when nothing was voiced inside the bar at all: "no voice
        // detected" tells the learner more than a 0% would.
        score: anyVoice && judgedMoras.length
          ? Math.round((100 * moraHits) / judgedMoras.length) : null,
        hits: hits,
        misses: misses,
        moraHits: moraHits,
        moraTotal: judgedMoras.length,
        unclearMoras: unclearMoras,
        afterWord: after ? { kana: after.kana, status: after.status } : null,
        moras: moras,
        onsetS: onset === null ? null : round3(onset),
        endS: endS === null ? null : round3(endS),
        ranPastEnd: ranPastEnd,
        timing: timingIssue(onset === null ? null : onset - (opts.whispered || 0), endS, ranPastEnd),
        frames: frames,
      };
    }

    function bounds() {
      return { onset: onset, lastVoiced: lastVoiced };
    }

    // Per-mora status from the live hops alone, cheap enough to call on every
    // animation frame for the lyric colours. summary() re-judges the whole
    // take and is meant to be called once, at the end.
    function liveMoras() {
      return timeline.moras.map(function (mora, i) {
        return { index: i, status: moraStatus(perMora[i], mora) };
      });
    }

    return {
      push: push,
      summary: summary,
      snapshot: snapshot,
      frames: frames,
      bounds: bounds,
      liveMoras: liveMoras,
    };
  }

  // Short bilingual line for the karaoke's own result, shown above the
  // coach's verdict. The coach remains the authority on pitch accent; this
  // only reports what the learner watched happen.
  var TIMING_TEXT = {
    none: { ja: 'タイミング◎', en: 'on time' },
    early: { ja: '始めるのが早い', en: 'started early' },
    late: { ja: '始めるのが遅い', en: 'started late' },
    too_slow: { ja: '少しゆっくり', en: 'a little slow' },
    too_fast: { ja: '少し速い', en: 'a little fast' },
    cut_off: { ja: '最後まで入りませんでした', en: 'ran past the end of the bar' },
  };

  // summaryParts(summary) -> { ja, en } | null. The two languages are kept
  // apart so the view can lay them out as separate boxes: the Japanese, then
  // the English on its own smaller line (style.css). summaryText joins them.
  function summaryParts(summary) {
    if (!summary) return null;
    if (summary.score === null) {
      if (summary.unclearMoras) {
        return { ja: '音の高さを判定できませんでした', en: 'the pitch could not be judged -- try again a little louder' };
      }
      return { ja: '声が検出できませんでした', en: 'no voice detected inside the bar' };
    }
    var timing = TIMING_TEXT[summary.timing] || TIMING_TEXT.none;
    var moras = summary.moraTotal
      ? { ja: '（' + summary.moraHits + '/' + summary.moraTotal + '拍）', en: ' (' + summary.moraHits + ' of ' + summary.moraTotal + ' morae)' }
      : { ja: '', en: '' };
    // The mora after the word is not in the count, so a miss there is said
    // in words -- otherwise "3/3" would hide a wrong drop after the word.
    var after = summary.afterWord && summary.afterWord.status === 'miss'
      ? { ja: ' ・ 「' + summary.afterWord.kana + '」の高さが違います',
          en: '; the pitch on ' + summary.afterWord.kana + ' after the word is off' }
      : { ja: '', en: '' };
    // Morae the learner spoke but the tracker could not pitch (see
    // VOICE_GATE_DB): out of the count, and said so.
    var unclear = summary.unclearMoras
      ? { ja: ' ・ ' + summary.unclearMoras + '拍は判定できず',
          en: '; ' + summary.unclearMoras + (summary.unclearMoras === 1 ? ' mora' : ' morae') + ' not judged' }
      : { ja: '', en: '' };
    return {
      ja: '音程 ' + summary.score + '%' + moras.ja + after.ja + unclear.ja + ' ・ ' + timing.ja,
      en: 'pitch ' + summary.score + '% on target' + moras.en + after.en + unclear.en + ', ' + timing.en,
    };
  }

  function summaryText(summary) {
    var parts = summaryParts(summary);
    return parts ? parts.ja + ' / ' + parts.en : '';
  }

  // 'good' only when no judged syllable missed: colouring a missed accent
  // drop green because most hops were fine would contradict the red syllable
  // directly above it.
  function grade(summary) {
    if (!summary || summary.score === null) return '';
    var afterMissed = summary.afterWord && summary.afterWord.status === 'miss';
    if (summary.moraTotal && summary.moraHits === summary.moraTotal && !afterMissed) return 'good';
    return summary.score >= 50 ? 'fair' : 'poor';
  }

  // --- Paging a long sentence ------------------------------------------------
  //
  // A sentence of 15-20 morae does not fit one readable lyric line, and its
  // pitch lane squeezes each mora's bar to a sliver. So, like a karaoke
  // screen, the view shows it a few accent phrases at a time: one "page"
  // (segment) on the lyric line and in the lane, the next page faint under
  // it, turning as the cursor reaches it. The time bar still shows the whole
  // sentence. segmentsFor() decides the pages; it is pure and Node-tested.

  // Spoken morae (pauses not counted) a page holds at most. Not a width:
  // the view shrinks a page's kana to keep it on one line (createView's
  // fitPages), so this only has to keep pages long enough to read. 8 was
  // tried first and cut the shipped 長い sentences into 0.4 s pages of one
  // phrase (あしたは | あめなので、いえで | ...); 10 still left 0.45-0.55 s
  // pages of one short phrase in 4 of the 14 (まいあさ | しちじにおきて、 |
  // ...), a turn and a 250 ms fade every half second. At 12 those merge
  // (まいあさしちじにおきて、 | がっこうへいきます) and the rest still split
  // at their clause (あしたはあめなので、 | いえでほんをよみます). 12 kana
  // fit a 390 px phone at about 0.95 of the lyric size, a 320 px one at 0.75.
  var PAGE_MAX_MORAE = 12;
  // A sentence of up to this many spoken morae is never paged by default:
  // one line of it is still readable (it wraps on a phone, as it always
  // has), and paging a 1.3 s sentence would turn a page every half second.
  // 14 is the top of the 普通 (medium) level, so only 長い (long) sentences
  // page. A caller that passes its own maxMorae (and no minMorae) gets
  // paging from maxMorae instead.
  var PAGE_FROM_MORAE = 14;
  // The split minimises: one per page (fewest pages first), plus this for a
  // pause (、) left inside a page, plus FILL * (empty share)^2 per page. The
  // squared term prefers 5+5 to 8+2. A pause costs less than a page, so it
  // is a break whenever that needs no extra page -- the reader's own pause
  // then lines up with the page turn -- but never forces one.
  var PAGE_PAUSE_COST = 0.6;
  var PAGE_FILL_COST = 0.3;
  // A page spoken in less than this (seconds at the 1.0x pace) is gone
  // before it has been read: SHORT * (missing share) is added for it, so
  // among splits with the same number of pages the one without a flash
  // page wins. Less than a page, so it never adds one.
  var PAGE_MIN_S = 0.8;
  var PAGE_SHORT_COST = 0.5;
  // How long a page turn fades, in ms (style.css's karaoke paging block uses
  // the same 250 ms for the lyric line).
  var PAGE_FADE_MS = 250;
  // The smallest a page's kana is shrunk to (of the lyric size) to keep it
  // on one line; below that it wraps between phrases instead.
  var PAGE_MIN_FONT = 0.65;
  // A cursor that steps back a little across a page boundary (the live
  // alignment re-maps the take as it goes) must not flip the page back and
  // forth: going back needs it this far before the page's start.
  var PAGE_BACK_S = 0.1;

  function spokenIn(moras, start, end) {
    var n = 0;
    for (var i = start; i < end; i++) if (!moras[i].pause) n++;
    return n;
  }

  // Pauses with spoken morae after them inside [start, end): a 、 that ends
  // a page is where it belongs.
  function pausesInside(moras, start, end) {
    var last = -1;
    for (var i = end - 1; i >= start; i--) if (!moras[i].pause) { last = i; break; }
    var n = 0;
    for (var j = start; j < last; j++) if (moras[j].pause) n++;
    return n;
  }

  // The phrases as contiguous units covering every mora exactly once. A mora
  // outside every phrase (the 、 between two of them) joins the unit before
  // it, so a pause ends a page rather than starting one.
  function phraseUnits(moras, phrases) {
    var n = moras.length;
    // A span starting past the last mora (a voice with fewer morae than the
    // phrase plan) has nothing to cover: dropped, rather than stretching
    // the unit before it past the end.
    var sorted = (phrases || [])
      .filter(function (p) { return p && isFinite(p.start) && isFinite(p.end) && p.end > p.start && p.start < n; })
      .slice()
      .sort(function (a, b) { return a.start - b.start; });
    var units = [];
    var cur = 0;
    sorted.forEach(function (p) {
      var end = Math.min(p.end, n);
      if (end <= cur) return;
      var start = Math.max(p.start, cur);
      if (start > cur) {
        if (units.length) units[units.length - 1].end = start;
        else start = cur;
      }
      units.push({ start: start, end: end });
      cur = end;
    });
    if (cur < n) {
      if (units.length) units[units.length - 1].end = n;
      else units.push({ start: 0, end: n });
    }
    return units;
  }

  // When the view should turn to page i (> 0): a fade's length before the
  // page's first mora, so that mora is not still fading in when it is due,
  // but not before the middle of the previous page's last spoken mora, so
  // that one is seen while it is said. With a 、 ending the previous page
  // the turn falls inside the pause. Never after the previous page ends,
  // so a gap still shows the next page.
  function turnTime(moras, prev, seg) {
    var last = null;
    for (var i = prev.end - 1; i >= prev.start; i--) if (!moras[i].pause) { last = moras[i]; break; }
    var turn = seg.t0 - PAGE_FADE_MS / 1000;
    if (last) turn = Math.max(turn, (last.start + last.end) / 2);
    return Math.min(turn, seg.t0, prev.t1);
  }

  // segmentsFor(timeline, phrases, opts) -> [{ start, end, t0, t1, turn }]
  //
  // Groups the accent phrases ({start, end} mora spans, end exclusive) into
  // consecutive pages of at most opts.maxMorae (default PAGE_MAX_MORAE)
  // spoken morae, never splitting a phrase: one phrase longer than that is a
  // page of its own. start/end are mora indices covering every timeline mora
  // once; t0/t1 are timeline seconds from the page's first mora start to its
  // last mora end; turn is when a view turns to the page (turnTime, pageAt).
  // A sentence that fits -- at most opts.minMorae or opts.maxMorae spoken
  // morae, whichever is larger -- or has one phrase is a single page, and a
  // view given a single page draws exactly as without paging. minMorae
  // defaults to PAGE_FROM_MORAE, or to 0 when the caller gives a maxMorae:
  // an explicit page size pages anything longer than one page.
  function segmentsFor(timeline, phrases, opts) {
    var moras = timeline && timeline.moras;
    if (!moras || !moras.length) return [];
    var max = opts && opts.maxMorae > 0 ? opts.maxMorae : PAGE_MAX_MORAE;
    var from = opts && opts.minMorae >= 0 ? opts.minMorae
      : (opts && opts.maxMorae > 0 ? 0 : PAGE_FROM_MORAE);
    // Durations at the 1.0x pace, so the same sentence pages the same way
    // at every speed.
    var pace = timeline.speed > 0 ? timeline.speed : 1;
    var n = moras.length;
    function page(start, end) {
      return { start: start, end: end, t0: moras[start].start, t1: moras[end - 1].end, turn: moras[start].start };
    }
    var units = phraseUnits(moras, phrases);
    if (units.length <= 1 || spokenIn(moras, 0, n) <= Math.max(max, from)) return [page(0, n)];

    // Fewest pages, then pauses at page ends, then even pages: a small DP
    // over the unit boundaries (a sentence has a handful of phrases).
    var k = units.length;
    var best = [0];
    var prev = [-1];
    for (var j = 1; j <= k; j++) {
      best[j] = Infinity;
      for (var i = j - 1; i >= 0; i--) {
        var start = units[i].start;
        var end = units[j - 1].end;
        var spoken = spokenIn(moras, start, end);
        if (spoken > max && j - i > 1) break;
        var empty = 1 - Math.min(spoken, max) / max;
        var short = Math.max(0, 1 - ((moras[end - 1].end - moras[start].start) * pace) / PAGE_MIN_S);
        var cost = best[i] + 1 + PAGE_FILL_COST * empty * empty
          + PAGE_SHORT_COST * short
          + PAGE_PAUSE_COST * pausesInside(moras, start, end);
        if (cost < best[j] - 1e-9) { best[j] = cost; prev[j] = i; }
      }
    }
    var pages = [];
    for (var at = k; at > 0; at = prev[at]) pages.unshift(page(units[prev[at]].start, units[at - 1].end));
    for (var p = 1; p < pages.length; p++) pages[p].turn = turnTime(moras, pages[p - 1], pages[p]);
    return pages;
  }

  // segmentAt(segments, t) -> the index of the page whose window holds
  // timeline time t: the next one in a gap between two, the first before
  // the sentence and the last after it.
  function segmentAt(segments, t) {
    if (!segments || !segments.length) return 0;
    for (var i = 0; i < segments.length; i++) if (t < segments[i].t1) return i;
    return segments.length - 1;
  }

  // pageAt(segments, t) -> the index of the page a view shows at t: as
  // segmentAt, but each page from its `turn` (segmentsFor), a little before
  // its window opens, so its first mora has faded in by the time it is due.
  // Segments without a turn turn at their t0.
  function pageAt(segments, t) {
    if (!segments || !segments.length) return 0;
    var at = 0;
    for (var i = 1; i < segments.length; i++) {
      var turn = isFinite(segments[i].turn) ? segments[i].turn : Math.min(segments[i].t0, segments[i - 1].t1);
      if (t >= turn) at = i;
      else break;
    }
    return at;
  }

  // --- browser-only rendering ---------------------------------------------

  function cssVar(el, name, fallback) {
    try {
      var value = getComputedStyle(el).getPropertyValue(name).trim();
      return value || fallback;
    } catch (e) {
      return fallback;
    }
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  // createView(container, timeline, opts) -> { update(t, frames), countIn(n), finish(summary), destroy(), detach() }
  //
  // A fresh view, before any update, is the word's preview: lyrics and the
  // reference bars, cursor waiting at the start. app.js shows it as soon as
  // a word loads.
  //
  // Builds the lyric line, the pitch lane (canvas) and the time bar inside
  // `container`, replacing whatever was there.
  //
  // opts.segments (from segmentsFor) pages a long sentence: with two or more,
  // the lyric line and the lane show one page at a time, the next page's kana
  // faint under the line and a page indicator above it, and the page turns
  // (a short fade) when the cursor passed to update() reaches the next one.
  // The time bar keeps the whole sentence. finish() shows everything again.
  // Without opts, or with a single page, the view is exactly the unpaged one.
  function createView(container, timeline, opts) {
    container.innerHTML = '';
    container.hidden = false;

    var segments = opts && Array.isArray(opts.segments) && opts.segments.length >= 2 ? opts.segments : null;
    var paged = !!segments;
    var pageIndex = -1;

    var countEl = document.createElement('div');
    countEl.className = 'karaoke-countin';
    countEl.setAttribute('aria-live', 'assertive');

    function moraSpan(m, className) {
      var span = document.createElement('span');
      span.className = className + (m.scored ? '' : ' k-frame') + (m.devoiced ? ' k-devoiced' : '');
      span.textContent = m.kana;
      return span;
    }

    var lyrics = document.createElement('p');
    lyrics.className = 'karaoke-lyrics';
    lyrics.setAttribute('lang', 'ja');
    var moraEls = [];
    // Paged: each page's morae in their own box, all stacked in one grid cell
    // (style.css) so the line keeps the tallest page's height and the outgoing
    // page can fade out where the incoming one fades in. The mora spans are
    // the same, in the same order, so a caller indexing .k-mora still finds
    // mora i at position i.
    var segEls = [];
    var nextEls = [];
    var nextLine = null;
    var pagesEl = null;
    var dotEls = [];
    // opts.phrases (accent phrase {start, end} spans): each phrase's morae,
    // with the 、 after it, go in one unbreakable box, so the lyric line --
    // a page, or the whole sentence finish() shows -- only ever wraps
    // between phrases. Without it the spans are laid out as before.
    var groups = opts && Array.isArray(opts.phrases) && opts.phrases.length
      ? phraseUnits(timeline.moras, opts.phrases) : null;
    var groupOf = [];
    if (groups) groups.forEach(function (u, g) { for (var i = u.start; i < u.end; i++) groupOf[i] = g; });
    // The box mora i goes in: a new .k-phrase at a group's first mora (or
    // a page's), else the one the mora before it is in.
    function phraseBox(parent, i, first) {
      if (!first && groupOf[i] === groupOf[i - 1]) return moraEls[i - 1].parentNode;
      var box = document.createElement('span');
      box.className = 'k-phrase';
      parent.appendChild(box);
      return box;
    }
    if (paged) {
      lyrics.classList.add('k-paged');
      nextLine = document.createElement('p');
      nextLine.className = 'karaoke-next k-paged';
      nextLine.setAttribute('lang', 'ja');
      nextLine.setAttribute('aria-hidden', 'true');
      segments.forEach(function (seg) {
        var box = document.createElement('span');
        box.className = 'k-seg';
        var ghost = document.createElement('span');
        ghost.className = 'k-seg';
        for (var i = seg.start; i < seg.end; i++) {
          var span = moraSpan(timeline.moras[i], 'k-mora');
          if (timeline.moras[i].devoiced) span.title = '無声化 / devoiced';
          // Each .k-mora stays at its index in document order. With phrases
          // the 、 is in its phrase's box; without, it is glued to the mora
          // before it, so the whole sentence shown by finish() never wraps a
          // line before a comma.
          if (groups) {
            phraseBox(box, i, i === seg.start).appendChild(span);
          } else if (timeline.moras[i].pause && i > seg.start && moraEls[i - 1].parentNode === box) {
            var glue = document.createElement('span');
            glue.className = 'k-nobr';
            box.replaceChild(glue, moraEls[i - 1]);
            glue.appendChild(moraEls[i - 1]);
            glue.appendChild(span);
          } else {
            box.appendChild(span);
          }
          moraEls.push(span);
          var ghostMora = moraSpan(timeline.moras[i], 'k-next-mora');
          ghostMora.setAttribute('data-i', String(i));
          ghost.appendChild(ghostMora);
        }
        lyrics.appendChild(box);
        segEls.push(box);
        nextLine.appendChild(ghost);
        nextEls.push(ghost);
      });
      pagesEl = document.createElement('div');
      pagesEl.className = 'karaoke-pages';
      pagesEl.setAttribute('role', 'img');
      segments.forEach(function () {
        var dot = document.createElement('span');
        dot.className = 'k-page-dot';
        pagesEl.appendChild(dot);
        dotEls.push(dot);
      });
    } else {
      timeline.moras.forEach(function (m, i) {
        var span = moraSpan(m, 'k-mora');
        if (m.devoiced) span.title = '無声化 / devoiced';
        (groups ? phraseBox(lyrics, i, i === 0) : lyrics).appendChild(span);
        moraEls.push(span);
      });
    }

    var canvas = document.createElement('canvas');
    canvas.className = 'karaoke-lane';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Pitch bars for ' + timeline.text + ', with your live pitch drawn over them');
    // Paged only: a second canvas over the lane holding the outgoing page's
    // picture while it fades out, so the lane cross-fades on a page turn.
    var laneWrap = null;
    var ghostCanvas = null;
    var ghostAnim = null;
    if (paged) {
      laneWrap = document.createElement('div');
      laneWrap.className = 'karaoke-lane-wrap';
      ghostCanvas = document.createElement('canvas');
      ghostCanvas.className = 'karaoke-lane-ghost';
      ghostCanvas.setAttribute('aria-hidden', 'true');
      ghostCanvas.hidden = true;
      laneWrap.appendChild(canvas);
      laneWrap.appendChild(ghostCanvas);
    }

    var bar = document.createElement('div');
    bar.className = 'karaoke-timebar';
    var span = timeline.barEnd - timeline.barStart;
    function pct(t) { return ((t - timeline.barStart) / span) * 100; }
    bar.innerHTML =
      '<div class="kt-zone kt-tol" style="left:0;width:' + pct(0) + '%"></div>'
      + '<div class="kt-zone kt-speech" style="left:' + pct(0) + '%;width:' + (pct(timeline.span) - pct(0)) + '%"></div>'
      + '<div class="kt-zone kt-tol" style="left:' + pct(timeline.span) + '%;right:0"></div>'
      + (paged ? '<div class="kt-zone kt-page"></div>' : '')
      + '<div class="kt-fill"></div><div class="kt-cursor"></div>';
    var fill = bar.querySelector('.kt-fill');
    var cursor = bar.querySelector('.kt-cursor');
    // Paged: the current page's stretch of the whole-sentence time bar, so
    // the zoomed lane above it can be placed in the sentence.
    var pageZone = bar.querySelector('.kt-page');

    var result = document.createElement('p');
    result.className = 'karaoke-result';
    result.hidden = true;

    container.appendChild(countEl);
    if (pagesEl) container.appendChild(pagesEl);
    container.appendChild(lyrics);
    if (nextLine) container.appendChild(nextLine);
    container.appendChild(laneWrap || canvas);
    container.appendChild(bar);
    container.appendChild(result);

    var colors = {
      hit: cssVar(container, '--correct', '#2e7d32'),
      miss: cssVar(container, '--incorrect', '#c62828'),
      bar: cssVar(container, '--karaoke-bar', 'rgba(120,120,120,0.28)'),
      grid: cssVar(container, '--border', '#ddd'),
      // Not --accent: in this palette it is the same red as --incorrect, and
      // a red cursor reads as a miss.
      cursor: cssVar(container, '--accent-learner', '#2f6fb5'),
      learner: cssVar(container, '--fg', '#2b2b2b'),
      margin: cssVar(container, '--karaoke-margin', 'rgba(127,127,127,0.22)'),
      marginHatch: cssVar(container, '--karaoke-margin-hatch', 'rgba(127,127,127,0.35)'),
      fg: cssVar(container, '--fg', '#222'),
      card: cssVar(container, '--card-bg', '#fff'),
    };

    var ctx = canvas.getContext('2d');
    var width = 0;
    var height = 0;
    // The last thing drawn, so a resize can redraw it. Setting canvas.width
    // wipes the bitmap, and a resize after the take ends (a phone rotating,
    // the page reflowing as the coach's verdict arrives) otherwise left the
    // finished result as an empty box.
    var last = null;
    // The lane's time window: the whole bar, or (paged) the current page
    // plus the bar's margin either side, so the first page still opens on
    // the hatched lead-in and the last closes on the tail.
    var win = { lo: timeline.barStart, hi: timeline.barEnd };

    function resize() {
      var ratio = window.devicePixelRatio || 1;
      width = canvas.clientWidth || 320;
      height = canvas.clientHeight || 140;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      halfBand = (PITCH_TOLERANCE_ST / (timeline.range.max - timeline.range.min)) * height;
      fitPages();
      if (last) draw(last.t, last.frames);
    }

    // Paged: each page on one line, as on a karaoke screen -- a page that
    // wraps leaves a word's tail alone on a second line, and since every
    // page shares one grid cell, makes every page two lines tall. A page
    // wider than the line (a phone) has its kana shrunk until the widest
    // page fits, down to PAGE_MIN_FONT of the lyric size; past that it may
    // wrap, between phrases only. Re-run on resize: it depends on the width.
    function fitPages() {
      if (!paged) return;
      [[lyrics, segEls], [nextLine, nextEls]].forEach(function (pair) {
        var line = pair[0];
        line.style.fontSize = '';
        line.classList.remove('k-wrap');
        var avail = line.clientWidth;
        if (!avail) return;
        var widest = 0;
        pair[1].forEach(function (el) { widest = Math.max(widest, el.offsetWidth); });
        if (widest <= avail) return;
        var base = parseFloat(getComputedStyle(line).fontSize) || 16;
        var scale = (avail / widest) * 0.98;
        if (scale < PAGE_MIN_FONT) {
          scale = PAGE_MIN_FONT;
          line.classList.add('k-wrap');
        }
        line.style.fontSize = (base * scale).toFixed(2) + 'px';
      });
    }

    function x(t) { return ((t - win.lo) / (win.hi - win.lo)) * width; }
    function y(st) {
      var r = timeline.range;
      return height - ((st - r.min) / (r.max - r.min)) * height;
    }
    var halfBand = 0;
    resize();

    // edge: where the speech region starts or ends, given rather than
    // inferred from x0 === 0 -- a zoomed page's x(barStart) is a rounding
    // error away from 0, which put the line at the canvas's edge.
    function drawMargin(x0, x1, edge) {
      if (x1 - x0 < 0.5) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 0, x1 - x0, height);
      ctx.clip();
      ctx.fillStyle = colors.margin;
      ctx.fillRect(x0, 0, x1 - x0, height);
      ctx.strokeStyle = colors.marginHatch;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (var hx = x0 - height; hx < x1; hx += 6) {
        ctx.moveTo(hx, height);
        ctx.lineTo(hx + height, 0);
      }
      ctx.stroke();
      ctx.restore();
      // The edge of the speech region.
      ctx.strokeStyle = colors.fg;
      ctx.globalAlpha = 0.35;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(edge, 0);
      ctx.lineTo(edge, height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    function draw(t, frames) {
      last = { t: t, frames: frames };
      ctx.clearRect(0, 0, width, height);

      // The margins either side of the speech: recorded, but not where
      // speech is due. Greyed and hatched, with a line where the speech
      // region starts and ends, so a dot or the cursor there does not read
      // as part of the sentence.
      drawMargin(Math.max(0, x(timeline.barStart)), x(0), x(0));
      drawMargin(x(timeline.span), Math.min(width, x(timeline.barEnd)), x(timeline.span));

      // Reference pitch bars. Each is as tall as the hit tolerance, so "the
      // dot is inside the bar" and "this hop is green" are the same thing.
      timeline.moras.forEach(function (m) {
        var x0 = x(m.start) + 1;
        var w = Math.max(2, x(m.end) - x(m.start) - 2);
        if (m.pause) return;
        if (m.rel == null) {
          // A devoiced mora has no pitch to match: drawn as an outline at
          // the neighbouring pitch so the timing is still visible. Voice
          // heard on it is drawn red on the same outline.
          ctx.strokeStyle = colors.fg;
          ctx.globalAlpha = 0.4;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(x0, y(m.outlineLevel) - halfBand, w, halfBand * 2);
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
          return;
        }
        ctx.fillStyle = colors.bar;
        ctx.globalAlpha = m.scored ? 1 : 0.55;
        ctx.fillRect(x0, y(m.rel) - halfBand, w, halfBand * 2);
        ctx.globalAlpha = 1;
      });

      // Green/red wipe on the bars: each judged hop paints its slice of the
      // bar it was judged against, so the bar fills in as the learner speaks.
      var hopW = Math.max(1.5, x(0.012) - x(0));
      frames.forEach(function (f) {
        if ((f.status !== 'hit' && f.status !== 'miss') || f.moraIndex == null) return;
        var m = timeline.moras[f.moraIndex];
        if (m.rel == null) return;
        ctx.fillStyle = f.status === 'hit' ? colors.hit : colors.miss;
        ctx.globalAlpha = 0.75;
        ctx.fillRect(x(f.t) - hopW / 2, y(m.rel) - halfBand, hopW, halfBand * 2);
      });
      ctx.globalAlpha = 1;

      // The learner's own mapped pitch, as dots coloured by verdict. Dots
      // rather than a line: unvoiced hops break the contour, and joining
      // across them draws pitch that was never there.
      frames.forEach(function (f) {
        if (f.mapped == null) return;
        ctx.fillStyle = f.status === 'hit' ? colors.hit
          : (f.status === 'miss' || f.status === 'voiced') ? colors.miss : colors.learner;
        ctx.beginPath();
        ctx.arc(x(f.t), y(f.mapped), 2.2, 0, Math.PI * 2);
        ctx.fill();
      });

      // Paged: the neighbouring pages' bars that the window's margin shows
      // are faded back, so the page in play stands out.
      if (paged && pageIndex >= 0) {
        var seg = segments[pageIndex];
        ctx.fillStyle = colors.card;
        ctx.globalAlpha = 0.6;
        var l0 = Math.max(0, x(Math.max(win.lo, 0)));
        if (x(seg.t0) - l0 > 0.5) ctx.fillRect(l0, 0, x(seg.t0) - l0, height);
        var r1 = Math.min(width, x(Math.min(win.hi, timeline.span)));
        if (r1 - x(seg.t1) > 0.5) ctx.fillRect(x(seg.t1), 0, r1 - x(seg.t1), height);
        ctx.globalAlpha = 1;
      }

      // Cursor.
      if (t >= timeline.barStart && t <= timeline.barEnd) {
        ctx.strokeStyle = colors.cursor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x(t), 0);
        ctx.lineTo(x(t), height);
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    }

    // The outgoing picture fades out over the incoming one. Called just
    // before the lane is redrawn with its new window.
    function crossFadeLane() {
      if (!ghostCanvas || prefersReducedMotion() || typeof ghostCanvas.animate !== 'function') return;
      try {
        if (ghostAnim) ghostAnim.cancel();
        ghostCanvas.width = canvas.width;
        ghostCanvas.height = canvas.height;
        ghostCanvas.getContext('2d').drawImage(canvas, 0, 0);
        ghostCanvas.hidden = false;
        ghostAnim = ghostCanvas.animate([{ opacity: 1 }, { opacity: 0 }],
          { duration: PAGE_FADE_MS, easing: 'ease-out', fill: 'forwards' });
        var anim = ghostAnim;
        ghostAnim.onfinish = function () { if (ghostAnim === anim) ghostCanvas.hidden = true; };
        canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: PAGE_FADE_MS, easing: 'ease-in' });
      } catch (e) {
        ghostCanvas.hidden = true;
      }
    }

    function setPage(index) {
      var first = pageIndex < 0;
      if (!first) crossFadeLane();
      pageIndex = index;
      segEls.forEach(function (el, k) {
        el.classList.toggle('k-seg-on', k === index);
        el.classList.toggle('k-seg-past', k < index);
      });
      nextEls.forEach(function (el, k) {
        el.classList.toggle('k-seg-on', k === index + 1);
        el.classList.toggle('k-seg-past', k <= index);
      });
      dotEls.forEach(function (el, k) { el.classList.toggle('on', k === index); });
      pagesEl.setAttribute('aria-label', (index + 1) + '/' + segments.length + 'ページ / Page ' + (index + 1) + ' of ' + segments.length);
      var seg = segments[index];
      // The bar's own margins either side: barStart is minus the lead-in
      // margin, so page one's window opens exactly where the bar does.
      win = { lo: seg.t0 + timeline.barStart, hi: seg.t1 + (timeline.barEnd - timeline.span) };
      var left = pct(Math.max(timeline.barStart, win.lo));
      pageZone.style.left = left + '%';
      pageZone.style.width = (pct(Math.min(timeline.barEnd, win.hi)) - left) + '%';
    }

    // Which page t calls for (turning a little early, pageAt), with a
    // little hysteresis going back.
    function pageFor(t) {
      var want = pageAt(segments, t);
      if (pageIndex > 0 && want === pageIndex - 1) {
        var cur = segments[pageIndex];
        var turn = isFinite(cur.turn) ? cur.turn : cur.t0;
        if (t >= turn - PAGE_BACK_S) return pageIndex;
      }
      return want;
    }

    function updateLyrics(t, live) {
      timeline.moras.forEach(function (m, i) {
        var el = moraEls[i];
        var active = t >= m.start && t < m.end;
        el.classList.toggle('active', active);
        if (t >= m.end && live) {
          var status = live[i] && live[i].status;
          el.classList.toggle('hit', status === 'hit' || status === 'given');
          el.classList.toggle('miss', status === 'miss');
          el.classList.toggle('unclear', status === 'unclear');
          el.classList.add('past');
        }
      });
    }

    function update(t, frames, live) {
      var clamped = Math.max(timeline.barStart, Math.min(timeline.barEnd, t));
      var p = pct(clamped);
      fill.style.width = p + '%';
      cursor.style.left = p + '%';
      bar.classList.toggle('kt-waiting', t < timeline.barStart);
      if (paged) {
        var want = pageFor(t);
        if (want !== pageIndex) setPage(want);
      }
      updateLyrics(t, live);
      draw(t, frames || []);
    }

    function countIn(n) {
      countEl.textContent = n > 0 ? String(n) : '';
      countEl.hidden = !(n > 0);
    }

    // Paged: back to the whole sentence on one (wrapping) line and the full
    // lane, so the result reads at once. Colours earned on earlier pages are
    // still on their spans.
    function unpage() {
      if (!paged) return;
      paged = false;
      crossFadeLane();
      lyrics.classList.remove('k-paged');
      lyrics.classList.remove('k-wrap');
      lyrics.style.fontSize = '';
      if (nextLine) nextLine.hidden = true;
      if (pagesEl) pagesEl.hidden = true;
      if (pageZone) pageZone.hidden = true;
      win = { lo: timeline.barStart, hi: timeline.barEnd };
      if (!prefersReducedMotion() && typeof lyrics.animate === 'function') {
        try {
          lyrics.animate([{ opacity: 0 }, { opacity: 1 }], { duration: PAGE_FADE_MS, easing: 'ease-in' });
        } catch (e) { /* no animation */ }
      }
    }

    function finish(summary, frames) {
      countIn(0);
      unpage();
      update(timeline.barEnd + 1, frames, summary && summary.moras);
      result.hidden = false;
      result.textContent = '';
      var parts = summaryParts(summary);
      if (parts) {
        var ja = document.createElement('span');
        ja.className = 'kr-ja';
        ja.lang = 'ja';
        ja.textContent = parts.ja;
        var en = document.createElement('span');
        en.className = 'kr-en';
        en.lang = 'en';
        en.textContent = parts.en;
        result.appendChild(ja);
        result.appendChild(en);
      }
      var g = grade(summary);
      result.className = 'karaoke-result' + (g ? ' ' + g : '');
    }

    function destroy() {
      container.innerHTML = '';
      container.hidden = true;
    }

    window.addEventListener('resize', resize);
    update(timeline.barStart - 1, []);
    // Kana measured before the page's web font arrived are the fallback
    // font's width: measure again once it has.
    if (paged && document.fonts && document.fonts.ready) {
      document.fonts.ready.then(fitPages, function () { /* keep the first fit */ });
    }

    return {
      update: update,
      countIn: countIn,
      finish: finish,
      destroy: function () {
        window.removeEventListener('resize', resize);
        destroy();
      },
      // Stops listening without clearing what is drawn: the picture stays
      // until the next view replaces it (the preview, under a starting take).
      detach: function () {
        window.removeEventListener('resize', resize);
      },
    };
  }

  return {
    SPEEDS: SPEEDS,
    BASE_TOLERANCE_S: BASE_TOLERANCE_S,
    BASE_SLACK_S: BASE_SLACK_S,
    PITCH_TOLERANCE_ST: PITCH_TOLERANCE_ST,
    COUNT_IN_BEATS: COUNT_IN_BEATS,
    toleranceFor: toleranceFor,
    slackFor: slackFor,
    countInFor: countInFor,
    hzToSemitones: hzToSemitones,
    buildTimeline: buildTimeline,
    createScorer: createScorer,
    summaryParts: summaryParts,
    summaryText: summaryText,
    stepRange: stepRange,
    stepDeviation: stepDeviation,
    DIRECTION_AGREE_ST: DIRECTION_AGREE_ST,
    DIRECTION_MIN_ST: DIRECTION_MIN_ST,
    smoothFrames: smoothFrames,
    SMOOTH_SIGMA_S: SMOOTH_SIGMA_S,
    grade: grade,
    segmentsFor: segmentsFor,
    segmentAt: segmentAt,
    pageAt: pageAt,
    PAGE_MAX_MORAE: PAGE_MAX_MORAE,
    PAGE_FROM_MORAE: PAGE_FROM_MORAE,
    createView: createView,
  };
});

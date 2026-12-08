// speaking-word.js -- the speaking-word section (speaking-word/index.html): a
// ten-word speaking test.
//
// The test draws two words of each length (2, 3, 4 and 5+ morae) without
// devoicing, then two words with devoicing. Each problem runs by itself:
// the learner hears the model (the bare word, as the front page plays it
// with 助詞つき練習 off) while the karaoke view follows the clip, then the
// count-in starts and they say it. No verdict is shown until all ten are
// done -- a test that grades as it goes turns into ten separate retries --
// so during the take the live pitch is drawn in one neutral colour, and the
// finished problem is only greyed out. The scorer (js/karaoke.js) still
// judges every take; the report at the end shows it all at once.
//
// The take runner follows js/app.js's startKaraokeFlow / karaokeTick /
// finishKaraoke and js/speaking-sentence.js: nothing may be playing when the
// mic opens (the model would be scored as the learner), and every async step
// checks `runSeq` so Quit or Retry in the middle of a problem never lets a
// stale clip, take or Blob land on the next one.
//
// UMD-style: Node gets the pure helpers (js/__tests__/speaking-word-test.js);
// the browser also boots the page.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./pitch-diagram.js'));
  } else {
    // js/pitch-diagram.js declares `const PitchDiagram`: a script-scoped
    // binding, not a window property, so it is passed by bare identifier
    // (as js/word-select.js does).
    var api = factory(PitchDiagram);
    root.SpeakingWord = api;
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.boot);
      else api.boot();
    }
  }
})(typeof self !== 'undefined' ? self : this, function (PitchDiagram) {
  'use strict';

  // ---- Pure helpers (tested in js/__tests__/speaking-word-test.js) ------

  var LENGTH_BUCKETS = ['2', '3', '4', '5+'];
  var CATEGORIES = LENGTH_BUCKETS.concat(['devoicing']);
  var PER_BUCKET = 2;
  var DEVOICING_COUNT = 2;

  var CATEGORY_TEXT = {
    '2': { ja: '2拍', en: '2-mora words' },
    '3': { ja: '3拍', en: '3-mora words' },
    '4': { ja: '4拍', en: '4-mora words' },
    '5+': { ja: '5拍以上', en: 'words of 5+ morae' },
    devoicing: { ja: '無声化', en: 'devoicing words' },
  };

  var ACCENT_TYPES = ['heiban', 'atamadaka', 'nakadaka', 'odaka'];
  // `name` is the English term, `gloss` what it means for a word said alone.
  var ACCENT_TEXT = {
    heiban: { ja: '平板型', name: 'heiban', gloss: 'flat' },
    atamadaka: { ja: '頭高型', name: 'atamadaka', gloss: 'head-high' },
    nakadaka: { ja: '中高型', name: 'nakadaka', gloss: 'falls mid-word' },
    // Its fall comes on the particle after the word, which the bare-word
    // test never plays or judges: alone, an odaka word is judged exactly
    // like a heiban one.
    odaka: { ja: '尾高型', name: 'odaka', gloss: 'fall after the word, not tested alone' },
  };

  // The accent-type feedback groups types by what the bare word can show:
  // heiban and odaka are the same shape inside the word, so a line about
  // "odaka" alone would claim a fall the test never heard.
  var TYPE_GROUPS = [
    { types: ['heiban', 'odaka'], ja: '平板型・尾高型', en: 'heiban/odaka (no fall inside the word)' },
    { types: ['atamadaka'], ja: '頭高型', en: 'atamadaka (head-high)' },
    { types: ['nakadaka'], ja: '中高型', en: 'nakadaka (falls mid-word)' },
  ];

  function moraCountOf(word) {
    return PitchDiagram.moraSplit(word.reading).length;
  }

  // '2' | '3' | '4' | '5+', or null for a 1-mora word: alone, a single mora
  // has nothing to be higher or lower than, so it cannot be tested bare.
  function bucketOf(moraCount) {
    if (!(moraCount >= 2)) return null;
    return moraCount >= 5 ? '5+' : String(moraCount);
  }

  // Same rule as js/word-select.js's classifyPattern.
  function accentType(moraCount, accentNum) {
    if (accentNum === 0) return 'heiban';
    if (accentNum === 1) return 'atamadaka';
    if (accentNum === moraCount) return 'odaka';
    return 'nakadaka';
  }

  // A small seeded generator (mulberry32), so a draw can be replayed in tests.
  function makeRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Removes and returns up to `k` random entries of `pool`.
  function takeRandom(pool, k, rng) {
    var out = [];
    while (out.length < k && pool.length) {
      var i = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
      out.push(pool.splice(i, 1)[0]);
    }
    return out;
  }

  // The test's ten words. opts:
  //   rng           () -> [0, 1), default Math.random
  //   keyFor        word -> identity; words sharing a key are one word (the
  //                 same reading and accent with two spellings has one
  //                 reference clip), default reading.accentNum
  //   hasDevoicing  word -> bool (StaticRefs.hasDevoicing in the browser)
  //   perBucket, devoicing   how many of each (2 and 2)
  // Returns [{ word, reading, accentNum, moraCount, category, key }]: the
  // length words in ascending bucket order, then the devoicing words. A
  // bucket that runs short is made up from the other lengths' leftovers
  // (and the devoicing pair from any leftover), so the test still has its
  // length whenever the vocabulary allows; such a stand-in keeps the
  // category of its own length.
  function drawSession(words, opts) {
    opts = opts || {};
    var rng = opts.rng || Math.random;
    var keyFor = opts.keyFor || function (w) { return w.reading + '.' + w.accentNum; };
    var hasDevoicing = opts.hasDevoicing || function () { return false; };
    var perBucket = opts.perBucket != null ? opts.perBucket : PER_BUCKET;
    var devoicingCount = opts.devoicing != null ? opts.devoicing : DEVOICING_COUNT;

    var pools = { devoicing: [] };
    LENGTH_BUCKETS.forEach(function (b) { pools[b] = []; });
    var seen = {};
    (words || []).forEach(function (w) {
      if (!w || !w.reading) return;
      var key = keyFor(w);
      if (seen[key]) return;
      seen[key] = true;
      var n = moraCountOf(w);
      var bucket = bucketOf(n);
      if (!bucket) return;
      var entry = { word: w, moraCount: n, bucket: bucket, key: key };
      (hasDevoicing(w) ? pools.devoicing : pools[bucket]).push(entry);
    });

    function problem(entry, category) {
      return {
        word: entry.word,
        reading: entry.word.reading,
        accentNum: entry.word.accentNum,
        moraCount: entry.moraCount,
        category: category,
        key: entry.key,
      };
    }

    var lengthPicks = [];
    LENGTH_BUCKETS.forEach(function (b) {
      takeRandom(pools[b], perBucket, rng).forEach(function (e) { lengthPicks.push(problem(e, b)); });
    });
    function leftovers() {
      var all = [];
      LENGTH_BUCKETS.forEach(function (b) { all = all.concat(pools[b]); });
      return all;
    }
    function removeFromPools(entry) {
      LENGTH_BUCKETS.forEach(function (b) {
        var i = pools[b].indexOf(entry);
        if (i !== -1) pools[b].splice(i, 1);
      });
    }
    var shortLength = perBucket * LENGTH_BUCKETS.length - lengthPicks.length;
    if (shortLength > 0) {
      takeRandom(leftovers(), shortLength, rng).forEach(function (e) {
        removeFromPools(e);
        lengthPicks.push(problem(e, e.bucket));
      });
    }
    lengthPicks.sort(function (a, b) {
      return LENGTH_BUCKETS.indexOf(a.category) - LENGTH_BUCKETS.indexOf(b.category);
    });

    var devoicingPicks = takeRandom(pools.devoicing, devoicingCount, rng).map(function (e) {
      return problem(e, 'devoicing');
    });
    var shortDevoicing = devoicingCount - devoicingPicks.length;
    if (shortDevoicing > 0) {
      takeRandom(leftovers(), shortDevoicing, rng).forEach(function (e) {
        removeFromPools(e);
        devoicingPicks.push(problem(e, e.bucket));
      });
    }
    return lengthPicks.concat(devoicingPicks);
  }

  // The live take drawn without a verdict: every hop in the learner colour,
  // no green/red wipe on the bars (js/karaoke.js's view paints those only
  // for 'hit'/'miss').
  function neutralFrames(frames) {
    return (frames || []).map(function (f) {
      return { t: f.t, mapped: f.mapped, status: 'idle', moraIndex: null };
    });
  }

  // The word morae the reference devoices (timeline indices), which are
  // right when kept quiet.
  function devoicedIndices(timeline) {
    if (!timeline || !timeline.moras) return [];
    return timeline.moras
      .filter(function (m) { return m.devoiced && m.counted && !m.pause; })
      .map(function (m) { return m.index; });
  }

  // One problem's result as the report reads it. `result` is
  //   { problem, summary, scored, devoiced }
  // with summary = the scorer's summary() (null when the take was not
  // scored). state:
  //   'scored'      judged; hits/total/unclear are the word's morae
  //   'unjudged'    voice was heard, but no mora's pitch could be judged
  //                 (the scorer's null score with unclear morae -- the
  //                 case Karaoke.summaryParts words "could not be judged")
  //   'no-voice'    nothing heard inside the bar
  //   'not-scored'  skipped, or recorded in a background tab
  function outcomeOf(result) {
    var s = result && result.summary;
    var empty = { state: 'not-scored', hits: 0, total: 0, unclear: 0, full: false, score: null, timing: null, moras: [] };
    if (!result || result.scored === false || !s) return empty;
    var devoiced = result.devoiced || [];
    var moras = (s.moras || []).filter(function (m) { return m.counted; }).map(function (m) {
      return { index: m.index, kana: m.kana, status: m.status, devoiced: devoiced.indexOf(m.index) !== -1 };
    });
    if (s.score === null) {
      return {
        state: s.unclearMoras ? 'unjudged' : 'no-voice',
        hits: 0, total: 0, unclear: s.unclearMoras || 0, full: false, score: null, timing: null, moras: moras,
      };
    }
    return {
      state: 'scored',
      hits: s.moraHits,
      total: s.moraTotal,
      unclear: s.unclearMoras || 0,
      // Every mora judged and right: a mora that could not be judged is not
      // evidence the word was right.
      full: s.moraTotal > 0 && s.moraHits === s.moraTotal && !s.unclearMoras,
      score: s.score,
      timing: s.timing || 'none',
      moras: moras,
    };
  }

  // Totals over the session. Problems with no voice, no judgeable pitch, or
  // not scored are counted apart and left out of the percentage: nothing
  // was judged, which says nothing about the learner's pitch. Every take's
  // unclear morae still go into the "not judged" total.
  function aggregate(results) {
    var agg = {
      words: (results || []).length,
      correct: 0,
      incorrect: 0,
      unclear: 0,
      percent: null,
      judgedWords: 0,
      fullWords: 0,
      noVoice: 0,
      unjudged: 0,
      notScored: 0,
      byCategory: {},
      byType: {},
      devoiced: { total: 0, kept: 0, voiced: 0, voicedKana: [] },
      timing: { none: 0, early: 0, late: 0, too_slow: 0, too_fast: 0, cut_off: 0 },
    };
    CATEGORIES.forEach(function (c) { agg.byCategory[c] = { words: 0, judged: 0, correct: 0, incorrect: 0 }; });
    // full: every mora judged and right; missed: at least one mora judged
    // wrong. They are not complements: a word whose only flaw is an
    // unjudged mora is neither.
    ACCENT_TYPES.forEach(function (t) { agg.byType[t] = { words: 0, judged: 0, full: 0, missed: 0 }; });

    (results || []).forEach(function (r) {
      var p = r && r.problem;
      if (!p) return;
      var o = outcomeOf(r);
      var cat = agg.byCategory[p.category];
      var type = agg.byType[accentType(p.moraCount, p.accentNum)];
      if (cat) cat.words++;
      if (type) type.words++;
      agg.unclear += o.unclear;
      if (o.state === 'not-scored') { agg.notScored++; return; }
      if (o.state === 'no-voice') { agg.noVoice++; return; }
      if (o.state === 'unjudged') { agg.unjudged++; return; }
      agg.judgedWords++;
      agg.correct += o.hits;
      agg.incorrect += o.total - o.hits;
      if (o.full) agg.fullWords++;
      if (cat) {
        cat.judged++;
        cat.correct += o.hits;
        cat.incorrect += o.total - o.hits;
      }
      if (type) {
        type.judged++;
        if (o.full) type.full++;
        if (o.total - o.hits > 0) type.missed++;
      }
      o.moras.forEach(function (m) {
        if (!m.devoiced || m.status === 'unclear') return;
        agg.devoiced.total++;
        if (m.status === 'hit') agg.devoiced.kept++;
        else {
          agg.devoiced.voiced++;
          agg.devoiced.voicedKana.push(m.kana);
        }
      });
      if (agg.timing[o.timing] != null) agg.timing[o.timing]++;
    });
    var judgedMoras = agg.correct + agg.incorrect;
    agg.percent = judgedMoras ? Math.round((100 * agg.correct) / judgedMoras) : null;
    return agg;
  }

  function pct(correct, incorrect) {
    var n = correct + incorrect;
    return n ? Math.round((100 * correct) / n) : null;
  }

  var TIMING_FEEDBACK = {
    early: { ja: '多くの単語で言い始めるのが早めでした。カウントの後、バーが始まってから言いましょう。', en: 'You often started early -- wait for the bar to start after the count-in.' },
    late: { ja: '多くの単語で言い始めるのが遅めでした。カウントが終わったらすぐに言いましょう。', en: 'You often started late -- begin as soon as the count-in ends.' },
    too_slow: { ja: '多くの単語でお手本より少しゆっくりでした。', en: 'You were often a little slower than the model.' },
    too_fast: { ja: '多くの単語でお手本より少し速めでした。', en: 'You were often a little faster than the model.' },
    cut_off: { ja: '多くの単語がバーの終わりまでに言い終わりませんでした。', en: 'Several takes ran past the end of the bar.' },
  };

  // 2-4 short bilingual lines from the totals: [{ ja, en }]. Each claim is
  // made only with enough takes behind it, and worded as what happened in
  // this test, not as a judgement of the learner's Japanese.
  function feedback(agg) {
    if (!agg || !agg.judgedWords || agg.percent === null) {
      // Nothing judged. Say why, from the most informative case: voice was
      // heard (so the mic works) beats no voice, which beats nothing scored.
      if (agg && agg.unjudged) {
        return [{
          ja: '声は聞こえましたが、音の高さを判定できませんでした。マイクに近づいて、もう少し大きな声で試してください。',
          en: 'Your voice was heard, but its pitch could not be judged -- move closer to the microphone and speak a little louder.',
        }];
      }
      if (agg && agg.noVoice) {
        return [{
          ja: '声が検出できませんでした。マイクを確認して、もう一度試してください。',
          en: 'No voice was detected in any take -- check the microphone and try again.',
        }];
      }
      return [{
        ja: '採点できた単語がありませんでした。もう一度試してください。',
        en: 'No take could be scored this time -- try the test again.',
      }];
    }
    // At most four lines, most actionable first: the overall result, then
    // timing (a habit that costs every word), devoicing, a missed accent
    // type, and last the comparison across word lengths.
    var lines = [];

    // Overall.
    if (agg.percent >= 90) {
      lines.push({ ja: 'よくできました。ほとんどの拍がお手本の高さと合っていました。', en: 'Well done -- nearly every mora matched the model\'s pitch.' });
    } else if (agg.percent >= 70) {
      lines.push({ ja: 'おおむね合っています。赤い拍をお手本と聞き比べてみましょう。', en: 'Mostly on target -- compare the red morae with the model.' });
    } else {
      lines.push({ ja: '下の表でお手本と自分の声を聞き比べて、高さが下がる位置を確かめましょう。', en: 'Play the model and your take for each word below, and listen for where the pitch falls.' });
    }

    // Timing, when it was the same problem in most takes.
    var need = Math.max(2, Math.ceil(agg.judgedWords / 2));
    ['early', 'late', 'cut_off', 'too_slow', 'too_fast'].some(function (k) {
      if (agg.timing[k] >= need) {
        lines.push(TIMING_FEEDBACK[k]);
        return true;
      }
      return false;
    });

    // Devoiced morae.
    var d = agg.devoiced;
    if (d.total) {
      if (!d.voiced) {
        lines.push({
          ja: '無声化する拍（' + d.total + '拍）は、すべて声を出さずに言えました。',
          en: 'You kept ' + (d.total === 1 ? 'the devoiced mora' : d.total === 2 ? 'both devoiced morae' : 'all ' + d.total + ' devoiced morae') + ' quiet.',
        });
      } else {
        var kana = d.voicedKana.map(function (k) { return '「' + k + '」'; }).join('');
        lines.push({
          ja: '無声化する拍 ' + d.total + '拍のうち ' + d.voiced + '拍（' + kana + '）は声が出ていたか、聞き取れませんでした。母音をささやくように言いましょう。',
          en: d.voiced + ' of ' + d.total + ' devoiced morae were voiced or not reached -- whisper those vowels.',
        });
      }
    }

    // An accent type with a real miss in every word of it (two words at
    // least). A word whose only flaw is an unjudged mora does not count:
    // nothing was heard wrong in it.
    TYPE_GROUPS.forEach(function (g) {
      var judged = 0;
      var missed = 0;
      g.types.forEach(function (t) {
        judged += agg.byType[t].judged;
        missed += agg.byType[t].missed;
      });
      if (judged >= 2 && missed === judged) {
        lines.push({
          ja: g.ja + 'の単語（' + judged + '語）は、どれも高さがずれた拍がありました。',
          en: judged === 2
            ? 'Both ' + g.en + ' words had at least one mora off.'
            : 'Every ' + g.en + ' word had at least one mora off (' + judged + ' words).',
        });
      }
    });

    // Strongest and weakest category, by mora accuracy.
    var rated = CATEGORIES.map(function (c) {
      var b = agg.byCategory[c];
      return { category: c, n: b.correct + b.incorrect, pct: pct(b.correct, b.incorrect) };
    }).filter(function (r) { return r.n >= 2; });
    if (rated.length >= 2) {
      var best = rated[0];
      var worst = rated[0];
      rated.forEach(function (r) {
        if (r.pct > best.pct) best = r;
        if (r.pct < worst.pct) worst = r;
      });
      if (best.pct - worst.pct >= 15) {
        lines.push({
          ja: CATEGORY_TEXT[best.category].ja + 'が一番よく（' + best.pct + '%）、' + CATEGORY_TEXT[worst.category].ja + 'が一番苦手でした（' + worst.pct + '%）。',
          en: 'Strongest: ' + CATEGORY_TEXT[best.category].en + ' (' + best.pct + '%); weakest: ' + CATEGORY_TEXT[worst.category].en + ' (' + worst.pct + '%).',
        });
      } else {
        lines.push({
          ja: '単語の長さによる差は小さかったです。',
          en: 'Your accuracy was about the same for every word length.',
        });
      }
    }

    return lines.slice(0, 4);
  }

  // The pitch lane's width, in px, that `timeline`'s word needs: about
  // KANA_PX per mora -- room for its kana and a bar wide enough to read --
  // with the bar's margins before and after the speech in proportion.
  // LANE_PAD_PX is the panel's padding and border.
  var KANA_PX = 72;
  var LANE_PAD_PX = 26;
  function laneNeedPx(timeline) {
    if (!timeline || !timeline.moras || !timeline.moras.length || !(timeline.span > 0)) return 0;
    var whole = (timeline.barEnd - timeline.barStart) / timeline.span;
    return Math.round(KANA_PX * timeline.moras.length * whole) + LANE_PAD_PX;
  }

  // Snaps a stored speech rate to the nearest offered one (as js/app.js).
  function snapSpeed(value, speeds) {
    value = Number(value);
    if (!(isFinite(value) && value > 0)) return 1.0;
    return speeds.reduce(function (best, s) {
      return Math.abs(s - value) < Math.abs(best - value) ? s : best;
    });
  }

  // ---- Browser page --------------------------------------------------------

  // From the end of the model clip to the start of the count-in.
  var SPEAK_DELAY_MS = 600;
  // How long a finished problem stays greyed out before the next one.
  // How long the model clip may take to start before the listen step's
  // backstop starts counting anyway (see listen()).
  var LOAD_GRACE_MS = 10000;
  // A take refused as 'already-recording' -- the previous mic request, from a
  // take that was quit while it was still pending, has not settled yet -- is
  // retried this often, this many times.
  var BUSY_RETRY_MS = 200;
  var BUSY_RETRIES = 15;
  var CLIP_FADE_S = 0.025;

  var UNSUPPORTED = {
    'insecure-context': 'マイク録音には安全な接続が必要です。\nMicrophone recording needs a secure context: use http://localhost when serving locally, or HTTPS when deployed.',
    'no-media-devices': 'お使いのブラウザはマイク録音に対応していません。\nThis browser does not support microphone recording. Try a recent Chrome, Firefox, Edge or Safari.',
    'no-audio-context': 'お使いのブラウザは音声解析に対応していません。\nThis browser does not support the Web Audio API. Try a recent Chrome, Firefox, Edge or Safari.',
  };

  var els = {};
  var allWords = [];
  var ready = false;
  // True while Start waits for the microphone permission.
  var starting = false;
  // Bumped whenever a problem starts and whenever a session is discarded:
  // every async step of a problem checks it, so nothing stale can land.
  var runSeq = 0;
  var sessionSeq = 0;
  var session = null;   // { id, problems, index, results, blobUrls, speed, gender, done }
  var take = null;      // the running take
  var view = null;      // the karaoke view on screen
  var refAudio = null;
  var attemptAudio = null;
  var finishClip = null;
  var listenRaf = null;
  var timers = [];

  function $(id) { return document.getElementById(id); }

  function currentSpeed() {
    return snapSpeed(SettingsManager.get('speechRate'), Karaoke.SPEEDS);
  }
  function currentGender() {
    return SettingsManager.get('voiceGender') === 'male' ? 'male' : 'female';
  }

  function later(ms, seq, fn) {
    var id = setTimeout(function () {
      timers = timers.filter(function (t) { return t !== id; });
      if (seq === runSeq) fn();
    }, ms);
    timers.push(id);
  }

  function clearTimers() {
    timers.forEach(function (id) { clearTimeout(id); });
    timers = [];
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // A Japanese line with its English under it.
  function bilingual(tag, cls, ja, en) {
    var node = el(tag, cls);
    var j = el('span', 'sw-ja', ja);
    j.lang = 'ja';
    var e = el('span', 'sw-en', en);
    e.lang = 'en';
    node.appendChild(j);
    node.appendChild(e);
    return node;
  }

  // ---- Clip playback ----

  // Plays `audio` from the start and resolves when it is over: at its end,
  // at `stopAtS` media seconds (with a short fade, as js/app.js's playClip
  // cuts the bare word out of the sentence clip), or when something else
  // stops it. Rejects only if it cannot start. One clip at a time.
  function playClip(audio, stopAtS) {
    if (finishClip) finishClip();
    audio.volume = 1;
    return new Promise(function (resolve, reject) {
      var done = false;
      var started = false;
      var timer = null;
      function cleanup() {
        done = true;
        if (timer) clearInterval(timer);
        audio.removeEventListener('ended', finish);
        audio.removeEventListener('pause', onPause);
        audio.removeEventListener('error', onError);
        if (finishClip === finish) finishClip = null;
      }
      function finish() { if (!done) { cleanup(); resolve(); } }
      // Only a pause after this clip started counts: setting a new src can
      // queue one for the clip it replaced.
      function onPause() { if (started) finish(); }
      function onError() {
        if (done) return;
        cleanup();
        reject(new Error('Could not load the model voice.'));
      }
      finishClip = finish;
      audio.addEventListener('ended', finish);
      audio.addEventListener('pause', onPause);
      audio.addEventListener('error', onError);
      if (stopAtS != null) {
        timer = setInterval(function () {
          if (!started) return;
          var left = stopAtS - audio.currentTime;
          if (left <= 0) {
            audio.pause();
            audio.volume = 1;
            finish();
          } else if (left < CLIP_FADE_S) {
            audio.volume = Math.max(0, left / CLIP_FADE_S);
          }
        }, 10);
      }
      try { audio.currentTime = 0; } catch (e) { /* ignore */ }
      var playing = audio.play();
      if (playing && typeof playing.then === 'function') {
        playing.then(function () { started = true; }, function (err) {
          if (done) return;
          cleanup();
          reject(err);
        });
      } else {
        started = true;
      }
    });
  }

  function referenceAudio(problem, gender, speed) {
    if (!refAudio) {
      refAudio = new Audio();
      refAudio.preload = 'auto';
    }
    var src = StaticRefs.audioUrl(problem.word, gender);
    if (refAudio.getAttribute('src') !== src) refAudio.src = src;
    // Loading a new src resets playbackRate to defaultPlaybackRate, so both.
    refAudio.defaultPlaybackRate = speed;
    refAudio.playbackRate = speed;
    refAudio.preservesPitch = true;
    refAudio.mozPreservesPitch = true;
    refAudio.webkitPreservesPitch = true;
    return refAudio;
  }

  // Where the bare word ends in the 1.0x clip (media time, which
  // playbackRate does not change): the reference's times are already
  // divided by the speed.
  function stopAtFor(reference, speed) {
    return reference && reference.audio_end_s != null ? reference.audio_end_s * speed : null;
  }

  function stopListenRaf() {
    if (listenRaf) cancelAnimationFrame(listenRaf);
    listenRaf = null;
  }

  function cancelReference() {
    stopListenRaf();
    if (finishClip) finishClip();
    if (!refAudio) return;
    try {
      refAudio.pause();
      refAudio.currentTime = 0;
    } catch (e) { /* ignore */ }
  }

  function stopAttemptAudio() {
    if (!attemptAudio) return;
    try { attemptAudio.pause(); } catch (e) { /* ignore */ }
  }

  // ---- Session ----

  function setRunning(running) {
    els.voiceButtons.concat(els.rateButtons).forEach(function (b) { b.disabled = running; });
    els.quitBtn.hidden = !running;
    els.card.classList.toggle('sw-running', running);
  }

  function showSection(name) {
    els.start.hidden = name !== 'start';
    els.problem.hidden = name !== 'problem';
    els.report.hidden = name !== 'report';
    els.progress.hidden = name !== 'problem';
    els.main.classList.toggle('sw-reporting', name === 'report');
  }

  // Throws away the session in progress (or the finished one on screen):
  // stops the clip, the take and every timer, and frees its recordings.
  function discardSession() {
    runSeq++;
    clearTimers();
    stopListenRaf();
    if (take && !take.done) {
      take.done = true;
      if (take.raf) cancelAnimationFrame(take.raf);
      PitchDetect.stopRecording();
    }
    take = null;
    cancelReference();
    stopAttemptAudio();
    if (attemptAudio) {
      attemptAudio.removeAttribute('src');
      try { attemptAudio.load(); } catch (e) { /* ignore */ }
    }
    if (session) {
      session.blobUrls.forEach(function (url) { if (url) URL.revokeObjectURL(url); });
      session = null;
    }
    if (view) { view.destroy(); view = null; }
    els.recIndicator.hidden = true;
    setRunning(false);
  }

  function startSession(problems) {
    discardSession();
    if (!problems.length) {
      showStartMessage('単語を選べませんでした', 'Could not draw the words.');
      return;
    }
    session = {
      id: ++sessionSeq,
      problems: problems,
      index: 0,
      results: problems.map(function () { return null; }),
      blobUrls: problems.map(function () { return null; }),
      // Each word's loaded reference, kept for the report's ▶ お手本 even when
      // the word was then skipped.
      references: problems.map(function () { return null; }),
      // The voice and pace are fixed for the whole test (the side controls
      // are disabled while it runs), so every word is heard and judged alike.
      speed: currentSpeed(),
      gender: currentGender(),
    };
    setRunning(true);
    showSection('problem');
    measureSession(session);
    renderDots();
    runProblem(0);
  }

  function newDraw() {
    return drawSession(allWords, {
      keyFor: StaticRefs.keyFor,
      hasDevoicing: StaticRefs.hasDevoicing,
    });
  }

  function quit() {
    discardSession();
    showSection('start');
    els.startBtn.focus();
  }

  // ---- Progress ----

  function renderDots() {
    els.dots.innerHTML = '';
    session.problems.forEach(function () { els.dots.appendChild(el('li', 'sw-dot')); });
  }

  function paintProgress() {
    var n = session.problems.length;
    var i = session.index;
    els.progressText.innerHTML = '';
    var ja = el('span', 'sw-ja', '問題 ' + (i + 1) + ' / ' + n);
    ja.lang = 'ja';
    els.progressText.appendChild(ja);
    els.progressText.appendChild(el('span', 'sw-en', 'Word ' + (i + 1) + ' of ' + n));
    Array.prototype.forEach.call(els.dots.children, function (dot, k) {
      dot.className = 'sw-dot' + (session.results[k] ? ' done' : '') + (k === i ? ' current' : '');
    });
  }

  // ---- One problem ----

  function setStep(step) {
    els.cue.dataset.step = step;
    els.problem.dataset.step = step;
    var text = {
      listen: ['よく聞いてください', 'Listen to the model'],
      speak: ['声に出して言ってください！', 'Say it out loud now!'],
      done: ['', ''],
      wait: ['準備中…', 'Loading…'],
    }[step] || ['', ''];
    els.cueJa.textContent = text[0];
    els.cueEn.textContent = text[1];
  }

  function hideActions() {
    els.actions.hidden = true;
    els.playPromptBtn.hidden = true;
    els.tryAgainBtn.hidden = true;
    els.skipBtn.hidden = true;
  }

  // A message as two lines: the Japanese, then the English smaller below
  // it (the card's .sw-ja / .sw-en). No argument clears it.
  function setBilingual(node, ja, en) {
    node.hidden = !ja;
    node.textContent = '';
    if (!ja) return;
    var j = el('span', 'sw-ja', ja);
    j.lang = 'ja';
    node.appendChild(j);
    if (en) {
      var e = el('span', 'sw-en', en);
      e.lang = 'en';
      node.appendChild(e);
    }
  }

  function showMessage(ja, en) { setBilingual(els.message, ja, en); }

  // ---- The pitch lane ----
  //
  // The lane is one width for the whole session: what the longest of its
  // ten words needs (laneNeedPx), measured once all ten references have
  // loaded, so it does not jump from word to word -- but never wider than
  // the row. Where the row is too narrow for the word ON SCREEN (a phone),
  // the panel takes that word's own width and scrolls under the lane with
  // the cursor. It is the word's own need, not the session's: a short word
  // must not be stretched to the longest one's width just to scroll it.
  // A word up to 1/LANE_SQUEEZE wider than the row is squeezed to fit
  // instead: a phone's kana are about 30 px, so 0.7 x KANA_PX (~50 px a
  // mora) still reads. Then a 2-3 mora word fits a 390 px phone and only
  // longer ones scroll.
  var LANE_MIN_PX = 300;
  var LANE_SQUEEZE = 0.7;
  var wordNeed = 0;   // the word on screen's laneNeedPx

  function measureSession(s) {
    s.laneNeed = 0;
    Promise.all(s.problems.map(function (p) {
      return StaticRefs.detail(p.word, s.gender, s.gender, s.speed).then(function (ref) {
        return laneNeedPx(Karaoke.buildTimeline(StaticRefs.wordOnly(ref, p.moraCount) || ref, s.speed));
      }, function () { return 0; });
    })).then(function (needs) {
      if (session !== s) return;
      s.laneNeed = Math.max.apply(null, needs.concat([s.laneNeed || 0]));
      fitLane();
    });
  }

  // Sizes the lane (and, scrolling, the panel) for the session's need and
  // the room the row has now. Before views are built and on every resize:
  // the view's own resize listener, added after this one, then redraws.
  function fitLane() {
    if (!session) return;
    var room = els.lane.parentNode.clientWidth;
    var lane = Math.max(LANE_MIN_PX, session.laneNeed || 0, wordNeed);
    var scrolling = room > 0 && wordNeed * LANE_SQUEEZE > room;
    els.lane.classList.toggle('scrolling', scrolling);
    els.lane.style.width = scrolling ? '' : Math.min(lane, room || lane) + 'px';
    els.panel.style.width = scrolling ? wordNeed + 'px' : '';
    if (!scrolling) els.laneScroll.scrollLeft = 0;
  }

  // Scrolling: keeps the cursor about 40% into the visible lane, easing
  // towards it so the motion reads as a smooth scroll, not a jump.
  function followCursor(t, timeline) {
    if (!els.lane.classList.contains('scrolling')) return;
    var box = els.laneScroll;
    var frac = (t - timeline.barStart) / (timeline.barEnd - timeline.barStart);
    var target = Math.max(0, Math.min(box.scrollWidth - box.clientWidth,
      frac * els.panel.offsetWidth - box.clientWidth * 0.4));
    box.scrollLeft += (target - box.scrollLeft) * 0.25;
  }

  // Each kana over its own bar rather than centred as one line: it reads the
  // same, and stays with its bar when the lane scrolls.
  function alignLyrics(timeline) {
    var line = els.panel.querySelector('.karaoke-lyrics');
    if (!line) return;
    line.classList.add('sw-aligned');
    var spans = line.querySelectorAll('.k-mora');
    var whole = timeline.barEnd - timeline.barStart;
    timeline.moras.forEach(function (m, i) {
      if (spans[i]) spans[i].style.left = (((m.start + m.end) / 2 - timeline.barStart) / whole * 100).toFixed(2) + '%';
    });
  }

  function newView(timeline) {
    wordNeed = laneNeedPx(timeline);
    fitLane();
    els.laneScroll.scrollLeft = 0;
    var v = Karaoke.createView(els.panel, timeline);
    alignLyrics(timeline);
    // On a phone the card can start low on the page: bring the word, the
    // cue and the lane into view before the model plays.
    var box = els.lane.getBoundingClientRect();
    if (box.bottom > window.innerHeight && els.card.scrollIntoView) {
      els.card.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    return v;
  }

  function runProblem(index) {
    var seq = ++runSeq;
    var s = session;
    clearTimers();
    stopListenRaf();
    var problem = s.problems[index];
    s.index = index;
    els.problem.classList.remove('answered');
    els.recorded.hidden = true;
    els.recIndicator.hidden = true;
    hideActions();
    showMessage('');
    paintProgress();

    els.category.textContent = CATEGORY_TEXT[problem.category]
      ? CATEGORY_TEXT[problem.category].ja + ' · ' + CATEGORY_TEXT[problem.category].en
      : '';
    els.word.textContent = problem.word.word || problem.reading;
    els.reading.textContent = problem.reading;
    setStep('wait');

    Promise.all([
      StaticRefs.detail(problem.word, s.gender, s.gender, s.speed),
      LivePitch.load(),
    ]).then(function (results) {
      if (seq !== runSeq) return;
      // The bare word, as the front page plays it with 助詞つき練習 off.
      var reference = StaticRefs.wordOnly(results[0], problem.moraCount) || results[0];
      var timeline = Karaoke.buildTimeline(reference, s.speed);
      if (!timeline) throw new Error('no morae');
      var run = { seq: seq, index: index, problem: problem, reference: reference, timeline: timeline };
      s.references[index] = reference;
      if (view) view.detach();
      if (!session.laneNeed) session.laneNeed = laneNeedPx(timeline);
      view = newView(timeline);
      listen(run);
    }).catch(function (err) {
      if (seq !== runSeq) return;
      setStep('done');
      showMessage('お手本を読み込めませんでした', 'Could not load the model for this word (' + ((err && err.message) || 'error') + ').');
      offerActions(index, { tryAgain: true, skip: true });
    });
  }

  // LISTEN: the model plays and the karaoke cursor follows the clip itself,
  // so the lyric line lights up mora by mora as it is heard.
  function listen(run) {
    if (run.seq !== runSeq) return;
    hideActions();
    showMessage('');
    setStep('listen');
    var s = session;
    var audio = referenceAudio(run.problem, s.gender, s.speed);
    var origin = run.reference.moras[0].start_s;
    var stopAt = stopAtFor(run.reference, s.speed);
    function frame() {
      if (run.seq !== runSeq) return;
      var t = audio.currentTime / s.speed - origin;
      view.update(t, [], null);
      followCursor(t, run.timeline);
      listenRaf = requestAnimationFrame(frame);
    }
    // A backstop in case the media events never come. It is armed when the
    // clip starts playing, not before: on a slow connection the load alone
    // can take seconds, and a cap counted from here would cut the model off
    // and open the mic before the learner had heard the word. A clip that
    // never starts at all still gets LOAD_GRACE_MS before the cap arms.
    var capMs = (origin + run.timeline.span) * 1000 + 3000;
    var cap = new Promise(function (resolve) {
      var armed = false;
      function arm() {
        if (armed) return;
        armed = true;
        audio.removeEventListener('playing', arm);
        later(capMs, run.seq, resolve);
      }
      audio.addEventListener('playing', arm);
      later(LOAD_GRACE_MS, run.seq, arm);
    });
    var playing = playClip(audio, stopAt);
    listenRaf = requestAnimationFrame(frame);
    Promise.race([playing, cap]).then(function () {
      if (run.seq !== runSeq) return;
      stopListenRaf();
      cancelReference();
      view.update(run.timeline.barEnd, [], null);
      // SPEAK, after a short breath.
      later(SPEAK_DELAY_MS, run.seq, function () { whenVisible(run.seq, function () { startTake(run); }); });
    }, function (err) {
      if (run.seq !== runSeq) return;
      stopListenRaf();
      setStep('done');
      // Autoplay refused (no user gesture the browser counts), or the clip
      // could not load: one tap plays it.
      if (err && err.name === 'NotAllowedError') {
        showMessage('ブラウザが自動再生を止めました。「再生」を押してください。', 'The browser blocked autoplay -- tap Play.');
      } else {
        showMessage('お手本を再生できませんでした', 'Could not play the model voice.');
      }
      offerActions(run.index, { play: run, skip: true });
    });
  }

  // Runs `fn` now, or once the tab is visible again: a hidden tab throttles
  // timers and stops animation frames, so a take there could not be scored.
  function whenVisible(seq, fn) {
    if (!document.hidden) { fn(); return; }
    function onVisible() {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onVisible);
      if (seq === runSeq) fn();
    }
    document.addEventListener('visibilitychange', onVisible);
  }

  function offerActions(index, opts) {
    els.actions.hidden = false;
    els.playPromptBtn.hidden = !opts.play;
    els.playPromptBtn.onclick = opts.play ? function () { listen(opts.play); } : null;
    els.tryAgainBtn.hidden = !opts.tryAgain;
    els.tryAgainBtn.onclick = opts.tryAgain ? function () { runProblem(index); } : null;
    els.skipBtn.hidden = !opts.skip;
    els.skipBtn.onclick = opts.skip ? function () { skipProblem(index); } : null;
  }

  // SPEAK: count-in, then the take, with the mouth cue and no verdict.
  function startTake(run) {
    if (run.seq !== runSeq) return;
    // Nothing may be playing when the mic opens: the model would be scored
    // as the learner's own voice.
    cancelReference();
    setStep('speak');
    var timeline = run.timeline;
    if (view) view.detach();
    var t = {
      run: run,
      scorer: Karaoke.createScorer(timeline),
      view: newView(timeline),
      raf: null,
      done: false,
      // A take recorded in a background tab is too sparse to score.
      hidden: document.hidden === true,
    };
    view = t.view;
    take = t;
    var sessionId = session.id;
    t.view.countIn(Karaoke.COUNT_IN_BEATS);
    PitchDetect.startRecording({
      tracker: function (sampleRate) { return LivePitch.createTracker(sampleRate); },
      onFrame: function (frame) { t.scorer.push(frame); },
      // The count-in is neither recorded nor judged.
      preRollMs: timeline.countIn * 1000,
      // The take stops itself at the end of the bar; this is the backstop
      // for a hidden tab, where animation frames stop entirely.
      maxDurationMs: (timeline.countIn + timeline.totalS) * 1000 + 1500,
      onAutoStop: function () { finishTake(t); },
      onAudio: function (blob) { receiveBlob(blob, sessionId, run.index); },
    }).then(function () {
      if (t.done || run.seq !== runSeq) return;
      t.raf = requestAnimationFrame(function () { tick(t); });
    }).catch(function (err) {
      if (run.seq !== runSeq || t.done) return;
      t.done = true;
      if (take === t) take = null;
      // A take quit while its mic request was pending leaves PitchDetect busy
      // until that request settles (it then tears itself down). That is not
      // the learner's problem: wait for it and try again.
      if (err && err.type === 'already-recording' && (run.busyRetries || 0) < BUSY_RETRIES) {
        run.busyRetries = (run.busyRetries || 0) + 1;
        later(BUSY_RETRY_MS, run.seq, function () { startTake(run); });
        return;
      }
      t.view.countIn(0);
      setStep('done');
      if (err && err.type === 'permission-denied') {
        showMessage('マイクの使用を許可してください。', 'Microphone access is needed -- allow it and try again.');
      } else if (err && err.type === 'no-device') {
        showMessage('マイクが見つかりません。', 'No microphone was found.');
      } else {
        showMessage('録音を開始できませんでした', 'Could not start recording (' + ((err && err.message) || 'error') + ').');
      }
      offerActions(run.index, { tryAgain: true, skip: true });
    });
  }

  function tick(t) {
    if (t.done || take !== t) return;
    var ms = PitchDetect.elapsedMs();
    if (ms === null) return;
    var timeline = t.run.timeline;
    var elapsed = ms / 1000;
    if (elapsed < 0) {
      t.view.countIn(Karaoke.COUNT_IN_BEATS - Math.floor((elapsed + timeline.countIn) / timeline.beat));
    } else {
      t.view.countIn(0);
      els.recIndicator.hidden = false;
    }
    // The cursor sits on the newest hop, through the snapshot's mapping, as
    // in js/app.js's karaokeTick. Re-judged every 50 ms, not every frame.
    var now = Date.now();
    if (!t.snap || now - t.snapAt >= 50) {
      t.snap = t.scorer.snapshot();
      t.snapAt = now;
    }
    var hops = t.scorer.frames;
    var rawNow = hops.length ? hops[hops.length - 1].rawT : elapsed - timeline.leadIn;
    var cursorT = t.snap.map ? t.snap.map(rawNow) : rawNow;
    // Neutral: dots in the learner colour, no lyric verdicts.
    t.view.update(cursorT, neutralFrames(t.snap.frames), null);
    followCursor(cursorT, timeline);
    if (elapsed >= timeline.totalS) {
      PitchDetect.stopRecording();
      finishTake(t);
      return;
    }
    t.raf = requestAnimationFrame(function () { tick(t); });
  }

  function finishTake(t) {
    if (t.done) return;
    t.done = true;
    if (t.raf) cancelAnimationFrame(t.raf);
    if (take === t) take = null;
    var run = t.run;
    if (run.seq !== runSeq) return;
    els.recIndicator.hidden = true;
    var hidden = t.hidden || document.hidden === true;
    var summary = hidden ? null : t.scorer.summary();
    t.view.countIn(0);
    t.view.update(run.timeline.barEnd + 1, neutralFrames(summary ? summary.frames : t.scorer.frames), null);
    session.results[run.index] = {
      problem: run.problem,
      summary: summary,
      scored: !hidden,
      hiddenTab: hidden,
      devoiced: devoicedIndices(run.timeline),
      reference: run.reference,
      timeline: run.timeline,
    };
    markAnswered(run);
    // Nothing heard at all says nothing about pitch -- it is the microphone.
    // Said now, not only in the report, so a dead mic does not cost the
    // learner the whole ten words.
    if (summary && summary.score === null && !summary.unclearMoras) {
      showMessage('声が聞こえませんでした。マイクを確認してください。', 'No voice was heard -- check your microphone.');
    }
  }

  function skipProblem(index) {
    var seq = ++runSeq;
    cancelReference();
    var problem = session.problems[index];
    session.results[index] = { problem: problem, summary: null, scored: false, skipped: true, devoiced: [], reference: session.references[index], timeline: null };
    hideActions();
    showMessage('');
    markAnswered({ seq: seq, index: index }, true);
  }

  // Greyed out with "recorded", no score; the learner moves on with Next,
  // which on the last word opens the report.
  function markAnswered(run, skipped) {
    setStep('done');
    els.problem.classList.add('answered');
    els.recordedText.innerHTML = '';
    els.recordedText.appendChild(document.createTextNode(skipped ? 'スキップしました' : '記録しました'));
    els.recordedText.appendChild(el('span', null, skipped ? 'Skipped' : 'Recorded'));
    els.recordedCheck.hidden = !!skipped;
    var last = run.index + 1 >= session.problems.length;
    els.nextBtn.innerHTML = '';
    els.nextBtn.appendChild(document.createTextNode(last ? '結果を見る' : '次へ'));
    els.nextBtn.appendChild(el('span', null, last ? 'See results' : 'Next word'));
    els.nextBtn.onclick = function () {
      // A Quit, Retry or second click since this word was answered: stale.
      if (run.seq !== runSeq) return;
      runSeq++;
      if (last) showReport();
      else runProblem(run.index + 1);
    };
    els.recorded.hidden = false;
    paintProgress();
    els.nextBtn.focus();
  }

  function receiveBlob(blob, sessionId, index) {
    if (!blob || !session || session.id !== sessionId) return;
    if (session.blobUrls[index]) URL.revokeObjectURL(session.blobUrls[index]);
    session.blobUrls[index] = URL.createObjectURL(blob);
    // A Blob landing after the report is drawn enables its button.
    var btn = els.report.querySelector('[data-attempt="' + index + '"]');
    if (btn) btn.disabled = false;
  }

  // ---- Report ----

  function showReport() {
    runSeq++;
    clearTimers();
    if (view) { view.destroy(); view = null; }
    setRunning(false);
    showSection('report');
    renderReport();
    els.report.scrollIntoView({ block: 'start' });
    var heading = els.report.querySelector('h2');
    if (heading) heading.focus({ preventScroll: true });
  }

  function renderReport() {
    var s = session;
    var results = s.results.map(function (r, i) {
      return r || { problem: s.problems[i], summary: null, scored: false, devoiced: [] };
    });
    var agg = aggregate(results);
    var root = els.report;
    root.innerHTML = '';

    var h = el('h2', 'sw-report-title');
    h.tabIndex = -1;
    h.appendChild(document.createTextNode('結果'));
    h.appendChild(el('span', 'sw-en', 'Results'));
    root.appendChild(h);

    var score = el('div', 'sw-score' + (agg.percent === null ? '' : agg.percent >= 80 ? ' good' : agg.percent < 50 ? ' poor' : ''));
    score.appendChild(el('span', 'sw-score-value', agg.percent === null ? '—' : agg.percent + '%'));
    score.appendChild(bilingual('span', 'sw-score-label', '音の高さが合っていた拍', 'pitch morae on target'));
    root.appendChild(score);

    var totals = el('ul', 'sw-totals');
    [
      [String(agg.correct), '正しい拍', 'morae right', 'hit'],
      [String(agg.incorrect), '違う拍', 'morae off', 'miss'],
      [String(agg.unclear), '判定できず', 'not judged', 'unclear'],
      [agg.fullWords + ' / ' + agg.words, '全部正しい単語', 'words all right', ''],
    ].forEach(function (row) {
      var li = el('li', 'sw-total ' + row[3]);
      li.appendChild(el('b', null, row[0]));
      li.appendChild(bilingual('span', 'sw-total-label', row[1], row[2]));
      totals.appendChild(li);
    });
    root.appendChild(totals);

    if (agg.noVoice || agg.notScored) {
      var parts = [];
      var en = [];
      if (agg.noVoice) {
        parts.push(agg.noVoice + '語は声が検出できませんでした');
        en.push(agg.noVoice + (agg.noVoice === 1 ? ' word' : ' words') + ' with no voice detected');
      }
      if (agg.notScored) {
        parts.push(agg.notScored + '語は採点していません');
        en.push(agg.notScored + (agg.notScored === 1 ? ' word' : ' words') + ' not scored (skipped or recorded in a background tab)');
      }
      root.appendChild(bilingual('p', 'sw-note', parts.join('、') + '（割合には含みません）。', en.join('; ') + ' -- left out of the percentage.'));
    }

    var fb = el('ul', 'sw-feedback');
    feedback(agg).forEach(function (line) { fb.appendChild(bilingual('li', null, line.ja, line.en)); });
    root.appendChild(fb);

    var rows = el('ol', 'sw-rows');
    results.forEach(function (r, i) { rows.appendChild(renderRow(r, i)); });
    root.appendChild(rows);

    var end = el('div', 'sw-end-actions');
    var back = el('a', 'secondary-btn sw-end-btn');
    back.href = './';
    back.appendChild(bilingual('span', null, 'メインに戻る', 'Back to main'));
    var retry = el('button', 'secondary-btn sw-end-btn');
    retry.type = 'button';
    retry.appendChild(bilingual('span', null, 'もう一度', 'Retry this session'));
    retry.addEventListener('click', function () { startSession(s.problems.slice()); });
    var fresh = el('button', 'primary-btn sw-end-btn');
    fresh.type = 'button';
    fresh.appendChild(bilingual('span', null, '新しい10語', 'New 10 words'));
    fresh.addEventListener('click', function () { startSession(newDraw()); });
    var sentences = el('a', 'secondary-btn sw-end-btn');
    sentences.href = 'speaking-sentence/';
    sentences.appendChild(bilingual('span', null, '文で話す練習へ', 'Speaking: sentences'));
    [back, retry, fresh, sentences].forEach(function (b) { end.appendChild(b); });
    root.appendChild(end);
  }

  function renderRow(r, i) {
    var p = r.problem;
    var o = outcomeOf(r);
    var li = el('li', 'sw-row ' + (o.state !== 'scored' ? 'none' : o.full ? 'full' : 'partial'));
    li.appendChild(el('span', 'sw-row-num', String(i + 1)));

    var word = el('div', 'sw-row-word');
    var kanji = el('span', 'sw-row-kanji', p.word.word || p.reading);
    kanji.lang = 'ja';
    word.appendChild(kanji);
    var reading = el('span', 'sw-row-reading', p.reading);
    reading.lang = 'ja';
    word.appendChild(reading);
    var type = accentType(p.moraCount, p.accentNum);
    var cat = CATEGORY_TEXT[p.category] || { ja: '', en: '' };
    word.appendChild(bilingual('span', 'sw-row-cat', cat.ja + ' · ' + ACCENT_TEXT[type].ja,
      cat.en + ', ' + ACCENT_TEXT[type].name));
    li.appendChild(word);

    var target = el('div', 'sw-row-target');
    var morae = PitchDiagram.moraSplit(p.reading);
    // The bare word only: pitchLevels' trailing entry is the particle after
    // the word, which this test never plays or judges.
    target.innerHTML = PitchDiagram.renderSVG(PitchDiagram.pitchLevels(p.moraCount, p.accentNum).slice(0, p.moraCount), {
      trailing: false,
      kana: morae,
      label: 'Target pitch for ' + p.reading,
    });
    li.appendChild(target);

    var result = el('div', 'sw-row-result');
    if (o.moras.length && o.state !== 'not-scored') {
      var line = el('span', 'sw-moras');
      line.lang = 'ja';
      o.moras.forEach(function (m) {
        // No voice: nothing was judged, and silence is even right for a
        // devoiced mora -- grey, not a row of red misses.
        var status = o.state === 'no-voice' ? 'unclear' : m.status;
        var chip = el('span', 'sw-mora ' + status + (m.devoiced ? ' devoiced' : ''));
        chip.appendChild(el('span', 'sw-mora-kana', m.kana));
        chip.appendChild(el('span', 'sw-mora-mark', status === 'hit' ? '✓' : status === 'miss' ? '✗' : '–'));
        chip.title = (status === 'hit' ? 'right' : status === 'miss' ? 'off' : 'not judged') + (m.devoiced ? ' (devoiced: keep it quiet)' : '');
        line.appendChild(chip);
      });
      result.appendChild(line);
    }
    if (o.state === 'scored') {
      result.appendChild(el('span', 'sw-row-count', o.hits + '/' + o.total));
    }
    li.appendChild(result);

    var parts = o.state === 'not-scored'
      ? (r.skipped
        ? { ja: 'スキップしました', en: 'skipped' }
        : { ja: '採点していません（バックグラウンドで録音）', en: 'not scored -- the tab was in the background' })
      : Karaoke.summaryParts(r.summary);
    if (parts) li.appendChild(bilingual('p', 'sw-row-text', parts.ja, parts.en));

    var play = el('div', 'sw-row-play');
    var refBtn = el('button', 'secondary-btn sw-play', '▶ お手本');
    refBtn.type = 'button';
    refBtn.title = 'Play the model';
    refBtn.disabled = !r.reference;
    refBtn.addEventListener('click', function () { playReportReference(r); });
    var youBtn = el('button', 'secondary-btn sw-play', '▶ あなた');
    youBtn.type = 'button';
    youBtn.title = 'Play your take';
    youBtn.dataset.attempt = String(i);
    youBtn.disabled = !session.blobUrls[i];
    youBtn.addEventListener('click', function () { playReportAttempt(i); });
    play.appendChild(refBtn);
    play.appendChild(youBtn);
    li.appendChild(play);
    return li;
  }

  function playReportReference(r) {
    if (!session || !r.reference) return;
    stopAttemptAudio();
    var audio = referenceAudio(r.problem, session.gender, session.speed);
    playClip(audio, stopAtFor(r.reference, session.speed)).catch(function () { /* the button can be pressed again */ });
  }

  function playReportAttempt(index) {
    var url = session && session.blobUrls[index];
    if (!url) return;
    cancelReference();
    if (!attemptAudio) {
      attemptAudio = new Audio();
      attemptAudio.preload = 'auto';
    }
    if (attemptAudio.getAttribute('src') !== url) attemptAudio.src = url;
    try { attemptAudio.currentTime = 0; } catch (e) { /* ignore */ }
    var playing = attemptAudio.play();
    if (playing && typeof playing.catch === 'function') playing.catch(function () { /* pressed again later */ });
  }

  // ---- Side controls and boot ----

  function setupSegmented(buttons, key, value) {
    function paint(v) {
      buttons.forEach(function (b) {
        var on = String(b.dataset.value) === String(v);
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    paint(value);
    buttons.forEach(function (b) {
      b.addEventListener('click', function () {
        // Fixed while a test runs (the buttons are disabled then, too).
        if (session && els.report.hidden) return;
        var v = key === 'speechRate' ? Number(b.dataset.value) : b.dataset.value;
        SettingsManager.set(key, v);
        paint(v);
      });
    });
  }

  // A silent clip played (and paused) inside the Start gesture, so the
  // reference element may play later without one.
  var SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  function unlockAudio() {
    if (!refAudio) {
      refAudio = new Audio();
      refAudio.preload = 'auto';
    }
    try {
      refAudio.src = SILENT_WAV;
      var p = refAudio.play();
      if (p && typeof p.then === 'function') p.then(function () { refAudio.pause(); }, function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  // Asks for the microphone once, and lets it go straight away: the takes
  // open their own stream. Resolves when allowed (or when there is no
  // getUserMedia to ask, which PitchDetect.isSupported() already reported).
  function askMic() {
    var md = typeof navigator !== 'undefined' && navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') return Promise.resolve();
    return md.getUserMedia({ audio: true }).then(function (stream) {
      stream.getTracks().forEach(function (track) { track.stop(); });
    });
  }

  function showStartMessage(ja, en) { setBilingual(els.startMessage, ja, en); }

  function boot() {
    els = {
      main: $('sw-main'),
      card: $('sw-card'),
      notice: $('unsupported-notice'),
      noticeText: $('unsupported-notice-text'),
      progress: $('sw-progress'),
      progressText: $('sw-progress-text'),
      dots: $('sw-dots'),
      quitBtn: $('sw-quit'),
      start: $('sw-start'),
      startBtn: $('sw-start-btn'),
      startMessage: $('sw-start-message'),
      problem: $('sw-problem'),
      category: $('sw-category'),
      word: $('sw-word'),
      reading: $('sw-reading'),
      cue: $('sw-cue'),
      cueJa: $('sw-cue-ja'),
      cueEn: $('sw-cue-en'),
      panel: $('karaoke-panel'),
      recorded: $('sw-recorded'),
      recordedText: document.querySelector('#sw-recorded .sw-recorded-text'),
      recordedCheck: document.querySelector('#sw-recorded .sw-recorded-check'),
      nextBtn: $('sw-next-btn'),
      lane: $('sw-lane'),
      laneScroll: $('sw-lane-scroll'),
      recIndicator: $('rec-indicator'),
      message: $('sw-message'),
      actions: $('sw-actions'),
      playPromptBtn: $('sw-play-prompt'),
      tryAgainBtn: $('sw-try-again'),
      skipBtn: $('sw-skip'),
      report: $('sw-report'),
      voiceButtons: Array.prototype.slice.call(document.querySelectorAll('#voice-group .segmented-btn')),
      rateButtons: Array.prototype.slice.call(document.querySelectorAll('#rate-group .segmented-btn')),
    };

    if (!PitchDetect.isSupported()) {
      els.noticeText.textContent = UNSUPPORTED[PitchDetect.unsupportedReason()] || UNSUPPORTED['no-media-devices'];
      els.notice.hidden = false;
      els.card.hidden = true;
      return;
    }

    setupSegmented(els.voiceButtons, 'voiceGender', currentGender());
    setupSegmented(els.rateButtons, 'speechRate', currentSpeed());
    els.quitBtn.addEventListener('click', quit);
    els.startBtn.disabled = true;
    // The Start click is the user gesture that unlocks audio and the mic
    // for the rest of the test.
    els.startBtn.addEventListener('click', function () {
      if (!ready || starting) return;
      // Both inside the gesture. iOS Safari lets an <audio> play later only
      // if it was first played in a gesture; and asking for the mic now puts
      // the permission prompt on this tap, not in the middle of word 1's
      // count-in.
      unlockAudio();
      starting = true;
      els.startBtn.disabled = true;
      askMic().then(function () {
        starting = false;
        els.startBtn.disabled = false;
        startSession(newDraw());
      }, function (err) {
        starting = false;
        els.startBtn.disabled = false;
        if (err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError')) {
          showStartMessage('マイクが見つかりません。', 'No microphone was found.');
        } else {
          showStartMessage('マイクの使用を許可してください。', 'Microphone access is needed -- allow it and press Start again.');
        }
      });
    });
    // Leaving mid-test throws the takes away: ask first.
    Array.prototype.forEach.call(document.querySelectorAll('.mode-switch'), function (a) {
      a.addEventListener('click', function (e) {
        if (session && !els.problem.hidden && !window.confirm('テストを中止して戻りますか？\nLeave the test? Your takes so far will be lost.')) {
          e.preventDefault();
        }
      });
    });
    showSection('start');

    var words = fetch('data/words.json').then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
    Promise.all([words, StaticRefs.load()]).then(function (results) {
      allWords = Array.isArray(results[0]) ? results[0] : [];
      if (!results[1]) throw new Error('no references');
      ready = allWords.length > 0;
      els.startBtn.disabled = !ready;
      if (!ready) showStartMessage('単語データを読み込めませんでした', 'Could not load the words.');
    }).catch(function (err) {
      showStartMessage('お手本データを読み込めませんでした', 'Could not load the model voices (' + ((err && err.message) || 'error') + ').');
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden && take && !take.done) take.hidden = true;
    });
    // Before any view's own resize listener (views are built later), so a
    // view redraws at the lane's new width.
    window.addEventListener('resize', fitLane);
  }

  return {
    LENGTH_BUCKETS: LENGTH_BUCKETS,
    laneNeedPx: laneNeedPx,
    KANA_PX: KANA_PX,
    CATEGORIES: CATEGORIES,
    CATEGORY_TEXT: CATEGORY_TEXT,
    ACCENT_TEXT: ACCENT_TEXT,
    moraCountOf: moraCountOf,
    bucketOf: bucketOf,
    accentType: accentType,
    makeRng: makeRng,
    drawSession: drawSession,
    neutralFrames: neutralFrames,
    devoicedIndices: devoicedIndices,
    outcomeOf: outcomeOf,
    aggregate: aggregate,
    feedback: feedback,
    snapSpeed: snapSpeed,
    boot: boot,
  };
});

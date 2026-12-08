// speaking-sentence.js -- the speaking-sentence section (speaking-sentence/index.html): whole sentences
// instead of single words.
//
// Each sentence is a pre-generated VOICEVOX reference (js/sentence-refs.js)
// in the same shape as a word reference, so the take runs through the
// pitch-accent mode's own timeline, live scorer and view (js/karaoke.js)
// unchanged: count-in, moving bar, live pitch, green/red/grey morae. What is
// new here is only the page around it -- choosing a sentence, its per-phrase
// target diagrams, and the per-phrase result chips (phraseFeedback). A long
// (長い) sentence is paged a few accent phrases at a time, karaoke-style
// (Karaoke.segmentsFor + createView's opts.segments), and "▶ Play" drives the
// preview's cursor from the model voice so the lyrics and pages follow it.
//
// The take runner follows js/app.js's startKaraokeFlow / karaokeTick /
// finishKaraoke, including its rules: nothing may be playing when the mic
// opens (the reference would be scored as the learner), and every async step
// checks `attemptSeq` so a late Blob or a stale playback never lands on a
// take that has been discarded.
//
// UMD-style: Node gets the pure helpers; the browser also boots the page.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.SpeakingSentence = api;
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.boot);
      else api.boot();
    }
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- Pure helpers (tested in js/__tests__/speaking-sentence-test.js) ---

  // H/L per mora of one accent phrase, from where its pitch falls (`drop`,
  // the 1-based mora the fall comes after; null when it does not fall inside
  // the phrase). The usual Tokyo shape: low first mora unless the fall is
  // right after it, high up to the fall, low after.
  function phraseLevels(moraCount, drop) {
    var levels = [];
    for (var i = 0; i < moraCount; i++) {
      if (drop === 1) levels.push(i === 0 ? 'H' : 'L');
      else if (!drop) levels.push(i === 0 ? 'L' : 'H');
      else levels.push(i === 0 ? 'L' : (i < drop ? 'H' : 'L'));
    }
    return levels;
  }

  // Per-phrase result from the scorer's summary morae. For each phrase
  // ({kana, start, end} mora spans of the reference): how many of its counted
  // morae were judged, how many were right, which were wrong, and a status:
  //   'good'    every judged mora right
  //   'miss'    at least one wrong
  //   'unclear' nothing judged (not reached, or the pitch could not be read)
  function phraseFeedback(phrases, moras) {
    return (phrases || []).map(function (p) {
      var judged = 0;
      var hits = 0;
      var missed = [];
      for (var i = p.start; i < p.end && i < moras.length; i++) {
        var m = moras[i];
        if (!m || !m.counted || m.status === 'unclear') continue;
        judged++;
        if (m.status === 'hit') hits++;
        else missed.push(m.kana);
      }
      return {
        kana: p.kana,
        judged: judged,
        hits: hits,
        missed: missed,
        status: judged === 0 ? 'unclear' : (missed.length ? 'miss' : 'good'),
      };
    });
  }

  // The headline under the panel: how many phrases came out right.
  function phraseSummary(feedback) {
    var judged = feedback.filter(function (f) { return f.status !== 'unclear'; });
    var good = judged.filter(function (f) { return f.status === 'good'; }).length;
    if (!judged.length) return null;
    return {
      ja: 'アクセント句 ' + good + '/' + judged.length + ' 正しい',
      en: good + ' of ' + judged.length + ' accent phrases right',
      all: good === judged.length,
    };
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

  var els = {};
  var current = null;          // the sentence on screen (a manifest entry)
  var attemptSeq = 0;
  var session = null;          // the running or last take
  var preview = null;          // the sentence's preview view, before a take
  var recordingActive = false; // from Record until the take is finished
  var refAudio = null;
  var attemptAudio = null;
  var attemptAudioUrl = null;
  var comparing = false;
  var finishClip = null;
  var tracking = null;         // the rAF loop following "▶ Play" on the preview

  var COMPARE_GAP_MS = 400;
  var UNSUPPORTED = {
    'insecure-context': 'マイク録音には安全な接続が必要です。\nMicrophone recording needs a secure context: use http://localhost when serving locally, or HTTPS when deployed.',
    'no-media-devices': 'お使いのブラウザはマイク録音に対応していません。\nThis browser does not support microphone recording. Try a recent Chrome, Firefox, Edge or Safari.',
    'no-audio-context': 'お使いのブラウザは音声解析に対応していません。\nThis browser does not support the Web Audio API. Try a recent Chrome, Firefox, Edge or Safari.',
  };

  function $(id) { return document.getElementById(id); }

  function speed() {
    return snapSpeed(SettingsManager.get('speechRate'), Karaoke.SPEEDS);
  }
  function voiceGender() {
    return SettingsManager.get('voiceGender') === 'male' ? 'male' : 'female';
  }
  function level() {
    var value = SettingsManager.get('sentenceLevel');
    return SentenceRefs.LEVELS.indexOf(value) !== -1 ? value : 'all';
  }

  function detailFor(sentence, s) {
    // The voice heard also picks the range voices (as js/app.js's
    // learnerGender()): one choice, not two.
    return SentenceRefs.detail(sentence, voiceGender(), voiceGender(), s);
  }

  // ---- Sentence card ----

  function renderSentence(sentence) {
    els.text.textContent = sentence.text;
    els.en.textContent = sentence.en || '';
    els.en.hidden = !sentence.en;
    els.phrases.innerHTML = '';
    sentence.phrases.forEach(function (p) {
      var morae = PitchDiagram.moraSplit(p.kana);
      var box = document.createElement('span');
      box.className = 'phrase-box';
      box.innerHTML = PitchDiagram.renderSVG(phraseLevels(morae.length, p.drop), {
        trailing: false,
        kana: morae,
        label: p.kana,
      });
      els.phrases.appendChild(box);
    });
  }

  // Marks where each accent phrase starts on the karaoke lyric line, so the
  // learner sees the sentence's phrasing while reading along. A paged view
  // keeps one .k-mora per mora in order, and its faint next-page line marks
  // each mora's index in data-i, so both get the same gaps.
  function markPhrases(reference) {
    var spans = els.panel.querySelectorAll('.k-mora');
    (reference.phrases || []).forEach(function (p, i) {
      if (i <= 0) return;
      if (spans[p.start]) spans[p.start].classList.add('k-phrase-start');
      var ghost = els.panel.querySelector('.k-next-mora[data-i="' + p.start + '"]');
      if (ghost) ghost.classList.add('k-phrase-start');
    });
    Array.prototype.forEach.call(els.panel.querySelectorAll('.k-mora, .k-next-mora'), function (el) {
      if (el.textContent === '、' || el.textContent === '。') el.classList.add('k-pause');
    });
    els.panel.classList.add('karaoke-sentence');
  }

  // The view for a sentence: a long one is paged at its accent phrases
  // (Karaoke.segmentsFor; a short one comes back as a single page, which
  // draws as before). The phrases also keep each one on a single line.
  function createView(timeline, reference) {
    var phrases = reference.phrases || [];
    var segments = Karaoke.segmentsFor(timeline, phrases);
    var view = Karaoke.createView(els.panel, timeline, { segments: segments, phrases: phrases });
    markPhrases(reference);
    return view;
  }

  function showPreview() {
    if (!current) return;
    var sentence = current;
    var seq = attemptSeq;
    detailFor(sentence, speed()).then(function (reference) {
      if (sentence !== current || seq !== attemptSeq || recordingActive) return;
      var timeline = Karaoke.buildTimeline(reference, speed());
      if (!timeline) return;
      stopTracking();
      if (preview) preview.view.detach();
      dropSession();
      preview = {
        view: createView(timeline, reference),
        timeline: timeline,
        reference: reference,
        sentence: sentence,
        voice: voiceGender(),
      };
      // "▶ Play" pressed while this was loading: the model voice is already
      // playing, and the old preview it could not follow is gone.
      if (refAudio && finishClip && !refAudio.paused && !comparing) trackReference(refAudio);
    }).catch(function (err) {
      if (sentence !== current) return;
      showMessage('お手本を読み込めませんでした / Could not load this sentence (' + ((err && err.message) || 'error') + ').');
    });
  }

  function showMessage(text) {
    els.message.hidden = !text;
    els.message.textContent = text || '';
  }

  function clearResult() {
    els.feedback.hidden = true;
    els.feedback.innerHTML = '';
    els.phraseResult.hidden = true;
    els.phraseResult.textContent = '';
    showMessage('');
    releaseAttemptAudio();
    els.retryBtn.hidden = true;
  }

  function nextSentence() {
    var list = SentenceRefs.byLevel(SentenceRefs.sentences(), level());
    var sentence = SentenceRefs.pick(list, current);
    if (!sentence) return;
    cancelReference();
    clearResult();
    current = sentence;
    renderSentence(sentence);
    showPreview();
  }

  // ---- Reference playback ----

  function playClip(audio) {
    if (finishClip) finishClip();
    return new Promise(function (resolve, reject) {
      var done = false;
      var started = false;
      function cleanup() {
        done = true;
        audio.removeEventListener('ended', finish);
        audio.removeEventListener('pause', onPause);
        if (finishClip === finish) finishClip = null;
      }
      function finish() { if (!done) { cleanup(); resolve(); } }
      function onPause() { if (started) finish(); }
      finishClip = finish;
      audio.addEventListener('ended', finish);
      audio.addEventListener('pause', onPause);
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

  function playReference() {
    if (!current) return Promise.resolve();
    if (!refAudio) {
      refAudio = new Audio();
      refAudio.preload = 'auto';
    }
    refAudio.src = SentenceRefs.audioUrl(current, voiceGender());
    var rate = speed();
    refAudio.defaultPlaybackRate = rate;
    refAudio.playbackRate = rate;
    refAudio.preservesPitch = true;
    refAudio.mozPreservesPitch = true;
    refAudio.webkitPreservesPitch = true;
    return playClip(refAudio);
  }

  // While the model voice plays, the preview's cursor follows it, so the
  // lyrics light up and a long sentence's pages turn with the voice. The
  // clip plays at `speed` with the scaled reference's timing, so timeline
  // t = media time / speed - the scaled first mora's start. Never during a
  // take: a take owns the view, and startTake() cancels the reference.
  //
  // Only a preview of the sentence and voice now playing: after Next, a
  // level or a voice change, the old preview is still on screen until the
  // new one has loaded (showPreview then starts tracking it).
  function trackReference(audio) {
    stopTracking();
    if (!audio || !preview || recordingActive) return null;
    var p = preview;
    if (p.sentence !== current || p.voice !== voiceGender() || p.timeline.speed !== speed()) return null;
    var origin = p.reference.moras[0].start_s;
    var rate = p.timeline.speed;
    var loop = { raf: null, preview: p };
    function frame() {
      if (tracking !== loop) return;
      if (preview !== p || recordingActive) { stopTracking(); return; }
      // Ended, or stopped from elsewhere (a take, Next, a voice change).
      if (audio.paused) { stopTracking(); return; }
      p.view.update(audio.currentTime / rate - origin, []);
      loop.raf = requestAnimationFrame(frame);
    }
    tracking = loop;
    loop.raf = requestAnimationFrame(frame);
    return loop;
  }

  // Ends the tracking and puts the preview's cursor back at the start (on
  // page one).
  function stopTracking() {
    var loop = tracking;
    if (!loop) return;
    tracking = null;
    if (loop.raf) cancelAnimationFrame(loop.raf);
    if (preview === loop.preview && !recordingActive) {
      preview.view.update(preview.timeline.barStart - 1, []);
    }
  }

  function cancelReference() {
    stopTracking();
    if (finishClip) finishClip();
    if (!refAudio) return;
    try {
      refAudio.pause();
      refAudio.currentTime = 0;
    } catch (e) { /* ignore */ }
  }

  // ---- The learner's own take ----

  // Forgets the take on screen. Its view stops listening for resizes (each
  // one otherwise redrew a canvas no longer on the page, for as long as
  // the page was open); what it drew stays until the next view replaces it.
  function dropSession() {
    if (session && session.view) session.view.detach();
    session = null;
  }

  function releaseAttemptAudio() {
    comparing = false;
    attemptSeq++;
    if (attemptAudio) {
      try { attemptAudio.pause(); } catch (e) { /* ignore */ }
      attemptAudio.removeAttribute('src');
      try { attemptAudio.load(); } catch (e) { /* ignore */ }
    }
    if (attemptAudioUrl) {
      URL.revokeObjectURL(attemptAudioUrl);
      attemptAudioUrl = null;
    }
    els.playbackRow.hidden = true;
    els.playbackNote.hidden = true;
    setPlaybackDisabled(false);
  }

  function receiveAttemptAudio(blob, seq) {
    if (seq !== attemptSeq || !blob) return;
    attemptAudioUrl = URL.createObjectURL(blob);
    if (!attemptAudio) {
      attemptAudio = new Audio();
      attemptAudio.preload = 'auto';
    }
    attemptAudio.src = attemptAudioUrl;
    els.playbackRow.hidden = false;
  }

  // Resolves when the take has played, or after its length plus a margin --
  // media events are not dependable enough to wait on unconditionally.
  function playAttempt(capMs) {
    if (!attemptAudioUrl) return Promise.reject(new Error('No recording to play.'));
    var audio = attemptAudio;
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () { settle(resolve); }, capMs);
      function settle(fn, arg) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        fn(arg);
      }
      function onEnded() { settle(resolve); }
      function onError() { settle(reject, new Error('Could not play the recording.')); }
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);
      try { audio.currentTime = 0; } catch (e) { /* ignore */ }
      var playing = audio.play();
      if (playing && typeof playing.then === 'function') playing.catch(function (err) { settle(reject, err); });
    });
  }

  function takeCapMs() {
    var timeline = session && session.timeline;
    return ((timeline ? timeline.countIn + timeline.totalS : 10) * 1000) + 2000;
  }

  function setPlaybackDisabled(disabled) {
    els.compareBtn.disabled = disabled;
    els.playAttemptBtn.disabled = disabled;
  }

  function showPlaybackNote(err) {
    els.playbackNote.hidden = false;
    els.playbackNote.textContent = err && err.name === 'NotAllowedError'
      ? 'The browser blocked playback -- tap the button again.'
      : 'Could not play the recording.';
  }

  function compare() {
    if (comparing || !attemptAudioUrl || !current) return;
    comparing = true;
    var seq = attemptSeq;
    setPlaybackDisabled(true);
    els.playbackNote.hidden = true;
    var refCap = new Promise(function (resolve) { setTimeout(resolve, takeCapMs()); });
    Promise.race([playReference().catch(function () { /* still play the take */ }), refCap])
      .then(function () {
        if (seq !== attemptSeq) return null;
        cancelReference();
        return new Promise(function (resolve) { setTimeout(resolve, COMPARE_GAP_MS); });
      })
      .then(function () {
        if (seq !== attemptSeq) return null;
        return playAttempt(takeCapMs());
      })
      .catch(function (err) {
        if (seq === attemptSeq) showPlaybackNote(err);
      })
      .then(function () {
        if (seq !== attemptSeq) return;
        comparing = false;
        setPlaybackDisabled(false);
      });
  }

  // ---- Recording ----

  function setTakeControls(running) {
    els.nextBtn.disabled = running;
    els.playBtn.disabled = running;
    els.levelButtons.forEach(function (b) { b.disabled = running; });
    els.card.classList.toggle('karaoke-running', running);
  }

  function recordingFailed(err) {
    recordingActive = false;
    els.recIndicator.hidden = true;
    els.recordBtn.disabled = false;
    els.recordBtn.textContent = 'Record';
    setTakeControls(false);
    showMessage(err && err.type === 'permission-denied'
      ? 'Microphone access is needed to practise -- allow it and try again.'
      : ((err && err.message) || 'Could not start recording.'));
  }

  function startTake() {
    if (!current || recordingActive) return;
    cancelReference();
    clearResult();
    recordingActive = true;
    els.recordBtn.disabled = true;
    setTakeControls(true);

    dropSession();
    var seq = ++attemptSeq;
    var s = speed();
    Promise.all([detailFor(current, s), LivePitch.load()])
      .then(function (results) {
        if (seq !== attemptSeq) return null;
        var reference = results[0];
        var timeline = Karaoke.buildTimeline(reference, s);
        if (!timeline) throw new Error('This sentence has no morae.');
        stopTracking();
        if (preview) { preview.view.detach(); preview = null; }
        var take = {
          seq: seq,
          reference: reference,
          timeline: timeline,
          scorer: Karaoke.createScorer(timeline),
          view: createView(timeline, reference),
          raf: null,
          done: false,
        };
        session = take;
        return PitchDetect.startRecording({
          tracker: function (sampleRate) { return LivePitch.createTracker(sampleRate); },
          onFrame: function (frame) { take.scorer.push(frame); },
          preRollMs: timeline.countIn * 1000,
          maxDurationMs: (timeline.countIn + timeline.totalS) * 1000 + 1500,
          onAutoStop: function (trace) { finishTake(take, trace); },
          onAudio: function (blob) { receiveAttemptAudio(blob, seq); },
        }).then(function () {
          if (take.done) return;
          els.recordBtn.disabled = false;
          els.recordBtn.textContent = 'Stop';
          take.raf = requestAnimationFrame(function () { tick(take); });
        });
      })
      .catch(function (err) {
        if (seq !== attemptSeq) return;
        dropSession();
        recordingFailed(err && err.type ? err : { message: 'Could not start the take (' + ((err && err.message) || 'no reference') + ').' });
        showPreview();
      });
  }

  function tick(take) {
    if (take.done || session !== take) return;
    var ms = PitchDetect.elapsedMs();
    if (ms === null) return;
    var timeline = take.timeline;
    var elapsed = ms / 1000;
    if (elapsed < 0) {
      take.view.countIn(Karaoke.COUNT_IN_BEATS - Math.floor((elapsed + timeline.countIn) / timeline.beat));
    } else {
      take.view.countIn(0);
      els.recIndicator.hidden = false;
    }
    var now = Date.now();
    if (!take.snap || now - take.snapAt >= 50) {
      take.snap = take.scorer.snapshot();
      take.snapAt = now;
    }
    var hops = take.scorer.frames;
    var rawNow = hops.length ? hops[hops.length - 1].rawT : elapsed - timeline.leadIn;
    var cursorT = take.snap.map ? take.snap.map(rawNow) : rawNow;
    take.view.update(cursorT, take.snap.frames, take.snap.moras);
    if (elapsed >= timeline.totalS) {
      finishTake(take, PitchDetect.stopRecording());
      return;
    }
    take.raf = requestAnimationFrame(function () { tick(take); });
  }

  function finishTake(take) {
    if (take.done) return;
    take.done = true;
    if (take.raf) cancelAnimationFrame(take.raf);
    recordingActive = false;
    els.recIndicator.hidden = true;
    els.recordBtn.textContent = 'Record';
    els.recordBtn.disabled = false;
    els.retryBtn.hidden = false;
    setTakeControls(false);
    if (document.hidden) {
      showMessage('This tab was in the background while recording, so the take could not be scored -- keep the page visible and try again.');
      take.view.finish(null, take.scorer.frames);
      return;
    }
    var summary = take.scorer.summary();
    take.view.finish(summary, summary.frames || take.scorer.frames);
    if (summary.score === null) return;
    renderPhraseFeedback(phraseFeedback(take.reference.phrases, summary.moras));
  }

  function renderPhraseFeedback(feedback) {
    var head = phraseSummary(feedback);
    els.phraseResult.hidden = !head;
    if (head) {
      els.phraseResult.className = 'phrase-result' + (head.all ? ' good' : '');
      els.phraseResult.innerHTML = '';
      var ja = document.createElement('span');
      ja.lang = 'ja';
      ja.textContent = head.ja;
      var en = document.createElement('span');
      en.className = 'phrase-result-en';
      en.textContent = head.en;
      els.phraseResult.appendChild(ja);
      els.phraseResult.appendChild(en);
    }
    els.feedback.innerHTML = '';
    feedback.forEach(function (f) {
      var chip = document.createElement('li');
      chip.className = 'phrase-chip ' + f.status;
      var mark = f.status === 'good' ? '✓' : f.status === 'miss' ? '✗' : '–';
      var label = document.createElement('span');
      label.lang = 'ja';
      label.textContent = f.kana + ' ' + mark;
      chip.appendChild(label);
      if (f.status === 'miss') {
        var note = document.createElement('span');
        note.className = 'phrase-chip-note';
        note.lang = 'ja';
        note.textContent = f.missed.map(function (k) { return '「' + k + '」'; }).join('') + 'の高さ';
        chip.appendChild(note);
      }
      chip.title = f.status === 'unclear' ? 'not judged' : (f.hits + ' of ' + f.judged + ' morae right');
      els.feedback.appendChild(chip);
    });
    els.feedback.hidden = !feedback.length;
  }

  function stopTake() {
    if (session && !session.done && recordingActive) finishTake(session, PitchDetect.stopRecording());
  }

  // ---- Side controls ----

  function setupSegmented(container, key, current, onChange) {
    var buttons = Array.prototype.slice.call(container.querySelectorAll('.segmented-btn'));
    function paint(value) {
      buttons.forEach(function (b) {
        var on = String(b.dataset.value) === String(value);
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    paint(current);
    buttons.forEach(function (b) {
      b.addEventListener('click', function () {
        if (recordingActive) return;
        var value = key === 'speechRate' ? Number(b.dataset.value) : b.dataset.value;
        SettingsManager.set(key, value);
        paint(value);
        if (onChange) onChange(value);
      });
    });
  }

  function paintLevels() {
    var all = SentenceRefs.sentences();
    var chosen = level();
    els.levelButtons.forEach(function (b) {
      var value = b.dataset.level;
      var on = value === chosen;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var count = b.querySelector('.shortcut-count');
      if (count) count.textContent = String(SentenceRefs.byLevel(all, value).length);
    });
  }

  function setupControls() {
    // The clip playing is in the old voice or at the old rate: stopped, as
    // Next does, rather than left playing with nothing following it.
    setupSegmented(els.voiceGroup, 'voiceGender', voiceGender(), function () {
      if (!comparing) cancelReference();
      if (!recordingActive && !session) showPreview();
    });
    setupSegmented(els.rateGroup, 'speechRate', speed(), function () {
      if (!comparing) cancelReference();
      // A take on screen keeps its own timeline; only the preview follows.
      if (!recordingActive && !session) showPreview();
    });
    els.levelButtons.forEach(function (b) {
      b.addEventListener('click', function () {
        if (recordingActive) return;
        SettingsManager.set('sentenceLevel', b.dataset.level);
        paintLevels();
        dropSession();
        nextSentence();
      });
    });
    paintLevels();

    els.playBtn.addEventListener('click', function () {
      if (recordingActive) return;
      var playing = playReference();
      // A second click restarts the clip: the first click's promise then
      // settles, and must not stop the tracking this click started.
      var loop = trackReference(refAudio);
      playing.then(function () {
        if (loop && tracking === loop) stopTracking();
      }, function () {
        if (loop && tracking === loop) stopTracking();
        showMessage('お手本を再生できませんでした / Could not play the model voice.');
      });
    });
    els.recordBtn.addEventListener('click', function () {
      if (recordingActive) stopTake();
      else startTake();
    });
    els.retryBtn.addEventListener('click', function () {
      if (recordingActive) return;
      // Compare's reference leg may be playing: not over the fresh preview.
      cancelReference();
      dropSession();
      clearResult();
      showPreview();
    });
    els.nextBtn.addEventListener('click', function () {
      if (recordingActive) return;
      dropSession();
      nextSentence();
    });
    els.compareBtn.addEventListener('click', compare);
    els.playAttemptBtn.addEventListener('click', function () {
      if (comparing) return;
      cancelReference();
      var seq = attemptSeq;
      playAttempt(takeCapMs()).catch(function (err) {
        if (seq === attemptSeq) showPlaybackNote(err);
      });
    });

    // A pointer click leaves the button focused, and the Space shortcut
    // below skips a focused button -- blur it (keyboard activation reports
    // detail 0 and is left alone). Same as js/app.js.
    els.card.addEventListener('click', function (e) {
      if (e.detail === 0) return;
      var btn = e.target.closest && e.target.closest('button');
      if (btn) btn.blur();
    });
    document.addEventListener('keydown', function (e) {
      if (e.repeat || e.code !== 'Space') return;
      var tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'A') return;
      if (els.card.hidden || els.recordBtn.disabled) return;
      e.preventDefault();
      els.recordBtn.click();
    });
  }

  function boot() {
    els = {
      card: $('sentence-card'),
      text: $('sentence-text'),
      en: $('sentence-en'),
      phrases: $('sentence-phrases'),
      panel: $('karaoke-panel'),
      phraseResult: $('phrase-result'),
      feedback: $('phrase-feedback'),
      message: $('speaking-message'),
      playBtn: $('play-btn'),
      recordBtn: $('record-btn'),
      retryBtn: $('retry-btn'),
      nextBtn: $('next-btn'),
      recIndicator: $('rec-indicator'),
      playbackRow: $('playback-row'),
      compareBtn: $('compare-btn'),
      playAttemptBtn: $('play-attempt-btn'),
      playbackNote: $('playback-note'),
      voiceGroup: $('voice-group'),
      rateGroup: $('rate-group'),
      levelButtons: Array.prototype.slice.call(document.querySelectorAll('[data-level]')),
      notice: $('unsupported-notice'),
      noticeText: $('unsupported-notice-text'),
    };

    if (!PitchDetect.isSupported()) {
      els.noticeText.textContent = UNSUPPORTED[PitchDetect.unsupportedReason()] || UNSUPPORTED['no-media-devices'];
      els.notice.hidden = false;
      els.card.hidden = true;
      return;
    }
    SentenceRefs.load().then(function (ok) {
      if (!ok || !SentenceRefs.sentences().length) {
        els.text.textContent = '';
        showMessage('文のデータを読み込めませんでした / Could not load the sentences.');
        els.recordBtn.disabled = true;
        els.playBtn.disabled = true;
        return;
      }
      setupControls();
      nextSentence();
    });
  }

  return {
    phraseLevels: phraseLevels,
    phraseFeedback: phraseFeedback,
    phraseSummary: phraseSummary,
    snapSpeed: snapSpeed,
    boot: boot,
  };
});

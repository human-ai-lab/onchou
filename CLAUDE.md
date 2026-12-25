# CLAUDE.md

This file provides guidance to Claude Code when working with code in this
repository.

## What this is

onchou (音調) is a Japanese pitch-accent trainer: plain HTML/CSS/JS, no
framework, no build step, no `package.json`. It's a PWA (installable,
offline-capable via `sw.js`) deployed as a static site to GitHub Pages,
matching the shape of its sibling apps
([kanji-drill](https://github.com/bagustris/kanji-drill),
[kotoba](https://github.com/bagustris/kotoba),
[jlpt](https://github.com/bagustris/jlpt),
[jed](https://github.com/bagustris/jed),
[wanikanji](https://github.com/bagustris/wanikanji)).

Unlike those siblings, which quiz kanji/vocab/reading recognition, onchou is
the only one that scores a *spoken* attempt: it plays a TTS reference, records
the learner's mic input, extracts an F0 contour client-side (no ML model,
no server), and compares the resulting per-mora high/low pattern against
the word's known target pattern.

The authoritative design contract is split across five specs — read them
before making structural changes; this file is a short pointer, not a
substitute:

- `docs/superpowers/specs/2026-09-04-onchou-pitch-accent-trainer-design.md`
  for the static app. Still authoritative for everything the browser does.
- `docs/superpowers/specs/2026-11-22-onchou-karaoke-design.md` for the
  coach-only pitch-accent mode and the speech-rate setting: why live scoring
  compares steps rather than levels, why every time tolerance scales with
  1/speed. Its aubio section is superseded by the next one.
- `docs/superpowers/specs/2026-12-24-onchou-yin-tracker-design.md` for the live
  F0 tracker: why it is our own YIN and not aubio (GPL), and where and why it
  now differs from both the paper and aubio ("Past aubio").
- `docs/superpowers/specs/2026-12-24-onchou-pitch-verdict-design.md` for how
  the pitch-accent mode judges a finished take, and what that was measured on.
- `docs/superpowers/specs/2026-09-16-onchou-tts-coach-design.md` for the
  optional server-side coach. **This one deliberately retires the older
  spec's "staying serverless is a hard requirement" constraint**, which now
  scopes to the static tier only.

The static app must keep working with no server at all: the same tree is
deployed both to GitHub Pages, where no API exists, and inside the Space's
container, where one does.

## Running locally

Data is loaded via `fetch()`, so opening `index.html` directly (`file://`)
will fail to load quiz data — always serve it:

```bash
python3 -m http.server 8000
```

Microphone recording needs `getUserMedia`, which browsers generally refuse
outside `localhost`/HTTPS — serving over plain HTTP on another host won't
let you test recording.

There is no build, lint, or type-check command. Tests are plain-JS asserts
under `js/__tests__/`, matching jed's style (no framework):

```bash
for f in js/__tests__/*-test.js; do node "$f"; done
```

### The coach (optional server)

`server/` is a FastAPI app that serves the static site *and* an API from one
origin, plus a VOICEVOX Nemo engine as a child process. It is deployed as a
Docker Hugging Face Space (`tools/deploy-space.sh`) or self-hosted
(`docker-compose.yml`). None of it is involved in the GitHub Pages build.

Its Python tests need no framework and run standalone:

```bash
python server/tests/test_accent.py     # notation, mappings, browser cross-check
python server/tests/test_pipeline.py   # DSP: alignment, scoring, feedback
python server/tests/test_reference.py  # accent override + orchestrator, stub engine
python server/tests/test_api.py        # endpoint validation and limits, no engine

# Against a real engine. Skips cleanly when none is running -- but run it
# before trusting any scoring change: every scoring bug so far was caught
# here and by nothing else, because synthetic speech cannot expose a wrong
# assumption about real speech.
docker run -d -p 127.0.0.1:50121:50121 voicevox/voicevox_nemo_engine:cpu-latest
VOICEVOX_URL=http://127.0.0.1:50121 python server/tests/test_live_engine.py
```

`praat-parselmouth` is not optional in practice. `librosa.pyin` is wired as a
fallback, but without Praat a synthesized atamadaka word loses voicing on its
falling mora and the accent becomes undetectable — the failure is quiet and
looks like a scoring bug.

`test_accent.py` cross-checks the Python mora-split and H/L rules against
`js/pitch-diagram.js` over all of `data/words.json` — the server and the
browser must agree on what "mora 3" means, or per-mora feedback points at a
different syllable than the diagram highlights. If you change either
implementation, that test is the one that catches the drift.

`sw.js` must never cache `/api/*`: its fetch handler is
stale-while-revalidate for every same-origin GET, and the API is same-origin
inside the container. A cached `/api/health` reports a dead engine as alive.

**Service worker caching**: `sw.js`'s `CORE_ASSETS` list is the app shell.
If you add or rename a file under `js/` or `data/`, update that list too,
and bump `CACHE_VERSION` whenever any cached file changes, or offline
installs keep the stale copy.

## Architecture

`index.html` loads the `js/` modules as plain `<script>` tags, in
dependency order, each an IIFE-scoped global:

1. `js/pitch-diagram.js` (`PitchDiagram`) — pure rendering of the
   dot-and-line pitch-accent SVG diagram, for either the target pattern
   (from a Kanjium `accentNum`) or an arbitrary detected `H`/`L`/`unclear`
   array, in a variant-specific color so target/learner diagrams are
   visually distinct when stacked. Ported from jlpt's `pitchAccentSVG`;
   mora-splitting rule ported from kotoba's `moraSplit`.
2. `js/pitch-detect.js` (`PitchDetect`) — mic capture + per-frame F0
   estimation (`getUserMedia` → `AudioContext` → `AnalyserNode`, polled via
   `setInterval` rather than `requestAnimationFrame` so recording doesn't
   silently truncate in a backgrounded tab). Also exposes
   `PitchDetect.isSupported()`, used by `app.js` to show
   `#unsupported-notice` instead of the quiz UI on browsers without
   `getUserMedia`/Web Audio. A `MediaRecorder` tap on the *same* stream the
   analyser reads hands the caller a playable `Blob` of the take via
   `opts.onAudio` (so playback is exactly the audio that was scored), always
   *after* the trace — MediaRecorder flushes its last chunk asynchronously —
   and `null` on browsers where it isn't available (`playbackSupported()`),
   which must never gate recording itself. Each trace frame is
   `{tMs, hz, rms}` — `rms` feeds mora-segment.js's voice gate.
3. `js/mora-segment.js` (`MoraSegment`) — pure, DOM-free functions turning
   a raw pitch trace into a per-mora H/L/unclear pattern and scoring it
   against a target pattern; unit-tested against synthetic traces.
   `segmentByMora` gates frames more than `VOICE_GATE_DB` (15) below the
   take's loudest frame (the estimator reports pitch on silence), reads each
   equal-width slot `PEAK_DELAY_MS` (20) late (accent F0 events are realized
   late), and decodes with `decodeAccentPattern` — valid Tokyo patterns
   only, fit jointly with a bounded declination slope, all-'unclear' below
   `MIN_SPLIT_CENTS` (100). This replaced the 2-cluster `classifyLevels`
   (kept exported only for `ASR_JA_Vowel_Devoicing/accent/tools/pitch-accuracy-experiment.js`) after it
   measured at chance on real speech — see the 2026-09-25 addendum in the
   design spec. The no-fall shape's initial-rise requirement is waived for
   a heavy SONORANT first syllable (`heavyInitial`: ん, ー, long vowel or
   diphthong -- not っ, per the phonology), from `opts.morae`, which
   `app.js` passes, because natives don't rise there. The declination slope
   bound is 75 cents/mora, but 50 for 2-mora words, where slope and rise
   are confounded. Silent morae (`SILENT_MORAE`, `silentMorae`): a geminate
   っ and an i/u predicted devoiced by the voiceless-consonant rule (from
   github.com/bagustris/ASR_JA_Vowel_Devoicing, checked against pYIN-labelled
   JSUT audio in `ASR_JA_Vowel_Devoicing/accent/tools/paper-devoicing.py`) get no F0 value. At the word's
   edges they're left out of the voiced span's slot division, and they take
   the decoded pattern's level instead of 'unclear'. Devoicing is assumed
   only if three morae keep a voice. `js/accent-model.js` (a small learned pattern-choice
   table, built by `ASR_JA_Vowel_Devoicing/accent/tools/build-accent-model.js`) is OPT-IN only
   (`opts.useModel: true`) and is not loaded by `index.html`: it was
   learned from connected read speech and misreads on-time accent steps by
   one mora, and it's derived from research-only JSUT audio. Every constant there
   was tuned on held-out real audio AND re-checked against
   `tools/synthetic-regression.js`; change them only with both.
4. `js/pitch-contour.js` (`PitchContour`) — pure builders turning the raw
   per-frame F0 trace into a continuous learner curve (normalized to the
   recording's own median, in octaves, clamped; unvoiced frames break the
   line rather than dipping to zero) overlaid with a stylized step-line for
   the target H/L pattern. Supplementary to the dot diagram above, shown
   whenever pitch-accent mode is off (that mode draws its own live pitch
   lane instead); there is no setting for it. Its `renderSVG` is a
   thin templating wrapper left to manual verification, matching
   `pitch-diagram.js`'s own tested-builders/untested-renderer split. The
   target step-line sits on `segmentByMora`'s returned `slots` (the delayed
   windows actually scored), not a re-derived equal division.
5. `js/reference-audio.js` (`ReferenceAudio`) — the "▶ Play" button's
   backing module, via `window.speechSynthesis` only (no server-side TTS
   fallback); pure voice filtering/ranking helpers are Node-testable, live
   `speechSynthesis` calls are browser-only. `cancel()` is called by
   `app.js` on every word change and at the start of every recording — an
   utterance still playing is picked up by the mic and scored as the
   learner's own voice — so `speak()` resolves (rather than rejects) on the
   `canceled`/`interrupted` error the browser reports for a deliberate stop.
   Any other `SpeechSynthesisErrorEvent` code is run through
   `speechErrorMessage()` before it reaches `speak()`'s rejection — a raw
   spec code like `not-allowed` or `audio-busy` is not learner-facing text,
   and without this mapping it would surface verbatim under the Play
   button.
6. `js/settings.js` (`SettingsManager`) — `localStorage`-backed user
   preferences (`autoPlayReference`, `particleMode`, `karaoke`,
   `coachEnabled`, plus the front-page `voiceGender`, `speechRate` and
   `moraCount`) under the `onchou-settings` key. The
   hamburger settings panel holds only what has no front-page control;
   nothing appears in both places. A thin wrapper with no branching logic, so
   (like jlpt's own `settings.js`) it has no test file.
   `particleMode` (助詞つき練習, a switch in the right panel under the speech
   rate, off by default) has the learner say the word with what follows
   it instead of the bare word: in pitch-accent mode the carrier sentence
   (〜です / 〜こと, `sentenceMode()`), with pitch-accent mode off the word
   plus が. Off, pitch-accent
   mode uses the word's own reference, spoken alone (`StaticRefs.bare`,
   `wordOnlyRefs()`; files `<reading>.<accent>.word`). Never cut it out of
   the sentence clip: the word's end overlaps the で. The coach always uses the sentence, so `coachActive()` is
   false while the switch is off. In the browser-voice
   mode it scores the trailing が
   for real — the only way heiban and odaka (identical across a word's own
   morae, differing only in what happens on a following particle) become
   distinguishable, and incidentally the only way a 1-mora word becomes
   scoreable at all (a single mora otherwise has nothing else to be
   relatively higher/lower than). `js/app.js`'s `particleModeForWord` is
   snapshotted per word and re-snapshotted only by the switch, which
   re-renders the card and drops any take on it, so the prompt shown and
   what gets scored can't disagree. See
   `docs/superpowers/specs/2026-09-25-onchou-particle-mode-design.md`.
7. `js/word-select.js` (`WordSelect`) — pure, DOM-free next-word selection:
   balances the draw across whichever accent patterns the pool holds,
   since heiban otherwise dominates it. Its cumulative `LEVELS` are no
   longer used by the app: `app.js` filters the pool itself by the right
   panel's devoicing switch and 練習拍数 (exact lengths 2 / 3 / 4 / 5+ /
   all) and passes level `'all'`. Takes an injectable `rng` so the balancing is deterministically
   testable, and an optional `exclude` (the word already on screen, compared
   by identity) so "Next word" can't immediately repeat it — except when
   `exclude` is the only word left after filtering, since a level whose
   bucket for some pattern holds exactly one word must still return it
   rather than fail the draw. Depends on `PitchDiagram` for mora-splitting —
   note it must be referenced by bare identifier, not `window.PitchDiagram`, because
   `pitch-diagram.js` declares it with `const` (script-scoped binding, not a
   `window` property). See
   `docs/superpowers/specs/2026-09-06-onchou-learning-progression-design.md`.
8. `js/app.js` — orchestrator with no exported global; owns DOM/state,
   wires `data/words.json` + the modules above into the word-card UI
   (play reference → record → detect pitch → segment into moras → diagram
   + score the learner's attempt against the target), owns the settings
   dialog and PWA install prompt, and drives
   `#unsupported-notice` / `#quiz` visibility via `PitchDetect.isSupported()`.
   The result's headline (`#fall-feedback`) is `MoraSegment.fallFeedback`:
   one sentence naming where the learner's pitch fell vs where it should
   (the accent IS the fall, and it's what the decoder reads most reliably);
   the per-mora chips and "N of M matched" stay underneath as detail.
   Also owns attempt playback (`#playback-row`): "⇄ Compare" plays the
   reference then the learner's own take back to back (the comparison, not
   either clip alone, is what tells the learner where their drop landed),
   with "▶ Your voice" for the recording alone. Deliberately not behind a
   setting — self-monitoring is core to the exercise, and hearing the take
   is the only way to tell a real mispronunciation apart from an F0-tracking
   artifact or a too-quiet mora. An `attemptSeq` counter guards the async
   `Blob` arrival: object URLs are revoked and the sequence bumped on every
   word change/Retry/Record, so a late `Blob` can't be offered as playback
   of an attempt already cleared. The same `attemptSeq` snapshot also guards
   Compare/"▶ Your voice" themselves: each click captures the live `seq`,
   and every step of that async chain (the reference leg, the gap, the
   attempt playback, its error note, the final re-enable) checks it's still
   current before touching shared UI, so a Record/Retry that lands mid-chain
   can't have a stale rejection re-show a "Could not play" note against an
   attempt that's already been discarded. Also: a mouse click on any quiz
   button blurs it afterward (`e.detail > 0` distinguishes a pointer click
   from a keyboard activation, which reports `0`) — without that, the
   Space-to-record shortcut's own focus guard sees that button still
   focused and re-activates IT instead of toggling Record.

9. `js/live-pitch.js` (`LivePitch`) — streaming F0 tracker for the pitch-accent
   mode: YIN, written from the 2002 paper, on every 10.7 ms hop, with its own
   time stamp (`STAMP_LEAD_S`), period choice (`LAG_COST` must stay above
   `JUMP_COST`, or octave errors stick) and two confidence gates. It replaced
   aubio (GPL) and is better than it; the scoring thresholds were measured on
   its readings, so any change here needs the pitch benchmark re-run on real
   audio, on clips that were not used for tuning, and `karaoke.js` checked
   again (see the spec; the clips hold almost no digital silence, which the
   unit test covers). Never port aubio source. Pure,
   nothing to load: `load()` is a stub for pages cached before the switch, as
   is `LEGACY_TRACKER` in `sw.js`; remove both together. Fed by `js/pcm-tap-worklet.js`, an AudioWorklet that streams
   every mic sample (loaded via `audioWorklet.addModule`, never a script
   tag). `PitchDetect.startRecording` takes `opts.tracker` / `opts.onFrame` /
   `opts.maxDurationMs` for this; without them it behaves exactly as before.
   With no sample tap at all, it polls a long `AnalyserNode` buffer and rebuilds
   the sample stream (`createSnapshotReader`), so the tracker and the scorer's
   thresholds are the same on every path.
   Confidence gate 0.65 to start and 0.35 to go on (0.5 until 2026-12-24,
   0.75 up to tag `scoring-baseline-2026-12`), F0 70–500 Hz (70 rejects 60 Hz mains hum; see
   `docs/superpowers/specs/2026-12-02-onchou-f0-floor-design.md`). Each frame
   also carries `db`, its level, which `karaoke.js` uses to tell a mora the
   learner spoke but the tracker could not pitch from one never reached.
9b. `js/static-refs.js` (`StaticRefs`) — the pre-generated VOICEVOX
    references in `data/refs/` (built by `tools/build-references.py` against
    the Nemo Docker engine; committed output, like `data/words.json`). Gives
    the reference audio URL per voice, the per-mora detail at any speed
    (times ÷ speed; every speed is its own clip, `<key>_<speed>.mp3`, spoken
    by VOICEVOX -- never a `playbackRate`, which sounded broken),
    `range_rels` (pitch plans of every voice of the learner's gender, minus
    `RANGE_EXCLUDED` = Nemo 10007, a markedly soft voice; the server's
    `RANGE_EXCLUDED_STYLE_IDS` is the same list) and
    the devoicing manifest. The engine gives a few words a pitch no voice has
    (つく, ちち, つき in the male voice) and whispers them;
    `server/agents/pitch.py` mends those for the words, the sentences and the
    coach alike, so fix a bad pitch there and rebuild, never in the JSON. With it, pitch-accent mode runs with no server
    at all, on the bare word or (助詞つき練習 on) the carrier sentence. The side
    panel's お手本の声 sets `voiceGender` (the voice heard), and
    `learnerGender()` (the range voices) follows it -- there is no separate
    learner-voice choice. Its devoicing switch draws only devoicing words,
    and 練習拍数 the word length.
10. `js/karaoke.js` (`Karaoke`) — the pitch-accent timeline (count-in,
    always at the 1.0× pace, then a time bar from −tolerance to the
    reference's end + tolerance, its durations ÷ speed), the live hop scorer (step-based, same 2.0 st
    tolerance as the server), and a canvas/DOM view. Timeline and scorer are
    pure and tested; `createView` is browser-verified. `app.js` runs a take
    with it when `karaokeActive()`: coach on, `karaoke` setting on. The
    scorer judges each take on the reference's timeline (start-shifted live,
    start+end aligned at the end, outlier hops dropped first); the word's morae
    are judged AND counted (every one, reached or not; devoiced/っ morae are
    right when kept quiet, judged over their own silent window so a
    neighbour's slack never takes their voice), the mora after the word is judged but NOT counted
    (`counted` vs `scored` in the timeline; on the server the verdict uses it
    but `_agreement` counts the word only), and the rest of the frame is
    never judged. Treating the frame mora as always correct was tried and
    cost 40% of wrong-accent detection -- see the spec. Read the pitch-accent spec's addendum before changing any of
    that -- each piece exists because a real-browser run failed without it.
    Since tag `scoring-baseline-2026-12` (both pipelines): a strict direction
    rule on top of the voices' step range (`DIRECTION_*`, same numbers as
    `server/agents/score.py`), and in the browser a mora with too few judged
    hops is `'unclear'` -- out of the count, shown grey -- when the take has
    speech energy there (`VOICE_GATE_DB`), else still a miss, so a take cut
    short never reads 100%. Evidence and the baseline-vs-new table:
    `docs/superpowers/specs/2026-12-02-onchou-scoring-update-design.md`.
    Since 2026-12-24 a finished take is judged on one pitch per mora (the
    median of its hops, read 20 ms late), and then each accent phrase as a
    whole (`accentMargin`): a step out of range passes when the phrase clearly
    fits its own accent best, and a phrase that clearly fits another accent, or
    a flat reading, is wrong even with every step in range. The accent comes
    from the reference (`accent_num`, or a sentence's `phrases`); without one
    there is no whole-phrase check. The hops' own hit/miss only colours the
    live view and decides whether a mora was said. A first mora like つ of つき
    (i/u between voiceless consonants) may be whispered whatever the reference
    does: `expectedOnset` tries the take both ways (`whisperedStart`), and a
    whispered one is `'unclear'`.

11. The two speaking sections, each its own page beside `tutorial/`, reached
    from the buttons at the top-left of the front page's card (each page
    has its way back in the same place). Both use `<base href="../">`, so
    every URL resolves from the app root as on the front page:
    `js/pitch-detect.js` loads the worklet by a page-relative path. Both run a take through `js/karaoke.js`
    exactly as `app.js`'s startKaraokeFlow does, and follow its
    `attemptSeq` and cancel-the-reference-before-the-mic rules.
    - `speaking-word/` + `js/speaking-word.js` (`SpeakingWord`): a 10-word
      test. It draws 2 words each of 2 / 3 / 4 / 5+ morae (without
      devoicing), then 2 devoicing words (`drawSession`). Each word plays
      its bare-word model (`StaticRefs.bare`) with the cursor following
      the clip, then starts the take by itself: count-in, an animated
      mouth, and neutral live dots. It shows no verdict until the end, then
      a report: totals (`aggregate`), bilingual `feedback`, and per-word
      rows. Heiban and odaka are one feedback group, because a bare word
      cannot show the difference. Start asks for the mic and unlocks audio
      inside the click gesture.
    - `speaking-sentence/` + `js/speaking-sentence.js`
      (`SpeakingSentence`) + `js/sentence-refs.js` (`SentenceRefs`):
      whole sentences from `data/sentences/`, scored per mora, with
      per-accent-phrase chips. A long sentence pages like karaoke:
      `Karaoke.segmentsFor(timeline, phrases)` groups phrases into
      one-line pages (a DP; never splits a phrase; prefers breaking at
      、), and `createView(container, timeline, { segments, phrases })`
      fades between them. It zooms the lane to the page, shrinks the kana
      to fit one line, and shows the whole sentence again in `finish()`.
      With no options, `createView` draws exactly as before. A pause
      mora (vowel `pau`) is never scored, and is drawn as a gap.

### Sentence pipeline

`tools/build-sentences.py` runs `tools/sentence_pipeline/`, documented in
its README, in four stages. Intermediate output goes to `build/sentences/`,
which is not committed; the result, `data/sentences/`, is committed.

1. **plan** decides each accent phrase's fall. A manual `accent` in
   `data/sentences.json` wins, then Kanjium via `words.json`, then the
   engine's estimate.
2. **render** gets each voice from its source:
   - `voicevox`, which is timed;
   - `recordings` on disk;
   - any `command`-line TTS.
3. **measure** aligns untimed voices to the VOICEVOX guide with
   `server/agents/align.py`, measures their pitch with Praat, and reports
   any voice whose pitch does not fall where the plan says.
4. **export** writes `data/sentences/`.

`data/sentences.voices.json` sets:

- the heard voice per gender, as a fallback list;
- the range voices;
- the guide.

The build needs a VOICEVOX engine (`VOICEVOX_URL`) and ffmpeg. Tests:
`.venv/bin/python tools/sentence_pipeline/tests/test_accents.py` and
`test_pipeline.py`.

`data/words.json` entries carry `wordClass` (noun, verb-u, verb-ru,
verb-irr, adj-i, adj-na, adj-pre, adv, expr) and `pos`, the carrier-frame
key derived from it (verb/prenominal -> 〜こと, other -> 〜です). Both come
from `tools/annotate-pos.py`; fix tagger mistakes in its `OVERRIDES`, never
by hand in the JSON.

The browser app loads no third-party runtime library. Do not add a GPL one.

`tutorial/index.html` is a static prose page (linked from the settings
About block, served at `/onchou/tutorial`) explaining moras, the accent
number, the four patterns and minimal pairs. Its example diagrams are
generated at load time through `PitchDiagram` itself rather than hand-drawn
SVG, so they can't drift from what the quiz renders. Note `sw.js`'s fetch
handler special-cases navigations: returning a *redirected* response (e.g.
`/tutorial` → `/tutorial/`) from `respondWith()` fails a navigate-mode
request outright (`ERR_FAILED`), so those are re-issued as a synthesized
`Response.redirect`.

`index.html` also registers `sw.js` inline (feature-detected,
`http`/`https` only) after the module scripts, matching the sibling-app
pattern.

`sw.js` precaches `CORE_ASSETS` (the app shell plus `data/words.json`,
since onchou's whole dataset is one small flat file) on install, and
serves same-origin GETs stale-while-revalidate; bump `CACHE_VERSION`
whenever a cached file's contents change.

### Data pipeline

`tools/build-words.js` builds `data/words.json` — the intersection of the
vendored Kanjium pitch-accent database
(`vendor/kanji-data/compounds/accents_kanjium.txt`) with vocab already used
by the sibling `kotoba` checkout (read from `../kotoba/`, not fetched at
runtime). jed was originally unioned in too but was dropped (jed's vocab
data turned out to be an unfiltered JMdict dump, not curated, making the
intersection almost a no-op) — see the design spec's "2026-09-05 addendum"
under its "Data" section for why, and for the exported-but-unused
`jedPairsFromEntries` helper's future-reuse rationale. Runtime code only
ever reads the built `data/words.json`.

### Data

`vendor/kanji-data/compounds/accents_kanjium.txt` is vendored Kanjium
pitch-accent data (see `vendor/kanji-data/NOTE.md` for why it's currently a
manual copy rather than a real git submodule, and the README for
attribution). Runtime code reads only `data/words.json`, built from it by a
`tools/` script — see the design spec's "Data" section.

### Research and training code lives elsewhere

This repository is the app only: UI/UX and in-browser inference. All
real-audio evaluation, corpus builders, paper experiments, learned-model
training and the native-rater tool live in the sibling repository
[ASR_JA_Vowel_Devoicing](https://github.com/bagustris/ASR_JA_Vowel_Devoicing)
under `accent/`. The evaluation design doc (why every decoder constant has its
value, with all results) is at
`ASR_JA_Vowel_Devoicing/doc/accent/2026-09-25-onchou-jsut-real-audio-eval-design.md`.
One exception: the benchmark of `js/live-pitch.js` is `accent/tools/pitch-benchmark/`
in [jphone-multitask](https://github.com/bagustris/jphone-multitask) (private).

Those tools load this repo's `js/` modules, `tools/accent-decoders.js`,
`data/` and `vendor/` from a sibling checkout (`ONCHOU_DIR`); nothing here
imports from there. Two decoder checks stay here, because they test the
shipped code with no corpus data:
- the `js/__tests__/` unit tests;
- `tools/synthetic-regression.js`, which every change to `segmentByMora`
  must pass (with `tools/accent-decoders.js` for the old-decoder baseline).

Any change to the decoder's constants or evidence guards should also be
re-checked on real audio with the research repo's harness. The headline
metric is within-mora-count Cohen's κ, not per-mora accuracy.

### Shared CSS tokens

`style.css`'s `:root` custom properties (`--bg`, `--fg`, `--accent`,
`--accent-dark`, `--card-bg`, `--border`, `--correct`, `--incorrect`,
`--radius`, etc.) are copied verbatim from `jlpt/style.css` /
`kotoba/style.css` so visual conventions stay identical across the
collection. One addition specific to onchou: `--accent-learner`, a second
accent color (distinct from `--accent`) reserved for drawing the learner's
detected pitch pattern in a different color from the target pattern once
the two diagrams are rendered side by side.

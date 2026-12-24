# onchou — own YIN tracker instead of aubio — Design

Decision record, 2026-12-24. The pitch-accent mode's live tracker
(`js/live-pitch.js`) no longer runs aubio. It runs YIN, written in plain
JavaScript from the paper's equations, and `third-party/aubiojs/` is gone.

## Why

aubio is GPL-3.0-or-later, and shipping its WebAssembly to browsers put the
whole site under that licence's terms. (onchou's own code is currently
declared GPL-3.0-or-later as well; without aubio that is a choice, not a
requirement of the static site.) The goal was today's behaviour without
aubio, not a different tracker: every threshold on top of it
(`MIN_CONFIDENCE`, the tolerances in `js/karaoke.js`) was tuned on its output.

## What it is

YIN: A. de Cheveigné and H. Kawahara, "YIN, a fundamental frequency estimator
for speech and music", JASA 111(4), 2002. Difference function by FFT, the
cumulative-mean normalisation, the first dip under 0.15 (else the deepest),
parabolic interpolation; confidence is 1 minus the dip. Window 2048 / hop 512
at 48 kHz, F0 70–500 Hz, confidence gate 0.5 and the −50 dB silence gate are
unchanged. It was matched to aubio's output; aubio's source was not consulted.

There is nothing to load, so the backends and the fallback are gone.
`LivePitch.load()` stays for one release as a stub (see "The switch-over").

One addition to the paper: while the summed difference is below 1e-10 of the
window's energy, the normalised difference stays 1. Until the first half of the
window holds any sound, the FFT's rounding is all there is, and normalising it
by its own sum gave a random pitch at confidence 1.0.

## Measurement

The scripts build a corpus from real audio, so by the rule in `CLAUDE.md` they
belong with the research tools and not here: `accent/tools/pitch-benchmark/` in
[jphone-multitask](https://github.com/bagustris/jphone-multitask), with the full
output and a manifest of the clips in `doc/accent/results/`. That repository is
private; an early version of the scripts is in this one's history, in
`tools/pitch-benchmark/` at commit `47a4fbd`. The figures below are from the
run on this repository at `f6da09e`.

239 clips (60 VOICEVOX female, 60 male, 119 of people, from Google's
mini_speech_commands), 48 kHz. "Known F0" clips are WORLD resyntheses, so the
true F0 is the contour that was put in; clean, white noise at 20 and 10 dB,
babble and 60 Hz hum at 15 dB. "Natural" clips are untouched, against Praat
where Harvest agrees, which is an estimate and not a known truth. The people
say short English words; there is no Japanese human speech and no learner in
the set, so none of this is an accuracy claim for the app's users.

`detect` is `js/pitch-detect.js`'s autocorrelation in the same 2048-sample
window (the old fallback).

| | aubio | **new** | detect |
|---|---|---|---|
| Known F0: voiced frames within 1 st | 72.8% | **72.8%** | 80.3% |
| Known F0: voiced frames missed | 18.8% | **18.8%** | 8.3% |
| Known F0: pitches more than 1 st off | 10.4% | **10.4%** | 12.5% |
| Known F0: unvoiced frames given a pitch | 6.0% | **6.0%** | 13.1% |
| — in 60 Hz hum | 0.9% | **0.9%** | 11.8% |
| — in babble | 25.1% | **25.1%** | 42.3% |
| Natural: voiced frames within 1 st | 92.5% | **92.5%** | 97.5% |
| Natural: unvoiced frames given a pitch | 0.8% | **0.8%** | 7.4% |
| Time per 10.7 ms hop (Node, one core) | 0.23 ms | **0.14 ms** | 1.53 ms |
| Same voicing decision as aubio | – | **100%** | 90.3% |
| Same `karaoke.js` verdict, 3,732 morae | – | **100%** | 90.4% |
| Same verdicts for the whole take, 772 takes | – | **100%** | 67.2% |

**Corrected after the first version of this record.** It gave 90.8% within 1 st,
5.9% missed, 3.4% off and 5.2% falsely voiced for aubio and the new tracker
(`detect`: 96.1, 1.7, 2.2 and 11.5). Those counted only the frames where Praat
and Harvest agreed on the original clip, 64% of all frames and the easier ones;
the table now counts every frame that was synthesised, less those too quiet for
the silence gate (88%). A clip could also end up in its own babble. The new
tracker and aubio move together in both corrections, so the decision stands. The
"Natural" rows still rest on the agreed frames and are flattering in the same way.

Frame by frame at 48, 44.1 and 16 kHz (34,307 frames), there was no voicing
mismatch, and pitch differed by at most 0.007 cents.

Only two of the clips hold half a window or more of exact zeros before sound, and
the first version of this tracker passed all of the above while misreading
speech that starts after digital silence (a muted or noise-gated microphone): 262 of 8,568 frames more than a
semitone off, against none for aubio. With the rounding rule above it is none
for both, with no mismatch between them. `live-pitch-test.js` covers it.

So `detect` is not simply a worse pitch estimator. It finds more of the voiced
frames, partly because its gate is looser, though slightly more of the pitches
it gives are off. It hears voice where there is none, about twice as often on
the known-F0 clips and nine times as often on natural speech; it costs 11 times
as much per hop; and it changes a verdict in a third of takes. For this mode,
those rule it out.

## A bug this removes

The app never freed its aubio trackers. The WebAssembly heap is fixed, and
ran out after 136 of them: from about the 137th take on one page the mode
silently fell back to `detect`, and its scoring changed.

## The switch-over

A page opened from the v61 cache keeps running the old code after the new
service worker takes over. Two things cover it, and both can be removed once
v61 is out of use:

- `sw.js` carries an aubio copy the device already has into the new cache
  (`LEGACY_TRACKER`). Otherwise the old page would ask the server for a file
  that is gone and silently score with `detect` until reloaded. The file is
  never downloaded again, and new pages never ask for it.
- `LivePitch.load()` still resolves, for an old `app.js` that ends up beside
  the new `live-pitch.js`.

## Not changed

- `js/pitch-detect.js`'s own estimator still serves the non-pitch-accent mode
  and the polling fallback. `js/mora-segment.js`'s constants were tuned on its
  output with the JSUT harness, which lives in another repository.
- aubio stays in this repository's git history.

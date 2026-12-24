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
belong with the research tools and not here. Their last version in this
repository is `tools/pitch-benchmark/` at commit `47a4fbd`.

239 clips (60 VOICEVOX female, 60 male, 119 of
people, from Google's mini_speech_commands), 48 kHz. "Known F0" clips are
WORLD resyntheses, so the true F0 is the contour that was put in; clean, white
noise at 20 and 10 dB, babble and 60 Hz hum at 15 dB. "Natural" clips are
untouched, against Praat where Harvest agrees. The people say short English
words; there is no Japanese human speech in the set.

`detect` is `js/pitch-detect.js`'s autocorrelation in the same 2048-sample
window (the old fallback).

| | aubio | **new** | detect |
|---|---|---|---|
| Known F0: voiced frames within 1 st | 90.8% | **90.8%** | 96.1% |
| Known F0: voiced frames missed | 5.9% | **5.9%** | 1.7% |
| Known F0: more than 1 st off | 3.4% | **3.4%** | 2.2% |
| Known F0: unvoiced frames given a pitch | 5.2% | **5.2%** | 11.5% |
| — in 60 Hz hum | 0.1% | **0.1%** | 11.6% |
| — in babble | 25.5% | **25.5%** | 42.0% |
| Natural: voiced frames within 1 st | 92.5% | **92.5%** | 97.5% |
| Natural: unvoiced frames given a pitch | 0.8% | **0.8%** | 7.4% |
| Time per 10.7 ms hop (Node, one core) | 0.25 ms | **0.15 ms** | 1.72 ms |
| Same voicing decision as aubio | – | **100%** | 90.3% |
| Same `karaoke.js` verdict, 3,732 morae | – | **100%** | 90.4% |
| Same verdicts for the whole take, 772 takes | – | **100%** | 67.2% |

Frame by frame at 48, 44.1 and 16 kHz (34,307 frames), there was no voicing
mismatch, and pitch differed by at most 0.007 cents.

Only two of those clips hold a window's worth of exact zeros before sound, and
the first version of this tracker passed all of the above while misreading speech that starts after digital
silence (a muted or noise-gated microphone): 262 of 8,568 frames more than a
semitone off, against none for aubio. With the rounding rule above it is none
for both, with no mismatch between them. `live-pitch-test.js` covers it.

So `detect` is not a worse pitch estimator. On frames that are voiced it is the
better one, partly because its gate is looser. It hears voice where there is
none, about twice as often in noise and nine times as often on clean natural
speech; it costs 12 times as much per hop; and it changes a verdict in a third
of takes. For this mode, those rule it out.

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

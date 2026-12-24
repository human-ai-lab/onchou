# onchou — own YIN tracker instead of aubio — Design

Decision record, 2026-12-24. The pitch-accent mode's live tracker
(`js/live-pitch.js`) no longer runs aubio. It runs YIN, written in plain
JavaScript from the paper's equations, and `third-party/aubiojs/` is gone.

## Why

aubio is GPL-3.0-or-later, and shipping its WebAssembly to browsers put the
whole site under that licence's terms. The goal was today's behaviour without
aubio, not a different tracker: every threshold on top of it
(`MIN_CONFIDENCE`, the tolerances in `js/karaoke.js`) was tuned on its output.

## What it is

YIN: A. de Cheveigné and H. Kawahara, "YIN, a fundamental frequency estimator
for speech and music", JASA 111(4), 2002. Difference function by FFT, the
cumulative-mean normalisation, the first dip under 0.15 (else the deepest),
parabolic interpolation; confidence is 1 minus the dip. Window 2048 / hop 512
at 48 kHz, F0 70–500 Hz, confidence gate 0.5 and the −50 dB silence gate are
unchanged. It was matched to aubio's output; aubio's source was not consulted.

There is nothing to load, so `LivePitch.load()`, the backends and the fallback
are gone.

## Measurement

`tools/pitch-benchmark/`: 240 clips (60 VOICEVOX female, 60 male, 120 of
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

So `detect` is not a worse pitch estimator. On frames that are voiced it is the
better one, partly because its gate is looser. It hears voice where there is
none, about twice as often in noise and nine times as often on clean natural
speech; it costs 12 times as much per hop; and it changes a verdict in a third
of takes. For this mode, those rule it out.

## A bug this removes

The app never freed its aubio trackers. The WebAssembly heap is fixed, and
ran out after 136 of them: from about the 137th take on one page the mode
silently fell back to `detect`, and its scoring changed.

## Not changed

- `js/pitch-detect.js`'s own estimator still serves the non-pitch-accent mode
  and the polling fallback. `js/mora-segment.js`'s constants were tuned on its
  output with the JSUT harness, which lives in another repository.
- aubio stays in this repository's git history.

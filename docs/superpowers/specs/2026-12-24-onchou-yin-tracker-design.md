# onchou — own YIN tracker instead of aubio — Design

Decision record, 2026-12-24. The pitch-accent mode's live tracker
(`js/live-pitch.js`) no longer runs aubio. It runs YIN, written in plain
JavaScript from the paper's equations, and `third-party/aubiojs/` is gone.

**Superseded in part, the same day:** the tracker below matched aubio frame for
frame. It has since been improved and no longer does; see "Past aubio" at the
end. The sections before it describe the matching version.

## Why

aubio is GPL-3.0-or-later, and shipping its WebAssembly to browsers put the
whole site under that licence's terms. (onchou's own code was
declared GPL-3.0-or-later when this was written and has since moved to
Apache-2.0, which dropping aubio made possible for the static site.) The goal was today's behaviour without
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
`tools/pitch-benchmark/` at commit `47a4fbd`. The figures below are the run
recorded there: this repository at `f6da09e`, the benchmark at `9edef23`.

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
| Known F0: voiced frames within 1 st | 74.5% | **74.5%** | 82.2% |
| Known F0: voiced frames missed | 17.6% | **17.6%** | 6.7% |
| Known F0: pitches more than 1 st off * | 9.6% | **9.6%** | 11.9% |
| Known F0: unvoiced frames given a pitch | 6.1% | **6.1%** | 13.1% |
| — in 60 Hz hum | 0.9% | **0.9%** | 11.8% |
| — in babble | 25.2% | **25.3%** | 42.2% |
| Natural: voiced frames within 1 st | 92.5% | **92.5%** | 97.5% |
| Natural: unvoiced frames given a pitch | 0.8% | **0.8%** | 7.4% |
| Time per 10.7 ms hop (Node, one thread) | 0.12 ms | **0.06 ms** | 0.57 ms |
| Same voicing decision as aubio | – | **100%** † | 90.3% |
| Same `karaoke.js` verdict, 3,732 morae | – | **100%** | 90.4% |
| Same verdicts for the whole take, 772 takes | – | **100%** | 67.2% |

\* Of the voiced frames that were given a pitch. The two rows above it are of all
voiced frames, so the three do not add up to 100%. The same goes for the tables
below.

† All but one of 120,264 frames, and one pitch in 44,570 is more than 0.1 st
apart. Both are in noisy clips.

**Corrected twice after the first version of this record**, to match the
benchmark. The first version gave 90.8% within 1 st, 5.9% missed, 3.4% off and
5.2% falsely voiced for aubio and the new tracker (`detect`: 96.1, 1.7, 2.2 and
11.5).

- Those counted only the frames where Praat and Harvest agreed on the original
  clip, 64% of all frames and the easier ones. The table counts every frame that
  was synthesised, less the voiced ones too quiet for the silence gate (86%).
- How quiet a frame is, is now measured as this tracker's gate did, on the last
  quarter of the window. The second version measured the whole window, and gave
  72.8, 18.8, 10.4 and 6.0% (`detect`: 80.3, 8.3, 12.5 and 13.1).
- A clip could end up in its own babble, or another one twice. Babble is now six
  different other clips.

The new tracker and aubio move together in every correction, so the decision
stands. The "Natural" rows still rest on the agreed frames and are flattering in
the same way.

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
the known-F0 clips and nine times as often on natural speech; it costs 10 times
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

## Past aubio

The first goal was to change nothing. The next was more voiced frames with the
right pitch, without more false ones. Four changes, all in `js/live-pitch.js`:

1. **The time stamp** (`STAMP_LEAD_S`). A frame was stamped with the middle of
   its window, but YIN compares the window's first half with a copy one period
   later, so what it measures lies about 8 ms earlier. Every pitch was therefore
   reported 8 ms late, which on a moving voice is a wrong pitch: this alone took
   the pitches more than 1 st off from 9.6% to 4.0%. It is also where most of the
   gain in right pitches comes from. On the clips above, voiced frames within
   1 st went from 74.5% to 81.1%, but aubio's readings stamped 8 ms earlier
   reach 80.9%, and this tracker stamped at the middle only 74.3% (the
   benchmark's README, "Second run").
2. **Choosing the period** (`LAG_COST`, `JUMP_COST`). The search covers only
   70–500 Hz, and takes the cheapest dip instead of the first one under 0.15: a
   dip costs its depth, a little for each octave above the shortest lag, and
   less for each octave from the last pitch. The second must stay below the
   first. With them the other way round, a voice first read an octave down was
   held there for up to 0.3 s, in 6 of 120 human clips; the averages hid it.
3. **Two gates** (`MIN_CONFIDENCE` 0.65, `KEEP_CONFIDENCE` 0.35). A voice needs
   more confidence than before to start, and less to go on within 1.5 st of
   itself.
4. **The silence gate** looks at the whole window instead of its last quarter.

`js/karaoke.js`'s thresholds were not simply carried over: they were measured
again with this tracker, together with its new verdict
(`2026-12-24-onchou-pitch-verdict-design.md`).

Settings were chosen on the clips above and a second set of 240. The table is a
third set of 238 clips that share none with either, not used for any choice; the
last column is the set of the table above, for comparison with it. All of it is
scored by the benchmark at `ea8a21d`, under the same rules as that table. The settings were chosen
before that version, and were not changed for it. It leaves out frames by the
old tracker's silence gate, for both columns.

| Everything synthesised ("full") | before | **now** | now, first set (`detect` there) |
|---|---|---|---|
| Voiced frames within 1 st | 75.1% | **81.3%** | 81.1% (82.2%) |
| Voiced frames missed | 17.5% | **15.5%** | 16.0% (6.7%) |
| Pitches more than 1 st off | 9.1% | **3.8%** | 3.4% (11.9%) |
| Unvoiced frames given a pitch | 6.3% | **5.0%** | 5.1% (13.1%) |
| — in babble | 24.3% | **22.5%** | 23.2% (42.2%) |
| Natural: voiced frames within 1 st | 92.1% | **96.9%** | 97.5% (97.5%) |
| Natural: unvoiced frames given a pitch | 1.4% | **0.8%** | 0.7% (7.4%) |

It finds about as many right pitches as `detect`, with under a third of its wrong
ones and less than half its false ones. The cost per hop is the same as before.
`live-pitch-test.js` no longer pins aubio's readings; it tests the tracker
against signals whose pitch is known.

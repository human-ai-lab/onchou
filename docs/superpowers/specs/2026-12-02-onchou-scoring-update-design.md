# onchou — scoring update: baseline vs shipped — Design

Decision record, 2026-12-02. The scoring parameters of both pipelines move
from the **baseline** (git tag `scoring-baseline-2026-12`, commit `1468986`)
to the settings evaluated as "proposed". The baseline stays reproducible
from the tag, for comparison: the ASJ poster reports both, as 改良前
(baseline) and 改良後 (new).

The F0 floors are unchanged (browser 70 Hz, coach 60 Hz); see
`2026-12-02-onchou-f0-floor-design.md`.

**Browser part superseded 2026-12-24:** the tracker's gate, and how a finished
take is judged, changed again; see `2026-12-24-onchou-pitch-verdict-design.md`.
The direction rule, the range voices and the unjudged mora below still hold, and
the coach is as described here.

## What changed

| | Baseline (`scoring-baseline-2026-12`) | Shipped now |
|---|---|---|
| **Browser** tracker confidence gate (`js/live-pitch.js` `MIN_CONFIDENCE`) | 0.75 | **0.5** |
| **Browser** mora with < 3 judged hops (`js/karaoke.js` `moraStatus`) | miss | **unjudged** (`'unclear'`) if the learner evidently spoke it (≥ 3 hops within `VOICE_GATE_DB` = 20 dB of the take's loudest voiced hop); otherwise still a miss |
| **Browser** score S | morae hit / word morae | morae hit / *judged* word morae. Unjudged morae are left out, shown grey, and named in the result line (「N拍は判定できず」) |
| **Both** direction rule (`karaoke.js` `DIRECTION_*_ST`, `score.py` `DIRECTION_*_SEMITONES`) | none | **strict**: where every range voice moves ≥ 0.5 st one way, the learner must move ≥ 0.3 st that way |
| **Both** range voices (`js/static-refs.js` `RANGE_EXCLUDED`, `server/voices.py` `RANGE_EXCLUDED_STYLE_IDS`) | all same-gender voices | same-gender **without Nemo 10007** (still selectable as the heard voice) |
| **Coach** F0 floor | 60 Hz | 60 Hz (unchanged) |
| **Browser** F0 floor | 70 Hz | 70 Hz (unchanged) |

Frames from `js/live-pitch.js` now also carry `db`, the hop level in dBFS.
`js/pitch-detect.js` passes it through to `js/karaoke.js`. Frames without
`db` (older callers, tests) keep the baseline rule: a starved mora is a miss.

### Why the unjudged rule has a loudness guard

The evaluation simulated "every starved mora is unjudged". Shipping that
as-is would bring back a bug `karaoke.js` explicitly guards against: a take
stopped after the first syllable reading "100% (1/1)", because morae never
reached were left out. The synthetic test set can't show it, since every take
is complete. So a starved mora is unjudged only when there is speech energy
inside it. A mora that's never reached is quiet there and stays a miss.

On chunk 0 of the evaluation (2,800 takes), run through the real, unpatched
modules, the flagged / not-flagged verdict matches the evaluated proposal:

| Guard | Same verdict as the evaluated proposal | Correct flagged, women (evaluated 19.0%) | Correct flagged, men (evaluated 31.0%) |
|---|---|---|---|
| 15 dB | 98.9% | 21.6% | 34.0% |
| **20 dB (shipped)** | **99.5%** | 20.2% | 32.5% |
| 25 dB | 99.6% | 20.0% | 32.5% |

Catching wrong, flat and weak readings is identical within about 1 point at
every guard. 20 dB recovers most creaky final morae, which are quieter than
the rest of the word, while a room's noise floor stays well below it.

## Evidence

Leave-one-voice-out on the full vocabulary. 1,924 carrier sentences
(〜です / 〜こと). Heard voices: Nemo 10005 (female) and 10001 (male). Learners:
the other voices of the same gender (female 10007, 10004, 10003, 10008, 10006;
male 10000, 10002), each saying every word correctly, with one random wrong
accent, flat, and weak (pitch movement ×0.25). 53,872 takes in total, each
scored by both pipelines. The learner's own voice is always left out of the
range.

### AUC by accent type (EER in brackets), all learners

The scores behind AUC/EER: browser = share of judged hops on target; coach =
S = matched / word morae. "New" is exactly the shipped settings above, except
that the browser's unjudged rule had no loudness guard (see above).

Correct vs wrong accent:

| Pipeline | Heiban | Atamadaka | Nakadaka | Odaka | All |
|---|---|---|---|---|---|
| Browser, baseline | 0.62 (40%) | 0.67 (35%) | 0.57 (44%) | 0.58 (42%) | 0.61 (40%) |
| Browser, new | 0.62 (41%) | 0.73 (31%) | 0.64 (39%) | 0.60 (41%) | 0.64 (39%) |
| Coach, baseline | 0.66 (36%) | 0.71 (34%) | 0.64 (38%) | 0.64 (38%) | 0.66 (37%) |
| Coach, new | 0.65 (39%) | 0.71 (31%) | 0.67 (36%) | 0.66 (37%) | 0.67 (37%) |

Correct vs flat reading:

| Pipeline | Heiban | Atamadaka | Nakadaka | Odaka | All |
|---|---|---|---|---|---|
| Browser, baseline | 0.51 (49%) | 0.58 (43%) | 0.61 (40%) | 0.51 (49%) | 0.55 (46%) |
| Browser, new | 0.70 (35%) | 0.67 (38%) | 0.83 (24%) | 0.66 (36%) | 0.72 (33%) |
| Coach, baseline | 0.58 (43%) | 0.69 (35%) | 0.71 (33%) | 0.57 (43%) | 0.63 (39%) |
| Coach, new | 0.74 (31%) | 0.74 (29%) | 0.85 (21%) | 0.70 (31%) | 0.77 (28%) |

### At the operating point, all learners (women / men)

| Pipeline | Correct flagged ↓ | Wrong caught ↑ | Flat caught ↑ | Weak caught ↑ |
|---|---|---|---|---|
| Browser, baseline | 39.4% (25.3 / 74.5) | 54.3% | 46.4% | 40.7% |
| Browser, new | 20.2% (17.9 / 26.1) | 43.9% | 59.1% | 45.1% |
| Coach, baseline | 23.0% (14.1 / 45.3) | 60.3% | 65.9% | 53.3% |
| Coach, new | 32.6% (25.5 / 50.3) | 69.1% | 94.4% | 81.4% |

- **Browser:** the baseline flagged 75% of correct male readings (AUC 0.59,
  flat AUC 0.52, i.e. chance). Only 44–60% of hops passed the 0.75 gate, and
  starved morae were called wrong. The new settings flag 26% for men and
  catch flat readings far better.
- **Coach:** the new settings trade about 10 points more correct readings
  flagged for flat readings caught 66% → 94% and weak 53% → 81%. Wrong-accent
  discrimination is unchanged (AUC 0.66 → 0.67).

### Alternatives measured and not taken

| Option | Effect, all learners | Why not |
|---|---|---|
| Single reference voice (no range) | Highest AUC on wrong accents (browser 0.666, coach 0.691) | Correct flagged 28% (browser) / 43% (coach) |
| All-voice range (both genders) | Fewest correct flagged (browser 11%, coach 16%) | Lowest AUC; male flat caught falls 97% → 55% (coach) |
| Normalizing every voice to the heard voice's step size | More wrong accents caught | Correct flagged +6 points, flat caught worse (174-word study) |
| Middle 80% of the voices' steps instead of min–max | +2–3 points flat caught | +2–3 points correct flagged (174-word study) |
| Mild direction rule (≥ 1.0 st agreement, ≥ 0.5 st) | Slightly fewer false alarms | Misses the flat い→た of 痛み; strict catches flat better at +1 point |

## Caveats

- TTS learners only. The errors are synthetic: clean wrong accents, flat and
  weak. Real learners add noise, microphone effects and messier errors.
- The male leave-one-out range holds only 2 voices. In the app, a man is
  judged against all 3, so male false alarms here are likely overstated.
- Heiban and odaka differ only on the mora after the word, which is judged
  but not counted. Their wrong-accent AUC stays around 0.60–0.66 in both
  pipelines.
- An unjudged mora means a learner who mumbles a syllable inside the word
  isn't penalized for it, as long as the mumble has speech energy.

## Reproducing the baseline

`git checkout scoring-baseline-2026-12` gives the baseline scoring in both
pipelines. To compare a single parameter instead, the constants named in the
table above are the only differences in scoring code.

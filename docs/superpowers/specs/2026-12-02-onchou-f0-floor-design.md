# onchou — F0 floor: browser vs coach — Design

Decision record, 2026-12-02.

- **Coach (server): decided, stays at 60 Hz.**
- **Browser: decided, stays at 70 Hz.** Anything from 64 to 70 Hz is
  hum-safe, and 65 Hz scores identically to 70 Hz (section 4), so the
  shipped value keeps the widest margin above 60 Hz hum.

No code has changed; this records why the two pitch trackers keep
different floors.

## Context

onchou has two independent pitch trackers:

| Pipeline | Tracker | F0 range | Where |
|---|---|---|---|
| Browser pitch-accent mode | aubio `yinfast`, confidence ≥ 0.75 | **70**–500 Hz | `js/live-pitch.js:34-35`; the fallback estimator `js/pitch-detect.js:50-51` (70–400 Hz) |
| Coach (server) | Praat via parselmouth (pYIN fallback) | **60**–500 Hz | `server/agents/analyze.py:40-41`; also bounds the periodicity lag used for devoicing calls (`analyze.py:284`) |

While preparing the ASJ poster, the difference looked like an inconsistency.
Unifying the two was proposed: browser down to 60 Hz, or coach up to 70 Hz.
We then swept the floor from 60 to 70 Hz for both trackers.

## Evidence

### 1. Mains hum sets a lower bound

Mains power is 50 Hz in eastern Japan (Tokyo) and 60 Hz in western Japan
(Osaka), the US and Taiwan. A laptop on its charger, or a mic cable near a
power line, adds hum at that frequency and its harmonics. The tests used
synthetic hum with 2nd and 3rd harmonics, at 59.8, 60.0 and 60.2 Hz (grid
drift), alone and mixed under a male take (VOICEVOX Nemo 10000). The signal
is "hum taken as voice":

| Floor (Hz) | 60 | 62 | 64 | 65 | 66 | 68 | 70 |
|---|---|---|---|---|---|---|---|
| Browser: hum alone at −35 / −25 dBFS, hops voiced of 90 | 72–90 | 0 | 0 | 0 | 0 | 0 | 0 |
| Browser: under the take at −30 dBFS, hops < 75 Hz | 19 | 5 | **0** | 0 | 0 | 0 | 0 |
| Coach: hum alone at −35 dBFS, frames voiced of 100 | 44–96 | 0 | 0 | 0 | 0 | 0 | 0 |
| Coach: under the take at −30 dBFS, frames < 75 Hz / take median | 35 / 61 Hz | 16 / 95 Hz | 14 / 99 Hz | 3 / 146 Hz | **0** / 157 Hz | 0 | 0 |

The clean take is unchanged at every floor: 22 voiced hops in the browser,
median 119–121 Hz in the coach. 50 Hz hum is rejected at every floor.

- **Browser: hum-safe from 64 Hz up.**
- **Coach: hum-safe from 66 Hz up.** Below that, hum drags the take's median
  F0, which every per-mora pitch is measured against: from 119 Hz down to
  61 Hz at a 60 Hz floor.

### 2. Creaky falls set an upper bound for the coach

The real-engine suite (`server/tests/test_live_engine.py`), with the coach
floor patched at run time:

| Floor (Hz) | 60 | 62 | 64 | 65 | 66 | 68 | 70 |
|---|---|---|---|---|---|---|---|
| あのひと nakadaka (female 10005), fall after mora 4 | **detected** | missed (0) | missed | missed | missed | missed | missed |
| Reference fed back as the learner (self test) | pass | pass | pass | pass | pass | pass | pass |

The low end of that fall goes creaky: F0 dips below 62 Hz, even in a
female voice. Above 60 Hz, Praat drops those frames and the accent becomes
undetectable. `score.py` already documents creaky final morae
(`MIN_VOICED_RATIO`), and CLAUDE.md describes the same silent failure for
the pYIN fallback.

**So no single coach floor satisfies both bounds:** hum needs ≥ 66 Hz,
creak needs ≤ 60 Hz.

At scale, the coach barely moves between 60 and 70 Hz. Leave-one-voice-out
on the full vocabulary, 51,072 TTS takes, same-gender range:

| Learners | Rule | Floor | Correct flagged ↓ | Wrong caught ↑ | Flat caught ↑ | Weak caught ↑ | DTW gate passed |
|---|---|---|---|---|---|---|---|
| Female | off | 60 | 13.7% | 52.4% | 53.9% | 39.2% | 99.1% |
| Female | off | 70 | 14.1% | 52.0% | 53.5% | 38.7% | 99.1% |
| Female | strict | 60 | 21.1% | 58.0% | 88.1% | 62.3% | 99.1% |
| Female | strict | 70 | 22.0% | 57.7% | 86.7% | 61.4% | 99.1% |
| Male | off | 60 | 45.0% | 79.9% | 96.6% | 88.1% | 95.0% |
| Male | off | 70 | 43.0% | 79.0% | 96.8% | 88.7% | 95.0% |
| Male | strict | 60 | 49.8% | 81.4% | 98.0% | 91.9% | 95.0% |
| Male | strict | 70 | 48.0% | 80.4% | 98.3% | 91.9% | 95.0% |

The aggregate difference is within about 2 points. But the real-engine
suite is this project's required regression guard ("every scoring bug so
far was caught here"), and any floor above 60 Hz fails it on a known case.

### 3. What a browser floor of 70 Hz drops

The share of aubio hops between 60 and 70 Hz on the TTS takes (2 chunks,
800 takes per voice). These are the hops a 70 Hz floor rejects and a 60 Hz
floor would admit:

| Learner voice | Confidence ≥ 0.75 | Confidence ≥ 0.5 | Takes touched (≥ 0.5) |
|---|---|---|---|
| Male 10002 | 1.24% | 2.39% | 380 / 800 |
| Male 10000 | 0.40% | 0.79% | 141 / 800 |
| Female 10003 | 0.44% | 0.75% | 101 / 800 |
| Other female voices | ≤ 0.05% | ≤ 0.15% | ≤ 41 / 800 |

These are mostly creaky tails, the same frames the coach needs. A 65 Hz
floor recovers the part between 65 and 70 Hz.

### 4. Browser 65 vs 70 Hz on scoring

Leave-one-voice-out on 400 words (11,200 TTS takes), same-gender range,
all learners:

| Tracker · rule | Floor | Correct flagged ↓ | Wrong caught ↑ | Flat caught ↑ | AUC wrong ↑ | AUC flat ↑ |
|---|---|---|---|---|---|---|
| Shipped (confidence 0.75) · off | 70 | 39.1% | 53.3% | 48.3% | 0.607 | 0.556 |
| Shipped (confidence 0.75) · off | 65 | 39.1% | 53.3% | 48.3% | 0.607 | 0.556 |
| Shipped (confidence 0.75) · strict | 70 | 41.6% | 56.1% | 61.4% | 0.608 | 0.632 |
| Shipped (confidence 0.75) · strict | 65 | 41.5% | 56.1% | 61.4% | 0.608 | 0.633 |
| Proposed (confidence 0.5, starved unjudged) · off | 70 | 15.0% | 38.6% | 39.6% | 0.639 | 0.605 |
| Proposed (confidence 0.5, starved unjudged) · off | 65 | 15.0% | 38.6% | 39.6% | 0.640 | 0.605 |
| Proposed (confidence 0.5, starved unjudged) · strict | 70 | 18.8% | 42.9% | 55.5% | 0.638 | 0.689 |
| Proposed (confidence 0.5, starved unjudged) · strict | 65 | 18.8% | 42.9% | 55.5% | 0.639 | 0.689 |

The two floors agree within 0.1 point and 0.002 AUC in every cell, for
women and men separately as well. The creaky hops between 65 and 70 Hz
(section 3) are too few to change any mora's verdict.

## Decision

- **Coach stays at 60 Hz** (`server/agents/analyze.py`). No floor fixes it
  against hum, and anything above 60 Hz loses creaky falls (section 2). Hum
  has to be handled another way (see follow-up).
- **Browser stays at 70 Hz** (`js/live-pitch.js`, `js/pitch-detect.js`).
  Anything from 64 Hz up rejects 60 Hz hum completely, and 65 Hz scores
  identically to 70 Hz (section 4). The extra creaky hops it would recover
  change no verdicts, so the shipped value stays, with the widest hum
  margin.
- **The floors differ on purpose.** The coach detects the fall from per-mora
  medians, so losing the low tail is costly. The browser judges every live
  hop, so a stray hum hop is costly.

Rejected: a browser floor of 60–62 Hz (admits hum), and any coach floor
above 60 Hz (fails the real-engine accent test).

## Consequences and follow-up

- **The coach remains vulnerable to 60 Hz hum** (western Japan, the US). The
  fix is a hum-robust front end, not the floor: e.g. notch filters at 50/60
  Hz and their first harmonics before Praat, or detecting a stationary
  50/60 Hz line and warning the learner. It must pass
  `test_live_engine.py` (the あのひと nakadaka case is the sensitive one),
  the hum tests in section 1, and the leave-one-voice-out evaluation.
- **If the browser floor changes, change both browser files together:**
  `js/live-pitch.js` (`MIN_HZ`) and the fallback `js/pitch-detect.js`
  (`MIN_HZ`). The aubio window (smallest power of two ≥ 40 ms, i.e. 2048 at
  48 kHz) still spans 2.6 periods at 65 Hz, so it needs no change.
- **Creaky hops below the browser floor are dropped,** which can leave the
  last mora of a fall with few hops. The separately proposed "starved mora =
  unjudged" rule (under evaluation, not shipped) would treat such a mora as
  unjudged rather than wrong.
- **Changing either floor needs all three checks:** the hum sweep
  (section 1), the real-engine suite (section 2), and the leave-one-voice-out
  evaluation (sections 2 and 4).

## How it was measured

- Hum was synthesized at 48 kHz (browser) and 16 kHz (coach) and run through
  the shipped trackers, with only the floor constant changed in an
  evaluation copy (browser) or patched at run time (coach,
  `analyze.F0_FLOOR_HZ`).
- The real-engine runs used the VOICEVOX Nemo Docker engine
  (`voicevox/voicevox_nemo_engine:cpu-latest`, engine 0.26.0).
- Leave-one-voice-out: every word in `data/words.json` (1,924 distinct
  carrier sentences). The heard voices are 10005 and 10001. Each other Nemo
  voice of the same gender plays the learner, reading the word correctly,
  with one random wrong accent, flat, and weak (pitch movement ×0.25), at the
  heard voice's tempo. The learner's own voice is left out of the range.
- The evaluation scripts are not part of the repository.

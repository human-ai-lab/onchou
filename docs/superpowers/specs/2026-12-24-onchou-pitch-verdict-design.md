# onchou — the pitch-accent mode's verdict on a finished take — Design

Decision record, 2026-12-24. `js/karaoke.js` decides per mora whether a
finished take was right in a new way: one pitch per mora instead of a vote of
hops, then a check of each accent phrase as a whole. The aim was to raise both
rates at once: correct takes called right, and wrong ones called wrong.

It goes with the tracker change of the same day
(`2026-12-24-onchou-yin-tracker-design.md`, "Past aubio"). The two were
measured together and apart; most of the gain below comes from this one.

## What changed

1. **One pitch per mora.** A mora's level is the median of its hops, and the
   step into it is judged on that. Before, 60% of its hops each had to be
   within tolerance, and the vote was decided by the glides at the mora's edges
   and by hops the slack had matched to a neighbour. The tolerance (2.0 st), the
   direction rule and the voices' range are unchanged. Hops still decide
   whether a mora was said at all, and still colour the live view.
2. **Read 20 ms late** (`PITCH_DELAY_S`, at most a quarter of the mora), as
   `js/mora-segment.js` already does, for the same reason: accent pitch
   movements are realised a little after their mora.
3. **The whole phrase** (`accentMargin`, `verdicts`). The take's contour is
   compared with the phrase's own accent, as the reference voices say it, and
   with every other accent the phrase could have, plus a flat reading.
   - Its own accent fits best, by 0.25 st rms or more: a step outside the
     voices' range is a way of saying it and is let through.
   - Another one fits better by 1.25 st or more: the phrase is wrong even if
     every step was within tolerance, and the counted mora furthest off is
     marked. たまご said with no fall at all could read 3/3 before.
   - Accents the morae heard cannot tell apart (heiban and odaka without the
     mora after the word) never speak against each other.
   - A mora the learner did not say, or a devoiced one said aloud, keeps its own
     verdict, and a take in progress is never turned red by this.
4. **Low morae are kept.** Hops more than 7 st from the take's median were
   dropped as tracker errors. But 29% of the men's correct takes hold a level
   lower than that, so the fall was read off the glide into it. Now 10 st, plus a local rule for single
   octave jumps (`SPIKE_ST`).
5. A reference voice's plan beyond ±15 st (つ of つく: −72 st, the engine's value
   for a nearly voiceless mora) is no longer taken as a pitch in the range.
   Since then such plans are mended when they are built, see the coach's spec.
6. **A whispered or very short first mora** (つ of つき) no longer shifts the
   word, see below.

The other accents' shapes come from six average steps (`STEP_ST`: into the 2nd
mora, along the plateau, the fall, the mora after it, …), the means over every
word in `data/refs/`. A full table per length, accent and gender was tried and
separated no better on words, and neither did ten finer steps or stretching the
shapes to each voice's range.

## Measurement

Three kinds of takes, each clean and with room noise (about 14 dB below the speech). "Before" is
the app at `f6da09e`, tracker and scorer.

- **Words by other voices.** VOICEVOX Nemo, the seven voices that are not heard
  in the app, 162 words of 2–6 morae: said right, with one random wrong accent,
  and flat. The speaker is left out of the range. Settings were chosen on one
  half of the words; the table is the other half (81 words).
- **Human speech.** Accent phrases of 3–7 morae that open a breath group, from
  JSUT basic5000 4501–5000 with jsut-label's hand-made accents (495 phrases,
  one woman). Each is judged against the app's average contour for its accent,
  and against that of a random other accent. Nothing was tuned on it, but the
  choice between a few settings that did equally well on words looked at it.
- **Sentences.** 34 of the sentence page's sentences by the same seven voices,
  said right and with one phrase's accent moved. Nothing was tuned on them.

| | before | now |
|---|---|---|
| Words: correct takes with a mora marked wrong | 21.7% | **17.5%** |
| — women / men | 19.8 / 26.5% | **13.6** / 27.3% |
| Words: wrong accents caught | 49.0% | **55.3%** |
| Words: flat readings caught | 55.2% | **78.6%** |
| Human speech: correct phrases marked wrong | 52.3% | **21.5%** |
| Human speech: wrong targets caught | 81.0% | 80.5% |
| Sentences: correct phrases marked wrong | 48.7% | **43.1%** |
| Sentences: moved accents caught | 70.1% | 72.2% |

On the pitch benchmark's own takes (reference audio, and the same audio with the
target turned upside down), correct morae marked right go from 91.7% to 96.0%
and wrong ones marked wrong from 52.5% to 59.9%.

What it does not show:

- None of the speakers is a learner.
- Men's correct readings are flagged as often as before. There are only two such
  voices, and in the misjudged takes looked at, one of them (10000) falls
  further at the end of a word than its own pitch plan says.
- Nearly half the wrong accents still pass. Many are said almost like the right
  one by the voices themselves, as the 2026-12-02 record found.

JSUT may be used for research only: neither its audio nor anything derived from
it is in this repository, and no constant was fitted to it.

## A whispered or very short first mora

つき said right was marked wrong, even the app's own recording of it. An i or u
between two voiceless consonants is whispered by many Tokyo speakers, and is
very short when it is not. 18 of the app's words open with one that the
reference says aloud (つき, ちち, しか, ちから, …). When the learner's voice
only started on き, き was taken for つ and every mora was judged against the
one before it. Two changes in `js/karaoke.js`:

- **Whispered.** The take is tried both ways, with the first mora aloud and
  whispered, and the reading whose voiced and silent stretches fit best wins
  (`whisperedStart`, `expectedOnset`). The scorer already did the reverse for
  しけん, whose し the reference whispers. A whispered つ has no pitch to judge,
  so it is "not judged" and left out of the count; if nothing was said there it
  is still wrong. The message "started late" allows for the whispered mora.
- **A lost hop.** Speech starts at three voiced hops, and now one may be missing
  after the first two (`ONSET_GAPS`). In the app's recording of つき the tracker
  loses the third hop of つ's four.

Measured on 840 takes of 42 such words by five voices not heard in the app, half
of them with the first mora whispered, each clean and with room noise: the app's
18, and 24 from Kanjium that are not in the app. No setting was fitted to them.

| Correct takes with a mora of the word marked wrong | before | now |
|---|---|---|
| App's words, first mora planned aloud / whispered | 36.7 / 58.9% | **15.6 / 7.2%** |
| Other words, first mora planned aloud / whispered | 37.5 / 77.1% | **26.7 / 22.9%** |

Told "started late", though none began more than 80 ms off: 58% of the correct
whispered takes before, 4% now.

Fewer wrong accents are caught on these words, counting the mora after the word:
in the app's, 63.7 → 50.0% aloud and 70.5 → 34.2% whispered; in the others, 71.7 →
67.9% and 75.0 → 63.2%. Most of the old catches were not real ones: whispered
takes were marked wrong almost as often when they were right (62.2% and 78.3%,
counted the same way; now 17.2% and 29.6%). In all four groups right and wrong
takes are now further apart. In a two-mora word with the first whispered, only
the mora after the word can show the accent.

Tried and dropped: comparing the two readings at the take's own pace, which broke
すてる, and exempting the first mora from the octave rule, which changed nothing.
A whispered す can be too quiet to count as said, and is then still marked wrong.

## Not changed

- The coach (`server/agents/score.py`). It already judges one pitch per mora,
  and the constants the two share are the same. It has no whole-phrase check, so
  the two can disagree on a take whose accent is right but whose steps are
  unusually large.
- `js/mora-segment.js`, the mode without pitch-accent practice.

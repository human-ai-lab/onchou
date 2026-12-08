# Sentence pipeline

Builds `data/sentences/` — the references the speaking-sentence section
(`speaking-sentence/index.html`) plays and scores against — from
`data/sentences.json`, in four stages. Voices can come from VOICEVOX,
another TTS, or human recordings; `data/sentences.voices.json` says which.

```bash
docker run -d -p 127.0.0.1:50121:50121 voicevox/voicevox_nemo_engine:cpu-latest
VOICEVOX_URL=http://127.0.0.1:50121 .venv/bin/python tools/build-sentences.py
```

A VOICEVOX engine is always needed. It analyses each sentence for the plan,
and it is the timing guide that every recording is aligned to. ffmpeg is
needed too.

## Stages

| stage | reads | writes (under `build/sentences/`) |
|---|---|---|
| `plan` | `data/sentences.json`, `data/words.json`, the guide engine | `plan/<id>.json`: accent phrases and where each falls |
| `render` | plans | `render/<voice>/<id>.json` (+ `.wav`): each configured voice's audio, and its timing if the source reports it |
| `measure` | renders | `measure/<voice>/<id>.json`: per-mora timing and pitch for every voice, plus the accent check |
| `export` | measures | `data/sentences/`: mp3s, details and the manifest |

`build/` is intermediate output and is not committed. `data/sentences/` is
committed.

Each stage skips work whose inputs have not changed. Run any tail of the
chain, for example after adding recordings:

```bash
... tools/build-sentences.py --stages render,measure,export
... tools/build-sentences.py --only s001,s002   # just these; the manifest is left alone
... tools/build-sentences.py --force            # redo everything
```

Lines starting `check` are worth a listen:

- a phrase where Kanjium and the engine disagree (plan);
- a voice whose pitch does not fall where the plan says (measure);
- a recording whose alignment to the guide was not confident (measure).

## Who decides the accent

This happens in the plan stage, in `accents.py`. Per phrase, in this order:

1. `accent` on the phrase in `data/sentences.json`. VOICEVOX notation: the
   mora the pitch falls after, or the phrase length for no fall.
2. Kanjium, via `data/words.json`, when the phrase is a known word plus
   particles, or a noun/na-adjective plus です/でした. Heiban words fall onto
   です and onto accented particles (まで, より, だけ, しか, でも).
3. The engine's own estimate, read from the kanji text.

Name the word (`"word": "花"`) when a reading has several entries.

## Voices: `data/sentences.voices.json`

```json
{
  "sources": {
    "voicevox": { "type": "voicevox" },
    "studio":   { "type": "recordings", "dir": "recordings/sentences",
                  "voices": { "sato": { "gender": "female", "label": "佐藤さん" } } },
    "mytts":    { "type": "command",
                  "command": ["python", "tools/my_tts.py", "--text", "{text}", "--out", "{out}"],
                  "voices": { "a": { "gender": "male" } } }
  },
  "guide": { "female": "voicevox:10005", "male": "voicevox:10001" },
  "heard": { "female": ["studio:sato", "voicevox:10005"], "male": ["mytts:a", "voicevox:10001"] },
  "range": { "female": ["voicevox:*", "studio:sato"], "male": ["voicevox:*"] },
  "exclude_from_range": ["voicevox:10007"]
}
```

- **guide**: one VOICEVOX voice per gender. Untimed voices are aligned to
  it.
- **heard**: the voice the learner hears, as a fallback list. Each sentence
  uses the first voice that has it, so recordings can be added a few at a
  time. The manifest records which voice each sentence uses.
- **range**: the voices whose pitch steps a learner's step is judged
  against (`js/karaoke.js`). `<source>:*` means every voice of that source
  and gender. The heard voice is always included.

### Source types

- `voicevox` — exact accent, timing and pitch. Voices are style ids
  (`voicevox:10005`).
- `recordings` — `<dir>/<voice>/<sentence id>.<wav|flac|mp3|m4a|ogg|webm>`.
  Read the sentence with the accent the plan shows. Silence at either end
  is fine.
- `command` — runs once per sentence and voice; the command must write
  audio to `{out}`. Placeholders:
  - `{text}`, `{kana}`, `{id}`, `{out}`, `{voice}`;
  - every option given on the voice;
  - `{kana_accent}`: the plan in AquesTalk-style notation, e.g.
    `アシタ'ワ/ア'メデス`, for a TTS that takes accent marks.

  Arguments are passed as a list, never through a shell.

To add a new kind of source (an HTTP API, say):

1. Subclass `sources.Source` and implement `voices()` and `render()`.
   Return `Rendition(moras=None)` if the source cannot time each mora.
2. Optionally implement `fingerprint()`.
3. Register the class in `sources.make_source`.

## Tests

```bash
.venv/bin/python tools/sentence_pipeline/tests/test_accents.py
.venv/bin/python tools/sentence_pipeline/tests/test_pipeline.py
```

# Third-party notices

onchou's own code is licensed under Apache-2.0 (see [LICENSE](LICENSE)). This
file lists the libraries, models, tools and data it uses directly, with their
licenses. Each keeps its own terms.

Libraries that these pull in themselves are not listed. Packages marked
"unpinned" have no fixed version in this repository, so check the license of
the version you install.

## Browser app

The browser app loads no third-party runtime library. It ships only the data
and audio listed under [Data and audio](#data-and-audio).

## Server: Python libraries

Installed by the [Dockerfile](Dockerfile), mostly from
[requirements.txt](requirements.txt). They are not copied into this repository.

| Library | Version | License | Used for |
|---|---|---|---|
| [FastAPI](https://github.com/fastapi/fastapi) | 0.115.6 | MIT | Web API |
| [Uvicorn](https://github.com/encode/uvicorn) | 0.34.0 | BSD-3-Clause | Web server |
| [python-multipart](https://github.com/Kludex/python-multipart) | 0.0.31 or later | Apache-2.0 | Audio uploads |
| [HTTPX](https://github.com/encode/httpx) | 0.28.1 | BSD-3-Clause | Calls to the voice engine |
| [Pydantic](https://github.com/pydantic/pydantic) | 2.10.4 | MIT | Data models |
| [NumPy](https://github.com/numpy/numpy) | 2.2.1 | BSD-3-Clause | Numerical work |
| [SciPy](https://github.com/scipy/scipy) | 1.15.0 | BSD-3-Clause | Signal processing |
| [librosa](https://github.com/librosa/librosa) | 0.10.2.post1 | ISC | Alignment, fallback pitch tracking |
| [soundfile](https://github.com/bastibe/python-soundfile) | 0.13.0 | BSD-3-Clause | Reading audio |
| [Parselmouth](https://github.com/YannickJadoul/Parselmouth) (`praat-parselmouth`, includes Praat) | 0.4.5 | **GPL-3.0-or-later** | Pitch measurement |
| [llama-cpp-python](https://github.com/abetlen/llama-cpp-python) (includes [llama.cpp](https://github.com/ggml-org/llama.cpp)) | 0.3.5 | MIT | Running the feedback model |
| [PyTorch](https://github.com/pytorch/pytorch) | unpinned | BSD-3-Clause and other permissive licenses | Speech recognition (optional) |
| [torchaudio](https://github.com/pytorch/audio) | unpinned | BSD-2-Clause | Speech recognition (optional) |

**Praat and the GPL.** A Docker image or Space built from the Dockerfile
includes Parselmouth, so distribute that combined image under GPL-3.0 terms.
onchou's source, and the browser app, stay under Apache-2.0.

## Server: engine, models and system packages

| Component | License | Used for |
|---|---|---|
| [VOICEVOX Nemo engine](https://github.com/VOICEVOX/voicevox_nemo_engine) (base Docker image) | LGPL-3.0, or a separate license from its author; the components inside the image keep their own | Synthesizing the model voices |
| [Qwen3-1.7B](https://huggingface.co/Qwen/Qwen3-1.7B), as the [Unsloth GGUF build](https://huggingface.co/unsloth/Qwen3-1.7B-GGUF) | Apache-2.0 | Writing feedback |
| ASR_JA_Vowel_Devoicing: code in `server/vendor/asr/` | [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) | Recognizing phones and devoiced vowels (optional) |
| ASR_JA_Vowel_Devoicing: model, downloaded during the image build | **[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/), non-commercial only**. Trained on [JSUT](https://sites.google.com/site/shinnosuketakamichi/publication/jsut), whose audio is for research, non-commercial and personal use | Recognizing phones and devoiced vowels (optional) |
| [FFmpeg](https://ffmpeg.org/legal.html) (distribution package) | LGPL-2.1-or-later; GPL when built with GPL parts, as distribution packages usually are | Decoding audio |
| [libsndfile](https://github.com/libsndfile/libsndfile) (distribution package) | LGPL-2.1-or-later | Reading audio |
| [curl](https://curl.se/docs/copyright.html) (distribution package) | curl license (MIT-style) | Downloading models during the build |

## Development tools

Needed only to rebuild data or run evaluations.

| Tool | Version | License | Used for |
|---|---|---|---|
| [fugashi](https://github.com/polm/fugashi) | unpinned | MIT and BSD-3-Clause | Tagging word classes |
| [unidic-lite](https://github.com/polm/unidic-lite) | unpinned | MIT; the UniDic data it includes has its own terms | Dictionary for fugashi |
| [Matplotlib](https://github.com/matplotlib/matplotlib) | unpinned | Matplotlib license (PSF-based) | Plots in the ASR evaluation script |

FFmpeg is also used here, to encode the reference audio.

## Data and audio

| What | Source | Terms |
|---|---|---|
| `vendor/kanji-data/`, `data/words.json` (an adapted subset), and accent values derived from it elsewhere in `data/` | [Kanjium](https://github.com/mifunetoshiro/kanjium), by Uros O. The parts Kanjium takes from EDICT and KANJIDIC belong to the [EDRDG](https://www.edrdg.org/). Most words were chosen from [kotoba](https://github.com/bagustris/kotoba) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); EDRDG parts under the [EDRDG license](https://www.edrdg.org/edrdg/licence.html), also CC BY-SA 4.0 with its own attribution rules |
| `data/refs/`, `data/sentences/` (audio) | VOICEVOX Nemo | [VOICEVOX Nemo terms](https://voicevox.hiroshiba.jp/nemo/term/): credit "VOICEVOX Nemo"; use in machine learning is prohibited; anyone you pass the audio on to must follow the same terms |

The full Kanjium attribution is in [NOTICE](NOTICE).

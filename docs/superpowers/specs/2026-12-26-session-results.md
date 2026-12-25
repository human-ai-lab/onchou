# onchou: session results, 2026-12-26

Work on branch `words/long-vowel-geminate-spoken-speeds`. No release was made.

- Slow reference audio is now spoken slowly by VOICEVOX. It is no longer stretched.
- 224 long-vowel and っ words were added, and every word has new slow audio.
- 助詞つき練習 ON and OFF each have their own audio and pitch data.
- In a simulation, far fewer correct readings of a word said alone are marked
  wrong. The cost is that fewer wrong accents are caught.

## What changed for the learner

| Area | Before | Now |
|---|---|---|
| 0.5× and 0.75× | The 1.0× recording was stretched and sounded broken | VOICEVOX Nemo speaks each speed. The file is downloaded only when that speed is chosen |
| 1.25× | Offered | Removed |
| 助詞つき練習 OFF | The word was cut from the sentence, where its end overlaps the next sound | The word is spoken alone, in its own file |
| Pitch graph, OFF | Still showed the 助詞 | Shows only the word |
| Coach, OFF | Forced です on | Is used only when 助詞つき練習 is ON |
| Heiban and odaka words | Nothing explained the difference | A hint says what the next sound does: no sharp drop after heiban, a drop after odaka. When OFF, it adds that the two sound the same alone |

## Vocabulary

| | Before | Now |
|---|---|---|
| Words to practise | 1,923 | 2,147 |
| Morae | 7,040 | 7,888 |
| Words with っ | 60 | 171 |
| Words with a long vowel | 587 | 700 |

Speeds, voices and added phrases such as です are not counted. Words with the same
reading and accent are counted once. The app counts them separately, so it shows
2,191 words (1,967 before). The 224 new words
are 111 with っ and 113 with a long vowel.

### Accent check

The accents of all 224 words were checked against Kanjium and UniDic, then
OpenJTalk or Wiktionary where those two did not settle it. No accent was changed.

- **190 words** match the first accent in both Kanjium and UniDic.
- **スター, 名義, 流儀, 表紙** use Kanjium's first accent. UniDic lists it second.
- **一隻, 一着, 一曲, 一冊, 一食, これっきり, 台風の目** and **報告書** [5] are
  supported only by Kanjium. A native speaker should check these first.
- **21 words** were not matched in both, mostly because UniDic has no single entry
  for them. 一発, 一匹, 十月, 十一月, 十二月, 十一, 十二, 十六, 昨夜, 参考書, 請求書,
  証明書, 計算書, 契約書, 高校生, 中国人 and ワンピース match Kanjium's first accent.
  あっち, こっち and そっち match UniDic. それっきり matched neither directly.
- **公文書** uses [5]. Kanjium gives 5 or 3, and the other sources prefer 3.

## Audio

| | Count |
|---|---|
| Word references (ON and OFF forms) | 4,295 |
| Word clips (female and male, three speeds) | 25,770 (159 MB) |
| Sentences | 59 |
| Sentence clips (female and male, three speeds) | 354 |

The voices heard are 女声1 and 男声1, from VOICEVOX Nemo engine 0.26.0. No clip
is missing, and no word is misread from its kana.

Files are named `<reading>.<accent>.<form>_<speed>.mp3`, for example
`つき.2.desu_0.5.mp3`. The form is `desu` or `koto` for ON, and `word` for OFF.
Sentences are named like `s001_0.5.mp3`.

## Broken voices

For some words the engine plans an impossible pitch, below 60 Hz on a voiced
mora. All nine voices were scanned for every word, ON and OFF, on the engine's
pitch **before repair**. 299 of 38,655 plans were broken, covering 295 words.

| Voice | Used for | OFF | ON |
|---|---|---|---|
| 女声4 | scoring range only | 269 | 0 |
| 女声5 | scoring range only | 24 | 0 |
| 男声1 | **heard**, and scoring range | 2 | 3 |
| 男声3 | scoring range only | 0 | 1 |

The other five voices, including 女声1, had none.

**Heard by learners (男声1).** 着く (つく) and 記者 (きしゃ) when OFF. 父 (ちち),
月 (つき) and 着く (つく) when ON. These clips were rendered again after repair,
at all three speeds.

**Still broken after repair.** 140 stored pitch values in word-alone plans remain
impossible: 129 from 女声4 and 11 from 女声5. Learners never hear these voices,
and `js/karaoke.js` ignores any planned pitch more than 15 semitones from its
median (`MAX_PLAN_ST`), so these values are not used for scoring.

<details>
<summary>Every broken word, by voice</summary>

Each entry is: word (reading, accent number).

**女声4**

OFF, word alone (269): あの人(あのひと, 2)、あの方(あのかた, 3)、おう吐(おうと, 1)、お手洗い(おてあらい, 3)、かけ合う(かけあう, 3)、ぎっくり腰(ぎっくりごし, 4)、くり返す(くりかえす, 3)、こどもの日(こどものひ, 5)、ごみ箱(ごみばこ, 0)、その他(そのた, 2)、ほうれん草(ほうれんそう, 3)、もう少し(もうすこし, 4)、やり方(やりかた, 0)、アパート(アパート, 2)、ウーロン茶(ウーロンちゃ, 3)、キリスト教(キリストきょう, 0)、クリニック(クリニック, 2)、グループ(グループ, 2)、サンドイッチ(サンドイッチ, 4)、サービス(サービス, 1)、スカート(スカート, 2)、スタッフ(スタッフ, 2)、ステップ(ステップ, 2)、ストップ(ストップ, 2)、スポーツ(スポーツ, 2)、チョコレート(チョコレート, 3)、トラック(トラック, 2)、ニュース(ニュース, 1)、ネックレス(ネックレス, 1)、バスケット(バスケット, 3)、ビスケット(ビスケット, 3)、ブラック(ブラック, 2)、プラスチック(プラスチック, 4)、ワンピース(ワンピース, 3)、一つ(ひとつ, 2)、一つ一つ(ひとつひとつ, 5)、一人暮らし(ひとりぐらし, 4)、一年中(いちねんじゅう, 0)、七つ(ななつ, 2)、七夕(たなばた, 0)、不合格(ふごうかく, 2)、主夫(しゅふ, 1)、乗り換える(のりかえる, 4)、乗り過ごす(のりすごす, 4)、九つ(ここのつ, 2)、乾季(かんき, 1)、乾電池(かんでんち, 3)、予防接種(よぼうせっしゅ, 4)、事務室(じむしつ, 2)、五つ(いつつ, 2)、交通費(こうつうひ, 3)、京都(きょうと, 1)、人々(ひとびと, 2)、人身事故(じんしんじこ, 5)、伝票(でんぴょう, 0)、位置(いち, 1)、体育の日(たいいくのひ, 1)、体育館(たいいくかん, 4)、体脂肪(たいしぼう, 3)、何か(なにか, 1)、何日(なんにち, 1)、倒れる(たおれる, 3)、元払い(もとばらい, 3)、元気(げんき, 1)、入力(にゅうりょく, 0)、入国管理局(にゅうこくかんりきょく, 7)、円高(えんだか, 0)、冷やす(ひやす, 2)、出す(だす, 1)、出口(でぐち, 1)、列(れつ, 1)、初めまして(はじめまして, 4)、券売機(けんばいき, 3)、刺す(さす, 1)、割引(わりびき, 0)、割引券(わりびきけん, 4)、動かす(うごかす, 3)、動く(うごく, 2)、動物(どうぶつ, 0)、勤労感謝の日(きんろうかんしゃのひ, 5)、化粧室(けしょうしつ, 2)、医学(いがく, 1)、医療費(いりょうひ, 2)、十二月(じゅうにがつ, 5)、博物館(はくぶつかん, 4)、去年(きょねん, 1)、参加者(さんかしゃ, 3)、友達(ともだち, 0)、取り出す(とりだす, 3)、各(かく, 1)、各駅停車(かくえきていしゃ, 5)、含まれる(ふくまれる, 4)、哲学(てつがく, 2)、塩辛い(しおからい, 4)、多く(おおく, 1)、大人しい(おとなしい, 4)、天気(てんき, 1)、天皇(てんのう, 3)、夫婦(ふうふ, 1)、女の子(おんなのこ, 3)、姿(すがた, 1)、婦人服(ふじんふく, 2)、子供たち(こどもたち, 3)、季節(きせつ, 2)、宇宙飛行士(うちゅうひこうし, 5)、寄付(きふ, 1)、小児科(しょうにか, 0)、届く(とどく, 2)、展覧会(てんらんかい, 3)、山登り(やまのぼり, 3)、市内(しない, 1)、市立(しりつ, 1)、席(せき, 1)、干す(ほす, 1)、延ばす(のばす, 2)、建築学(けんちくがく, 4)、弁当箱(べんとうばこ, 3)、弁護士(べんごし, 3)、引き伸ばし(ひきのばし, 0)、待つ(まつ, 1)、心当たり(こころあたり, 4)、心理学(しんりがく, 3)、忘年会(ぼうねんかい, 3)、思い出す(おもいだす, 4)、恋人(こいびと, 0)、憲法記念日(けんぽうきねんび, 6)、懐中電灯(かいちゅうでんとう, 5)、成人の日(せいじんのひ, 6)、手荷物(てにもつ, 2)、手術(しゅじゅつ, 1)、打つ(うつ, 1)、抑える(おさえる, 3)、招き猫(まねきねこ, 4)、持ち歩く(もちあるく, 4)、持つ(もつ, 1)、振り向く(ふりむく, 3)、掃除機(そうじき, 3)、搭乗口(とうじょうぐち, 3)、改札口(かいさつぐち, 4)、政府(せいふ, 1)、救急医療(きゅうきゅういりょう, 5)、救急車(きゅうきゅうしゃ, 3)、教科書(きょうかしょ, 3)、文化(ぶんか, 1)、文化の日(ぶんかのひ, 1)、文学(ぶんがく, 1)、新年会(しんねんかい, 3)、新聞社(しんぶんしゃ, 3)、早く(はやく, 1)、昔話(むかしばなし, 4)、星占い(ほしうらない, 3)、映画祭(えいがさい, 3)、映画館(えいがかん, 3)、時々(ときどき, 0)、末永く(すえながく, 3)、栓抜き(せんぬき, 3)、案内(あんない, 3)、検査(けんさ, 1)、横断歩道(おうだんほどう, 5)、機種(きしゅ, 1)、機能(きのう, 1)、歌手(かしゅ, 1)、歩く(あるく, 2)、毎日(まいにち, 1)、毛布(もうふ, 1)、民族衣装(みんぞくいしょう, 5)、水洗い(みずあらい, 3)、汚い(きたない, 3)、法律学(ほうりつがく, 4)、洗濯機(せんたくき, 4)、流す(ながす, 2)、消毒液(しょうどくえき, 4)、消火器(しょうかき, 3)、温める(あたためる, 4)、満腹(まんぷく, 0)、演歌(えんか, 1)、火災報知器(かさいほうちき, 6)、炊飯器(すいはんき, 3)、炭水化物(たんすいかぶつ, 5)、無痛分娩(むつうぶんべん, 4)、焼肉(やきにく, 0)、片付ける(かたづける, 4)、牛肉(ぎゅうにく, 0)、玩具(おもちゃ, 2)、甘辛い(あまからい, 4)、生徒(せいと, 1)、生物学(せいぶつがく, 4)、男の子(おとこのこ, 3)、町中(まちなか, 0)、留守(るす, 1)、発表会(はっぴょうかい, 3)、盛り上がる(もりあがる, 4)、看護婦(かんごふ, 3)、看護師(かんごし, 3)、県内(けんない, 1)、真ん中(まんなか, 0)、着く(つく, 1)、研究者(けんきゅうしゃ, 3)、確かめる(たしかめる, 4)、祖父(そふ, 1)、秋(あき, 1)、積極的(せっきょくてき, 0)、窓口(まどぐち, 2)、立つ(たつ, 1)、粉ミルク(こなミルク, 3)、素直(すなお, 1)、絵はがき(えはがき, 2)、緑の日(みどりのひ, 1)、美術(びじゅつ, 1)、考える(かんがえる, 4)、腕時計(うでどけい, 3)、自動販売機(じどうはんばいき, 6)、自己紹介(じこしょうかい, 3)、自然分娩(しぜんぶんべん, 4)、花火(はなび, 1)、花畑(はなばたけ, 3)、茄子(なす, 1)、荷物(にもつ, 1)、蒸し暑い(むしあつい, 4)、蒸す(むす, 1)、規則(きそく, 2)、観光地(かんこうち, 3)、観光客(かんこうきゃく, 3)、試す(ためす, 2)、詰まらない(つまらない, 3)、話しかける(はなしかける, 5)、話す(はなす, 2)、読み方(よみかた, 3)、誰か(だれか, 1)、調理師(ちょうりし, 3)、諦める(あきらめる, 4)、警察官(けいさつかん, 4)、豚肉(ぶたにく, 0)、貸し出し(かしだし, 0)、車内(しゃない, 1)、軟らかい(やわらかい, 4)、近く(ちかく, 2)、近づく(ちかづく, 3)、返す(かえす, 1)、通信販売(つうしんはんばい, 5)、遊園地(ゆうえんち, 3)、運動不足(うんどうぶそく, 5)、運動会(うんどうかい, 3)、運転手(うんてんしゅ, 3)、過ごす(すごす, 2)、道案内(みちあんない, 3)、避難(ひなん, 1)、郵便局(ゆうびんきょく, 3)、郵便物(ゆうびんぶつ, 3)、銀杏(ぎんなん, 3)、長さ(ながさ, 1)、開く(ひらく, 2)、間違える(まちがえる, 4)、防水加工(ぼうすいかこう, 5)、雨季(うき, 1)、雰囲気(ふんいき, 3)、電気(でんき, 1)、電池(でんち, 1)、非常口(ひじょうぐち, 2)、面白い(おもしろい, 4)、頑固(がんこ, 1)、飛行機(ひこうき, 2)、飾りつけ(かざりつけ, 0)、館内(かんない, 1)、駅(えき, 1)、驚く(おどろく, 3)、髪の毛(かみのけ, 3)、鶏肉(とりにく, 0)、１日(いちにち, 4)


**女声5**

OFF, word alone (24): 下(した, 0)、似る(にる, 0)、吸う(すう, 0)、味(あじ, 0)、呼ぶ(よぶ, 0)、土地(とち, 0)、好き(すき, 2)、字(じ, 1)、寄る(よる, 0)、年(とし, 2)、度(ど, 0)、得(とく, 0)、押す(おす, 0)、昼(ひる, 2)、椅子(いす, 0)、歌(うた, 2)、海の幸(うみのさち, 1)、父(ちち, 2)、知る(しる, 0)、置く(おく, 0)、足(あし, 2)、跳ぶ(とぶ, 0)、酢(す, 1)、釣る(つる, 0)


**男声1**

OFF, word alone (2): 着く(つく, 1)、記者(きしゃ, 1)

ON, in the sentence (3): 月(つき, 2)、父(ちち, 2)、着く(つく, 1)


**男声3**

ON, in the sentence (1): 着く(つく, 1)


</details>

## Scoring check

When a word is said alone, its pitch falls naturally at the end, even if the
accent has no fall. The OFF mode therefore accepts both this ending and the level
ending heard inside a sentence. "Before" accepts only the sentence pitch.

This ran the app's real scoring code on the pitch that VOICEVOX plans for each
voice. No audio and no pitch tracker were involved, so real recordings may give
more errors. It covers every fifth word (426 words), and each voice is
judged against the others, never against itself.

| Marked wrong | Female before | Female now | Male before | Male now |
|---|---|---|---|---|
| Correct, said alone | 34.2% | **10.4%** | 55.5% | **6.8%** |
| Correct, level ending | 4.5% | 4.9% | 6.6% | 5.9% |
| Wrong accent, said alone | 79.8% | 60.2% | 86.6% | 75.2% |
| Wrong accent, level ending | 70.9% | 54.0% | 77.0% | 66.8% |
| Flat reading | 90.6% | 65.7% | 94.8% | 93.9% |

Lower is better in the first two rows. Higher is better in the last three. The
drop in those rows is the price of accepting both endings, and it is largest for
flat readings with the female voices.

## Issue #6 from bagustris: microphone fallback

Issue #6 is the only issue bagustris has opened in this repository. Some browsers
cannot give the app a direct stream of microphone samples. The app then polls the
microphone instead (the "fallback"), and that path marked correct morae wrong.

**Result: fixed in this branch, not yet in `main`.** The fallback now gives the
pitch tracker every sample, so it scores the same as the live tracker.

The check repeats the issue's own test: each reference word is played to the
scorer as a perfect take, so every mora should be a hit.

| Code | Frames from | Morae hit | Miss | Unclear | Takes with every mora hit |
|---|---|---|---|---|---|
| Before (`df573a2`), 3,848 takes | Live tracker | 95.9% | 2.9% | 1.2% | 84.8% |
| | Polling fallback | 77.2% | 22.8% | 0.0% | 38.8% |
| | Fallback with the -50 dB gate added | 81.4% | 18.6% | 0.0% | 44.2% |
| | Fallback polled every 10.7 ms | 85.2% | 14.8% | 0.0% | 60.8% |
| **Now** (this branch), 8,590 takes | Live tracker | 95.7% | 3.1% | 1.2% | 85.3% |
| | Old fallback, for comparison | 79.1% | 20.9% | 0.0% | 45.3% |
| | **Fixed fallback** | **95.7%** | **3.1%** | **1.2%** | **85.3%** |
| | **Fixed fallback, late and uneven timer** | **95.7%** | **3.1%** | **1.1%** | **85.2%** |

The "before" rows reproduce the issue's table exactly. The "now" rows cover every
word, including the 224 new words and the 助詞つき練習 OFF audio.

| Point in the issue | Now |
|---|---|
| The minimum of 3 frames counts frames, not time | Unchanged, but the fallback now delivers as many frames as the live tracker |
| No silence gate | The tracker's own -50 dB gate applies |
| No `db` on polled frames, so a mora is never "unclear" | Frames carry `db`, and 1.2% of morae are "unclear", as with the live tracker |
| Timer jitter was not modelled | Modelled here: polls up to 10 ms late, and 3% of them 150 ms later still |

This is still a simulation on synthetic reference audio, not on learners. In one
real browser check, Chromium with the direct stream disabled gave 184 pitch frames
for a 2-second recording, against 186 with it.

## Final checks

- All 13 browser-code tests, 4 server tests and 2 sentence tests pass.
- All 25,770 word clips were decoded. None is missing or silent, and every length
  is within 0.05 s of its timing data.
- In Chromium, the front page (ON and OFF) and both speaking pages played the right
  file at 0.5×, 0.75× and 1.0×, with no errors.

## Known problems, fixed

| Problem | Fix |
|---|---|
| `Dockerfile` did not build: engine 0.26 is one executable with no Python | The image installs its own Python and starts the engine's `run` file. `llama-cpp-python` moved from 0.3.5 to 0.3.38, which has a ready-made Linux build |
| Play on the front page was disabled when the browser had no Japanese voice | Play is disabled only when there is no VOICEVOX clip either. If a clip cannot be loaded, a note says so |
| `tools/publish-static.py` left out both speaking pages | They are copied, and so is `LICENSE`, which the front page links to |
| After a deploy, a page already open asked for clips under their old names until reloaded | `sw.js` gives it the 1.0× clip |
| `server/tests/test_live_engine.py` had not been run | 11 of 11 pass. Its speech-recognition check skips itself when no model is configured |
| The coach's language model (the "judge") never answered in time, so learners always got the built-in feedback text | Its output format allowed endless blanks, which is fixed. Its answers then turned out to be slow and sometimes wrong, so it is now off by default (`ENABLE_JUDGE=0`) |

## Known problems, open

- **A level で after a heiban word is often marked wrong.** In heiban the next mora
  stays high, but the VOICEVOX voices let it sink by about 2 to 3 semitones, and the
  pitch-accent mode expects that fall. In a simulation, holding で (or こ) exactly level was
  marked wrong for 703 of 993 heiban words with the female voice and 521 of 993
  with the male voice. Copying the reference exactly was never marked wrong.
- **Flat i-adjectives before です.** The app shows and plays 赤いです with no drop.
  The OJAD dictionary gives あか＼いです, with a drop. This affects 24 words. The new
  heiban hint is not shown for them.
- **Docker speech recognition.** The build cannot download the coach's
  speech-recognition model: the address in `ASR_URL` returns 404 without a login.
  The build goes on without it, and the coach then judges pitch and devoicing from
  the audio alone.

## Coach compared with the audio-lm LoRA models

The question was whether a LoRA model from audio-lm should replace the coach. The
test used 280 **synthetic** clips: 70 words, each said with the right and with a
wrong accent, by 女声3 and 男声3, in the carrier sentence. No learner was recorded.

| | Coach | Qwen3-ASR-1.7B LoRA | Qwen2.5-Omni-7B LoRA |
|---|---|---|---|
| Right accent marked wrong (lower is better) | **24.3%** | 42.1% | 31.4% |
| Wrong accent caught (higher is better) | 69.3% | **75.0%** | **75.0%** |
| Difference, caught minus wrongly marked | **45.0** | 32.9 | 43.6 |
| Low/High correct per mora, right-accent clips | 73.7% | 81.8% | **87.6%** |
| Low/High correct on the mora after the word, right-accent clips | 69.6% | 65.7% | **82.1%** |
| Average time per clip on an A100 GPU, 8 clips at once | no GPU needed | 0.23 s | 0.65 s |

- **The coach stays.** The 7B model is no better overall: 1.4 points behind the
  coach, with a 95% interval from 12.9 behind to 10.0 ahead. It also needs a GPU
  server.
- **The 1.7B model is worse than the coach**, by 12.1 points (0.7 to 24.3).
- **The 7B model is best at Low/High for single morae.** That did not make it better
  at judging whole words here.

How it was scored:

- The coach's rows count pitch errors only. Its timing notes are left out, because
  the LoRA models judge only the accent. With them the coach's figures are 40.7% and
  78.6%.
- A LoRA model marks a clip wrong when the pitch falls in another place than the
  dictionary says.
- The coach's Low/High rows leave out the morae it could not measure.
- The coach's accepted pitch range includes the two test voices. Without them it marks
  27.1% of right clips wrong and catches 71.4% of wrong ones.
- 70 words is a small test. Recordings of real learners would settle the question.

### Low/High or accent type

Low/High for each mora is enough, if it includes the mora after the word. The
accent type follows from it. In 16 of the 140 wrong clips, all heiban and odaka
mix-ups, only that next mora differs. The coach already compares pitch mora by mora
and never tells learners which type they said.

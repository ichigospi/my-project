# VSL動画 自動生成パイプライン — 手順書（外注さん向け／設計メモ）

「静止画AIキャラクターの口パク ＋ AI生成Bロール ＋ 1文ごとのテロップ ＋ SE」型のセールス動画（VSL）を、
**完成済み台本テキスト** と **録音した肉声** の2つから、ほぼ自動で書き出すツールです。

参考にした動画の構造（10分53秒・143カット・1文=1カット=1テロップ・ハードカットのみ・口パクは3割・BGMは声より約28dB下・SEはカットの3分の1）を、そのまま設定値にしています。

---

## 1. 用意するもの（外注さんの作業はここだけ）

| もの | 置き場所 | 注意 |
|---|---|---|
| 台本テキスト | `video_system/projects/<案件名>/script.txt` | **1行1文**。ナレーションで読む通りの文字（テロップにそのまま出ます） |
| 録音した声 | `video_system/projects/<案件名>/assets/voice.wav`（mp3/m4aも可） | 台本通りに通しで読む。言い直しがあっても大丈夫（台本に無い発話は無視されます）。無音の間は0.5秒以上あけると分割精度が上がります |
| BGM（任意） | `.../assets/bgm.mp3` | フリー素材（DOVA-SYNDROME 等）。無ければBGM無しで出ます |
| 効果音（任意） | `video_system/assets_library/se/{whoosh,shine,pop,impact}/` | フリー素材（効果音ラボ・OtoLogic 等）を種類別フォルダに入れる。無ければ合成音のプレースホルダが鳴ります |
| キャラ基準画像（任意） | `.../assets/character.png` → `vsl.json` の `character.ref_images` に書く | 無ければ `character.description` の文章から自動生成します |

## 2. 実行（ランチャー）

- Mac: `start-vsl.command` をダブルクリック
- Windows: `start-vsl.bat` をダブルクリック

初回だけ APIキー（fal.ai / Anthropic）を聞かれます。**オーナーから受け取ったキー** を貼り付けてください（`.env.vsl` に保存され、Gitには入りません）。
空欄のままでも「2) 動作確認」はできます（プレースホルダ素材で、配置・テロップ・SEを確認できる）。

メニュー:

| 番号 | 何をするか | いつ使う |
|---|---|---|
| 1 | 全部やる（演出プラン → 音声解析 → 素材生成 → 書き出し） | 通常 |
| 2 | 動作確認（APIを使わない） | 初回・台本やテロップの見た目確認 |
| 3 | 書き出しだけやり直す | テロップの色タグ・SE・BGM・改行を直した後（API費用ゼロ） |
| 4 | 素材を作り直す | `vsl_script.json` の prompt を直した後（直した分だけ再生成） |

**費用の確認**: 素材生成の前に「画像◯枚・動画◯本・口パク◯秒・概算 $◯」が出て `y/N` を聞かれます。`vsl.json` の `generation.budget_usd` を超える見積もりは自動で止まります。

## 3. 出てくるもの

```
video_system/projects/<案件名>/
├── output/final.mp4        ← 完成動画（1920x1080・音量正規化 -16 LUFS）
├── edit_package/           ← 手直し用パッケージ
│   ├── timeline.fcpxml     ← DaVinci Resolve(無料)/Premiere/Final Cut で開くとトラックに全部並ぶ
│   ├── subtitles.srt       ← 字幕（CapCut はこれを読み込む）
│   ├── subtitles.ass       ← 色分け・縁付きの完成テロップ
│   ├── clips/001_talk.mp4… ← 文ごとのテロップ無しクリップ
│   ├── voice.wav / bgm.* / se/ / se_cues.csv
│   └── qc_report.json      ← 自動チェック結果
├── vsl_script.json         ← 演出プラン（文ごとの映像指示・色タグ・SE）。手で直せる
└── work/                   ← 中間ファイル（timings.json, clips/, scene_cache/）
```

## 4. 品質チェック（外注さんの自己チェック）

`qc_report.json`（または実行画面の最後）を見る:

- `telop_issues` … 1行20文字を超えたテロップ。`vsl_script.json` の該当文に `\n` を入れて2行にする → メニュー3
- `low_confidence_sentences` / `interpolated_sentences` … 録音と台本の対応が怪しい文。該当箇所を再生して、ズレていれば `work/timings.json` の `start/end` を直す → メニュー3
- 動画を通しで1回見る。差し替えたいBロールがあれば `vsl_script.json` の `prompt` を直す → メニュー4 → 3

## 5. 手直しの2段階

1. **設定を直して再書き出し**（費用ほぼゼロ・数分）: 色タグ、改行、SE種別、BGM音量、Bロールの prompt、talk/broll の切り替え。すべて `vsl_script.json` と `vsl.json` の編集で済みます。
2. **編集ソフトで仕上げ**: `edit_package/timeline.fcpxml` を DaVinci Resolve / Premiere に読み込む。クリップ・声・SE・BGMがトラックに並んだ状態から、カットの差し替えや尺の微調整ができます。CapCut の場合は `clips/` と `voice.wav` と `subtitles.srt` を読み込みます（CapCutはFCPXML非対応）。

---

## 6. 仕組み（オーナー／Claude Code 向け）

```
script.txt ──(plan: Claude API)──▶ vsl_script.json ─┐
voice.wav ──(align: Whisper)────▶ work/timings.json ─┼─(assets: fal.ai)─▶ work/clips/ ─(render: ffmpeg)─▶ final.mp4 + edit_package/
                                                     ┘
```

| 工程 | スクリプト | 中身 |
|---|---|---|
| plan | `scripts/vsl/plan_script.py` + `plan_prompt.md` | 1文ごとに shot(talk/broll/title/cta)・英語prompt・色タグ・SE・クリップ共用キー(pool)を Claude に決めさせる。文字は変えない。talk比率上限35% |
| align | `scripts/vsl/align_voice.py` | faster-whisper(large-v3-turbo, CPU可)で単語タイムスタンプ → 台本の各文を「かな化して部分一致」で割り当て。見つからない文は補間して警告 |
| assets | `scripts/vsl/gen_assets.py` | talk: 連続する talk 文を1区間にまとめ、キャラ画像+その区間の声 → 口パク。broll: pool ごとに画像生成 → `broll_video_ratio` の割合だけ image-to-video、残りは静止画ズーム(無料)。manifest でキャッシュし、変更分だけ再生成 |
| render | `scripts/vsl/render_vsl.py` | 文ごとにクリップを尺に合わせて正規化（シーンキャッシュ）→ 連結 → 半透明帯 → ASSテロップ → キラキラ(screen) → バッジ/矢印(ポップイン) → 声+SE(自動配置)+BGM(声-26dB) → loudnorm。edit_package と qc_report も出す |
| 装飾素材 | `scripts/vsl/graphics.py` | 帯・「特徴N」バッジ・矢印・キラキラ動画・プレースホルダSEを PIL/ffmpeg で自動生成（`assets_library/graphics/`） |

### 演出プランの手動作成（APIキーが無い／Claude Code セッション内で作る場合）

Claude Code に「`projects/<名前>/script.txt` から `plan_prompt.md` のルールで `vsl_script.json` を作って」と頼む。plan 工程と同じルールなので、以後の工程はそのまま動く。

### コストの考え方（概算・2025年末の fal.ai 相場。`generation.pricing` で上書き）

| 項目 | 単価の目安 | 10分動画(約140文)での量 |
|---|---|---|
| 画像生成（キャラ変化・Bロール静止画） | $0.03〜0.05/枚 | 70〜90枚 |
| image-to-video 5秒 | $0.1〜0.3/本（Seedance lite 〜 Kling 2.1 std） | 40〜55本（`broll_video_ratio` 0.6 で） |
| 口パク（sync-lipsync） | $0.05〜0.1/秒 | 150〜200秒（talk 25〜30%） |
| 演出プラン（Claude） | $0.5〜1/本 | 1回 |

→ 1本あたり **おおむね $20〜45**。下げるには `broll_video_ratio` を 0.4 に、pool（共用）を増やす、talk を20%に。上げるなら i2v_model を Kling/Veo に。
※ 単価は変動するので、初回は小さい案件（1〜2分）で実額を確認し `pricing` を合わせること。

### モデルの差し替え

`vsl.json` → `generation.image_model / image_edit_model / i2v_model / lipsync_model` に fal.ai のモデルIDを書く。既定値は `gen_assets.py` の `DEFAULT_GEN`。API入力の形（`image_url`, `audio_url`, `duration`…）が違うモデルに変える場合は `FalProvider` の該当メソッドを直す。

**実素材での検証結果（2026-12）**: 既定の4モデルで90秒ぶん（画像14枚・動画5本・口パク39秒）が **約3.5分・概算 $5** で生成できた。

- 口パクの既定は `fal-ai/sync-lipsync/v2`（静止キャラ動画＋声 → 口だけ動く。4秒を約90秒で返す）。`fal-ai/infinitalk`（頭も動く）も選べるが、待ち行列が長く **1本10〜30分以上** かかることがあるので「最短最速」には向かない
- 音声は fal の口パクモデルに直接埋め込めない（data URI 不可）ため、fal の ffmpeg ユーティリティ経由で fal 側に置いてから渡している。この経路なら `queue.fal.run` 以外のホスト（ストレージAPI）に触らない
- 生成がコンテンツ判定で弾かれた場合（書道の手元・後ろ姿・夜のオフィスなど無害なものでも起きる）は、言い換えて1回再試行 → だめなら `fallback_prompt` の差し替え画像。動画化が弾かれたら静止画ズームに逃がす。ログに「差し替え」と出た単位は後で prompt を直して `assets` を再実行する
- `--only talk` / `--only clip` で口パクだけ・Bロールだけ生成できる（やり直し時に便利）
- 社内のネットワーク制限がある環境では、生成結果のダウンロード先 `v3.fal.media` `v3b.fal.media` `v2.fal.media` `fal.media` と API の `queue.fal.run` を許可する

### 速度

- Whisper: CPUで実時間の約1/3（10分音声 → 3〜4分）。GPU があれば `align.device: "cuda"`
- 素材生成: 並列4（`generation.concurrency`）。90秒ぶんで3〜4分、10分動画で15〜25分が目安（fal.ai の混雑次第）
- レンダリング: 1080p 10分で5〜8分（4コア）。確認は `--preview`（半解像度）で2分程度

### 外注運用の歯止め

- APIキーは外注ごとに別発行し、fal.ai 側で支出上限を設定する
- `generation.budget_usd` を案件単位の上限として `vsl.json` に書く
- 生成前の見積り確認（`--yes` を付けない）
- 成果物は `output/`・`edit_package/`・`work/` とも Git には入らない。共有は Drive 等で

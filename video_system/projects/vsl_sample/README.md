# vsl_sample — VSL パイプラインの見本プロジェクト

参考動画(しゅう型VSL)の冒頭90秒ぶんの台本で、`vsl.json` / `script.txt` / `vsl_script.json` の書き方を示す。

- `script.txt`      : 完成済み台本(1行1文)。外注さんが用意するのはこれと録音だけ
- `vsl_script.json` : 演出プラン(`plan` 工程の出力例。手で直してもよい)
- `vsl.json`        : プロジェクト設定
- `assets/voice.wav`: 録音した肉声(gitには含めない。各自で配置)
- `assets/bgm.mp3`  : BGM(任意。無ければBGM無しで書き出す)

```bash
# 動作確認(APIキー不要・プレースホルダ素材)
python3 video_system/scripts/vsl/vsl.py video_system/projects/vsl_sample/vsl.json align
python3 video_system/scripts/vsl/vsl.py video_system/projects/vsl_sample/vsl.json assets --mock
python3 video_system/scripts/vsl/vsl.py video_system/projects/vsl_sample/vsl.json render --preview
```

"""肉声の録音を Whisper で文字起こしし、台本の文ごとに開始/終了時刻を割り当てる。

    python3 vsl.py <project>/vsl.json align

出力: work/timings.json
  {
    "voice": "assets/voice.wav", "voice_duration": 123.4,
    "sentences": [
      {"index": 0, "text": "...", "start": 0.00, "end": 3.21, "speech_start": 0.12,
       "speech_end": 3.05, "confidence": 0.93},
      ...
    ]
  }

- start/end は「クリップとテロップの区間」(前の文の終わりから次の文の頭まで隙間なく連続)
- speech_start/speech_end は実際に声が鳴っている区間
- 台本に無い発話(言い間違い等)は無視される。台本に有って声に無い文は前後から補間し警告する
"""

import difflib
import os
import sys
import time

from common import log, die, normalize_for_match, probe_duration, save_json

_kakasi = None


def to_kana(text):
    """漢字かな混じり→ひらがな。Whisper の表記ゆれ(漢字/かな)に強くするため。"""
    global _kakasi
    if _kakasi is None:
        try:
            import pykakasi
            _kakasi = pykakasi.kakasi()
        except ImportError:
            _kakasi = False
    if not _kakasi:
        return text
    return "".join(item["hira"] for item in _kakasi.convert(text))


def transcribe(voice_path, model_name="large-v3-turbo", device="cpu", compute_type="int8",
               initial_prompt=None, language="ja"):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        die("faster-whisper が未インストールです: pip install faster-whisper pykakasi")
    # Hugging Face の Xet ストレージは閉域ネットワークで落ちることがあるので通常ダウンロードに固定
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    t0 = time.time()
    log(f"Whisper モデル {model_name} を読み込み中(初回はダウンロードに数分かかります)...")
    model = WhisperModel(model_name, device=device, compute_type=compute_type)
    log(f"モデル読み込み {time.time() - t0:.0f}秒。文字起こし中...")
    t0 = time.time()
    # PyAV のバージョン差で faster-whisper 内蔵デコーダが落ちることがあるので ffmpeg でデコードして渡す
    import subprocess
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", voice_path, "-f", "f32le", "-ac", "1",
                          "-ar", "16000", "-"], capture_output=True, check=True).stdout
    audio = np.frombuffer(raw, dtype=np.float32)
    segments, info = model.transcribe(
        audio, language=language, word_timestamps=True, vad_filter=True,
        beam_size=5, initial_prompt=initial_prompt, condition_on_previous_text=False)
    words = []
    for seg in segments:
        for w in seg.words or []:
            words.append({"text": w.word, "start": float(w.start), "end": float(w.end)})
    log(f"文字起こし完了 {time.time() - t0:.0f}秒 / {len(words)} 語")
    return words


def align(sentences, words, lead=0.12, tail=0.5, voice_duration=None):
    """台本の各文を Whisper の単語列に貪欲にマッチさせる。"""
    if not words:
        die("文字起こし結果が空です。音声ファイルを確認してください")

    # 単語列を1本の文字列にして、文字位置→単語番号の対応表を作る
    kana_chars = []
    char_word = []
    for wi, w in enumerate(words):
        k = to_kana(normalize_for_match(w["text"]))
        for ch in k:
            kana_chars.append(ch)
            char_word.append(wi)
    stream = "".join(kana_chars)

    results = []
    cursor = 0
    for s in sentences:
        target = to_kana(normalize_for_match(s["text"]))
        L = len(target)
        best = None
        if L >= 2 and cursor < len(stream):
            # 探索範囲: cursor から「文の長さ×4 + 80文字」先まで。
            # 言い直し・前置きの読み飛ばしに対応しつつ、遠くの似た文に飛ばないようにする
            span_end = min(len(stream), cursor + L * 4 + 80)
            sm = difflib.SequenceMatcher(None, stream[cursor:span_end], target, autojunk=False)
            blocks = [b for b in sm.get_matching_blocks() if b.size > 0]
            if blocks:
                # 一致ブロック群の先頭〜末尾を区間とし、一致率を信頼度にする
                matched = sum(b.size for b in blocks)
                conf = matched / L
                a0 = cursor + blocks[0].a
                a1 = cursor + blocks[-1].a + blocks[-1].size - 1
                # 区間が文の長さの2.5倍を超えるときは飛び石マッチなので主要ブロックだけ採る
                if a1 - a0 + 1 > L * 2.5:
                    big = max(blocks, key=lambda b: b.size)
                    a0 = cursor + big.a
                    a1 = min(len(stream) - 1, a0 + L - 1)
                best = (a0, a1, conf)
        if best and best[2] >= 0.45:
            a0, a1, conf = best
            w0, w1 = char_word[a0], char_word[a1]
            results.append({"index": s["index"], "speech_start": words[w0]["start"],
                            "speech_end": words[w1]["end"], "confidence": round(conf, 2)})
            cursor = a1 + 1
        else:
            results.append({"index": s["index"], "speech_start": None, "speech_end": None,
                            "confidence": 0.0})

    # 見つからなかった文は前後から補間
    missing = [i for i, r in enumerate(results) if r["speech_start"] is None]
    for i in missing:
        prev_end = next((results[j]["speech_end"] for j in range(i - 1, -1, -1)
                         if results[j]["speech_end"] is not None), 0.0)
        next_start = next((results[j]["speech_start"] for j in range(i + 1, len(results))
                           if results[j]["speech_start"] is not None),
                          voice_duration or prev_end + 3.0)
        # 連続して欠けている文は等分する
        run = [i]
        j = i + 1
        while j in missing:
            run.append(j)
            j += 1
        if i == run[0]:
            step = (next_start - prev_end) / len(run)
            for k, idx in enumerate(run):
                results[idx]["speech_start"] = prev_end + step * k
                results[idx]["speech_end"] = prev_end + step * (k + 1)
                results[idx]["interpolated"] = True

    # 単調増加を保証(重なりを直す)
    for i in range(1, len(results)):
        if results[i]["speech_start"] < results[i - 1]["speech_end"]:
            mid = (results[i]["speech_start"] + results[i - 1]["speech_end"]) / 2
            results[i - 1]["speech_end"] = mid
            results[i]["speech_start"] = mid

    # クリップ区間: 文の頭の lead 秒前から次の文の頭まで
    n = len(results)
    for i, r in enumerate(results):
        r["start"] = max(0.0, r["speech_start"] - lead) if i > 0 else 0.0
    for i, r in enumerate(results):
        if i + 1 < n:
            r["end"] = results[i + 1]["start"]
        else:
            r["end"] = r["speech_end"] + tail
            if voice_duration:
                r["end"] = min(max(r["end"], r["speech_end"] + 0.2), voice_duration)
        # 極端に短い区間(0.4秒未満)は警告
        r["duration"] = round(r["end"] - r["start"], 3)
    for key in ("start", "end", "speech_start", "speech_end"):
        for r in results:
            r[key] = round(r[key], 3)
    return results


def main(project, args):
    voice = project.voice_path
    sentences = project.load_script()
    gen = project.cfg.get("align", {})
    duration = probe_duration(voice)
    if not duration:
        die(f"音声の長さが取得できません: {voice}")

    cache = project.work("whisper_words.json")
    words = None
    if os.path.exists(cache) and not args.force:
        import json
        with open(cache, encoding="utf-8") as f:
            cached = json.load(f)
        if cached.get("voice_size") == os.path.getsize(voice):
            words = cached["words"]
            log("文字起こしキャッシュを使用")
    if words is None:
        # 台本の冒頭を initial_prompt に渡すと固有名詞の表記が安定する
        prompt = "".join(s["plain"] for s in sentences[:6])[:200]
        words = transcribe(voice, model_name=gen.get("model", "large-v3-turbo"),
                           device=gen.get("device", "cpu"),
                           compute_type=gen.get("compute_type", "int8"),
                           initial_prompt=prompt)
        save_json(cache, {"voice_size": os.path.getsize(voice), "words": words})

    results = align(sentences, words, lead=float(gen.get("lead", 0.12)),
                    tail=float(gen.get("tail", 0.5)), voice_duration=duration)

    for s, r in zip(sentences, results):
        r["text"] = s["text"]
        r["plain"] = s["plain"]
        r["shot"] = s["shot"]
    out = {"voice": project.cfg["voice"], "voice_duration": round(duration, 3),
           "sentences": results}
    save_json(project.work("timings.json"), out)

    low = [r for r in results if r.get("interpolated") or r["confidence"] < 0.6]
    log(f"アライメント完了: {len(results)}文 / 音声 {duration:.1f}秒 → work/timings.json")
    for r in results:
        flag = " ⚠補間" if r.get("interpolated") else (" ⚠低一致" if r["confidence"] < 0.6 else "")
        print(f"  {r['index'] + 1:3d} {r['start']:7.2f}-{r['end']:7.2f} ({r['duration']:4.1f}s) "
              f"conf={r['confidence']:.2f}{flag}  {r['plain'].replace(chr(10), ' ')[:28]}")
    if low:
        log(f"⚠ {len(low)}文が低一致または補間です。台本と録音が合っているか確認してください "
            f"(work/timings.json を手で直してもOK)")
    return out


if __name__ == "__main__":
    print(__doc__)
    sys.exit(1)

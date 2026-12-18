"""timings.json + 色タグ付き台本 → ASS 字幕(テロップ)と SRT を生成する。

参考動画のテロップ仕様を再現する:
- 極太明朝(Noto Serif CJK JP Black)・白文字・黒縁・ソフトシャドウ
- 画面下部に中央揃え、1〜2行、文ごとに切り替え(アニメなし)
- キーワードの色分け: {g:金} {b:水色グロー} {p:ピンク} {o:オレンジ}
- 背景の半透明帯は render 側で画像オーバーレイする(ASSには含めない)
"""

import os
import re

from common import TAG_RE, TAG_STYLES, strip_tags

DEFAULT_TELOP = {
    "font": "Noto Serif CJK JP Black",   # fontconfig で見つかるファミリ名。無ければ Bold にフォールバック
    "size_ratio": 0.062,                  # 文字サイズ = 画面高さ × 比率 (1080p で 67px)
    "margin_v_ratio": 0.055,              # 下端からの余白
    "outline_ratio": 0.085,               # 縁の太さ = 文字サイズ × 比率
    "shadow_ratio": 0.06,
    "max_chars_per_line": 20,             # 自動改行の1行最大文字数(参考動画は最大20字)
    "glow_blur": 6,
}


def ass_time(t):
    t = max(0.0, t)
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def srt_time(t):
    t = max(0.0, t)
    ms = int(round((t - int(t)) * 1000))
    sec = int(t)
    return f"{sec // 3600:02d}:{(sec % 3600) // 60:02d}:{sec % 60:02d},{ms:03d}"


def auto_wrap(text, max_chars):
    """手動改行(\\n)が無ければ、読点・助詞の切れ目で2行に割る。"""
    if "\n" in text:
        return text
    plain = strip_tags(text)
    if len(plain) <= max_chars:
        return text
    # タグを壊さないように、タグ外の候補位置だけを使う
    # 候補: 読点・句点・空白の直後、次点で「は/が/を/に/と/で/も/の」の直後
    plain_positions = []   # (plain_index, raw_index)
    raw_i = 0
    plain_i = 0
    while raw_i < len(text):
        m = TAG_RE.match(text, raw_i)
        if m:
            inner = m.group(2)
            inner_start = m.start(2)
            for k, ch in enumerate(inner):
                plain_positions.append((plain_i, inner_start + k, True))
                plain_i += 1
            raw_i = m.end()
        else:
            plain_positions.append((plain_i, raw_i, False))
            plain_i += 1
            raw_i += 1
    mid = len(plain) / 2
    best = None
    for p_i, r_i, in_tag in plain_positions:
        if in_tag:
            continue
        ch = plain[p_i]
        if ch in "、。 ,":
            score = 0
        elif ch in "はがをにとでものへ":
            score = 1
        else:
            continue
        cut = p_i + 1
        if cut <= 1 or cut >= len(plain) - 1:
            continue
        left_len, right_len = cut, len(plain) - cut
        if max(left_len, right_len) > max_chars + 2:
            continue
        cost = score * 3 + abs(cut - mid)
        if best is None or cost < best[0]:
            best = (cost, r_i + 1)
    if best is None:
        # 切れ目が無ければ真ん中で割る(タグの外で)
        candidates = [r_i for p_i, r_i, in_tag in plain_positions if not in_tag and p_i > 0]
        if not candidates:
            return text
        target = len(plain) // 2
        r_cut = min(candidates, key=lambda r: abs(next(p for p, rr, _ in plain_positions if rr == r) - target))
        return text[:r_cut] + "\n" + text[r_cut:]
    cut = best[1]
    return text[:cut].rstrip() + "\n" + text[cut:].lstrip()


def tagged_to_ass(text, base_outline, glow_blur):
    """色タグを ASS のインライン override に変換する。"""
    def repl(m):
        st = TAG_STYLES[m.group(1)]
        parts = [f"\\c{st['fill']}", f"\\3c{st['outline']}"]
        if st["glow"]:
            parts.append(f"\\blur{glow_blur}")
            parts.append(f"\\bord{base_outline + 2}")
        on = "{" + "".join(parts) + "}"
        off = "{\\r}"
        return on + m.group(2) + off
    s = TAG_RE.sub(repl, text)
    return s.replace("\n", "\\N")


def build_ass(timings, width, height, telop_cfg):
    cfg = dict(DEFAULT_TELOP)
    cfg.update(telop_cfg or {})
    fontsize = int(round(height * float(cfg["size_ratio"])))
    outline = max(2, int(round(fontsize * float(cfg["outline_ratio"]))))
    shadow = max(1, int(round(fontsize * float(cfg["shadow_ratio"]))))
    margin_v = int(round(height * float(cfg["margin_v_ratio"])))
    font = cfg["font"]

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {width}
PlayResY: {height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Telop,{font},{fontsize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,{outline},{shadow},2,60,60,{margin_v},1
Style: Small,{font},{int(fontsize * 0.7)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,{max(2, outline - 1)},{shadow},2,60,60,{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    lines = []
    max_chars = int(cfg["max_chars_per_line"])
    for s in timings["sentences"]:
        if s.get("telop") is False:
            continue
        raw = s.get("telop_text") or s["text"]
        wrapped = auto_wrap(raw, max_chars)
        body = tagged_to_ass(wrapped, outline, cfg["glow_blur"])
        st = s["start"]
        en = s["end"]
        lines.append(f"Dialogue: 0,{ass_time(st)},{ass_time(en)},Telop,,0,0,0,,{body}")
    return header + "\n".join(lines) + "\n"


def build_srt(timings):
    out = []
    n = 1
    for s in timings["sentences"]:
        if s.get("telop") is False:
            continue
        text = strip_tags(s.get("telop_text") or s["text"])
        out.append(f"{n}\n{srt_time(s['start'])} --> {srt_time(s['end'])}\n{text}\n")
        n += 1
    return "\n".join(out)


def telop_report(timings, max_chars):
    """QC用: 行の文字数超過を列挙する。"""
    issues = []
    for s in timings["sentences"]:
        text = auto_wrap(s.get("telop_text") or s["text"], max_chars)
        for ln in strip_tags(text).split("\n"):
            if len(ln) > max_chars + 2:
                issues.append((s["index"] + 1, len(ln), ln))
        if strip_tags(text).count("\n") >= 2:
            issues.append((s["index"] + 1, -1, "3行以上"))
    return issues


def write_subtitles(project, timings):
    w, h = project.cfg["width"], project.cfg["height"]
    telop_cfg = project.cfg.get("telop", {})
    ass_path = project.work("telop.ass")
    with open(ass_path, "w", encoding="utf-8") as f:
        f.write(build_ass(timings, w, h, telop_cfg))
    srt_path = project.work("telop.srt")
    with open(srt_path, "w", encoding="utf-8") as f:
        f.write(build_srt(timings))
    return ass_path, srt_path

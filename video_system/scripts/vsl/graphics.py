"""装飾素材を自動生成する(PIL + ffmpeg)。外部素材が無くても動くようにするため。

- band.png      : 画面下部の半透明グラデーション帯(テロップの下敷き)
- badge_N.png   : 「特徴 N」の金バッジ(タイトル用)
- arrow.png     : CTA 用の黄色い下向き矢印
- sparkle.mp4   : キラキラ粒子オーバーレイ(screen 合成用・黒背景ループ)
- se/*.wav      : プレースホルダ効果音(whoosh / shine / pop)。本番はフリー素材に差し替え推奨

生成物は assets_library/graphics/ と assets_library/se/ にキャッシュされる。
"""

import math
import os
import random
import subprocess

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Black.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/System/Library/Fonts/ヒラギノ明朝 ProN.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W8.ttc",
    "C:/Windows/Fonts/yumindb.ttf",
    "C:/Windows/Fonts/meiryo.ttc",
]


def find_font_file():
    for f in FONT_CANDIDATES:
        if os.path.exists(f):
            return f
    return None


def _font(size):
    f = find_font_file()
    if f:
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default()


def make_band(path, width, height, band_ratio=0.34, alpha_max=0.62):
    """下から上へ透明になる黒グラデーション帯。"""
    if os.path.exists(path):
        return path
    bh = int(height * band_ratio)
    img = Image.new("RGBA", (width, bh), (0, 0, 0, 0))
    px = img.load()
    for y in range(bh):
        # 上端で 0、下へ向かってイーズインで濃くなる
        t = y / max(1, bh - 1)
        a = int(255 * alpha_max * (t ** 1.6))
        for x in range(width):
            px[x, y] = (0, 0, 0, a)
    img.save(path)
    return path


def make_badge(path, number, label="特徴", size=420):
    """金色の円リング+数字のバッジ。"""
    if os.path.exists(path):
        return path
    S = size * 2  # スーパーサンプリング
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = S // 2
    r = int(S * 0.40)
    # 外側グロー
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([cx - r - 18, cy - r - 18, cx + r + 18, cy + r + 18], outline=(255, 215, 120, 160), width=40)
    glow = glow.filter(ImageFilter.GaussianBlur(28))
    img.alpha_composite(glow)
    # 暗い半透明の内側
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(20, 12, 4, 140))
    # 金リング(2重)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(232, 190, 90, 255), width=int(S * 0.018))
    d.ellipse([cx - r + int(S * 0.035), cy - r + int(S * 0.035), cx + r - int(S * 0.035), cy + r - int(S * 0.035)],
              outline=(255, 236, 170, 255), width=int(S * 0.006))
    # 数字
    f = _font(int(S * 0.46))
    txt = str(number)
    bbox = d.textbbox((0, 0), txt, font=f)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    tx, ty = cx - tw / 2 - bbox[0], cy - th / 2 - bbox[1]
    # 影→本体(グラデ風に2色)
    d.text((tx + 6, ty + 8), txt, font=f, fill=(40, 20, 0, 200))
    d.text((tx, ty), txt, font=f, fill=(250, 214, 120, 255))
    # ラベル(左上の小さな「特徴」)
    lf = _font(int(S * 0.11))
    lb = d.textbbox((0, 0), label, font=lf)
    lx = cx - (lb[2] - lb[0]) / 2
    ly = cy - r - int(S * 0.16)
    d.text((lx + 2, ly + 3), label, font=lf, fill=(40, 20, 0, 200))
    d.text((lx, ly), label, font=lf, fill=(255, 230, 160, 255))
    # 小さな十字のきらめき
    for ang, dist, s_ in ((30, 0.46, 0.05), (200, 0.5, 0.035), (300, 0.44, 0.03)):
        px = cx + math.cos(math.radians(ang)) * r * dist * 2.2
        py = cy + math.sin(math.radians(ang)) * r * dist * 2.2
        ss = int(S * s_)
        d.polygon([(px, py - ss), (px + ss * 0.25, py), (px, py + ss), (px - ss * 0.25, py)], fill=(255, 250, 220, 230))
        d.polygon([(px - ss, py), (px, py - ss * 0.25), (px + ss, py), (px, py + ss * 0.25)], fill=(255, 250, 220, 230))
    img = img.resize((size, size), Image.LANCZOS)
    img.save(path)
    return path


def make_arrow(path, size=260):
    """黄色い下向き矢印(黒縁)。"""
    if os.path.exists(path):
        return path
    S = size * 2
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w = S
    shaft_w = int(w * 0.34)
    head_h = int(S * 0.42)
    pts = [
        ((w - shaft_w) // 2, int(S * 0.04)), ((w + shaft_w) // 2, int(S * 0.04)),
        ((w + shaft_w) // 2, S - head_h), (int(w * 0.92), S - head_h),
        (w // 2, S - int(S * 0.04)), (int(w * 0.08), S - head_h),
        ((w - shaft_w) // 2, S - head_h),
    ]
    d.polygon(pts, fill=(40, 30, 0, 255))
    inner = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    idr = ImageDraw.Draw(inner)
    idr.polygon(pts, fill=(255, 214, 40, 255))
    inner = inner.resize((int(S * 0.9), int(S * 0.9)), Image.LANCZOS)
    img.alpha_composite(inner, (int(S * 0.05), int(S * 0.05)))
    img = img.resize((size, size), Image.LANCZOS)
    img.save(path)
    return path


def make_sparkle(path, width, height, seconds=6, fps=15, count=28, seed=7):
    """きらめく4芒星の粒子ループ。黒背景なので screen 合成で重ねる。"""
    if os.path.exists(path):
        return path
    rnd = random.Random(seed)
    tmpdir = path + "_frames"
    os.makedirs(tmpdir, exist_ok=True)
    sw, sh = width // 2, height // 2  # 半解像度で描いて拡大(ぼけて丁度よい)
    stars = []
    for _ in range(count):
        stars.append({
            "x": rnd.uniform(0.03, 0.97), "y": rnd.uniform(0.05, 0.75),
            "size": rnd.uniform(6, 16), "phase": rnd.uniform(0, 2 * math.pi),
            "speed": rnd.uniform(0.6, 1.6), "drift": rnd.uniform(-0.004, 0.004),
        })
    n = seconds * fps
    for fi in range(n):
        t = fi / fps
        img = Image.new("RGB", (sw, sh), (0, 0, 0))
        d = ImageDraw.Draw(img)
        for s in stars:
            # ループするように周期を seconds の約数にする
            a = 0.5 + 0.5 * math.sin(2 * math.pi * s["speed"] * t / seconds * 2 + s["phase"])
            a = a ** 3  # ほとんど消えていて、たまに光る
            if a < 0.05:
                continue
            x = (s["x"] + s["drift"] * math.sin(2 * math.pi * t / seconds)) * sw
            y = s["y"] * sh
            r = s["size"] * (0.6 + 0.4 * a)
            c = int(255 * a)
            col = (c, int(c * 0.96), int(c * 0.8))
            d.polygon([(x, y - r), (x + r * 0.18, y), (x, y + r), (x - r * 0.18, y)], fill=col)
            d.polygon([(x - r, y), (x, y - r * 0.18), (x + r, y), (x, y + r * 0.18)], fill=col)
            d.ellipse([x - r * 0.25, y - r * 0.25, x + r * 0.25, y + r * 0.25], fill=(255, 255, 240))
        img = img.filter(ImageFilter.GaussianBlur(1.2))
        img.save(os.path.join(tmpdir, f"f_{fi:04d}.png"))
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(fps),
                    "-i", os.path.join(tmpdir, "f_%04d.png"),
                    "-vf", f"scale={width}:{height}:flags=bicubic,format=yuv420p",
                    "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", path], check=True)
    for f in os.listdir(tmpdir):
        os.remove(os.path.join(tmpdir, f))
    os.rmdir(tmpdir)
    return path


# ------------------------------------------------------------ プレースホルダSE ----

def make_placeholder_se(se_dir):
    """フリー素材が置かれていない種類だけ、ffmpeg の合成音でプレースホルダを作る。"""
    specs = {
        # 風切り音: ノイズに帯域スイープ+音量エンベロープ
        "whoosh": ("anoisesrc=color=pink:amplitude=0.7:seed=3:d=0.7,"
                   "highpass=f=350,lowpass=f=4500,"
                   "volume='if(lt(t,0.25),t/0.25,max(0,(0.7-t)/0.45))':eval=frame,"
                   "afade=t=out:st=0.5:d=0.2"),
        # キラーン: 高い倍音の減衰音
        "shine": ("aevalsrc='exp(-3.2*t)*(0.35*sin(2*PI*1760*t)+0.25*sin(2*PI*2637*t)+0.18*sin(2*PI*3520*t))':d=1.2,"
                  "afade=t=in:st=0:d=0.01"),
        # ポン: 短い下降音
        "pop": "aevalsrc='0.8*exp(-9*t)*sin(2*PI*(520-250*t)*t)':d=0.18",
        # ドン: 低音インパクト
        "impact": ("aevalsrc='exp(-4*t)*sin(2*PI*(80-40*t)*t)':d=0.6[a];"
                   "anoisesrc=color=brown:amplitude=0.5:seed=1:d=0.25,volume='exp(-12*t)':eval=frame[b];"
                   "[a][b]amix=inputs=2:normalize=0"),
    }
    made = []
    for kind, flt in specs.items():
        kdir = os.path.join(se_dir, kind)
        os.makedirs(kdir, exist_ok=True)
        existing = [f for f in os.listdir(kdir) if f.lower().endswith((".wav", ".mp3", ".m4a", ".ogg"))]
        if existing:
            continue
        out = os.path.join(kdir, f"_placeholder_{kind}.wav")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-filter_complex", flt + "[out]",
                        "-map", "[out]", "-ar", "48000", "-ac", "2", out],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        if os.path.exists(out):
            made.append(out)
    return made


def ensure_graphics(project):
    """プロジェクトに必要な装飾素材を assets_library/graphics に用意してパスを返す。"""
    w, h = project.cfg["width"], project.cfg["height"]
    gdir = os.path.join(project.library_dir, "graphics")
    os.makedirs(gdir, exist_ok=True)
    out = {
        "band": make_band(os.path.join(gdir, f"band_{w}x{h}.png"), w, h,
                          band_ratio=float(project.cfg.get("telop", {}).get("band_ratio", 0.34)),
                          alpha_max=float(project.cfg.get("telop", {}).get("band_alpha", 0.62))),
        "arrow": make_arrow(os.path.join(gdir, "arrow_down.png"), size=int(h * 0.24)),
        "sparkle": None,
        "badges": {},
    }
    numbers = {s.get("number") for s in project.load_script() if s.get("shot") == "title" and s.get("number")}
    label = project.cfg.get("telop", {}).get("badge_label", "特徴")
    for n in sorted(numbers):
        out["badges"][n] = make_badge(os.path.join(gdir, f"badge_{label}_{n}.png"), n, label=label, size=int(h * 0.39))
    if any(s.get("sparkle") for s in project.load_script()):
        out["sparkle"] = make_sparkle(os.path.join(gdir, f"sparkle_{w}x{h}.mp4"), w, h)
    return out

"""VSLパイプライン共通ユーティリティ。

プロジェクト設定(vsl.json)の読み込み、台本(vsl_script.json)の正規化、
色タグ({g:…} 等)の解釈、ffmpeg/ffprobe ラッパーをまとめる。
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import unicodedata

# 色タグ: {g:金} {b:水色グロー} {p:ピンク} {o:オレンジ}
TAG_RE = re.compile(r"\{([gbpo]):([^{}]*)\}")

# 参考動画の配色を ASS の &HBBGGRR 形式で定義
#   fill   = 文字色, outline = 縁色, glow = 縁をぼかしてグローに見せるか
TAG_STYLES = {
    "g": {"fill": "&H40D8FF&", "outline": "&H0A2A5A&", "glow": False, "name": "gold"},
    "b": {"fill": "&HFFF0DC&", "outline": "&HE0A060&", "glow": True,  "name": "blue"},
    "p": {"fill": "&HF0D0FF&", "outline": "&HB060D0&", "glow": True,  "name": "pink"},
    "o": {"fill": "&H30A0FF&", "outline": "&H103070&", "glow": False, "name": "orange"},
}

SHOT_TYPES = ("talk", "broll", "title", "cta", "insert")


def die(msg):
    sys.stderr.write(f"[vsl] エラー: {msg}\n")
    sys.exit(1)


def log(msg):
    print(f"[vsl] {msg}", flush=True)


def run(cmd, desc="", check=True):
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and proc.returncode != 0:
        sys.stderr.write(f"[vsl] コマンド失敗: {desc}\n")
        sys.stderr.write(" ".join(str(c) for c in cmd) + "\n")
        sys.stderr.write(proc.stderr.decode("utf-8", errors="replace")[-4000:] + "\n")
        sys.exit(1)
    return proc


def probe_duration(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        return float(out.stdout.decode().strip())
    except ValueError:
        return None


def probe_size(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height", "-of", "csv=p=0:s=x", path],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        w, h = out.stdout.decode().strip().split("x")
        return int(w), int(h)
    except ValueError:
        return None


def has_audio(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries",
         "stream=index", "-of", "csv=p=0", path],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return bool(out.stdout.decode().strip())


def mean_volume_db(path, start=None, duration=None):
    cmd = ["ffmpeg", "-hide_banner"]
    if start is not None:
        cmd += ["-ss", str(start)]
    if duration is not None:
        cmd += ["-t", str(duration)]
    cmd += ["-i", path, "-af", "volumedetect", "-vn", "-f", "null", "-"]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    m = re.search(r"mean_volume:\s*(-?[\d.]+) dB", proc.stderr.decode("utf-8", "replace"))
    return float(m.group(1)) if m else None


def short_hash(obj):
    raw = json.dumps(obj, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.md5(raw.encode("utf-8")).hexdigest()[:12]


# ---------------------------------------------------------------- 台本 ----

def strip_tags(text):
    """色タグを外した表示用テキスト。"""
    return TAG_RE.sub(lambda m: m.group(2), text)


def normalize_for_match(text):
    """アライメント用の正規化: NFKC、記号・空白除去。"""
    t = unicodedata.normalize("NFKC", strip_tags(text))
    t = re.sub(r"[\s、。，．,.!?！？「」『』()（）【】・…―—\-~〜:：;；\"'“”‘’]", "", t)
    return t


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        die(f"ファイルがありません: {path}")
    except json.JSONDecodeError as e:
        die(f"JSONの書式エラー {path}: {e}")


def save_json(path, data):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


class Project:
    """vsl.json を読み込んだプロジェクト。パスは vsl.json のある場所基準。"""

    def __init__(self, config_path):
        self.config_path = os.path.abspath(config_path)
        self.base_dir = os.path.dirname(self.config_path)
        self.cfg = load_json(self.config_path)
        c = self.cfg
        c.setdefault("width", 1920)
        c.setdefault("height", 1080)
        c.setdefault("fps", 30)
        c.setdefault("output", "output/final.mp4")
        c.setdefault("work_dir", "work")
        c.setdefault("script", "vsl_script.json")
        c.setdefault("telop", {})
        c.setdefault("se", {})
        c.setdefault("generation", {})
        c.setdefault("edit_package", True)
        self.scripts_dir = os.path.dirname(os.path.abspath(__file__))
        self.system_dir = os.path.abspath(os.path.join(self.scripts_dir, "..", ".."))
        self.library_dir = os.path.join(self.system_dir, "assets_library")

    def path(self, rel):
        if rel is None:
            return None
        return rel if os.path.isabs(rel) else os.path.join(self.base_dir, rel)

    @property
    def work_dir(self):
        p = self.path(self.cfg["work_dir"])
        os.makedirs(p, exist_ok=True)
        return p

    def work(self, *parts):
        p = os.path.join(self.work_dir, *parts)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        return p

    @property
    def voice_path(self):
        v = self.cfg.get("voice")
        if not v:
            die("vsl.json に \"voice\"(録音音声のパス) がありません")
        p = self.path(v)
        if not os.path.exists(p):
            die(f"録音音声が見つかりません: {p}")
        return p

    def load_script(self):
        data = load_json(self.path(self.cfg["script"]))
        sentences = data.get("sentences") if isinstance(data, dict) else data
        if not sentences:
            die("台本に sentences がありません")
        out = []
        for i, s in enumerate(sentences):
            if isinstance(s, str):
                s = {"text": s}
            s = dict(s)
            s["index"] = i
            s.setdefault("shot", "broll")
            if s["shot"] not in SHOT_TYPES:
                die(f"文{i + 1}: shot は {SHOT_TYPES} のいずれか: {s['shot']}")
            if not s.get("text"):
                die(f"文{i + 1}: text がありません")
            s["plain"] = strip_tags(s["text"])
            out.append(s)
        return out

    def load_timings(self):
        p = self.work("timings.json")
        if not os.path.exists(p):
            die("timings.json がありません。先に align を実行してください")
        return load_json(p)

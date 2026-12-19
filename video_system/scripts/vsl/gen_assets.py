"""演出プラン + timings → 映像素材(クリップ)を生成する。

    python3 vsl.py <project>/vsl.json assets [--mock] [--yes]

生成の単位:
- talk  : 連続する talk 文をひとまとめ(トークラン)にして、キャラ画像 + その区間の肉声 → 口パク動画
- broll : pool キーごとに1クリップ(同じ pool の文はクリップを共用)。
          画像生成 → image-to-video。コスト節約のため一部は「静止画 + ズーム」にする(broll_video_ratio)
- title / cta : broll と同じ扱い(バッジ・矢印はレンダラーが重ねる)

プロバイダ: fal.ai(FAL_KEY)。--mock なら API を呼ばず ffmpeg でプレースホルダを作る。
エンドポイント名は vsl.json の generation.* で上書きできる(モデルは頻繁に変わる)。
費用は generation.pricing の単価(USD)で見積もり、--yes が無ければ確認を求める。
budget_usd を超える見積もりは中止する。
"""

import concurrent.futures
import json
import os
import shutil
import sys
import time

from common import die, log, run, short_hash, probe_duration, save_json, load_json

DEFAULT_GEN = {
    "provider": "fal",
    # 画像(キャラ変化・Bロール静止画)。nano-banana は参照画像でキャラ一貫性が取れる
    "image_model": "fal-ai/nano-banana",
    "image_edit_model": "fal-ai/nano-banana/edit",
    # 画像→動画。安価寄りの既定。品質重視なら fal-ai/kling-video/v2.1/standard/image-to-video
    "i2v_model": "fal-ai/bytedance/seedance/v1/lite/image-to-video",
    # 静止画 + 音声 → 口パク動画
    "lipsync_model": "fal-ai/infinitalk",
    "clip_seconds": 5,
    "broll_video_ratio": 0.6,      # Bロールのうち動画生成にする割合(残りは静止画ズーム)
    "talk_resolution": "720p",
    "aspect_ratio": "16:9",
    "concurrency": 4,
    "budget_usd": 60,
    # 概算単価(USD)。fal.ai のダッシュボードで最新を確認して上書きする
    "pricing": {"image": 0.04, "i2v_clip": 0.12, "lipsync_per_sec": 0.06},
}


# ------------------------------------------------------------------ 計画 ----

def build_units(plan, timings, gen):
    """生成単位(トークラン / プールクリップ)を作る。"""
    sents = plan["sentences"]
    tim = {t["index"]: t for t in timings["sentences"]}
    units = []
    # talk run
    i = 0
    while i < len(sents):
        if sents[i]["shot"] == "talk":
            j = i
            while j + 1 < len(sents) and sents[j + 1]["shot"] == "talk":
                j += 1
            start = tim[i]["start"]
            end = tim[j]["end"]
            units.append({"kind": "talk", "id": f"talk_{i:03d}", "sentences": list(range(i, j + 1)),
                          "start": start, "end": end, "duration": round(end - start, 3),
                          "ref_image": sents[i].get("ref_image")})
            i = j + 1
        else:
            i += 1
    # pool clips
    seen = {}
    order = 0
    for s in sents:
        if s["shot"] == "talk":
            continue
        key = s.get("pool") or f"s{s['index']:03d}"
        if key in seen:
            seen[key]["sentences"].append(s["index"])
            continue
        order += 1
        seen[key] = {"kind": "clip", "id": f"clip_{key}", "pool": key, "shot": s["shot"],
                     "prompt": s.get("prompt", ""), "sentences": [s["index"]], "order": order}
    clips = list(seen.values())
    # 動画にするクリップと静止画ズームにするクリップを決める(決定的に: 順番で間引く)
    ratio = float(gen["broll_video_ratio"])
    acc = 0.0
    for c in clips:
        if c["shot"] in ("title", "cta"):
            c["mode"] = "video"
            continue
        acc += ratio
        if acc >= 1.0:
            c["mode"] = "video"
            acc -= 1.0
        else:
            c["mode"] = "still"
    # 共用クリップが長く使われる場合は動画にする価値が高い(ループが目立つので)
    for c in clips:
        total = sum(tim[k]["duration"] for k in c["sentences"])
        c["total_seconds"] = round(total, 2)
    units.extend(clips)
    return units


def estimate_cost(units, gen):
    p = gen["pricing"]
    n_img = sum(1 for u in units if u["kind"] == "clip")
    n_vid = sum(1 for u in units if u["kind"] == "clip" and u["mode"] == "video")
    talk_sec = sum(u["duration"] for u in units if u["kind"] == "talk")
    n_talk = sum(1 for u in units if u["kind"] == "talk")
    cost = n_img * p["image"] + n_vid * p["i2v_clip"] + talk_sec * p["lipsync_per_sec"] + n_talk * p["image"]
    return {"images": n_img + n_talk, "i2v_clips": n_vid, "still_clips": n_img - n_vid,
            "talk_runs": n_talk, "talk_seconds": round(talk_sec, 1), "usd": round(cost, 2)}


# ------------------------------------------------------------------ fal ----

class FalProvider:
    def __init__(self, gen):
        if not os.environ.get("FAL_KEY"):
            die("FAL_KEY が設定されていません(fal.ai の API キー)。--mock でプレースホルダ生成もできます")
        try:
            import fal_client
        except ImportError:
            die("fal-client が未インストールです: pip install fal-client")
        self.fal = fal_client
        self.gen = gen

    def upload(self, path):
        """入力ファイルを fal に渡す。小さいものは data URI(アップロード不要)、大きいものは CDN へアップロード。"""
        if os.path.getsize(path) <= 6 * 1024 * 1024:
            return self.fal.encode_file(path)
        return self.fal.upload_file(path)

    def _call(self, model, args, desc):
        log(f"  fal: {model} ({desc})")
        for attempt in range(3):
            try:
                return self.fal.subscribe(model, arguments=args, with_logs=False)
            except Exception as e:  # noqa: BLE001 - API 側の一時エラーは再試行
                if attempt == 2:
                    raise
                log(f"  再試行 {attempt + 1}: {e}")
                time.sleep(5 * (attempt + 1))

    @staticmethod
    def _first_url(result, keys=("images", "image", "video")):
        for k in keys:
            v = result.get(k)
            if isinstance(v, list) and v:
                v = v[0]
            if isinstance(v, dict) and v.get("url"):
                return v["url"]
        raise RuntimeError(f"結果に URL がありません: {json.dumps(result)[:300]}")

    def text_to_image(self, prompt, out_path):
        res = self._call(self.gen["image_model"],
                         {"prompt": prompt, "aspect_ratio": self.gen["aspect_ratio"], "num_images": 1},
                         "画像生成")
        download(self._first_url(res), out_path)

    def edit_image(self, prompt, ref_paths, out_path):
        urls = [self.upload(p) for p in ref_paths]
        res = self._call(self.gen["image_edit_model"],
                         {"prompt": prompt, "image_urls": urls, "aspect_ratio": self.gen["aspect_ratio"], "num_images": 1},
                         "キャラ画像生成")
        download(self._first_url(res), out_path)

    def image_to_video(self, prompt, image_path, out_path, seconds):
        url = self.upload(image_path)
        res = self._call(self.gen["i2v_model"],
                         {"prompt": prompt, "image_url": url, "duration": str(int(seconds)),
                          "aspect_ratio": self.gen["aspect_ratio"]},
                         "動画生成")
        download(self._first_url(res, ("video",)), out_path)

    def lipsync(self, image_path, audio_path, out_path, prompt):
        img = self.upload(image_path)
        aud = self.upload(audio_path)
        res = self._call(self.gen["lipsync_model"],
                         {"image_url": img, "audio_url": aud, "prompt": prompt,
                          "resolution": self.gen["talk_resolution"]},
                         "口パク生成")
        download(self._first_url(res, ("video",)), out_path)


def download(url, out_path):
    import urllib.request
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp = out_path + ".part"
    with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f)
    os.replace(tmp, out_path)


# ----------------------------------------------------------------- mock ----

class MockProvider:
    """API を呼ばずに ffmpeg で見た目の違うプレースホルダを作る(配置・テロップ・SE の確認用)。"""

    PALETTE = ["0x2b3a55", "0x4a3b2a", "0x2f4f3a", "0x55303a", "0x3a3a2b", "0x2b4a4a"]

    def __init__(self, gen, width, height, fps):
        self.gen, self.w, self.h, self.fps = gen, width, height, fps
        self.n = 0

    def _label_filter(self, label):
        font = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
        esc = label.replace(":", "\\:").replace("'", "")
        if os.path.exists(font):
            return (f"drawtext=fontfile='{font}':text='{esc}':fontsize={int(self.h * 0.05)}:"
                    f"fontcolor=white@0.5:x=(w-text_w)/2:y=h*0.12")
        return "null"

    def text_to_image(self, prompt, out_path):
        self.n += 1
        color = self.PALETTE[self.n % len(self.PALETTE)]
        label = "MOCK IMAGE " + prompt[:40]
        run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i",
             f"color=c={color}:s={self.w}x{self.h}:d=1",
             "-vf", f"geq=r='r(X,Y)+40*sin(X/90)':g='g(X,Y)+30*sin(Y/70)':b='b(X,Y)+50*sin((X+Y)/120)',{self._label_filter(label)}",
             "-frames:v", "1", out_path], "mock image")

    def edit_image(self, prompt, ref_paths, out_path):
        self.text_to_image("CHARACTER " + prompt, out_path)

    def image_to_video(self, prompt, image_path, out_path, seconds):
        frames = int(seconds * self.fps)
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", image_path,
             "-vf", f"scale={self.w * 2}:{self.h * 2},zoompan=z='1+0.0015*on':d={frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={self.w}x{self.h}:fps={self.fps},format=yuv420p",
             "-t", str(seconds), "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-an", out_path], "mock video")

    def lipsync(self, image_path, audio_path, out_path, prompt):
        dur = probe_duration(audio_path) or 3.0
        run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-t", str(dur), "-i", image_path,
             "-vf", f"scale={self.w}:{self.h},drawbox=x=iw*0.47:y=ih*0.52:w=iw*0.06:h='ih*0.02+ih*0.02*abs(sin(t*9))':color=black@0.6:t=fill,format=yuv420p",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-an", out_path], "mock lipsync")


# ------------------------------------------------------------- 実行本体 ----

def cut_audio(voice, start, end, out_path):
    run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(start), "-to", str(end), "-i", voice,
         "-ar", "48000", "-ac", "1", out_path], "cut audio")


def main(project, args):
    cfg = project.cfg
    gen = dict(DEFAULT_GEN)
    gen.update(cfg.get("generation", {}))
    pricing = dict(DEFAULT_GEN["pricing"])
    pricing.update(cfg.get("generation", {}).get("pricing", {}))
    gen["pricing"] = pricing
    plan = load_json(project.path(cfg["script"]))
    timings = project.load_timings()
    if len(plan["sentences"]) != len(timings["sentences"]):
        die("演出プランと timings の文数が違います。plan → align の順でやり直してください")
    for s in plan["sentences"]:
        s.setdefault("index", plan["sentences"].index(s))

    units = build_units(plan, timings, gen)
    manifest_path = project.work("manifest.json")
    manifest = load_json(manifest_path) if os.path.exists(manifest_path) else {"units": {}}
    clips_dir = project.work("clips", ".keep")
    clips_dir = os.path.dirname(clips_dir)

    # 既に生成済みの単位(同じ内容)はスキップ
    todo = []
    for u in units:
        key_src = {k: u.get(k) for k in ("kind", "prompt", "mode", "start", "end", "ref_image")}
        key_src["models"] = [gen["image_model"], gen["i2v_model"], gen["lipsync_model"]]
        u["key"] = short_hash(key_src)
        prev = manifest["units"].get(u["id"])
        u["out"] = os.path.join(clips_dir, f"{u['id']}.mp4")
        u["still"] = os.path.join(clips_dir, f"{u['id']}.png")
        if prev and prev.get("key") == u["key"] and os.path.exists(u["out"]):
            u["cached"] = True
        else:
            todo.append(u)

    est = estimate_cost(todo, gen)
    log(f"生成単位: 合計 {len(units)} / 今回生成 {len(todo)} (キャッシュ {len(units) - len(todo)})")
    log(f"内訳: 画像 {est['images']}枚, 動画クリップ {est['i2v_clips']}本, 静止画ズーム {est['still_clips']}本, "
        f"口パク {est['talk_runs']}区間 {est['talk_seconds']}秒")
    mock = args.mock or not os.environ.get("FAL_KEY")
    if mock and not args.mock:
        log("FAL_KEY が無いので --mock(プレースホルダ)で進めます")
    if not mock:
        log(f"概算費用: ${est['usd']} (単価は generation.pricing の設定値。実額は fal.ai の請求を確認)")
        if est["usd"] > float(gen["budget_usd"]):
            die(f"概算 ${est['usd']} が予算上限 ${gen['budget_usd']} を超えています。"
                f"broll_video_ratio を下げる / pool を増やす / budget_usd を上げる のいずれかを")
        if not args.yes:
            ans = input("この内容で生成しますか? [y/N] ").strip().lower()
            if ans != "y":
                die("中止しました")

    if mock:
        provider = MockProvider(gen, cfg["width"], cfg["height"], cfg["fps"])
    else:
        provider = FalProvider(gen)

    # キャラクター基準画像
    char_cfg = cfg.get("character", {})
    ref_images = [project.path(p) for p in char_cfg.get("ref_images", [])]
    ref_images = [p for p in ref_images if os.path.exists(p)]
    char_desc = char_cfg.get("description") or plan.get("character") or "a calm Japanese presenter"
    if not ref_images and any(u["kind"] == "talk" for u in todo):
        base_ref = os.path.join(clips_dir, "character_ref.png")
        if not os.path.exists(base_ref):
            log("キャラクター基準画像を生成します(以後はこれを参照して一貫性を保つ)")
            provider.text_to_image(
                f"{char_desc}. Front-facing medium shot, looking at camera, soft natural light, "
                f"photorealistic, cinematic, 16:9, no text", base_ref)
        ref_images = [base_ref]

    voice = project.voice_path
    talk_bgs = char_cfg.get("talk_backgrounds") or [
        "standing in a serene Japanese garden with a golden pavilion and pond behind, autumn, soft daylight",
        "sitting calmly inside a traditional wooden room with shoji screens, warm light",
        "standing by a stone lantern and maple trees, late afternoon light",
    ]

    def do_unit(u, idx):
        if u["kind"] == "talk":
            img = os.path.join(clips_dir, f"{u['id']}_frame.png")
            if u.get("ref_image") and os.path.exists(project.path(u["ref_image"])):
                shutil.copyfile(project.path(u["ref_image"]), img)
            elif not os.path.exists(img):
                bg = talk_bgs[idx % len(talk_bgs)]
                provider.edit_image(
                    f"Same person as the reference image, same face, hair and outfit, {bg}. "
                    f"Medium shot, looking at camera, calm gentle expression, mouth closed, "
                    f"photorealistic, cinematic, 16:9", ref_images, img)
            aud = os.path.join(clips_dir, f"{u['id']}.wav")
            cut_audio(voice, u["start"], u["end"], aud)
            provider.lipsync(img, aud, u["out"], "A calm presenter speaking gently to the camera, subtle natural head movement")
        else:
            still = u["still"]
            if not os.path.exists(still):
                provider.text_to_image(u["prompt"] + ", no text, no watermark", still)
            if u["mode"] == "video":
                provider.image_to_video(u["prompt"] + ". Slow, subtle motion, cinematic.", still, u["out"], gen["clip_seconds"])
            else:
                # 静止画ズーム(Ken Burns)は無料: ffmpeg で動画化
                dur = max(gen["clip_seconds"], min(12, u.get("total_seconds", 5) + 0.5))
                w, h, fps = cfg["width"], cfg["height"], cfg["fps"]
                frames = int(dur * fps)
                # 静止画1枚を入力(ループさせない)にして zoompan の d=frames で尺を作る。
                # -loop 1 と組み合わせると入力フレーム数×d のフレームが出て終わらなくなるので注意
                run(["ffmpeg", "-y", "-loglevel", "error", "-i", still,
                     "-vf", f"scale={w * 2}:{h * 2}:force_original_aspect_ratio=increase,crop={w * 2}:{h * 2},"
                            f"zoompan=z='min(zoom+{0.08 / frames:.6f},1.08)':d={frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps={fps},format=yuv420p",
                     "-t", str(dur), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-an", u["out"]], "ken burns")
        return u

    errors = []
    t0 = time.time()
    workers = 1 if mock else int(gen["concurrency"])
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(do_unit, u, i): u for i, u in enumerate(todo)}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            u = futs[fut]
            done += 1
            try:
                fut.result()
                manifest["units"][u["id"]] = {"key": u["key"], "out": os.path.relpath(u["out"], project.work_dir),
                                              "kind": u["kind"], "sentences": u["sentences"],
                                              "mode": u.get("mode"), "prompt": u.get("prompt", "")}
                log(f"  [{done}/{len(todo)}] {u['id']} 完了")
            except Exception as e:  # noqa: BLE001
                errors.append((u["id"], str(e)))
                log(f"  [{done}/{len(todo)}] {u['id']} 失敗: {e}")
            save_json(manifest_path, manifest)
    for u in units:
        if u.get("cached"):
            manifest["units"][u["id"]]["sentences"] = u["sentences"]
    manifest["units_order"] = [u["id"] for u in units]
    save_json(manifest_path, manifest)
    log(f"素材生成完了 {time.time() - t0:.0f}秒 / 失敗 {len(errors)}")
    if errors:
        log("⚠ 失敗した単位(再実行すると失敗分だけ作り直します):")
        for uid, e in errors:
            print(f"   - {uid}: {e[:200]}")
    return manifest


if __name__ == "__main__":
    print(__doc__)
    sys.exit(1)

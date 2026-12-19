"""素材 + timings + テロップ + SE/BGM を合成して完成動画と編集パッケージを書き出す。

    python3 vsl.py <project>/vsl.json render [--preview]

処理:
 1. 文ごとのクリップを尺に合わせて正規化(足りなければループ)→ シーンキャッシュ
 2. 連結 → 帯 → ASSテロップ → キラキラ(screen) → バッジ/矢印(ポップイン) を1パスで合成
 3. 音声: 肉声 + SE(自動配置) + BGM(声より se.bgm_db_below 下) → loudnorm
 4. edit_package/: 連番クリップ(テロップ無し)・声・SE・SRT/ASS・FCPXML・QCレポート
"""

import csv
import hashlib
import os
import random
import shutil
import subprocess
import sys
import tempfile
import xml.sax.saxutils as sx

from common import die, log, run, probe_duration, has_audio, mean_volume_db, save_json, load_json, strip_tags
from graphics import ensure_graphics, make_placeholder_se
from telop_ass import write_subtitles, telop_report, DEFAULT_TELOP

SE_DEFAULT = {
    "enabled": True,
    "density": 0.35,          # プランに se 指定が無いカットにも、この割合で whoosh を自動で入れる
    "volume_db": -14,         # 声に対する相対音量(dB)
    "bgm_db_below": 26,       # BGM を声の平均より何dB下げるか(参考動画は約28)
    "bgm_fade_out": 3.0,
}


# ------------------------------------------------------------ シーン ----

def scene_key(parts):
    return hashlib.md5(repr(parts).encode()).hexdigest()[:16]


def render_scene(src, offset, duration, w, h, fps, out_path, preset):
    """クリップの offset 秒目から duration 秒を w×h に正規化して出力(足りなければループ)。"""
    total = probe_duration(src) or 0.0
    pre = []
    if offset and offset < total - 0.2:
        pre += ["-ss", f"{offset:.3f}"]
        remaining = total - offset
    else:
        remaining = total
    if remaining < duration - 0.05:
        pre = ["-stream_loop", "-1"] + [p for p in pre if p not in ("-ss",)][:0]
        # ループ時は offset を無視(ループ境界で切れ目が出るのは許容)
    vf = (f"fps={fps},scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},"
          f"setsar=1,format=yuv420p")
    run(["ffmpeg", "-y", "-loglevel", "error", *pre, "-t", f"{duration:.3f}", "-i", src,
         "-vf", vf, "-an", "-c:v", "libx264", "-preset", preset, "-crf", "19",
         "-t", f"{duration:.3f}", "-r", str(fps), out_path], f"scene {os.path.basename(out_path)}")
    return out_path


def pick_se_file(se_root, kind, rnd):
    kdir = os.path.join(se_root, kind)
    if not os.path.isdir(kdir):
        return None
    files = sorted(f for f in os.listdir(kdir) if f.lower().endswith((".wav", ".mp3", ".m4a", ".ogg")))
    real = [f for f in files if not f.startswith("_placeholder")]
    pool = real or files
    if not pool:
        return None
    return os.path.join(kdir, rnd.choice(pool))


def plan_se(plan_sents, timings, se_cfg, se_root):
    """SE の配置リスト [(time, kind, path)] を作る。プラン指定優先、残りは density で自動。"""
    rnd = random.Random(42)
    cues = []
    prev_shot = None
    last_kind = None
    for s, t in zip(plan_sents, timings["sentences"]):
        kind = s.get("se") or ""
        if not kind:
            if s["shot"] == "title":
                kind = "shine"
            elif s["shot"] == "cta":
                kind = "pop"
            elif prev_shot is not None and prev_shot != s["shot"] and rnd.random() < se_cfg["density"] * 1.6:
                kind = "whoosh"
            elif rnd.random() < se_cfg["density"] * 0.5:
                kind = "whoosh"
        if kind and kind == last_kind and kind != "shine":
            kind = ""
        if kind:
            path = pick_se_file(se_root, kind, rnd)
            if path:
                cues.append({"time": round(max(0.0, t["start"]), 3), "kind": kind, "file": path,
                             "sentence": s["index"] + 1})
        last_kind = kind or None
        prev_shot = s["shot"]
    return cues


def ass_escape_path(p):
    # ffmpeg の subtitles/ass フィルタ用にパスをエスケープ
    return p.replace("\\", "/").replace(":", "\\:").replace("'", "\\'").replace(",", "\\,").replace("[", "\\[").replace("]", "\\]")


# ------------------------------------------------------------ FCPXML ----

def write_fcpxml(path, name, w, h, fps, clips, voice_rel, voice_dur, se_cues, bgm_rel, bgm_dur, total):
    """DaVinci Resolve / Premiere で読める最小構成の FCPXML 1.8。"""
    fd = f"100/{fps * 100}s"
    def tc(sec):
        return f"{int(round(sec * fps))}/{fps}s"
    assets = []
    spine = []
    for i, c in enumerate(clips):
        aid = f"r{i + 10}"
        assets.append(f'<asset id="{aid}" name="{sx.escape(c["name"])}" src="file://./{sx.escape(c["rel"])}" '
                      f'start="0s" duration="{tc(c["duration"])}" hasVideo="1" format="r1"/>')
        inner = ""
        if i == 0:
            inner += (f'<asset-clip ref="r2" lane="-1" offset="0s" name="voice" start="0s" duration="{tc(voice_dur)}" audioRole="dialogue"/>')
            for k, cue in enumerate(se_cues):
                inner += (f'<asset-clip ref="r{1000 + k}" lane="-2" offset="{tc(cue["time"])}" name="{cue["kind"]}" '
                          f'start="0s" duration="{tc(cue["duration"])}" audioRole="effects"/>')
            if bgm_rel:
                inner += (f'<asset-clip ref="r3" lane="-3" offset="0s" name="bgm" start="0s" duration="{tc(min(bgm_dur, total))}" audioRole="music"/>')
        spine.append(f'<asset-clip ref="{aid}" offset="{tc(c["offset"])}" name="{sx.escape(c["name"])}" start="0s" duration="{tc(c["duration"])}">{inner}</asset-clip>')
    se_assets = "".join(
        f'<asset id="r{1000 + k}" name="{cue["kind"]}" src="file://./{sx.escape(cue["rel"])}" start="0s" duration="{tc(cue["duration"])}" hasAudio="1" audioSources="1" audioChannels="2"/>'
        for k, cue in enumerate(se_cues))
    bgm_asset = (f'<asset id="r3" name="bgm" src="file://./{sx.escape(bgm_rel)}" start="0s" duration="{tc(bgm_dur)}" hasAudio="1" audioSources="1" audioChannels="2"/>'
                 if bgm_rel else "")
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.8">
  <resources>
    <format id="r1" name="FFVideoFormat{h}p{fps}" frameDuration="{fd}" width="{w}" height="{h}"/>
    <asset id="r2" name="voice" src="file://./{sx.escape(voice_rel)}" start="0s" duration="{tc(voice_dur)}" hasAudio="1" audioSources="1" audioChannels="2"/>
    {bgm_asset}
    {se_assets}
    {"".join(assets)}
  </resources>
  <library>
    <event name="{sx.escape(name)}">
      <project name="{sx.escape(name)}">
        <sequence format="r1" duration="{tc(total)}" tcStart="0s" audioLayout="stereo" audioRate="48k">
          <spine>
            {"".join(spine)}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(xml)


# ------------------------------------------------------------- main ----

def main(project, args):
    cfg = project.cfg
    w, h, fps = cfg["width"], cfg["height"], cfg["fps"]
    preview = getattr(args, "preview", False)
    if preview:
        w, h = (w // 2) // 2 * 2, (h // 2) // 2 * 2
    preset = "veryfast" if preview else cfg.get("preset", "medium")
    plan = load_json(project.path(cfg["script"]))
    for i, s in enumerate(plan["sentences"]):
        s["index"] = i
    timings = project.load_timings()
    manifest_path = project.work("manifest.json")
    if not os.path.exists(manifest_path):
        die("manifest.json がありません。先に assets を実行してください")
    manifest = load_json(manifest_path)
    se_cfg = dict(SE_DEFAULT)
    se_cfg.update(cfg.get("se", {}))
    voice = project.voice_path
    total = timings["sentences"][-1]["end"]

    # 文 → 使用クリップ(とクリップ内オフセット)
    unit_of_sentence = {}
    for uid, u in manifest["units"].items():
        for k in u["sentences"]:
            unit_of_sentence[k] = (uid, u)
    for s in plan["sentences"]:
        if s["index"] not in unit_of_sentence:
            die(f"文{s['index'] + 1} の素材が manifest にありません。assets を再実行してください")

    # 1. シーン(文単位)のレンダリング
    scenes_dir = project.work("scene_cache", ".keep")
    scenes_dir = os.path.dirname(scenes_dir)
    scene_files = []
    edit_clips = []
    pos = 0.0
    talk_offsets = {}
    for s, t in zip(plan["sentences"], timings["sentences"]):
        uid, u = unit_of_sentence[s["index"]]
        src = os.path.join(project.work_dir, u["out"])
        if not os.path.exists(src):
            die(f"素材がありません: {src}")
        if u["kind"] == "talk":
            # トークランの中の位置 = 文の開始 - ランの開始
            first = min(u["sentences"])
            run_start = timings["sentences"][first]["start"]
            offset = t["start"] - run_start
        else:
            # 共用クリップは文ごとに違う位置から使い、同じ絵の繰り返し感を減らす
            n_prev = sum(1 for k in u["sentences"] if k < s["index"])
            clip_len = probe_duration(src) or 5.0
            offset = (n_prev * 1.7) % max(0.5, clip_len - 1.0)
        dur = t["duration"]
        key = scene_key([u["key"], round(offset, 3), round(dur, 3), w, h, fps, preset, os.path.getmtime(src)])
        out = os.path.join(scenes_dir, f"s{s['index']:03d}_{key}.mp4")
        if not os.path.exists(out):
            render_scene(src, offset, dur, w, h, fps, out, preset)
        scene_files.append(out)
        edit_clips.append({"name": f"{s['index'] + 1:03d}_{s['shot']}", "src": out, "offset": pos, "duration": dur,
                           "rel": f"clips/{s['index'] + 1:03d}_{s['shot']}.mp4"})
        pos += dur
    log(f"シーン {len(scene_files)} 本 準備完了")

    # 2. 連結
    tmpdir = tempfile.mkdtemp(prefix="vsl_render_")
    try:
        concat_list = os.path.join(tmpdir, "concat.txt")
        with open(concat_list, "w", encoding="utf-8") as f:
            for p in scene_files:
                f.write(f"file '{p}'\n")
        concat_path = os.path.join(tmpdir, "concat.mp4")
        run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", concat_list,
             "-c", "copy", concat_path], "concat")

        # 3. テロップ・装飾
        gfx = ensure_graphics(project)
        ass_path, srt_path = write_subtitles(project, timings | {"sentences": [
            dict(t, text=s["text"], telop=s.get("telop", True)) for s, t in zip(plan["sentences"], timings["sentences"])]})
        inputs = ["-i", concat_path]
        filters = []
        n_in = 1
        band_idx = n_in
        inputs += ["-loop", "1", "-i", gfx["band"]]
        n_in += 1
        if preview:
            filters.append(f"[{band_idx}:v]scale={w}:-1[band]")
        else:
            filters.append(f"[{band_idx}:v]null[band]")
        filters.append(f"[0:v][band]overlay=0:H-h:shortest=1[v1]")
        last = "v1"
        # キラキラ(screen 合成、指定された文の区間だけ)
        sparkle_spans = [(t["start"], t["end"]) for s, t in zip(plan["sentences"], timings["sentences"]) if s.get("sparkle")]
        if sparkle_spans and gfx.get("sparkle"):
            sp_idx = n_in
            inputs += ["-stream_loop", "-1", "-i", gfx["sparkle"]]
            n_in += 1
            enable = "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in sparkle_spans)
            # screen 合成は RGB で行う(YUV のまま blend すると色差面まで明るくなりマゼンタに転ぶ)
            filters.append(f"[{sp_idx}:v]scale={w}:{h},format=gbrp[spk]")
            filters.append(f"[{last}]format=gbrp[vbase]")
            filters.append(f"[vbase][spk]blend=all_mode=screen:all_opacity=0.85:enable='{enable}':shortest=1,format=yuv420p[v2]")
            last = "v2"
        # ASS テロップ
        fontsdir = os.path.join(project.library_dir, "fonts")
        fd = f":fontsdir='{ass_escape_path(fontsdir)}'" if os.path.isdir(fontsdir) else ""
        filters.append(f"[{last}]ass='{ass_escape_path(ass_path)}'{fd}[v3]")
        last = "v3"
        # バッジ(title) と 矢印(cta): ポップイン(scale eval=frame)
        ov_n = 0
        for s, t in zip(plan["sentences"], timings["sentences"]):
            items = []
            if s["shot"] == "title" and s.get("number") in gfx["badges"]:
                items.append(("badge", gfx["badges"][s["number"]], f"W*0.06", f"H*0.14", 1.0))
            if s["shot"] == "cta":
                items.append(("arrowL", gfx["arrow"], f"W*0.03", f"H*0.30", 1.0))
                items.append(("arrowR", gfx["arrow"], f"W-w-W*0.03", f"H*0.30", 1.0))
            for name, img, x, y, _ in items:
                idx = n_in
                inputs += ["-loop", "1", "-i", img]
                n_in += 1
                st, en = t["start"], t["end"]
                base = max(1, int(h * (0.39 if name == "badge" else 0.24)))
                if preview:
                    base = base // 2
                # 0.35秒でオーバーシュート付きポップイン。矢印は上下にゆっくりバウンド
                pop = (f"'{base}*if(lt(t-{st:.3f},0),0.01,if(lt(t-{st:.3f},0.35),"
                       f"1.15-0.15*cos(PI*(t-{st:.3f})/0.35*2.5),1))'")
                filters.append(f"[{idx}:v]format=rgba,scale=w={pop}:h=-1:eval=frame[ov{ov_n}]")
                bob = f"+{int(h * 0.015)}*sin(2*PI*(t-{st:.3f})/0.8)" if name.startswith("arrow") else ""
                filters.append(f"[{last}][ov{ov_n}]overlay=x={x}:y={y}{bob}:enable='between(t,{st:.3f},{en:.3f})':shortest=1[v{ov_n + 10}]")
                last = f"v{ov_n + 10}"
                ov_n += 1
        filters.append(f"[{last}]format=yuv420p[vout]")

        # 4. 音声: 声 + SE + BGM
        se_root = project.path(se_cfg.get("library")) if se_cfg.get("library") else os.path.join(project.library_dir, "se")
        os.makedirs(se_root, exist_ok=True)
        make_placeholder_se(se_root)
        cues = plan_se(plan["sentences"], timings, se_cfg, se_root) if se_cfg["enabled"] else []
        for c in cues:
            c["duration"] = round(probe_duration(c["file"]) or 1.0, 3)
        voice_idx = n_in
        inputs += ["-i", voice]
        n_in += 1
        voice_db = mean_volume_db(voice) or -22.0
        afilters = [f"[{voice_idx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:{total:.3f},asetpts=PTS-STARTPTS,apad=whole_dur={total:.3f}[voice]"]
        mix = ["[voice]"]
        se_gain_db = voice_db + se_cfg["volume_db"]
        for k, c in enumerate(cues):
            idx = n_in
            inputs += ["-i", c["file"]]
            n_in += 1
            se_db = mean_volume_db(c["file"]) or -20.0
            gain = se_gain_db - se_db
            delay = int(c["time"] * 1000)
            afilters.append(f"[{idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume={gain:.1f}dB,adelay={delay}|{delay}[se{k}]")
            mix.append(f"[se{k}]")
        bgm = cfg.get("bgm")
        bgm_path = project.path(bgm["src"]) if bgm and bgm.get("src") else None
        if bgm_path and os.path.exists(bgm_path):
            idx = n_in
            inputs += ["-stream_loop", "-1", "-i", bgm_path]
            n_in += 1
            bgm_db = mean_volume_db(bgm_path) or -20.0
            gain = (voice_db - float(bgm.get("db_below_voice", se_cfg["bgm_db_below"]))) - bgm_db
            fade = float(bgm.get("fade_out", se_cfg["bgm_fade_out"]))
            afilters.append(f"[{idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume={gain:.1f}dB,"
                            f"atrim=0:{total:.3f},afade=t=in:st=0:d=1.5,afade=t=out:st={max(0, total - fade):.3f}:d={fade}[bgm]")
            mix.append("[bgm]")
        elif bgm_path:
            log(f"⚠ BGM が見つかりません: {bgm_path}(BGM 無しで続行)")
        afilters.append("".join(mix) + f"amix=inputs={len(mix)}:duration=first:dropout_transition=0:normalize=0,"
                        f"loudnorm=I=-16:TP=-1.5:LRA=11[aout]")

        output = project.path(cfg["output"])
        if preview:
            root, ext = os.path.splitext(output)
            output = root + "_preview" + ext
        os.makedirs(os.path.dirname(output), exist_ok=True)
        cmd = ["ffmpeg", "-y", "-loglevel", "error", "-stats", *inputs,
               "-filter_complex", ";".join(filters + afilters),
               "-map", "[vout]", "-map", "[aout]",
               "-c:v", "libx264", "-preset", preset, "-crf", "19" if not preview else "26",
               "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
               "-t", f"{total:.3f}", "-movflags", "+faststart", output]
        log("合成中(テロップ・装飾・SE・BGM)...")
        run(cmd, "final composite")

        # 5. 編集パッケージ
        qc = {"duration_sec": round(total, 1), "sentences": len(plan["sentences"]), "se_count": len(cues),
              "scenes_missing": 0, "telop_issues": [], "low_confidence_sentences": [], "interpolated_sentences": []}
        max_chars = int(cfg.get("telop", {}).get("max_chars_per_line", DEFAULT_TELOP["max_chars_per_line"]))
        for idx, n, line in telop_report({"sentences": [dict(t, text=s["text"]) for s, t in zip(plan["sentences"], timings["sentences"])]}, max_chars):
            qc["telop_issues"].append({"sentence": idx, "chars": n, "line": line})
        for t in timings["sentences"]:
            if t.get("interpolated"):
                qc["interpolated_sentences"].append(t["index"] + 1)
            elif t.get("confidence", 1) < 0.6:
                qc["low_confidence_sentences"].append(t["index"] + 1)
        if cfg.get("edit_package", True) and not preview:
            pkg = project.path(cfg.get("edit_package_dir", "edit_package"))
            os.makedirs(os.path.join(pkg, "clips"), exist_ok=True)
            os.makedirs(os.path.join(pkg, "se"), exist_ok=True)
            for c in edit_clips:
                dst = os.path.join(pkg, c["rel"])
                if not os.path.exists(dst) or os.path.getmtime(dst) < os.path.getmtime(c["src"]):
                    shutil.copyfile(c["src"], dst)
            voice_dst = os.path.join(pkg, "voice.wav")
            run(["ffmpeg", "-y", "-loglevel", "error", "-i", voice, "-t", f"{total:.3f}", "-ar", "48000", "-ac", "2", voice_dst], "voice copy")
            with open(os.path.join(pkg, "se_cues.csv"), "w", encoding="utf-8", newline="") as f:
                wr = csv.writer(f)
                wr.writerow(["time_sec", "kind", "file", "sentence"])
                for k, c in enumerate(cues):
                    rel = f"se/{k:03d}_{c['kind']}{os.path.splitext(c['file'])[1]}"
                    shutil.copyfile(c["file"], os.path.join(pkg, rel))
                    c["rel"] = rel
                    wr.writerow([c["time"], c["kind"], rel, c["sentence"]])
            shutil.copyfile(srt_path, os.path.join(pkg, "subtitles.srt"))
            shutil.copyfile(ass_path, os.path.join(pkg, "subtitles.ass"))
            bgm_rel = None
            bgm_dur = 0
            if bgm_path and os.path.exists(bgm_path):
                bgm_rel = "bgm" + os.path.splitext(bgm_path)[1]
                shutil.copyfile(bgm_path, os.path.join(pkg, bgm_rel))
                bgm_dur = probe_duration(bgm_path) or total
            write_fcpxml(os.path.join(pkg, "timeline.fcpxml"), os.path.basename(project.base_dir), w, h, fps,
                         edit_clips, "voice.wav", total, cues, bgm_rel, bgm_dur, total)
            with open(os.path.join(pkg, "README.txt"), "w", encoding="utf-8") as f:
                f.write("編集パッケージ\n"
                        "- timeline.fcpxml : DaVinci Resolve(無料) / Premiere / Final Cut で「読み込み」→ クリップ・声・SE・BGM がトラックに並びます\n"
                        "- subtitles.srt   : 字幕として読み込み(Resolve: ファイル→読み込み→字幕)。CapCut もSRT読み込み可\n"
                        "- subtitles.ass   : 色分け・縁付きの完成テロップ(対応ソフト用)\n"
                        "- clips/          : 文ごとのテロップ無しクリップ(連番=文番号)\n"
                        "- voice.wav / se/ / se_cues.csv / bgm\n"
                        "- qc_report.json  : 自動チェック結果\n")
            save_json(os.path.join(pkg, "qc_report.json"), qc)
            log(f"編集パッケージ: {os.path.relpath(pkg, project.base_dir)}/")

        dur = probe_duration(output) or 0
        size_mb = os.path.getsize(output) / (1024 * 1024)
        save_json(project.work("qc_report.json"), qc)
        log(f"完了: {os.path.relpath(output, project.base_dir)}  {dur:.1f}秒 / {size_mb:.1f}MB / SE {len(cues)}個")
        if qc["telop_issues"]:
            log(f"⚠ テロップ文字数超過 {len(qc['telop_issues'])} 件(work/qc_report.json)")
        if qc["low_confidence_sentences"] or qc["interpolated_sentences"]:
            log(f"⚠ 音声との対応が怪しい文: {qc['low_confidence_sentences'] + qc['interpolated_sentences']}")
        return output
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    print(__doc__)
    sys.exit(1)

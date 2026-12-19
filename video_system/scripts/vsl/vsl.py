#!/usr/bin/env python3
"""VSL(AIキャラ+AI Bロール型セールス動画)自動生成パイプライン。

    python3 video_system/scripts/vsl/vsl.py <project>/vsl.json [stage] [options]

stage:
  plan    台本テキスト → 演出プラン vsl_script.json (Claude API)
  align   録音音声 → 文ごとの時間 work/timings.json (Whisper)
  assets  演出プラン → 映像素材 work/clips/ (fal.ai / --mock)
  render  合成 → output/final.mp4 + edit_package/
  all     plan → align → assets → render (既定)

options:
  --mock      API を呼ばずプレースホルダ素材で通す(レイアウト・テロップ・SE確認用)
  --yes       費用確認をスキップ
  --force     plan / align のキャッシュを無視して作り直す
  --preview   render を半解像度・高速プリセットで(確認用)

必要なもの: ffmpeg, python3, fonts-noto-cjk(-extra), pip: faster-whisper pykakasi fal-client anthropic
環境変数: FAL_KEY(素材生成), ANTHROPIC_API_KEY(演出プラン)
"""

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import Project, log, die  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config", help="プロジェクトの vsl.json")
    ap.add_argument("stage", nargs="?", default="all", choices=["plan", "align", "assets", "render", "all"])
    ap.add_argument("--mock", action="store_true")
    ap.add_argument("--yes", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--only", choices=["talk", "clip"], help="assets: 口パク(talk)だけ / Bロール(clip)だけ生成する")
    ap.add_argument("--assume-auth", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()

    if not os.path.exists(args.config):
        die(f"vsl.json がありません: {args.config}")
    project = Project(args.config)
    t0 = time.time()
    stages = ["plan", "align", "assets", "render"] if args.stage == "all" else [args.stage]
    for st in stages:
        log(f"===== {st} =====")
        if st == "plan":
            script_path = project.path(project.cfg["script"])
            if os.path.exists(script_path) and not args.force:
                log(f"演出プランは作成済み: {os.path.relpath(script_path, project.base_dir)}")
                continue
            import plan_script
            plan_script.main(project, args)
        elif st == "align":
            timings_path = project.work("timings.json")
            if os.path.exists(timings_path) and not args.force and args.stage == "all":
                log("timings.json は作成済み(作り直すには align --force)")
                continue
            import align_voice
            align_voice.main(project, args)
        elif st == "assets":
            import gen_assets
            gen_assets.main(project, args)
        elif st == "render":
            import render_vsl
            render_vsl.main(project, args)
    log(f"全工程 {time.time() - t0:.0f}秒")


if __name__ == "__main__":
    main()

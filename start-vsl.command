#!/bin/bash
# VSL動画 自動生成ツール 起動（Mac用）
# ダブルクリックで起動。台本テキスト+録音音声から、素材生成→テロップ→SE→書き出しまで自動で行います。

cd "$(dirname "$0")"

echo "================================"
echo "  VSL動画 自動生成ツール"
echo "================================"
echo ""

# --- 必要ツールのチェック ---
if ! command -v python3 &> /dev/null; then
    echo "❌ Python3 がありません。 https://www.python.org/downloads/ からインストールしてください"
    read -p "Enterキーで閉じます..."; exit 1
fi
echo "✅ Python $(python3 --version 2>&1 | cut -d' ' -f2) 検出"

if ! command -v ffmpeg &> /dev/null; then
    echo "❌ ffmpeg がありません。ターミナルで  brew install ffmpeg  を実行してください"
    read -p "Enterキーで閉じます..."; exit 1
fi
echo "✅ ffmpeg 検出"

# Python パッケージ(初回のみ)
if ! python3 -c "import faster_whisper, pykakasi, fal_client, anthropic, PIL" 2>/dev/null; then
    echo "📦 必要なPythonパッケージをインストール中(初回のみ・数分)..."
    python3 -m pip install -q -r video_system/scripts/vsl/requirements.txt || {
        echo "❌ インストールに失敗しました。この画面の内容をオーナーに送ってください"; read -p "Enterキーで閉じます..."; exit 1; }
fi
echo "✅ Pythonパッケージ OK"

# --- APIキー(.env.vsl に保存。リポジトリにはコミットされない) ---
if [ -f ".env.vsl" ]; then
    set -a; source .env.vsl; set +a
    echo "✅ .env.vsl 検出"
else
    echo ""
    echo "================================"
    echo "  初回セットアップ: APIキー"
    echo "  (オーナーから受け取ったキーを貼り付け。空欄でもプレースホルダ素材で動作確認できます)"
    echo "================================"
    read -p "fal.ai のキー (FAL_KEY): " FAL_IN
    read -p "Anthropic のキー (ANTHROPIC_API_KEY): " ANT_IN
    FAL_IN=$(printf '%s' "$FAL_IN" | LC_ALL=C tr -cd '\40-\176' | sed -e 's/^ *//' -e 's/ *$//' -e 's/^FAL_KEY=//')
    ANT_IN=$(printf '%s' "$ANT_IN" | LC_ALL=C tr -cd '\40-\176' | sed -e 's/^ *//' -e 's/ *$//' -e 's/^ANTHROPIC_API_KEY=//')
    cat > .env.vsl <<ENVEOF
FAL_KEY=${FAL_IN}
ANTHROPIC_API_KEY=${ANT_IN}
ENVEOF
    set -a; source .env.vsl; set +a
    echo "✅ .env.vsl に保存しました"
fi

# --- プロジェクト選択 ---
echo ""
echo "プロジェクト一覧 (video_system/projects/):"
i=0
PROJS=()
for d in video_system/projects/*/; do
    if [ -f "${d}vsl.json" ]; then
        i=$((i+1)); PROJS+=("$d"); echo "  $i) $(basename "$d")"
    fi
done
echo "  n) 新しいプロジェクトを作る"
read -p "番号を選んでください: " SEL
if [ "$SEL" = "n" ]; then
    read -p "プロジェクト名(英数字): " NAME
    NEW="video_system/projects/${NAME}"
    mkdir -p "${NEW}/assets"
    cp video_system/projects/vsl_sample/vsl.json "${NEW}/vsl.json"
    echo "# ここに完成台本を貼る(1行1文)" > "${NEW}/script.txt"
    echo ""
    echo "✅ ${NEW} を作りました。次の2つを入れてから、もう一度このファイルを起動してください:"
    echo "   1. ${NEW}/script.txt に台本(1行1文)"
    echo "   2. ${NEW}/assets/voice.wav (または .mp3) に録音した声"
    open "${NEW}" 2>/dev/null
    read -p "Enterキーで閉じます..."; exit 0
fi
PROJ="${PROJS[$((SEL-1))]}"
if [ -z "$PROJ" ]; then echo "❌ 無効な番号です"; read -p "Enterキーで閉じます..."; exit 1; fi
CFG="${PROJ}vsl.json"

# 録音ファイルの自動検出(voice.wav / voice.mp3 / voice.m4a)
for ext in wav mp3 m4a; do
    if [ -f "${PROJ}assets/voice.${ext}" ]; then
        python3 - "$CFG" "assets/voice.${ext}" <<'PY'
import json, sys
p, v = sys.argv[1], sys.argv[2]
c = json.load(open(p, encoding="utf-8")); c["voice"] = v
json.dump(c, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY
        break
    fi
done

echo ""
echo "何をしますか?"
echo "  1) 全部やる(プラン → 音声解析 → 素材生成 → 書き出し)"
echo "  2) 動作確認(APIを使わずプレースホルダ素材で書き出し)"
echo "  3) 書き出しだけやり直す(テロップ・SE・BGMの修正後)"
echo "  4) 素材を作り直す(vsl_script.json を直した後)"
read -p "番号: " MODE
case "$MODE" in
    1) ARGS="all" ;;
    2) ARGS="all --mock --preview" ;;
    3) ARGS="render" ;;
    4) ARGS="assets" ;;
    *) echo "❌ 無効な番号です"; read -p "Enterキーで閉じます..."; exit 1 ;;
esac

echo ""
echo "🚀 実行中: python3 video_system/scripts/vsl/vsl.py ${CFG} ${ARGS}"
echo "   (費用の見積もりが出たら y/N で答えてください)"
echo "================================"
python3 video_system/scripts/vsl/vsl.py "$CFG" $ARGS
STATUS=$?
echo "================================"
if [ $STATUS -eq 0 ]; then
    echo "✅ 完了。 ${PROJ}output/ の動画と ${PROJ}edit_package/ を確認してください"
    open "${PROJ}output" 2>/dev/null
else
    echo "❌ エラーで止まりました。この画面の最後の20行をオーナー(またはClaude Code)に送ってください"
fi
read -p "Enterキーで閉じます..."

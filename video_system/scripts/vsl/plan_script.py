"""プレーンな台本テキスト → 演出プラン(vsl_script.json)を自動生成する。

    python3 vsl.py <project>/vsl.json plan

- 入力: vsl.json の "script_text"(既定: script.txt)。1行1文、空行は無視。
  1行に複数文(。で区切り)があれば自動で分割する。
- 出力: vsl.json の "script"(既定: vsl_script.json)
- 判断ロジックは plan_prompt.md に書かれたルールで Claude(claude-opus-5-5)に任せる。
  ANTHROPIC_API_KEY が無い環境では、Claude Code セッション内で同じ plan_prompt.md を読んで
  手動で vsl_script.json を書くこと(CLAUDE.md 参照)。
- 生成後にローカル検証: 文の数と文字が入力と一致するか、タグが壊れていないか、talk 比率。
"""

import json
import os
import re
import sys

from common import die, log, strip_tags, save_json, load_json, SHOT_TYPES

MODEL = "claude-opus-5-5"

PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "character": {"type": "string"},
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "shot": {"type": "string", "enum": list(SHOT_TYPES)},
                    "prompt": {"type": "string"},
                    "pool": {"type": "string"},
                    "se": {"type": "string", "enum": ["", "whoosh", "shine", "pop", "impact"]},
                    "sparkle": {"type": "boolean"},
                    "number": {"type": ["integer", "null"]},
                },
                "required": ["text", "shot", "prompt", "pool", "se", "sparkle", "number"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["character", "sentences"],
    "additionalProperties": False,
}


def split_sentences(text):
    """台本テキストを1文ずつに分割する。改行優先、1行内は「。」「！」「？」で区切る。"""
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = re.split(r"(?<=[。！？!?])", line)
        for p in parts:
            p = p.strip()
            if p:
                out.append(p)
    return out


def normalize_cmp(s):
    return re.sub(r"[\s。、！？!?,.]", "", strip_tags(s).replace("\\n", "").replace("\n", ""))


def validate_plan(plan, source_sentences, talk_ratio_max=0.35):
    problems = []
    sents = plan.get("sentences", [])
    if len(sents) != len(source_sentences):
        problems.append(f"文の数が違います: 入力 {len(source_sentences)} / 出力 {len(sents)}")
    for i, (src, out) in enumerate(zip(source_sentences, sents)):
        if normalize_cmp(src) != normalize_cmp(out.get("text", "")):
            problems.append(f"文{i + 1} の文字が入力と違います:\n    入力: {src}\n    出力: {strip_tags(out.get('text', ''))}")
        if out.get("shot") not in SHOT_TYPES:
            problems.append(f"文{i + 1}: shot が不正 {out.get('shot')}")
        if out.get("shot") in ("broll", "title", "cta") and not out.get("prompt"):
            problems.append(f"文{i + 1}: {out.get('shot')} なのに prompt が空")
        if out.get("text", "").count("{") != out.get("text", "").count("}"):
            problems.append(f"文{i + 1}: 色タグの括弧が壊れています")
        if "\\n" in out.get("text", "") or "\n" in out.get("text", ""):
            lines = strip_tags(out["text"]).replace("\\n", "\n").split("\n")
            if len(lines) > 2:
                problems.append(f"文{i + 1}: 3行以上のテロップ")
    if sents:
        talk = sum(1 for s in sents if s.get("shot") == "talk") / len(sents)
        if talk > talk_ratio_max:
            problems.append(f"talk 比率が {talk:.0%} と高すぎます(上限 {talk_ratio_max:.0%}。口パク生成コストが増えます)")
    return problems


def call_claude(prompt_rules, sentences_text, character_hint, audience_hint):
    try:
        import anthropic
    except ImportError:
        die("anthropic SDK が未インストールです: pip install anthropic")
    client = anthropic.Anthropic()
    user = (
        f"## キャラクター設定(ある場合)\n{character_hint or '(台本から推定)'}\n\n"
        f"## 想定視聴者(ある場合)\n{audience_hint or '(台本から推定)'}\n\n"
        f"## 台本(1行1文・この順番と文字を厳守)\n" +
        "\n".join(f"{i + 1}. {s}" for i, s in enumerate(sentences_text))
    )
    log(f"Claude({MODEL}) に演出プランを依頼中... ({len(sentences_text)}文)")
    with client.beta.messages.stream(
        model=MODEL,
        max_tokens=64000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        thinking={"type": "adaptive"},
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": PLAN_SCHEMA}},
        system=[{"type": "text", "text": prompt_rules, "cache_control": {"type": "ephemeral"}}],
        messages=[{"role": "user", "content": user}],
    ) as stream:
        response = stream.get_final_message()
    if response.stop_reason == "refusal":
        die("Claude が生成を拒否しました(stop_reason=refusal)。台本の内容を確認してください")
    if response.stop_reason == "max_tokens":
        die("出力が長すぎて途中で切れました。台本を分割して実行してください")
    text = next(b.text for b in response.content if b.type == "text")
    usage = response.usage
    log(f"トークン: 入力 {usage.input_tokens} / 出力 {usage.output_tokens}")
    return json.loads(text)


def main(project, args):
    cfg = project.cfg
    src_path = project.path(cfg.get("script_text", "script.txt"))
    out_path = project.path(cfg["script"])
    if os.path.exists(out_path) and not args.force:
        log(f"{os.path.relpath(out_path, project.base_dir)} は既にあります(作り直すには --force)")
        return load_json(out_path)
    if not os.path.exists(src_path):
        die(f"台本テキストがありません: {src_path}")
    with open(src_path, encoding="utf-8") as f:
        sentences = split_sentences(f.read())
    if not sentences:
        die("台本テキストが空です")
    rules_path = os.path.join(project.scripts_dir, "plan_prompt.md")
    with open(rules_path, encoding="utf-8") as f:
        rules = f.read()

    if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")
            or args.assume_auth):
        # 認証プロファイル(ant auth login)がある場合もあるので一度は試す
        pass
    plan = call_claude(rules, sentences, cfg.get("character", {}).get("description"),
                       cfg.get("audience"))
    problems = validate_plan(plan, sentences, talk_ratio_max=float(cfg.get("plan", {}).get("talk_ratio_max", 0.35)))
    # 文字が違う文は入力の文字で上書き(タグは落ちる)し、警告だけ出す
    for i, (src, out) in enumerate(zip(sentences, plan.get("sentences", []))):
        if normalize_cmp(src) != normalize_cmp(out.get("text", "")):
            out["text"] = src
    plan.setdefault("character", cfg.get("character", {}).get("description", ""))
    plan["_source"] = os.path.relpath(src_path, project.base_dir)
    save_json(out_path, plan)
    shots = {}
    for s in plan["sentences"]:
        shots[s["shot"]] = shots.get(s["shot"], 0) + 1
    pools = {s.get("pool") for s in plan["sentences"] if s.get("shot") != "talk"}
    log(f"演出プラン保存: {os.path.relpath(out_path, project.base_dir)}")
    log(f"ショット配分: {shots} / 生成クリップ数(共用後): {len([p for p in pools if p]) + sum(1 for s in plan['sentences'] if s['shot'] != 'talk' and not s.get('pool'))}")
    if problems:
        log("⚠ 検証で気になる点:")
        for p in problems:
            print("   - " + p)
    return plan


if __name__ == "__main__":
    print(__doc__)
    sys.exit(1)

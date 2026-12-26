import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { VOICE_SLOTS } from "@/lib/voice-types";

export const maxDuration = 120;

export interface EditClass { index: number; kind: "声" | "ルール" | "この回だけ"; reason: string; slot?: string; ruleTitle?: string; ruleContent?: string; category?: string }

// 合格時の直しの仕分け（段5）。オーナーが書き換えた段落を「声（アリサらしい言い方。見本候補）／ルール（次回も守る形）／この回だけ」に分ける候補を出す。
// 既定は「この回だけ」。採用はオーナーがチェックで決める。
export async function POST(request: NextRequest) {
  try {
    const { pairs, aiApiKey, aiModel } = (await request.json()) as { pairs?: { index: number; before: string; after: string }[]; aiApiKey?: string; aiModel?: string };
    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    const list = (Array.isArray(pairs) ? pairs : []).filter((p) => p && typeof p.after === "string").slice(0, 40);
    if (list.length === 0) return NextResponse.json({ classes: [] });
    const body = list.map((p) => `[${p.index}]\n前: ${(p.before || "（なし）").replace(/\s+/g, " ").slice(0, 400)}\n後: ${p.after.replace(/\s+/g, " ").slice(0, 400)}`).join("\n\n");
    const prompt = `あなたは占いYouTube台本の編集長です。オーナーが添削で書き換えた段落（前→後）を、次の3つに仕分けてください。
- 声: 書き換えの理由が「鑑定士アリサらしい言い方」にある（感嘆、笑い、相談者との具体的なやり取り、短い言い切り、ふだんの言葉の具体）。次の台本の「声の見本」になる。枠は ${VOICE_SLOTS.join("・")} のどれか
- ルール: 次回も守るべき「形」が読み取れる（〜しない／〜の順にする／〜は1回まで 等）。title（15字以内）と content（1〜2文のルール文）と category（フック／CTA／構成／言い回し／カード／導線／層／その他）を書く
- この回だけ: この企画の文脈でだけ必要な直し（誤記、事実の修正、その回のカードや話題に依存する直し）
迷ったら「この回だけ」。「声」は本当にその段落を見本にしてよいときだけ。

${body}

必ず次のJSONだけで回答（説明文・コードブロック記法は禁止）:
{ "classes": [ { "index": 番号, "kind": "声|ルール|この回だけ", "reason": "1文", "slot": "声のとき", "ruleTitle": "ルールのとき", "ruleContent": "ルールのとき", "category": "ルールのとき" } ] }`;
    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 6000, jsonMode: true });
    if (r.error) return NextResponse.json({ error: r.error }, { status: 500 });
    const m = r.text.replace(/```json\s*/g, "").replace(/```/g, "").match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 });
    let parsed: { classes?: unknown[] } = {};
    try { parsed = JSON.parse(m[0]); } catch { return NextResponse.json({ error: "AI応答の解析に失敗しました（JSON）" }, { status: 500 }); }
    const valid = new Set(list.map((p) => p.index));
    const out: EditClass[] = [];
    for (const raw of Array.isArray(parsed.classes) ? parsed.classes : []) {
      const c = raw as Record<string, unknown>;
      const index = Number(c.index);
      if (!valid.has(index)) continue;
      const kind = c.kind === "声" || c.kind === "ルール" ? c.kind : "この回だけ";
      out.push({
        index, kind, reason: String(c.reason || "").slice(0, 160),
        ...(kind === "声" ? { slot: VOICE_SLOTS.includes(c.slot as never) ? String(c.slot) : "言い当て" } : {}),
        ...(kind === "ルール" ? { ruleTitle: String(c.ruleTitle || "").slice(0, 30), ruleContent: String(c.ruleContent || "").slice(0, 300), category: String(c.category || "その他").slice(0, 20) } : {}),
      });
    }
    return NextResponse.json({ classes: out });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "仕分けに失敗しました" }, { status: 500 });
  }
}

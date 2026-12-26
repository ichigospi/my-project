import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { getScriptBanks, bankItemHead } from "@/lib/tarot-draw";
import { splitParagraphs } from "@/lib/paragraph-edit";
import type { TypeTag } from "@/lib/voice-types";

export const maxDuration = 120;

// 合格台本の型タグ付け（段2の下準備）。台本の段落ごとに、バンクのどの型が使われているかをAIに当てさせ、
// 型名が実在するか・引用が段落にあるかを機械で確かめてから返す。結果は企画に保存し、設計書の実文と「初めて使う型」の判定に使う。
export async function POST(request: NextRequest) {
  try {
    const { script, aiApiKey, aiModel } = (await request.json()) as { script?: string; aiApiKey?: string; aiModel?: string };
    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    if (!script?.trim()) return NextResponse.json({ error: "台本がありません" }, { status: 400 });

    const banks = getScriptBanks();
    const catalog = banks.map((b) => {
      const heads = Array.from(new Set(b.items.map(bankItemHead).filter(Boolean)));
      return `■ ${b.id}｜${b.label}\n${heads.map((h) => `  - ${h}`).join("\n")}`;
    }).join("\n");
    const paras = splitParagraphs(script);
    const numbered = paras.map((p, i) => `[${i + 1}] ${p}`).join("\n");

    const prompt = `あなたは占い台本の編集者です。次の台本（合格した完成台本）の各段落に、下の「型カタログ」のどの型が使われているかを当ててください。
型は「目的とニュアンス」で登録されています。言い回しが違っても、同じ目的・同じ筋の言い方なら、その型です。
無理に当てはめないでください。はっきり当てはまる段落だけ。1段落に型は最大2つ。根拠になる抜粋（quote）は、その段落の文をそのまま15〜80字で引用してください。

【型カタログ（bankId｜バンク名、その下に型名）】
${catalog}

【台本（段落番号つき。全${paras.length}段落）】
${numbered}

必ず次のJSONだけで回答（説明文・コードブロック記法は禁止）:
{ "tags": [ { "bankId": "バンクのid", "itemHead": "型名（カタログの表記そのまま）", "paragraph": 段落番号, "quote": "段落からの抜粋", "confidence": 0〜1 } ] }`;

    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 6000, jsonMode: true });
    if (r.error) return NextResponse.json({ error: r.error }, { status: 500 });
    const m = r.text.replace(/```json\s*/g, "").replace(/```/g, "").match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 });
    let parsed: { tags?: unknown[] } = {};
    try { parsed = JSON.parse(m[0]); } catch { return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 }); }

    const headSet = new Map<string, Set<string>>();
    for (const b of banks) headSet.set(b.id, new Set(b.items.map(bankItemHead).filter(Boolean)));
    const labelOf = new Map(banks.map((b) => [b.id, b.label]));
    const norm = (s: string) => s.replace(/\s+/g, "");
    const out: TypeTag[] = [];
    for (const raw of Array.isArray(parsed.tags) ? parsed.tags : []) {
      const t = raw as { bankId?: string; itemHead?: string; paragraph?: number; quote?: string; confidence?: number };
      const bankId = String(t.bankId || "");
      const itemHead = String(t.itemHead || "").trim();
      const pi = Number(t.paragraph) || 0;
      if (!headSet.get(bankId)?.has(itemHead)) continue;
      if (pi < 1 || pi > paras.length) continue;
      const para = paras[pi - 1];
      let quote = String(t.quote || "").trim();
      if (!quote || !norm(para).includes(norm(quote))) quote = para.slice(0, 60);
      const confidence = Math.max(0, Math.min(1, Number(t.confidence) || 0.5));
      if (out.some((x) => x.bankId === bankId && x.itemHead === itemHead && x.paragraph === pi)) continue;
      out.push({ bankId, bankLabel: labelOf.get(bankId) || bankId, itemHead, paragraph: pi, quote: quote.slice(0, 120), confidence });
    }
    out.sort((a, b) => a.paragraph - b.paragraph || b.confidence - a.confidence);
    return NextResponse.json({ tags: out, paragraphs: paras.length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "型タグ付けに失敗しました" }, { status: 500 });
  }
}

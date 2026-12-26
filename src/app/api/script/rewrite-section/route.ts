import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { parseAiSpec, geminiPreamble, normalizeAiModel } from "@/lib/ai-model";
import { splitParagraphs } from "@/lib/paragraph-edit";
import { worldviewPromptBlock, normalizeFixedPhrases } from "@/lib/worldview";
import { blacklistPromptBlock } from "@/lib/qc-blacklist";
import { loadCustomBans } from "@/lib/custom-bans";
import { countCardReveals } from "@/lib/tarot-draw";
import { applyNotationFixes } from "@/lib/auto-replace";
import { loadFormRules, loadVoiceSamples } from "@/lib/voice-store";
import { formatSideBForPrompt } from "@/lib/voice-types";

export const maxDuration = 120;

// 区間の書き直し（段4の出口「書き直し」）。流れ・層・温度の指摘は段落の差し替え（パッチ）では直らないので、
// 指定の区間だけを白紙から書き直す。書き手に渡すのは「何が壊れているか」と「見終わった心の声」だけ（ルール文は渡さない）。
// 結果は元の区間と並べて見せ、ライター（要確認の企画はオーナー）が選ぶ。
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const aiApiKey = String(body.aiApiKey || "");
    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    const aiModel = normalizeAiModel(body.aiModel);
    const script = String(body.script || "");
    const paras = splitParagraphs(script);
    const start = Math.max(1, Math.min(paras.length, Number(body.start) || 1));
    const end = Math.max(start, Math.min(paras.length, Number(body.end) || start));
    const brief = String(body.brief || "").slice(0, 1500);
    const feel = String(body.feel || "").slice(0, 200);
    const channelId = String(body.channelId || "");
    if (!script.trim()) return NextResponse.json({ error: "台本がありません" }, { status: 400 });
    if (end - start + 1 > 8) return NextResponse.json({ error: "書き直す区間は8段落までにしてください" }, { status: 400 });

    const target = paras.slice(start - 1, end);
    const before = start > 1 ? paras[start - 2] : "";
    const after = end < paras.length ? paras[end] : "";
    const targetText = target.join("\n\n");
    const targetChars = targetText.replace(/\s/g, "").length;
    const cardsIn = countCardReveals(targetText).cards;
    const [rules, voice, customBans] = await Promise.all([loadFormRules(channelId).catch(() => []), loadVoiceSamples(channelId).catch(() => []), loadCustomBans().catch(() => [])]);

    const prompt = `${parseAiSpec(aiModel).provider === "gemini" ? geminiPreamble("generate") + "\n\n" : ""}あなたはプロのタロット占い師アリサ本人として、YouTube台本の一部分を、白紙から喋り直します。
部分的な直しではなく、この区間を最初から言い直してください。ただし前後の段落と自然につながること。

【何が壊れているか（これだけを直す。他は変えない）】
${brief || "（指摘なし。人が喋る文に言い直す）"}
${feel ? `\n【この区間を見終わった視聴者の心の声（ここに着地させる）】\n${feel}\n` : ""}
【守ること】
- 段落数は${target.length}段落、字数は約${targetChars.toLocaleString()}字（±20%）
- この区間に出てくるカード（${cardsIn.length ? cardsIn.join("・") : "なし"}）は、同じ名前・同じ向きのまま。新しいカードを出さない
- 1人に向けて喋る言い方。1文は耳で聞いて1度で分かる長さ。主語と目的語を省略しない。設計書の言葉（揺らす・余白・維持・手前・心の声）を本文に出さない
- 前の段落「${before.replace(/\s+/g, " ").slice(0, 120)}」から続き、次の段落「${after.replace(/\s+/g, " ").slice(0, 120)}」へ渡す

${formatSideBForPrompt(rules, voice)}

${worldviewPromptBlock()}

${blacklistPromptBlock(customBans)}

【書き直す区間（段落${start}〜${end}）】
${targetText}

必ず次のJSONだけで回答（説明文・コードブロック記法は禁止）:
{ "paragraphs": ["段落1の全文", "段落2の全文"] }`;

    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 6000, jsonMode: true });
    if (r.error) return NextResponse.json({ error: r.error, ...(r.retryable ? { retryable: true } : {}) }, { status: r.status || 500 });
    const m = r.text.replace(/```json\s*/g, "").replace(/```/g, "").match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 });
    let out: string[] = [];
    try { const j = JSON.parse(m[0]); out = Array.isArray(j.paragraphs) ? j.paragraphs.map((x: unknown) => String(x || "").trim()).filter(Boolean) : []; } catch { return NextResponse.json({ error: "AI応答の解析に失敗しました（JSON）" }, { status: 500 }); }
    if (out.length === 0) return NextResponse.json({ error: "書き直しが空でした" }, { status: 502 });
    const text = applyNotationFixes(normalizeFixedPhrases(out.join("\n\n"))).text;
    const cardsOut = countCardReveals(text).cards;
    const extra = cardsOut.filter((c) => !cardsIn.includes(c));
    if (extra.length) return NextResponse.json({ error: `書き直しに区間に無いカードが入りました（${extra.join("・")}）。もう一度お試しください` }, { status: 502 });
    const chars = text.replace(/\s/g, "").length;
    return NextResponse.json({ text, chars, targetChars, start, end, warn: chars < targetChars * 0.75 ? "元より25%以上短くなっています" : chars > targetChars * 1.3 ? "元より30%以上長くなっています" : undefined });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "書き直しに失敗しました" }, { status: 500 });
  }
}

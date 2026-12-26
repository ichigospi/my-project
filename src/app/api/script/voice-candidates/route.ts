import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { VOICE_SLOTS, type VoiceSlot } from "@/lib/voice-types";

export const maxDuration = 120;

interface SrcScript { id: string; title: string; text: string }
export interface VoiceCandidate { slot: VoiceSlot; text: string; projectId: string; projectTitle: string; why: string }

// 声の見本の候補（段2）。合格台本の中から「この人が喋っている」と分かる段落を、枠（冒頭・言い当て・アドバイス・CTA）ごとに3本ずつ選ぶ。
// 文は原文のまま。選んだ文が台本に無ければ捨てる。採用はオーナーが押す。
export async function POST(request: NextRequest) {
  try {
    const { scripts, aiApiKey, aiModel } = (await request.json()) as { scripts?: SrcScript[]; aiApiKey?: string; aiModel?: string };
    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    const srcs = (Array.isArray(scripts) ? scripts : []).filter((s) => s && s.text && s.text.trim()).slice(0, 5);
    if (srcs.length === 0) return NextResponse.json({ error: "合格した台本がありません" }, { status: 400 });

    const body = srcs.map((s, i) => `=== 台本${i + 1}（id: ${s.id}）「${s.title}」 ===\n${s.text.slice(0, 9000)}`).join("\n\n");
    const prompt = `あなたは話し言葉の編集者です。次の合格台本から、「声の見本」になる段落を選んでください。
声の見本とは、ルールではなく「この人（鑑定士アリサ）が実際に喋っている」と分かる段落です。目安: 感嘆や笑い（「笑っちゃいました」）、弟子や相談者の具体的なやり取り、言い切りの短い文、ふだんの言葉での具体（時間帯・場所・相手の一言）、説明口調でない文。
枠は4つ: ${VOICE_SLOTS.join("・")}。
- 冒頭: 動画の最初の1〜2段落にあたる、視聴者を引き込む声
- 言い当て: 視聴者の悩み・状況を言い当てる段落
- アドバイス: 何をすればいいかを渡す段落
- CTA: グッドボタン・コメント・お守りアート・無料鑑定の案内の声
各枠について、最も良い段落を最大3つ。文は台本の段落をそのまま（省略・言い換え禁止。1段落＝改行で区切られたまとまり。長ければ連続する2〜4文に切ってよい）。
避ける: ルール違反の疑いがある段落、設計書の言葉（揺らす・余白・維持・手前）が混じる段落、他の台本と同じ決まり文句。

${body}

必ず次のJSONだけで回答（説明文・コードブロック記法は禁止）:
{ "candidates": [ { "slot": "冒頭|言い当て|アドバイス|CTA", "projectId": "台本のid", "text": "段落の原文", "why": "なぜこれが声の見本か（1文）" } ] }`;

    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 6000, jsonMode: true });
    if (r.error) return NextResponse.json({ error: r.error }, { status: 500 });
    const m = r.text.replace(/```json\s*/g, "").replace(/```/g, "").match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 });
    let parsed: { candidates?: unknown[] } = {};
    try { parsed = JSON.parse(m[0]); } catch { return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 }); }

    const norm = (s: string) => s.replace(/\s+/g, "");
    const out: VoiceCandidate[] = [];
    const perSlot: Record<string, number> = {};
    for (const raw of Array.isArray(parsed.candidates) ? parsed.candidates : []) {
      const c = raw as { slot?: string; projectId?: string; text?: string; why?: string };
      const slot = String(c.slot || "") as VoiceSlot;
      if (!VOICE_SLOTS.includes(slot)) continue;
      const src = srcs.find((s) => s.id === String(c.projectId || "")) || srcs.find((s) => norm(s.text).includes(norm(String(c.text || ""))));
      const text = String(c.text || "").trim();
      if (!src || text.length < 20 || !norm(src.text).includes(norm(text))) continue;
      if ((perSlot[slot] || 0) >= 3) continue;
      perSlot[slot] = (perSlot[slot] || 0) + 1;
      out.push({ slot, text: text.slice(0, 1200), projectId: src.id, projectTitle: src.title, why: String(c.why || "").slice(0, 120) });
    }
    return NextResponse.json({ candidates: out });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "候補の抽出に失敗しました" }, { status: 500 });
  }
}

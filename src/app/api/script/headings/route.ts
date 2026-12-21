import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { parseAiSpec, geminiPreamble } from "@/lib/ai-model";
import { CARD_NAMES } from "@/lib/tarot-draw";
import { HEADING_MAX, OUTRO_HEADING, SUMMARY_HEADING, cardPrefix, clipHeading, fallbackHeadings, headingLength, validateHeadings, type ScriptHeading } from "@/lib/script-headings";

// テロップ見出しの生成（タロット台本・合格後）。導入＝今回のテーマ、カード＝「N枚目　問い」、まとめ・終盤は固定
export const maxDuration = 120;

function countCards(script: string): number {
  const t = script.replace(/\s+/g, "");
  const summaryAt = (() => { const a = t.search(/さて、?(今日の)?カード|カードの(まとめ|おさらい)/); return a < 0 ? t.length : a; })();
  let max = 0;
  for (const m of t.matchAll(/([1-9１-９])枚目/g)) {
    const pos = m.index ?? 0;
    if (pos >= summaryAt) break;
    if (!/正位置|逆位置/.test(t.slice(pos, pos + 400))) continue;
    const n = Number(String(m[1]).replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1)));
    if (n > max) max = n;
  }
  // 最後のカードが「最後の1枚」とだけ書かれている台本は、その分を1枚足す
  if (max > 0) {
    const lastMark = t.lastIndexOf(`${max}枚目`);
    const rest = t.slice(lastMark, summaryAt);
    const lastAt = rest.search(/最後の(1|一)枚|いよいよ最後|最後のカード/);
    if (lastAt >= 0 && /正位置|逆位置/.test(rest.slice(lastAt, lastAt + 500)) && (rest.slice(0, lastAt).match(/正位置|逆位置/g) || []).length >= 1) max += 1;
  }
  return max;
}

// 20字を超えた見出しを、意味を保ったままAIに縮めさせる（1回だけ）
async function shortenOverLength(aiApiKey: string, aiModel: string | undefined, items: { prefix: string; question: string }[]): Promise<string[]> {
  if (!items.length) return [];
  const prompt = `次のテロップ見出しの「問い」の部分を、意味を変えずに短くしてください。各行、接頭を含めて全角${HEADING_MAX}字以内（問いの部分は接頭の分だけ短く）。「〜のか」「〜こと」で終わる形を保つ。カード名は入れない。
${items.map((it, i) => `${i + 1}. 接頭「${it.prefix}」（${headingLength(it.prefix)}字）＋ 問い「${it.question}」 → 問いを${HEADING_MAX - headingLength(it.prefix)}字以内に`).join("\n")}

JSONの配列だけを出力: ["短くした問い1","短くした問い2",…]`;
  const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 600, jsonMode: true });
  if (r.error || !r.text) return items.map((it) => it.question);
  try { const arr = JSON.parse((r.text.match(/\[[\s\S]*\]/) || ["[]"])[0]) as unknown[]; return items.map((it, i) => String(arr[i] ?? it.question)); } catch { return items.map((it) => it.question); }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const aiApiKey = String(body.aiApiKey || "");
    const script = String(body.script || "");
    if (!script.trim()) return NextResponse.json({ error: "台本が必要です" }, { status: 400 });
    const title = String(body.title || "").trim();
    const theme = String(body.theme || "").trim();
    const cardCount = Number(body.cardCount) > 0 ? Number(body.cardCount) : countCards(script);
    if (!cardCount) return NextResponse.json({ error: "カードの枚数が特定できません（「N枚目」と正位置／逆位置の開示が本文に必要です）" }, { status: 400 });
    const fallback = fallbackHeadings(script, cardCount, theme || title);
    if (!aiApiKey) return NextResponse.json({ headings: fallback, issues: validateHeadings(fallback, cardCount, CARD_NAMES), source: "fallback" });

    const aiModel = typeof body.aiModel === "string" ? body.aiModel : undefined;
    const provider = parseAiSpec(aiModel).provider;
    const prompt = `${provider === "gemini" ? geminiPreamble("edit") + "\n\n" : ""}あなたはYouTubeのタロット動画の編集担当です。完成台本を読んで、画面右上に出す「テロップ見出し」を作ってください。見出しは視聴者に「今、何枚目で、何を占っているか」を一目で伝えるものです。

【作る見出し】
1. intro: 導入の見出し＝今回のテーマ。動画タイトル・台本の冒頭の言い切りから、テーマを一言で（例: 「もう限界。2人だけで会いたい」）
2. cards: カードごとに1つ。本文の中で、そのカードの直前の橋や冒頭で「このカードで何を視るか」と宣言している内容を、問いの形にする（例: 「あの人はどれくらい会いたいのか」「なぜ、連絡を送れずにいるのか」「今夜、あなたがやること」）
   - 接頭に「N枚目　」（最後のカードだけ「最後の1枚　」）を付けた状態で、全角${HEADING_MAX}字以内
   - カード名・正位置／逆位置・絵柄の語は入れない（めくる前に見える）
   - 本文の宣言と違う内容を作らない。宣言が無いカードは、そのカードの本文が答えている問いにする
   - 日付（◯月◯日）は入れない。数字は算用数字
3. まとめと終盤は固定なので作らなくてよい

【動画タイトル】${title || "（なし）"}
【テーマ（背骨）】${theme || "（なし）"}
【カード枚数】${cardCount}枚

【完成台本】
${script.slice(0, 16000)}

次のJSONだけを出力してください（説明文は不要）:
{"intro":"導入の見出し（${HEADING_MAX}字以内）","cards":["1枚目　…","2枚目　…", …, "最後の1枚　…"]}`;

    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 1500, jsonMode: true });
    if (r.error || !r.text) return NextResponse.json({ headings: fallback, issues: validateHeadings(fallback, cardCount, CARD_NAMES), source: "fallback", note: r.error || "AI応答なし" });
    const m = r.text.match(/\{[\s\S]*\}/);
    let parsed: { intro?: unknown; cards?: unknown } = {};
    try { parsed = m ? JSON.parse(m[0]) : {}; } catch { parsed = {}; }
    const cardsRaw = Array.isArray(parsed.cards) ? parsed.cards.map((c) => String(c ?? "")) : [];
    const headings: ScriptHeading[] = [];
    headings.push({ kind: "intro", text: clipHeading("", String(parsed.intro ?? "") || theme || title) });
    // 接頭を付け直す（AIが「7枚目」と書いていても最後は「最後の1枚」にする）。20字を超える問いはAIに1回縮めさせてから切る
    const questions = Array.from({ length: cardCount }, (_, i) => (cardsRaw[i] || "").replace(/\s+/g, "").replace(/^(最後の1枚|最後の一枚|[0-9０-９]+枚目)[　 ]*/, ""));
    const over = questions.map((q, i) => ({ i, prefix: cardPrefix(i + 1, cardCount), question: q })).filter((x) => x.question && headingLength(x.prefix + x.question) > HEADING_MAX);
    if (over.length) {
      const shortened = await shortenOverLength(aiApiKey, aiModel, over.map(({ prefix, question }) => ({ prefix, question })));
      over.forEach((x, k) => { if (shortened[k]) questions[x.i] = shortened[k].replace(/\s+/g, "").replace(/^(最後の1枚|最後の一枚|[0-9０-９]+枚目)[　 ]*/, ""); });
    }
    for (let n = 1; n <= cardCount; n++) {
      const q = questions[n - 1];
      const fb = fallback.find((h) => h.kind === "card" && h.index === n)?.text || "";
      headings.push({ kind: "card", index: n, text: q ? clipHeading(cardPrefix(n, cardCount), q) : fb });
    }
    headings.push({ kind: "summary", text: SUMMARY_HEADING });
    headings.push({ kind: "outro", text: OUTRO_HEADING });
    const issues = validateHeadings(headings, cardCount, CARD_NAMES);
    // カード名が入った見出しは機械生成に差し替える
    const fixed = headings.map((h) => (issues.some((i) => i.kind === h.kind && i.index === h.index && /カード名/.test(i.reason)) ? (fallback.find((f) => f.kind === h.kind && f.index === h.index) || h) : h));
    return NextResponse.json({ headings: fixed, issues: validateHeadings(fixed, cardCount, CARD_NAMES), source: "ai" });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "見出しの生成に失敗しました" }, { status: 500 });
  }
}

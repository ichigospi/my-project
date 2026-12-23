import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { normalizeAiModel } from "@/lib/ai-model";
import { normalizeStealPlan } from "@/lib/steal-plan";

// 「盗むポイント」（上位互換設計）の抽出。
// 元台本を、うちの基本ルール（必達項目）と直近の合格台本と読み比べ、「この元台本だから伸びた」部分だけを
// 文章・構成（感情の曲線）・つながりの3層で抜き、今回の7枚構成に割り付ける。
// 観点リストで縛らず、プロのスピマーケターとして読み比べさせる。基準（いつもやっていること）は材料として渡し、差だけを出させる。
export const maxDuration = 180;

const roleLine = (slots: { role?: string; title?: string; card?: { name?: string; orientation?: string } | null }[] | undefined) =>
  (slots || []).map((s, i) => `${i + 1}枚目: ${s.role || "—"}${s.title ? `（${s.title}）` : ""}${s.card?.name ? `＝${s.card.name}${s.card.orientation ? `・${s.card.orientation}` : ""}` : ""}`).join("／");

function buildPrompt(p: {
  transcript: string; videoTitle: string; topic: string; genre: string;
  cardCount: number; cardRoles: string; recentScripts: string[]; baseline: string; registeredFromThis: string[];
  mustInclude: string; previousMiss: string;
}): string {
  const recent = p.recentScripts.length
    ? p.recentScripts.map((s, i) => `--- うちの直近の合格台本 ${i + 1} ---\n${s}`).join("\n\n")
    : "（直近の合格台本はありません。基本ルールだけを基準にしてください）";
  const segs = ["冒頭", ...Array.from({ length: Math.max(0, p.cardCount - 1) }, (_, i) => `${i + 1}枚目`), p.cardCount >= 2 ? "最後の1枚" : "1枚目", "終盤"];
  return `あなたは、YouTubeの占い・スピリチュアル動画からLINEへ人を流して売上を作ってきた、プロのスピマーケターです。
見ている指標は3つだけ: 視聴維持率（再生数）、コメント率（熱量）、LINE流入率（相談したくなるか）。

これから「元台本」（伸びている競合の書き起こし）を読み、うちのチャンネルで「元台本の上位互換」を作るための設計書を書きます。
上位互換とは: 元台本の上手いところを全部もらい、丸写しにならないよう書き換え、うちの強みを足した1本です。

【一番大事な判断】
うちの台本には、いつもやっている基本の作り方があります（下の【うちの基本ルール】と【うちの直近の合格台本】）。
元台本を単体で見て「上手い」と思っても、うちがいつもやっていること（例: 冒頭2分で結論を言う、途中の離脱防止、口コミ、時期を出す、まとめ→放置リスク→導線、CTAの意味づけ）は、この元台本ならではの上手さではありません。載せないでください。
載せるのは次の2種類だけです:
- new: うちの台本にまだ無いやり方
- better: うちにもあるが、この元台本の使い方のほうが明らかに上手いもの（何がどう上手いかを言えるものだけ）
ただし【この元台本から登録済みの型】に挙がっているものは、この元台本の上手さとして扱ってよい（うちに取り込んだばかりなので）。
判断は観点リストに頼らず、あなた自身が両方を読み比べて決めてください。無理に5つ作らない。本当に上手いものが2つなら2つでよい（最大5つ）。

【強い要素を落とさないための手順（必達）】
- まず候補を8〜15個、落とす前に全部書き出す（candidates）。各候補に効き目 impact（維持0〜3＋熱量0〜3＋流入0〜3の合計、0〜9）を付ける。
- 候補を落とすときは、うちの基準（【うちの基本ルール】か【うちの直近の合格台本】）の中で「同じ仕組みを既にやっている行」を baselineQuote にそのまま引用すること。引用できない候補は落とせない（kept=true にする）。
- 引用は「同じ仕組み」でなければならない。粒度の違いに注意: 例えば基準に「理想の未来を描く」とあっても、元台本の「叶った後の毎日がどう変わるか（連絡のあとに予定が埋まる忙しさ）まで具体に描く」は別の仕組みなので落とせない。「結論を早く言う」は基準にあるので落とせる。
- impact が 7 以上の候補は、baselineQuote が一言一句同じ仕組みを示していない限り必ず残す。残した候補は strengths に入れる（5つを超える場合は impact の低いものから candidates に戻す）。
- 元台本の「上手さ」が「欲求を具体で見せる」「叶った後を体感させる」「相談したくなる余白を作る」系なら、それは基準にほぼ無いので原則残す。

【読み方：3層で読んでから、まとめる】
1. 文章の層: 1文〜1段落で見ている人の気持ちを動かしている箇所（言い切り方、具体の出し方、連絡や出来事の格、数字の使い方、自分語り、口調 等）。
2. 構成の層（感情の曲線）: 元台本を10〜13の区間に分け、各区間で見ている人の気持ちの盛り上がり（0〜100）と、その区間で何をしているか（up=上げる／tense=少し揺らす・自分ごと化／ease=緩める・安心／act=参加させる）を出す。うちの直近の合格台本も同じ基準で出し、形の違いを見る。
   level は差が見えるように使い切る: 一番高い区間を95〜100、一番低い区間を30〜40にし、tense の区間は直前の区間より25以上下げる。平らな台本は平らに（差が小さいなら小さく）描いてよいが、元台本とうちを同じ物差しで測ること。
3. つながりの層: 「◯◯が効くのは、△△を先に言っているから」という仕掛けの依存関係。バラバラに真似しても効かないものを矢印でつなぐ（3〜5本）。
4. まとめ: 3層を合わせ、うちの基準と読み比べて残ったものを効き目の順に最大5つ。構成やつながりの上手さを、文章の上手さより先に置く（全体の組み立て→一本の線→言い切り方→言い方→動画の外まで、のような順）。
5. 今回の設計: うちの${p.cardCount}枚構成（${segs.join("・")}）に、上の上手さを割り付けた流れ表と、今回の感情の曲線を作る。揺らす（tense）区間は2か所まで、揺らした直後の区間は必ず ease か up にする。
   今回の曲線も振幅を使い切る（最高95〜100、tense は直前より25以上低く、終盤は act で95以上。終盤が一番高くなる形にする）。

【書き方（必達）】
- 説明は中学生に話すように。専門用語（オープンループ、サンクコスト、フック 等）は使わない。「見ている人の中で何が起きるか → だから何が伸びるか」の順で書く。
- quote は元台本の言い方を短く引用し（1〜2文、合計120字以内）、末尾に（おおよその位置: 冒頭／前半／中盤／後半／締め、分かれば分:秒）を付ける。
- title は文で書く（ラベル語だけにしない）。いちばん覚えてほしい語句を【】で囲む（1か所）。
- action は「今回は、どの区間で、何を、どう言い換えて使うか」。元台本のセリフ・数字・固有名はそのまま使わず「新しく作る」と明記する。
- effect・why に件数・固有名・金額を作らない。元台本に無いことを「元台本がやっている」と書かない。
- うちの基本ルールに反する要素（場合分けの長い列挙、日付の指定、両取りの免責、説教調の注意、分・秒の時期、言い切りすぎ 等）は strengths に入れず weak に入れる。
- 同じテーマの既出動画や実在の報告が必要な仕掛け（前回報告型など）は strengths に入れず conditional に入れ、note に「使える条件」を書く。
- flow の text は1〜2文。refs は対応する上手さの番号。ours は元台本に無いうちの強み（基本ルール由来: 常識破壊／人物像／時期3段階／一本線／口コミ 等）を短いタグで。feel はその場面で見ている人の気持ちを10字以内で。

${p.mustInclude ? `【オーナーの指定（必ず拾う。strengths に入れ、どこで使うかまで書く）】
${p.mustInclude}
` : ""}${p.previousMiss ? `【前回の抽出で抜けていた点（今回は必ず拾う）】
${p.previousMiss}
` : ""}
【今回の企画】
タイトル: ${p.topic || "（未設定）"}
ジャンル: ${p.genre || "（未設定）"}
カード構成（${p.cardCount}枚）: ${p.cardRoles || "（設計表なし。基本の役割: 流れの変化→深掘り→常識破壊→解決→理想の未来→人物像→時期）"}
${p.registeredFromThis.length ? `【この元台本から登録済みの型（この元台本の上手さとして扱ってよい）】\n${p.registeredFromThis.map((x) => `- ${x}`).join("\n")}\n` : ""}
【うちの基本ルール（いつもやっていること。これと同じものは載せない）】
${p.baseline || "（省略）"}

【うちの直近の合格台本（いつもの作り方の実例。曲線の比較にも使う）】
${recent}

【元台本】「${p.videoTitle}」
${p.transcript}

必ず次のJSONだけで答えてください（説明文・コードブロック記法は禁止）:
{
  "curves": {
    "source": [{ "label": "区間名(12字以内)", "level": 0, "kind": "up|tense|ease|act", "note": "一言(任意)" }],
    "ours": [{ "label": "...", "level": 0, "kind": "up" }],
    "plan": [{ "label": "${segs[0]}", "level": 0, "kind": "up" }],
    "reading": "ここが違い（2〜4文。元台本はどこで揺らしてどこで戻しているか、うちは何が足りないか）"
  },
  "candidates": [{ "title": "候補の見出し（文で）", "layer": "文章|構成|つながり", "impact": 0, "kept": true, "reason": "残した／落とした理由", "baselineQuote": "落とした場合: 基準の該当行をそのまま引用（無ければ空）", "effect": "見ている人の中で起きること（短く）", "action": "今回どう使うか（短く）" }],
  "links": [{ "chain": [{ "where": "冒頭", "what": "何をしているか(20字以内)" }], "why": "なぜこの順番でないと効かないか" }],
  "strengths": [{ "layer": "全体の組み立て", "title": "文の見出し（【】を1か所）", "kind": "new|better", "quote": "元台本の言い方（位置）", "effect": "見ている人の中で起きること → だから何が伸びるか", "linked": "つながっている仕掛け", "action": "今回はこうする" }],
  "conditional": [{ "title": "...", "note": "使える条件と、今回使うかどうか" }],
  "skipped": ["いつもの基本ルールなので載せていないもの（短く）"],
  "weak": ["元台本の弱い部分（真似しない）"],
  "flow": [{ "segment": "${segs[0]}", "text": "何を言うか", "refs": [1], "ours": ["常識破壊"], "feel": "気持ち", "curve": "up" }]
}
flow の segment は必ずこの順: ${segs.join("／")}。curves.plan も同じ区間名を使う。`;
}

function parseJSON(raw: string): Record<string, unknown> | null {
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = (fence ? fence[1] : raw).trim();
  try { return JSON.parse(candidate); } catch { /* fallthrough */ }
  const s = candidate.indexOf("{"); const e = candidate.lastIndexOf("}");
  if (s >= 0 && e > s) { try { return JSON.parse(candidate.slice(s, e + 1)); } catch { /* fallthrough */ } }
  return null;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const aiApiKey = String(body.aiApiKey || "");
    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    const aiModel = normalizeAiModel(body.aiModel);
    const transcript = String(body.transcript || "");
    if (transcript.replace(/\s/g, "").length < 300) return NextResponse.json({ error: "元ネタの書き起こしが短すぎます" }, { status: 400 });
    const videoTitle = String(body.videoTitle || "無題");
    const sourceAnalysisId = String(body.analysisId || "");
    const slots = Array.isArray(body.cardSlots) ? body.cardSlots : [];
    const cardCount = Math.max(5, Math.min(7, Number(body.cardCount) || slots.length || 7));
    const recentScripts = (Array.isArray(body.recentScripts) ? body.recentScripts : []).filter((s: unknown) => typeof s === "string" && s.trim()).slice(0, 2).map((s: string) => s.slice(0, 9000));
    const baseline = String(body.baseline || "").slice(0, 12000);
    const registeredFromThis = (Array.isArray(body.registeredFromThis) ? body.registeredFromThis : []).filter((s: unknown) => typeof s === "string").slice(0, 10);
    const mustInclude = String(body.mustInclude || "").slice(0, 1200);
    const previousMiss = String(body.previousMiss || "").slice(0, 1200);

    const prompt = buildPrompt({
      transcript: transcript.slice(0, 26000), videoTitle, topic: String(body.topic || ""), genre: String(body.genre || ""),
      cardCount, cardRoles: roleLine(slots), recentScripts, baseline, registeredFromThis, mustInclude, previousMiss,
    });
    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 9000, jsonMode: true });
    if (r.error) return NextResponse.json({ error: r.error, ...(r.retryable ? { retryable: true } : {}) }, { status: r.status || 500 });
    const parsed = parseJSON(r.text);
    if (!parsed) return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 });
    const plan = normalizeStealPlan(parsed, { sourceAnalysisId, sourceTitle: videoTitle });
    if (plan.strengths.length === 0) return NextResponse.json({ error: "上手さが1つも抽出できませんでした。もう一度お試しください" }, { status: 500 });
    // 機械の安全弁: 効き目7以上なのに基準の引用が無いまま落とした候補は、上手さに戻す（AIの読み飛ばし対策）
    for (let i = 0; i < plan.candidates.length && plan.strengths.length < 6; i++) {
      const c = plan.candidates[i];
      if (c.kept || c.impact < 7 || c.baselineQuote.trim()) continue;
      plan.strengths.push({ n: plan.strengths.length + 1, layer: c.layer || "上手さ", title: c.title, kind: "new", quote: "", effect: c.effect || c.reason, linked: "", action: c.action || "" });
      plan.candidates[i] = { ...c, kept: true, reason: `${c.reason}（効き目${c.impact}で基準の引用が無いため自動で残した）` };
    }
    // オーナーの指定は結果に残す（再抽出のときに渡し直す）
    if (mustInclude) plan.mustInclude = mustInclude;
    return NextResponse.json({ plan });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "盗むポイントの抽出に失敗しました" }, { status: 500 });
  }
}

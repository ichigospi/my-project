import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { getScriptBanks, bankItemHead } from "@/lib/tarot-draw";
import { mergedBanks, recordOffer, ledgerKey } from "@/lib/bank-ledger";
import { formatEssenceForPrompt, type ScriptEssence } from "@/lib/script-analysis-store";
import { formatStealPlanForPrompt, type StealPlan } from "@/lib/steal-plan";
import { loadFormRules, loadVoiceSamples } from "@/lib/voice-store";
import { formatSideBForPrompt } from "@/lib/voice-types";
import { normalizeDesignSheet, computeSheetFlags, sheetInputHash, type DesignSheet, type SheetSlot } from "@/lib/design-sheet";
import type { CardSlot } from "@/lib/project-store";

export const maxDuration = 180;

// 選抜係（設計書 面A）。倉庫（バンク）から機械で候補を絞り、AIが各枠に1件ずつ入れて「今回の1本」の設計書を作る。
// 枠: 必須3（選民・言い当て・放置リスク）＋導線（固定）＋自由2（うちの強み／盗むものへの対応）。
const SLOT_BANKS: Record<SheetSlot, string[]> = {
  "必須:選民": ["selection", "openingLine", "justification", "opening_hooks"],
  "必須:言い当て": ["scenes", "bodySense", "wantedWords", "reunionScenes", "strengthLabels"],
  "必須:放置リスク": ["neglect"],
  "導線": ["light_cta", "comment_cta", "feelingTail", "scarcity"],
  "自由": ["break_styles", "strawmen", "break_entry", "firstFuture", "futureScale", "endingMeaning", "reunionMeaning", "alreadyStarted", "spices", "mid_hooks", "proofs", "social_proof", "feelingBody", "advice"],
  "盗む": [],
};

interface TypeSample { head: string; quote: string; title?: string }

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const aiApiKey = String(body.aiApiKey || "");
    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    const topic = String(body.topic || "");
    const genre = String(body.genre || "");
    const channelId = String(body.channelId || "");
    const targetChars = Number(body.targetChars) > 0 ? Number(body.targetChars) : 7000;
    const essence = (body.essence || null) as ScriptEssence | null;
    const stealPlan = body.stealPlan && typeof body.stealPlan === "object" && Array.isArray(body.stealPlan.strengths) ? (body.stealPlan as StealPlan) : null;
    const slots = (Array.isArray(body.cardSlots) ? body.cardSlots : []) as Partial<CardSlot>[];
    const drawSpec = String(body.drawSpec || "").slice(0, 5000);
    const sourceOpening = String(body.sourceOpening || "").slice(0, 200);
    const recentTypeHeads = (Array.isArray(body.recentTypeHeads) ? body.recentTypeHeads : []).map(String) as string[];
    const knownTypeHeads = (Array.isArray(body.knownTypeHeads) ? body.knownTypeHeads : []).map(String) as string[];
    const typeSamples = (Array.isArray(body.typeSamples) ? body.typeSamples : []) as TypeSample[];
    const prevMainLayer = String(body.prevMainLayer || "");
    const previousSheet = body.previousSheet && typeof body.previousSheet === "object" ? (body.previousSheet as DesignSheet) : null;
    const note = String(body.note || "").slice(0, 1500);
    if (!slots.length) return NextResponse.json({ error: "カード設計表がありません" }, { status: 400 });

    const [rules, samples] = await Promise.all([loadFormRules(channelId), loadVoiceSamples(channelId)]);
    const sideB = formatSideBForPrompt(rules, samples);

    // 機械フィルタ: 枠ごとに候補を絞る（直近3本で使った型・休眠・承認待ちは外す。抽選済み・実文ありを先に）。倉庫＝コードの型＋台帳（ユーザー追加）
    const banks = getScriptBanks();
    const store = await mergedBanks().catch(() => [] as Awaited<ReturnType<typeof mergedBanks>>);
    const sampleOf = new Map<string, TypeSample[]>();
    for (const s of typeSamples) { const arr = sampleOf.get(s.head) || []; if (arr.length < 2) arr.push(s); sampleOf.set(s.head, arr); }
    const offeredKeys: string[] = [];
    const candidateText = (Object.keys(SLOT_BANKS) as SheetSlot[]).filter((s) => SLOT_BANKS[s].length).map((slot) => {
      const items: { head: string; desc: string; bankId: string; drawn: boolean; sample?: TypeSample; purpose?: string; quote?: string }[] = [];
      for (const bid of SLOT_BANKS[slot]) {
        const b = store.find((x) => x.id === bid);
        if (!b) continue;
        for (const it of b.items) {
          const head = it.head;
          const st = it.entry?.status || "active";
          if (!head || st !== "active" || recentTypeHeads.includes(head)) continue;
          if (items.some((x) => x.head === head)) continue;
          const desc = it.text.slice(head.length).replace(/\s+/g, " ").trim().slice(0, 90);
          items.push({ head, desc, bankId: bid, drawn: drawSpec.includes(head), sample: sampleOf.get(head)?.[0], purpose: it.entry?.purpose, quote: it.entry?.sourceQuote });
        }
      }
      items.sort((a, b) => Number(b.drawn) - Number(a.drawn) || Number(!!b.sample) - Number(!!a.sample));
      const cap = slot === "自由" ? 14 : 8;
      const picked = items.slice(0, cap);
      for (const x of picked) offeredKeys.push(ledgerKey(x.bankId, x.head));
      return `■ ${slot}\n${picked.map((x) => `- [${x.bankId}] ${x.head}${x.drawn ? "（抽選済み）" : ""}: ${x.purpose ? `目的: ${x.purpose}／` : ""}${x.desc}${x.sample ? `\n    実文: 「${x.sample.quote}」（${x.sample.title || "合格台本"}）` : x.quote ? `\n    出どころ: 「${x.quote.slice(0, 120)}」` : ""}`).join("\n")}`;
    }).join("\n\n");

    const slotsText = slots.map((sl, i) => `${i + 1}枚目｜${sl.role || ""}｜${sl.card ? `${sl.card.name}（${sl.card.orientation}）` : "未"}｜伝えること: ${(sl.message || sl.content || "").replace(/\s+/g, " ").slice(0, 160)}${sl.meaning ? `｜正統な意味: ${sl.meaning.slice(0, 80)}` : ""}`).join("\n");
    const essenceText = essence ? formatEssenceForPrompt(essence, "元台本") : "";
    const stealText = stealPlan ? formatStealPlanForPrompt(stealPlan, { compact: true }) : "";
    const prevText = previousSheet ? `【前回の設計書（これを土台に、下の戻しの理由だけを直す。理由に関係ない行は変えない）】\n${JSON.stringify({ promise: previousSheet.promise, mainLayer: previousSheet.mainLayer, openingOptions: previousSheet.openingOptions, hitCore: previousSheet.hitCore, preCta: previousSheet.preCta, timeline: previousSheet.timeline.map((r) => ({ section: r.section, chars: r.chars, role: r.role, say: r.say, typeHead: r.typeHead, slot: r.slot, feel: r.feel, layer: r.layer, weakness: r.weakness })), funnel: previousSheet.funnel, bansThisTime: previousSheet.bansThisTime, weaknesses: previousSheet.weaknesses }).slice(0, 6000)}\n【戻しの理由】\n${note || "（なし）"}` : (note ? `【オーナーの指定（必ず反映）】\n${note}` : "");

    const prompt = `あなたは占いYouTube台本の「選抜係（編集長）」で、プロのスピリチュアルマーケターです。
今回の1本の「設計書（面A）」を作ります。設計書は、ライターが唯一読むものです。抽象語（選民感・常識破壊・揺らす）ではなく、アリサが喋る台詞と、見終わった視聴者の心の声で書いてください。

【狙い】元台本の上位互換。元台本の上手さ（盗むポイント）を全部残し、元台本の弱点をうちの型で埋め、無料鑑定に進む理由を本編の中に残す。指標は 視聴維持 → コメント → LINE無料鑑定。
【逆算（最優先）】究極の目的は売上（動画→LINEリストイン→無料鑑定→有料鑑定→講座）。ターゲットは広く囲うが、中身は「特定の相手が頭にある人」に刺す（大半がそう。心当たりがない人は各所1文で拾うだけ）。冒頭のサイン・言い当て・常識破壊・理想の未来は全部「その人との成就」に向け、欲求を最大まで上げる。終盤の未知数は「欲求が上がった人が次に自分だけ知りたいこと」（その人との縁が今どの段階か／結ばれるまでに自分がいつ・どう動くか）。本編の行動は練習として渡し、その人への一歩は鑑定に残す。相手の本音は約束しない。導入とCTAの各文に視聴者の得があること。

【今回の企画】
タイトル: ${topic}／ジャンル: ${genre}／目標: 約${targetChars.toLocaleString()}字
元台本の1行目: ${sourceOpening || "（不明）"}

【カード設計表（この枚数・この順番・この向き。変えない）】
${slotsText}

${essenceText ? `${essenceText}\n` : ""}${stealText ? `${stealText}\n` : ""}
【抽選ブロック（カードを引いたときに決まった型。候補の「抽選済み」はこれ）】
${drawSpec || "（なし）"}

【枠と候補（倉庫から機械で絞ったもの。各枠に1件ずつ選ぶ。候補に無い型を作らない）】
- 必須3枠: 選民（冒頭）／言い当て（深掘り）／放置リスク（終盤）は必ず1件ずつ
- 導線枠: 固定。文言の型はここから選ぶ（グッドボタンの意味づけ・コメントの問い・占い師の思い・枠の切迫）
- 自由枠: 最大2件。元台本に無い「うちの強み」か、盗むものへの対応に使う。元台本が既にやっていることは選ばない
- 盗むものは枠ではなく、時系列の該当行に「元台本の原文→うちの言い方」の対で入れる（盗むポイントの quote を原文に）
${candidateText}

${sideB}

${prevText}

【書き方の決まり】
- openingOptions は冒頭1行目を3案。元台本の1行目と並べて互角以上に。20〜70字、あなた／あの人を含み、言い切りか問いで終える
- hitCore は言い当ての核の1文（主層の人が「私のことだ」と止まる1文）。preCta は無料鑑定の案内の直前に言う1文（名指し1文: 「◯◯な人は」の形で、該当する人の自己選択を促す）
- mainLayer は主層（復縁／不倫・訳あり／ハードルのある恋 等）。otherLayers は残りの層をどの区間でどう拾うか（列挙1文で済ませない。言い当ての場面を変えて拾う）
- timeline は 冒頭→各カード（枚数どおり）→終盤→締め。各行: section／chars（合計が目標字数。均等にしない。見せ場に厚く）／role（上げる・揺らす・緩める・参加。揺らすは2か所まで、直後は戻す）／say（アリサの台詞1文。そのまま使ってよい文なら sayMode="そのまま"）／sample（盗む行は「元台本『…』→うちは『…』」、型の行は候補の実文があればそれ）／sampleSource／feel（心の声1行）／slot／typeHead（候補の型名そのまま）／bankId／layer（その行で拾う層）／weakness（埋める弱点№）
  - 理想の未来の行は「生活場面（時間帯・場所・相手の一言）」で書く。終盤の行は 導線の順番（コメントの問い→放置リスク→お守りアート→無料鑑定→締め）を1行ずつに分ける
- funnel: goodButton（意味づけ。実例から借りる形で）／commentQ（答えやすい問い。語はコンセプト語）／omamori（役割＝今日視えた流れを維持する、の言い方）／unknowns（無料鑑定で視る2つ。本編で言い切ったことを否定しない。「守護天使様のメッセージ・相手の本音・波動調整」は約束しない）／timing（時期の言い方。日付は書かない）
- bansThisTime: この回だけの禁止・注意を3〜8件（元台本の言い回しの丸写し、前回の指摘、この企画で踏みやすい地雷）
- weaknesses: 元台本の弱点を最大4件（どこが薄いか）。strengths: この設計が元台本に勝つ点3つ
- dropped: 選ばなかった候補と理由（短く）。doubts: 迷った点を最大3つ（q と、選抜係の案 pick）

必ず次のJSONだけで回答（説明文・コードブロック記法は禁止）:
{ "title": "", "thumbText": "", "promise": "", "mainLayer": "", "otherLayers": [{"layer":"","where":"","how":""}], "cardsNote": "", "targetChars": ${targetChars},
  "openingOptions": ["","",""], "hitCore": "", "preCta": "",
  "timeline": [{"section":"","chars":0,"role":"","say":"","sayMode":"言い換え可","sample":"","sampleSource":"","feel":"","slot":"","typeHead":"","bankId":"","layer":"","weakness":0}],
  "funnel": {"goodButton":"","commentQ":"","omamori":"","unknowns":["",""],"timing":""},
  "bansThisTime": [""], "weaknesses": [{"no":1,"text":""}], "strengths": ["","",""], "dropped": [{"head":"","why":""}], "doubts": [{"q":"","pick":""}] }`;

    const r = await callAi(aiApiKey, body.aiModel, prompt, { maxTokens: 12000, jsonMode: true });
    if (r.error) return NextResponse.json({ error: r.error }, { status: 500 });
    const m = r.text.replace(/```json\s*/g, "").replace(/```/g, "").match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ error: "AI応答の解析に失敗しました" }, { status: 500 });
    let raw: Record<string, unknown> = {};
    try { raw = JSON.parse(m[0]); } catch { return NextResponse.json({ error: "AI応答の解析に失敗しました（JSON）" }, { status: 500 }); }

    const sheet = normalizeDesignSheet(raw, { title: topic, targetChars, sourceOpening });
    // 型名の実在確認（候補に無い型名は落とす）
    const validHeads = new Set([...banks.flatMap((b) => b.items.map(bankItemHead)), ...store.flatMap((b) => b.items.map((x) => x.head))]);
    for (const row of sheet.timeline) if (row.typeHead && !validHeads.has(row.typeHead)) { row.typeHead = undefined; row.bankId = undefined; }
    // 台帳に「候補に上がった／選ばれた」を記録（休眠の判定に使う）
    const chosenKeys = sheet.timeline.filter((r) => r.typeHead && r.bankId).map((r) => ledgerKey(r.bankId!, r.typeHead!));
    await recordOffer(offeredKeys, chosenKeys).catch(() => {});
    if (previousSheet) { sheet.openingChosen = Math.min(previousSheet.openingChosen || 0, Math.max(0, sheet.openingOptions.length - 1)); sheet.notes = [...(previousSheet.notes || [])]; sheet.version = (previousSheet.version || 1) + 1; }
    if (note) sheet.notes.push({ at: new Date().toISOString(), by: "選抜係", note: `反映: ${note.slice(0, 200)}` });
    const { flags, needsOwner } = computeSheetFlags(sheet, { recentTypeHeads, knownTypeHeads, prevMainLayer });
    sheet.flags = flags; sheet.needsOwner = needsOwner;
    sheet.inputHash = sheetInputHash([slots.map((s) => [s.card?.name, s.card?.orientation, s.message]), stealPlan?.createdAt, topic]);
    return NextResponse.json({ sheet });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "設計書の作成に失敗しました" }, { status: 500 });
  }
}

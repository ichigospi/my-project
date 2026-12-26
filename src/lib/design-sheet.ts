// 設計書（面A＝企画ごとに変わるもの）。選抜係（AI）が、盗むポイント・カード設計表・抽選・面B・合格台本の型タグから
// 「今回の1本」の設計を1枚にまとめる。ライターはこれだけを読んで生成し、オーナーは3点だけ確認する。
// 枠構造: 必須3（選民・言い当て・放置リスク）＋導線枠（固定）＋自由2（うちの強み／盗むものへの対応）。

export const SHEET_SLOTS = ["必須:選民", "必須:言い当て", "必須:放置リスク", "導線", "自由", "盗む"] as const;
export type SheetSlot = (typeof SHEET_SLOTS)[number];

export interface SheetTimelineRow {
  section: string;      // 冒頭／1枚目…／終盤／締め
  chars: number;        // 目安字数
  role: string;         // この区間の感情の役割（上げる／揺らす／緩める／参加）
  say: string;          // アリサの台詞1文（抽象語禁止）
  sayMode?: "そのまま" | "言い換え可";
  sample?: string;      // 実文の抜粋（盗むもの: 元台本の原文→うちの言い方／型: 合格台本の抜粋）
  sampleSource?: string; // 「元台本」「合格台本: タイトル」「バンク」
  feel: string;         // この区間を見終わった視聴者の心の声（1行）
  slot?: SheetSlot;     // 枠
  typeHead?: string;    // 使う型（型名）
  bankId?: string;
  layer?: string;       // 拾う層（復縁／不倫・訳あり／ハードル）
  weakness?: number;    // 埋める弱点№
}

export interface SheetFlag { kind: string; level: "red" | "info"; message: string }

export interface DesignSheet {
  version: number;
  createdAt: string;
  title: string;
  thumbText: string;
  promise: string;                  // 約束（1行）
  mainLayer: string;                // 主層
  otherLayers: { layer: string; where: string; how: string }[];
  cardsNote: string;                // カードの扱い（1行）
  targetChars: number;
  openingOptions: string[];         // 冒頭1行目 3案
  openingChosen: number;            // 選んだ案
  sourceOpening: string;            // 元台本の1行目（比べる用）
  hitCore: string;                  // 言い当ての核の1文
  preCta: string;                   // CTA直前の1文
  timeline: SheetTimelineRow[];
  funnel: { goodButton: string; commentQ: string; omamori: string; unknowns: string[]; timing: string };
  bansThisTime: string[];
  weaknesses: { no: number; text: string }[];   // 元台本の弱点（埋めるもの）
  strengths: string[];                           // 勝つ点3つ
  dropped: { head: string; why: string }[];      // 選ばなかった候補
  doubts: { q: string; pick: string }[];         // 選抜係が迷った点と自分の案
  flags: SheetFlag[];
  needsOwner: boolean;
  ownerChecks: { layer?: boolean; lines?: boolean; reasonRow?: number };
  ownerApprovedAt?: string;
  writerApprovedAt?: string;
  notes: { at: string; by: "owner" | "writer" | "選抜係"; note: string }[];
  inputHash?: string;               // 元にした設計表・盗むポイントのハッシュ（変わったら作り直しを促す）
}

const str = (v: unknown, max = 400) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const strArr = (v: unknown, max: number, each = 300) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => String(x).trim().slice(0, each)).slice(0, max) : []);

export function normalizeDesignSheet(raw: Record<string, unknown>, meta: { title: string; targetChars: number; sourceOpening: string }): DesignSheet {
  const timeline: SheetTimelineRow[] = Array.isArray(raw.timeline) ? (raw.timeline as unknown[]).filter((r) => r && typeof r === "object").slice(0, 16).map((r) => {
    const o = r as Record<string, unknown>;
    const slot = SHEET_SLOTS.includes(o.slot as SheetSlot) ? (o.slot as SheetSlot) : undefined;
    return {
      section: str(o.section, 20), chars: Math.max(0, Math.round(num(o.chars))), role: str(o.role, 20), say: str(o.say, 300),
      sayMode: (o.sayMode === "そのまま" ? "そのまま" : "言い換え可") as "そのまま" | "言い換え可",
      sample: str(o.sample, 500) || undefined, sampleSource: str(o.sampleSource, 60) || undefined,
      feel: str(o.feel, 80), slot, typeHead: str(o.typeHead, 80) || undefined, bankId: str(o.bankId, 40) || undefined,
      layer: str(o.layer, 30) || undefined, weakness: num(o.weakness) > 0 ? Math.round(num(o.weakness)) : undefined,
    };
  }).filter((r) => r.section) : [];
  const funnelRaw = (raw.funnel && typeof raw.funnel === "object" ? raw.funnel : {}) as Record<string, unknown>;
  const openingOptions = strArr(raw.openingOptions, 3, 200);
  const layersRaw = Array.isArray(raw.otherLayers) ? (raw.otherLayers as unknown[]) : [];
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    title: str(raw.title, 80) || meta.title,
    thumbText: str(raw.thumbText, 40),
    promise: str(raw.promise, 160),
    mainLayer: str(raw.mainLayer, 30),
    otherLayers: layersRaw.filter((l) => l && typeof l === "object").slice(0, 3).map((l) => { const o = l as Record<string, unknown>; return { layer: str(o.layer, 30), where: str(o.where, 30), how: str(o.how, 160) }; }).filter((l) => l.layer),
    cardsNote: str(raw.cardsNote, 160),
    targetChars: num(raw.targetChars) > 0 ? Math.round(num(raw.targetChars)) : meta.targetChars,
    openingOptions: openingOptions.length ? openingOptions : [str(raw.opening, 200)].filter(Boolean),
    openingChosen: 0,
    sourceOpening: meta.sourceOpening,
    hitCore: str(raw.hitCore, 200),
    preCta: str(raw.preCta, 200),
    timeline,
    funnel: {
      goodButton: str(funnelRaw.goodButton, 200), commentQ: str(funnelRaw.commentQ, 200), omamori: str(funnelRaw.omamori, 200),
      unknowns: strArr(funnelRaw.unknowns, 2, 120), timing: str(funnelRaw.timing, 160),
    },
    bansThisTime: strArr(raw.bansThisTime, 10, 120),
    weaknesses: Array.isArray(raw.weaknesses) ? (raw.weaknesses as unknown[]).slice(0, 4).map((w, i) => (typeof w === "string" ? { no: i + 1, text: w.trim().slice(0, 160) } : { no: num((w as Record<string, unknown>)?.no, i + 1), text: str((w as Record<string, unknown>)?.text, 160) })).filter((w) => w.text) : [],
    strengths: strArr(raw.strengths, 3, 160),
    dropped: Array.isArray(raw.dropped) ? (raw.dropped as unknown[]).filter((d) => d && typeof d === "object").slice(0, 20).map((d) => { const o = d as Record<string, unknown>; return { head: str(o.head, 80), why: str(o.why, 120) }; }).filter((d) => d.head) : [],
    doubts: Array.isArray(raw.doubts) ? (raw.doubts as unknown[]).filter((d) => d && typeof d === "object").slice(0, 3).map((d) => { const o = d as Record<string, unknown>; return { q: str(o.q, 200), pick: str(o.pick, 200) }; }).filter((d) => d.q) : [],
    flags: [],
    needsOwner: false,
    ownerChecks: {},
    notes: [],
  };
}

// 「約束しない3つ」に触れる語
const PROMISE_BAN_RE = /(守護天使様(から|の)?メッセージ|相手の本音|本音を|波動(を|の)?調整|波動調整)/;

// 冒頭1行目の軽い指標（段3用）: 20〜70字、二人称かあの人を含む、断定か疑問で終わる
export function openingScore(line: string): { score: number; notes: string[] } {
  const s = (line || "").trim();
  const notes: string[] = [];
  let score = 0;
  const len = s.replace(/\s/g, "").length;
  if (len >= 20 && len <= 70) score++; else notes.push(`字数${len}（目安20〜70）`);
  if (/あなた|あの人|お相手/.test(s)) score++; else notes.push("二人称・あの人が無い");
  if (/(ます|です|来る|来ます|ません)[。！]?$|[？?]$/.test(s)) score++; else notes.push("言い切りか問いで終わっていない");
  if (/[0-9]|連絡|電話|メッセージ|お金|復縁|結婚|告白/.test(s)) score++; else notes.push("具体の語が無い");
  return { score, notes };
}

// 機械フラグと、オーナー確認が要るかの判定
export function computeSheetFlags(sheet: DesignSheet, ctx: { recentTypeHeads: string[]; knownTypeHeads: string[]; prevMainLayer?: string }): { flags: SheetFlag[]; needsOwner: boolean } {
  const flags: SheetFlag[] = [];
  const heads = sheet.timeline.map((r) => r.typeHead).filter((h): h is string => !!h);
  const recentHit = heads.filter((h) => ctx.recentTypeHeads.includes(h));
  if (recentHit.length) flags.push({ kind: "直近の被り", level: "red", message: `直近3本で使った型が入っています: ${recentHit.join("／")}` });
  const bad = [...sheet.funnel.unknowns, sheet.funnel.omamori].filter((u) => PROMISE_BAN_RE.test(u));
  if (bad.length) flags.push({ kind: "約束しない3つ", level: "red", message: `無料鑑定で約束しない3つに触れています: ${bad.join("／")}` });
  if (sheet.bansThisTime.length === 0) flags.push({ kind: "この回の禁止が空", level: "red", message: "「この回だけの禁止・注意」が空です" });
  const firstTime = heads.filter((h) => !ctx.knownTypeHeads.includes(h));
  if (ctx.knownTypeHeads.length > 0 && firstTime.length) flags.push({ kind: "初めて使う型", level: "info", message: `合格台本でまだ使っていない型: ${firstTime.join("／")}` });
  if (ctx.prevMainLayer && sheet.mainLayer && ctx.prevMainLayer !== sheet.mainLayer) flags.push({ kind: "主層の変更", level: "info", message: `前回の主層「${ctx.prevMainLayer}」→今回「${sheet.mainLayer}」` });
  const chosen = sheet.openingOptions[sheet.openingChosen] || sheet.openingOptions[0] || "";
  if (chosen) {
    const mine = openingScore(chosen).score;
    const src = sheet.sourceOpening ? openingScore(sheet.sourceOpening).score : 0;
    if (sheet.sourceOpening && mine < src) flags.push({ kind: "1行目が元台本に負ける", level: "info", message: `冒頭1行目の軽い指標: うち${mine}／元台本${src}（${openingScore(chosen).notes.join("・") || "—"}）` });
  }
  const required: SheetSlot[] = ["必須:選民", "必須:言い当て", "必須:放置リスク"];
  const missing = required.filter((s) => !sheet.timeline.some((r) => r.slot === s));
  if (missing.length) flags.push({ kind: "必須枠が空", level: "red", message: `必須枠が埋まっていません: ${missing.join("／")}` });
  const needsOwner = flags.some((f) => f.level === "red") || flags.some((f) => f.kind === "初めて使う型" || f.kind === "主層の変更" || f.kind === "1行目が元台本に負ける");
  return { flags, needsOwner };
}

export function sheetChosenOpening(s: DesignSheet): string { return s.openingOptions[s.openingChosen] || s.openingOptions[0] || ""; }

// 書き手（骨組み・台本生成）に渡す面A
export function formatDesignSheetForWriter(s: DesignSheet): string {
  const rows = s.timeline.map((r, i) => {
    const parts = [`${i + 1}. ${r.section}（約${r.chars}字・${r.role}${r.slot ? `・${r.slot}` : ""}${r.layer ? `・${r.layer}を拾う` : ""}${r.weakness ? `・弱点${r.weakness}を埋める` : ""}）`];
    parts.push(`   言うこと: ${r.say}${r.sayMode === "そのまま" ? "（この台詞はそのまま使う）" : ""}`);
    if (r.typeHead) parts.push(`   型: ${r.typeHead}`);
    if (r.sample) parts.push(`   実文の抜粋（${r.sampleSource || "参考"}。文はそのまま使わず、この言い方の温度で）: ${r.sample}`);
    parts.push(`   見終わった心の声: ${r.feel}`);
    return parts.join("\n");
  }).join("\n");
  return `【設計書（面A）。これが今回の1本の設計。最優先で従う】
タイトル: ${s.title}${s.thumbText ? `／サムネ: ${s.thumbText}` : ""}
約束: ${s.promise}
主層: ${s.mainLayer}${s.otherLayers.length ? `／残りの層: ${s.otherLayers.map((l) => `${l.layer}（${l.where}で: ${l.how}）`).join("、")}` : ""}
カード: ${s.cardsNote}／目標: 約${s.targetChars.toLocaleString()}字
冒頭1行目（この文で始める）: ${sheetChosenOpening(s)}
言い当ての核（この1文を言い当ての山にする）: ${s.hitCore}
CTA直前の1文（この文のあとに無料鑑定の案内）: ${s.preCta}

【時系列（この順番・この分量）】
${rows}

【導線（固定。順番: コメントの問い→放置リスク→お守りアート→無料鑑定→締め）】
グッドボタン・登録の意味づけ: ${s.funnel.goodButton}
コメントを起こす問い: ${s.funnel.commentQ}
お守りアート（役割＝今日視えた流れを維持する）: ${s.funnel.omamori}
無料鑑定で視る2つ（本編で言い切ったことを未知数にしない）: ${s.funnel.unknowns.map((u, i) => `${i + 1}) ${u}`).join("　")}
時期の言い方: ${s.funnel.timing}

【この回だけの禁止・注意】
${s.bansThisTime.map((b) => `- ${b}`).join("\n") || "- （なし）"}
${s.weaknesses.length ? `\n【元台本の弱点（ここを埋めると上位互換になる）】\n${s.weaknesses.map((w) => `${w.no}. ${w.text}`).join("\n")}` : ""}
- 区間名・枠名・「心の声」「揺らす」などこの設計書の言葉を本文に出さない。表の順番を段落に写すのではなく、1人に喋るように書く`;
}

// 壁打ち用コピー（外のAIに貼る）。項目番号・型・版・企画ID・固定の制約・禁止語・回答形式を含める
export function formatDesignSheetForDiscussion(s: DesignSheet, ctx: { projectId: string; fixedConstraints: string; banWords: string[]; script?: string }): string {
  const body = formatDesignSheetForWriter(s);
  const doubts = s.doubts.length ? `\n【選抜係が迷った点】\n${s.doubts.map((d, i) => `迷い${i + 1}: ${d.q}\n → 選抜係の案: ${d.pick}`).join("\n")}` : "";
  const dropped = s.dropped.length ? `\n【選ばなかった候補】\n${s.dropped.slice(0, 10).map((d) => `- ${d.head}: ${d.why}`).join("\n")}` : "";
  const opts = s.openingOptions.length > 1 ? `\n【冒頭1行目の3案】\n${s.openingOptions.map((o, i) => `${i === s.openingChosen ? "●" : "○"} 案${i + 1}: ${o}`).join("\n")}\n元台本の1行目: ${s.sourceOpening || "—"}` : "";
  return `# 設計書の壁打ち（企画ID: ${ctx.projectId}／版: ${s.createdAt}）

以下は占いYouTube台本の「設計書」です。あなたはプロのスピリチュアルマーケター兼構成作家として、この設計で元台本の上位互換（より見られ、よりLINE無料鑑定に進む台本）になるかを検討してください。

${body}
${opts}${doubts}${dropped}

【変えてはいけないもの（提案しないでください）】
${ctx.fixedConstraints}

【使えない言葉（抜粋）】
${ctx.banWords.slice(0, 40).join("／")}
${ctx.script ? `\n【この設計で書いた台本（ある場合）】\n${ctx.script.slice(0, 9000)}\n` : ""}
【回答の形式（必ずこの形で）】
- 指摘や提案は、上の項目名か時系列の番号（例: 「時系列3」「導線:お守りアート」「冒頭1行目:案2」）を頭に付けて1件ずつ
- 1件につき「何を」「どう変えるか」「なぜ（視聴者の中で何が起きるか）」を各1文
- 設計書の言葉（揺らす・余白・維持・手前）を台本の文として提案しない。台本の文を提案するときは、人が喋る言い方で`;
}

export const SHEET_FIXED_CONSTRAINTS = `- 鑑定士はアリサ。登場する存在は守護天使様だけ（龍神・白蛇・神様は出さない）
- 導線は お守りアート（公式LINE特典。役割は「今日視えた流れを維持する」だけ）→ 無料の霊視鑑定（テレビ・パソコンは画面のQR／スマホは概要欄）の一本線。希少性は「枠が埋まったら閉める、今のうちに」
- 無料鑑定で約束しない3つ: 守護天使様からのメッセージ／相手の本音／波動調整
- 最後の一文は「以上、アリサでした！」。直前に視聴への感謝1文（毎回変える）
- 恋愛は3層（復縁／不倫・訳あり／ハードルのある恋）を拾う。全体向け（皆さん）は言わない。他ジャンルに広げない
- 日付（◯月◯日）は書かない。数は算用数字。グッドボタン（「高評価」と言わない）。悪魔のカードは使わない`;

export function sheetInputHash(parts: unknown[]): string {
  const s = JSON.stringify(parts);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return `${s.length}:${h}`;
}

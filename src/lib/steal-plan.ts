// 「盗むポイント」（上位互換設計）。
// 元台本を、うちの基本ルール・直近の合格台本と読み比べて、「この元台本だから伸びた」部分だけを
// 文章・構成（感情の曲線）・つながりの3層で抜き出し、今回の台本の流れに割り付けたもの。
// 構成提案の前段でライターが読んでOKを押し、骨組み・台本生成・品質チェックに最優先で注入する。

export type CurveKind = "up" | "tense" | "ease" | "act";
export const CURVE_KIND_LABEL: Record<CurveKind, string> = {
  up: "上げる（期待・ワクワク）",
  tense: "少し揺らす（私の場合は？）",
  ease: "緩める（安心・ほっとする）",
  act: "参加させる（書く・戻る・申し込む）",
};
export const CURVE_KIND_SHORT: Record<CurveKind, string> = { up: "上げる", tense: "揺らす", ease: "緩める", act: "参加" };

export interface CurvePoint {
  label: string;      // 区間名（元台本: その区間で何をしているか／今回: 冒頭・1枚目…終盤）
  level: number;      // 0〜100 見ている人の気持ちの盛り上がり
  kind: CurveKind;    // その区間で何をしているか
  note?: string;      // 一言（任意）
}

export interface StealLink {
  chain: { where: string; what: string }[]; // 冒頭→1枚目→4枚目→終盤 のような依存の並び
  why: string;                              // なぜこの順番でないと効かないか（1〜2文）
}

export interface StealStrength {
  n: number;
  layer: string;           // 全体の組み立て／一本の線／言い切り方／言い方／動画の外まで 等（AIが命名）
  title: string;           // 見出し（文で。マーカーを引く語は【】で囲む）
  kind: "new" | "better";  // new=うちの台本にまだ無い／better=うちにもあるが元台本の使い方が上手い
  quote: string;           // 元台本の言い方（短い引用＋位置）
  effect: string;          // 見ている人の中で起きること（中学生に話すように）
  linked: string;          // つながっている仕掛け（他の項目・区間との関係）
  action: string;          // 今回はこうする（どこで・何を・どう言い換えるか）
}

export interface StealFlowRow {
  segment: string;   // 冒頭／1枚目／…／最後の1枚／終盤
  text: string;      // この区間で何を言うか（1〜2文）
  refs: number[];    // 対応する「上手さ」の番号
  ours: string[];    // うちの強み（元台本に無いもの）のタグ
  feel: string;      // その場面で見ている人の気持ち（短く）
  curve: CurveKind;  // この区間の役割
}

// 1段目で挙がった候補すべて（落としたものも残す。オーナーが「上手さに上げる」で復活できる）
export interface StealCandidate {
  title: string;            // 候補の見出し（文で）
  layer: string;            // 文章／構成／つながり
  impact: number;           // 効き目 0〜9（維持・熱量・流入 各0〜3の合計）
  kept: boolean;            // 上手さに残したか
  reason: string;           // 残した／落とした理由
  baselineQuote: string;    // 落とした場合: うちの基準のどの行がこれを既にやっているか（引用。無ければ空＝落とせない）
  effect: string;           // 見ている人の中で起きること（短く）
  action: string;           // 今回どう使うか（短く）
}

export interface StealPlan {
  sourceAnalysisId: string;
  sourceTitle: string;
  curves: {
    source: CurvePoint[];  // 元台本
    ours: CurvePoint[];    // うちの直近の合格台本（無ければ空）
    plan: CurvePoint[];    // 今回の設計
    reading: string;       // 「ここが違い」の説明（2〜4文）
  };
  links: StealLink[];
  strengths: StealStrength[];
  conditional: { title: string; note: string }[]; // 条件つきで保留（前回報告型 等）
  skipped: string[];     // いつもの基本ルールなので載せていないもの
  weak: string[];        // 元台本の弱い部分（真似しない）
  flow: StealFlowRow[];
  candidates: StealCandidate[];  // 検討した候補（落としたものも）。強い候補を黙って落とさないための見える化
  mustInclude?: string;          // オーナーが先に指定した「必ず拾う上手さ」「抜けていた点」（再抽出に渡す）
  createdAt: string;
  approvedAt?: string;
  approvedBy?: string;
  ownerNote?: string;    // オーナーの補足（任意。生成にもそのまま渡す）
}

const KINDS: CurveKind[] = ["up", "tense", "ease", "act"];
const num = (v: unknown, d = 50) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : d; };
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const strArr = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => String(x).trim()).slice(0, max) : []);
const kindOf = (v: unknown): CurveKind => (KINDS.includes(v as CurveKind) ? (v as CurveKind) : "up");

function points(v: unknown, max = 14): CurvePoint[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p) => p && typeof p === "object").slice(0, max).map((p) => {
    const o = p as Record<string, unknown>;
    return { label: str(o.label).slice(0, 24), level: num(o.level), kind: kindOf(o.kind), ...(str(o.note) ? { note: str(o.note).slice(0, 80) } : {}) };
  }).filter((p) => p.label);
}

// AIの生JSONを StealPlan の形に整える（欠けは空で埋め、型外は落とす）
export function normalizeStealPlan(raw: Record<string, unknown>, meta: { sourceAnalysisId: string; sourceTitle: string }): StealPlan {
  const curves = (raw.curves && typeof raw.curves === "object" ? raw.curves : {}) as Record<string, unknown>;
  const links: StealLink[] = Array.isArray(raw.links) ? (raw.links as unknown[]).filter((l) => l && typeof l === "object").slice(0, 6).map((l) => {
    const o = l as Record<string, unknown>;
    const chain = Array.isArray(o.chain) ? (o.chain as unknown[]).filter((c) => c && typeof c === "object").slice(0, 6).map((c) => {
      const co = c as Record<string, unknown>; return { where: str(co.where).slice(0, 20), what: str(co.what).slice(0, 40) };
    }).filter((c) => c.where || c.what) : [];
    return { chain, why: str(o.why).slice(0, 200) };
  }).filter((l) => l.chain.length >= 2) : [];
  const strengths: StealStrength[] = Array.isArray(raw.strengths) ? (raw.strengths as unknown[]).filter((s) => s && typeof s === "object").slice(0, 5).map((s, i) => {
    const o = s as Record<string, unknown>;
    return {
      n: i + 1,
      layer: str(o.layer).slice(0, 16) || "上手さ",
      title: str(o.title).slice(0, 80),
      kind: o.kind === "better" ? "better" : "new",
      quote: str(o.quote).slice(0, 260),
      effect: str(o.effect).slice(0, 400),
      linked: str(o.linked).slice(0, 200),
      action: str(o.action).slice(0, 300),
    } as StealStrength;
  }).filter((s) => s.title) : [];
  const conditional = Array.isArray(raw.conditional) ? (raw.conditional as unknown[]).filter((c) => c && typeof c === "object").slice(0, 3).map((c) => {
    const o = c as Record<string, unknown>; return { title: str(o.title).slice(0, 60), note: str(o.note).slice(0, 200) };
  }).filter((c) => c.title) : [];
  const flow: StealFlowRow[] = Array.isArray(raw.flow) ? (raw.flow as unknown[]).filter((f) => f && typeof f === "object").slice(0, 14).map((f) => {
    const o = f as Record<string, unknown>;
    return {
      segment: str(o.segment).slice(0, 12),
      text: str(o.text).slice(0, 200),
      refs: Array.isArray(o.refs) ? (o.refs as unknown[]).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 5).slice(0, 4) : [],
      ours: strArr(o.ours, 3).map((x) => x.slice(0, 12)),
      feel: str(o.feel).slice(0, 30),
      curve: kindOf(o.curve),
    };
  }).filter((f) => f.segment && f.text) : [];
  const candidates: StealCandidate[] = Array.isArray(raw.candidates) ? (raw.candidates as unknown[]).filter((c) => c && typeof c === "object").slice(0, 16).map((c) => {
    const o = c as Record<string, unknown>;
    return {
      title: str(o.title).slice(0, 80), layer: str(o.layer).slice(0, 10) || "文章",
      impact: Math.max(0, Math.min(9, Math.round(Number(o.impact) || 0))),
      kept: o.kept === true, reason: str(o.reason).slice(0, 160), baselineQuote: str(o.baselineQuote).slice(0, 160),
      effect: str(o.effect).slice(0, 200), action: str(o.action).slice(0, 200),
    };
  }).filter((c) => c.title) : [];
  return {
    sourceAnalysisId: meta.sourceAnalysisId,
    sourceTitle: meta.sourceTitle,
    candidates,
    curves: { source: points(curves.source), ours: points(curves.ours), plan: points(curves.plan), reading: str(curves.reading).slice(0, 500) },
    links,
    strengths,
    conditional,
    skipped: strArr(raw.skipped, 8).map((x) => x.slice(0, 30)),
    weak: strArr(raw.weak, 6).map((x) => x.slice(0, 60)),
    flow,
    createdAt: new Date().toISOString(),
  };
}

// 落とした候補を「上手さ」に上げる（オーナー操作）。承認は取り消す
export function promoteCandidate(plan: StealPlan, idx: number): StealPlan {
  const c = plan.candidates[idx];
  if (!c || plan.strengths.length >= 6) return plan;
  const s: StealStrength = { n: plan.strengths.length + 1, layer: c.layer || "上手さ", title: c.title, kind: "new", quote: "", effect: c.effect || c.reason, linked: "", action: c.action || "（今回どう使うかを補足欄に書いてください）" };
  return { ...plan, strengths: [...plan.strengths, s], candidates: plan.candidates.map((x, i) => (i === idx ? { ...x, kept: true, reason: "オーナーが上手さに上げた" } : x)), approvedAt: undefined };
}

// 骨組み・台本生成・品質チェックに渡す文面。
// compact=true は台本生成用（短く。骨組みと重複する流れ表は要点だけ）
export function formatStealPlanForPrompt(p: StealPlan | null | undefined, opts: { compact?: boolean; forQc?: boolean } = {}): string {
  if (!p || p.strengths.length === 0) return "";
  const L: string[] = [];
  const head = opts.forQc
    ? "【上位互換設計（盗むポイント。ライター承認済み。M. で各項目の反映と感情の曲線を判定する）】"
    : "【上位互換設計（盗むポイント。最優先。基本構成の型と衝突したらこちらを優先。禁止事項・導線・世界観・カードの読みの正確さは据え置き）】";
  L.push(head);
  L.push(`元台本: 「${p.sourceTitle}」`);
  if (p.curves.reading) L.push(`■ 感情の曲線の狙い: ${p.curves.reading}`);
  if (p.curves.plan.length) {
    L.push("■ 今回の区間ごとの役割（上げる／揺らす／緩める／参加）と盛り上がり（0〜100）:");
    L.push("  " + p.curves.plan.map((c) => `${c.label}=${CURVE_KIND_SHORT[c.kind]}${c.level}`).join(" → "));
    L.push("  ・「揺らす」の区間は、直後の区間で必ず安心に戻す。「揺らす」以外の区間で不安を足さない。全区間が同じ温度にならないこと");
  }
  if (!opts.compact && p.links.length) {
    L.push("■ 仕掛けのつながり（この順番でないと効かない。順番を崩さない）:");
    for (const l of p.links) L.push(`  - ${l.chain.map((c) => `${c.where}「${c.what}」`).join(" → ")}｜${l.why}`);
  }
  L.push("■ この元台本ならではの上手さ（必達。各項目を指定の場所で実現する。言い回しは新しく作り、元台本の文は写さない）:");
  for (const s of p.strengths) {
    L.push(`  ${s.n}. [${s.layer}｜${s.kind === "new" ? "うちに無かった" : "うちより上手い"}] ${s.title.replace(/【|】/g, "")}`);
    if (!opts.compact) L.push(`     狙い: ${s.effect}`);
    L.push(`     今回はこうする: ${s.action}`);
    if (!opts.compact && s.linked) L.push(`     つながり: ${s.linked}`);
  }
  if (p.conditional.length) L.push("■ 条件つきで保留（今回は使わない）: " + p.conditional.map((c) => `${c.title}（${c.note}）`).join("／"));
  if (p.weak.length) L.push("■ 元台本の弱い部分（真似しない）: " + p.weak.join("／"));
  if (p.flow.length) {
    L.push("■ 今回の流れ（区間｜何を言うか｜対応する上手さの番号｜うちの強み｜見ている人の気持ち）:");
    for (const f of p.flow) L.push(`  - ${f.segment}［${CURVE_KIND_SHORT[f.curve]}］${f.text}${f.refs.length ? `｜盗む#${f.refs.join(",")}` : ""}${f.ours.length ? `｜うちの強み: ${f.ours.join("・")}` : ""}｜気持ち: ${f.feel}`);
  }
  if (p.ownerNote) L.push(`■ オーナーの補足: ${p.ownerNote}`);
  if (!opts.forQc) {
    L.push("■ 無料鑑定の未知数は、本編の途中で意図的に残した余白（上の設計で「残す」とした点）から作る。本編で言い切った内容を終盤で「分からない」と言い直さない");
  }
  return L.join("\n");
}

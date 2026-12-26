// 差し戻し票（段1）。品質チェックの指摘を「誰の指摘か（係）」「必須か任意か」「局所で直すか書き直すか」で揃え、
// 1回に見せるのは優先順（ストッパー＞校閲＞ルール照合＞表記、必須が先）で最大7件にする。
import type { QualityCheckCategory, QualityCheckItem, QcScope, QcSource } from "@/lib/project-store";

export const TICKET_MAX = 7;
const SOURCE_ORDER: Record<QcSource, number> = { "ストッパー": 0, "校閲": 1, "ルール照合": 2, "表記": 3 };

// AIの8観点カテゴリ → 係。D/E/F/G（導線・重複・矛盾）はストッパー、B（ルール外）はルール照合、それ以外は校閲
function sourceOfCategory(catName: string): QcSource {
  const head = catName.trim().charAt(0);
  if ("DEFG".includes(head)) return "ストッパー";
  if (head === "B" || head === "M") return "ルール照合";
  if (head === "L") return "表記";
  return "校閲";
}

// 機械判定（L）の項目名 → 係と直し方
const NOTATION_RE = /^(表記|禁止表現|定型|固定句|世界観|別世界観|漢数字|字幕NG|NG語|決め台詞|最後の一文)/;
const REWRITE_RE = /(全体向け|間口|3層|4層|横断|温度|冷た|離脱防止の不足|おさらい|まとめが無い|必須要素の欠落|本編の必須|構成|場所違い|文字数(不足|超過|が目標))/;
const DESIGN_RE = /(未知数.*(矛盾|否定|言い切)|約束.*矛盾)/;

function annotateItem(it: QualityCheckItem, catName: string): QualityCheckItem {
  const out: QualityCheckItem = { ...it };
  if (!out.label) out.label = it.status === "fail" ? "必須" : "任意";
  if (!out.source) {
    const base = sourceOfCategory(catName);
    out.source = base === "表記" ? (NOTATION_RE.test(it.name) ? "表記" : "ルール照合") : base;
  }
  if (!out.scope) {
    out.scope = DESIGN_RE.test(it.name) ? "設計" : REWRITE_RE.test(it.name) || REWRITE_RE.test(catName) ? "書き直し" : "局所";
  }
  if (!out.fix && out.scope === "局所" && it.suggestion) out.fix = it.suggestion;
  return out;
}

export function annotateCategories(categories: QualityCheckCategory[]): QualityCheckCategory[] {
  return categories.map((c) => ({ ...c, items: (c.items || []).map((it) => annotateItem(it, c.name)) }));
}

export interface TicketRow { cat: string; ci: number; ii: number; item: QualityCheckItem }

// 票: pass以外を優先順に並べ、最大7件。残りの件数も返す
export function buildTicket(categories: QualityCheckCategory[], max = TICKET_MAX): { rows: TicketRow[]; rest: number; total: number } {
  const all: TicketRow[] = [];
  categories.forEach((c, ci) => (c.items || []).forEach((raw, ii) => {
    if (raw.status === "pass") return;
    all.push({ cat: c.name, ci, ii, item: annotateItem(raw, c.name) });
  }));
  all.sort((a, b) => {
    const la = a.item.label === "必須" ? 0 : 1, lb = b.item.label === "必須" ? 0 : 1;
    if (la !== lb) return la - lb;
    return SOURCE_ORDER[a.item.source || "校閲"] - SOURCE_ORDER[b.item.source || "校閲"];
  });
  return { rows: all.slice(0, max), rest: Math.max(0, all.length - max), total: all.length };
}

export function isRewriteScope(it: QualityCheckItem, catName = ""): boolean {
  const s = (it.scope || annotateItem(it, catName).scope) as QcScope;
  return s === "書き直し" || s === "設計";
}

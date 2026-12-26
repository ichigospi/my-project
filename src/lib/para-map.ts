// 段落↔区間の後付け（段7）。台本の段落を、設計書の時系列の行に対応付ける。
// 本文に型IDを埋め込むと条件消化の文になるので、生成後に機械で当てる: カードの開示で区切り、前後は字数の比率で割る。
// 区間↔型は設計書で確定しているので、段落→区間が分かれば型に逆引きできる。崩れた段落は「不明」にして帰属から外す。
import { splitParagraphs } from "@/lib/paragraph-edit";
import { countCardReveals } from "@/lib/tarot-draw";
import type { DesignSheet } from "@/lib/design-sheet";
import type { ParaDiffRowLike, SectionEdit } from "@/lib/project-store";

const CARD_ROW_RE = /(\d+)枚目|最後の(1枚|カード)|ラストカード/;
const TAIL_START_RE = /^(さて|それでは|ここまで|ここからは|最後に)[、。]|今日のカードを(まとめ|振り返)|おさらい|さて、/;
const SUMMARY_RE = /おさらい|まとめ(です|ます|ると)|振り返(り|る|って)/;
const normT = (s: string) => s.replace(/\s+/g, "");

export interface ParaRow { para: number; rowIndex: number }

function distribute(paraIdx: number[], paras: string[], rows: number[], weights: number[]): ParaRow[] {
  // 段落を、行の字数の比率で順に割り当てる
  const out: ParaRow[] = [];
  if (rows.length === 0) return out;
  if (rows.length === 1) return paraIdx.map((p) => ({ para: p, rowIndex: rows[0] }));
  const total = paraIdx.reduce((n, p) => n + paras[p].replace(/\s/g, "").length, 0) || 1;
  const wsum = weights.reduce((a, b) => a + b, 0) || rows.length;
  const bounds = weights.map((w, i) => weights.slice(0, i + 1).reduce((a, b) => a + b, 0) / wsum);
  let acc = 0;
  for (const p of paraIdx) {
    const mid = (acc + paras[p].replace(/\s/g, "").length / 2) / total;
    acc += paras[p].replace(/\s/g, "").length;
    let r = bounds.findIndex((b) => mid <= b);
    if (r < 0) r = rows.length - 1;
    out.push({ para: p, rowIndex: rows[r] });
  }
  return out;
}

export function mapParagraphsToRows(script: string, sheet: DesignSheet): ParaRow[] {
  const paras = splitParagraphs(script);
  const rows = sheet.timeline;
  if (paras.length === 0 || rows.length === 0) return [];
  const cardRows = rows.map((r, i) => (CARD_ROW_RE.test(r.section) ? i : -1)).filter((i) => i >= 0);
  const firstCard = cardRows[0] ?? rows.length;
  const lastCard = cardRows[cardRows.length - 1] ?? -1;
  const preRows = rows.map((_, i) => i).filter((i) => i < firstCard);
  const postRows = rows.map((_, i) => i).filter((i) => i > lastCard);
  const w = (idx: number[]) => idx.map((i) => Math.max(1, rows[i].chars || 1));

  // カードの開示段落を順に検出
  const seen = new Set<string>();
  const revealAt: number[] = [];
  let stopped = false;
  paras.forEach((p, i) => {
    if (stopped || revealAt.length >= cardRows.length) return;
    // おさらい・まとめの段落以降はカード名が並ぶだけなので、開示として数えない
    if (revealAt.length > 0 && SUMMARY_RE.test(p)) { stopped = true; return; }
    const c = countCardReveals(p);
    const fresh = c.cards.filter((n) => !seen.has(n));
    if (fresh.length) { fresh.forEach((n) => seen.add(n)); revealAt.push(i); }
  });
  const out: ParaRow[] = [];
  if (revealAt.length === 0) {
    // カードが拾えない: 全体を字数比率で割る
    return distribute(paras.map((_, i) => i), paras, rows.map((_, i) => i), w(rows.map((_, i) => i)));
  }
  // 冒頭
  out.push(...distribute(paras.map((_, i) => i).filter((i) => i < revealAt[0]), paras, preRows, w(preRows)));
  // 各カード区間。最後のカードの後は「さて」などで終盤に切り替わる
  let tailStart = paras.length;
  for (let i = revealAt[revealAt.length - 1] + 1; i < paras.length; i++) if (TAIL_START_RE.test(paras[i].trim())) { tailStart = i; break; }
  if (tailStart === paras.length && postRows.length) {
    // 合図が無ければ、最後のカード行と終盤行の字数比率で切る
    const lastIdx = revealAt[revealAt.length - 1];
    const rest = paras.slice(lastIdx).reduce((n, p) => n + p.replace(/\s/g, "").length, 0);
    const lastW = Math.max(1, rows[lastCard].chars || 1), postW = postRows.reduce((n, i) => n + Math.max(1, rows[i].chars || 1), 0);
    const cut = rest * (lastW / (lastW + postW));
    let acc = 0;
    for (let i = lastIdx; i < paras.length; i++) { acc += paras[i].replace(/\s/g, "").length; if (acc >= cut) { tailStart = Math.min(paras.length - 1, i + 1); break; } }
  }
  for (let k = 0; k < revealAt.length; k++) {
    const from = revealAt[k];
    const to = k + 1 < revealAt.length ? revealAt[k + 1] : tailStart;
    for (let i = from; i < to; i++) out.push({ para: i, rowIndex: cardRows[k] });
  }
  // 終盤・締め
  const tailIdx = paras.map((_, i) => i).filter((i) => i >= tailStart);
  if (postRows.length && tailIdx.length) {
    const closeRow = postRows.find((i) => /締め|最後の一文/.test(rows[i].section));
    const closeParas = closeRow !== undefined ? tailIdx.filter((i) => /以上、?アリサでした/.test(paras[i])) : [];
    const bodyTail = tailIdx.filter((i) => !closeParas.includes(i));
    const bodyRows = closeRow !== undefined ? postRows.filter((i) => i !== closeRow) : postRows;
    out.push(...distribute(bodyTail, paras, bodyRows.length ? bodyRows : postRows, w(bodyRows.length ? bodyRows : postRows)));
    closeParas.forEach((i) => out.push({ para: i, rowIndex: closeRow as number }));
  }
  return out.sort((a, b) => a.para - b.para);
}

// 区間ごとの位置（全体の%）。維持率の落ち位置をどの区間に帰属させるかに使う
export function sectionRanges(script: string, map: ParaRow[]): Record<number, { fromPct: number; toPct: number }> {
  const paras = splitParagraphs(script);
  const lens = paras.map((p) => p.replace(/\s/g, "").length);
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  const starts: number[] = [];
  let acc = 0;
  for (const l of lens) { starts.push(acc); acc += l; }
  const out: Record<number, { fromPct: number; toPct: number }> = {};
  for (const m of map) {
    const from = Math.round((starts[m.para] / total) * 100), to = Math.round(((starts[m.para] + lens[m.para]) / total) * 100);
    const cur = out[m.rowIndex];
    out[m.rowIndex] = cur ? { fromPct: Math.min(cur.fromPct, from), toPct: Math.max(cur.toPct, to) } : { fromPct: from, toPct: to };
  }
  return out;
}

// 合格時: 提出原文の段落→区間を当て、オーナーが書き換えた段落数を区間ごとに数える（段落↔型の帰属の元）
export function sectionEditStats(diffRows: ParaDiffRowLike[], sheet: DesignSheet, submitted: string): SectionEdit[] {
  const paras = splitParagraphs(submitted);
  const normP = paras.map(normT);
  const map = mapParagraphsToRows(submitted, sheet);
  const ranges = sectionRanges(submitted, map);
  // 差分の行は文のまとまり（1行が複数の段落にまたがることがある）。行の先頭と末尾の文で段落を探し、その範囲の段落を「書き換えあり」にする
  const changed = new Set<number>();
  let ptr = 0, lastPara = 0;
  const find = (needle: string, from: number): number => {
    if (!needle) return -1;
    for (let i = from; i < paras.length; i++) if (normP[i].includes(needle)) return i;
    for (let i = 0; i < from; i++) if (normP[i].includes(needle)) return i;
    return -1;
  };
  for (const r of diffRows) {
    if (r.left) {
      const nl = normT(r.left);
      const idx = find(nl.slice(0, 24), ptr);
      if (idx < 0) continue;
      const endFound = find(nl.slice(-24), idx);
      const end = endFound >= idx ? endFound : idx;
      ptr = idx; lastPara = end; // 行の末尾の段落を覚える（直後の「追加」行はここに付く）
      if (r.kind !== "same") for (let k = idx; k <= end; k++) changed.add(k);
    } else if (r.kind === "added") changed.add(lastPara);
  }
  const stats = new Map<number, { paras: number; changed: number }>();
  for (const m of map) {
    const s = stats.get(m.rowIndex) || { paras: 0, changed: 0 };
    s.paras += 1; if (changed.has(m.para)) s.changed += 1;
    stats.set(m.rowIndex, s);
  }
  return Array.from(stats.entries()).sort((a, b) => a[0] - b[0]).map(([rowIndex, s]) => ({
    rowIndex, section: sheet.timeline[rowIndex]?.section || `行${rowIndex + 1}`, typeHead: sheet.timeline[rowIndex]?.typeHead, slot: sheet.timeline[rowIndex]?.slot,
    paras: s.paras, changed: s.changed, fromPct: ranges[rowIndex]?.fromPct ?? 0, toPct: ranges[rowIndex]?.toPct ?? 0,
  }));
}

// 倉庫の台帳（段6）。コード内のバンク（tarot-draw の定数）が「種」で、台帳はその上に乗る薄い層。
// 1件ごとに 必須4項目（出どころの原文抜粋／使う場所／目的1行／禁止）と、任意5項目（ニュアンス・誘発する感情・効く指標〔仮説/実測〕・使用履歴・成果）を持つ。
// 使われない型は休眠（候補に3回上がって未採用、またはオーナーが2回連続で外した）。統合は候補の提示だけで、自動では行わない。
// ユーザーが追加した型（倉庫から直接入れたもの）も台帳に本文ごと持ち、選抜（設計書）の候補に入る。
import { prisma } from "@/lib/prisma";
import { getScriptBanks, bankItemHead } from "@/lib/tarot-draw";
import { calcSimilarity } from "@/lib/similarity";
import { replaceWorldview } from "@/lib/worldview";

// 受け入れ時の世界観変換: 別の存在名→守護天使様、氣・オーラ→波動（アリサの語彙）
const WORLDVIEW_WORDS: [RegExp, string][] = [[/氣の流れ|気の流れ/g, "波動の流れ"], [/人の氣|人の気(?=は|が|を)/g, "人の波動"], [/氣(?![持分配])/g, "波動"], [/オーラ/g, "波動"]];
export function convertWorldview(text: string): string {
  let s = replaceWorldview(text);
  for (const [re, to] of WORLDVIEW_WORDS) s = s.replace(re, to);
  return s;
}

export type LedgerStatus = "active" | "dormant" | "pending";
export interface LedgerEntry {
  key: string;             // `${bankId}|${head}`
  bankId: string;
  head: string;
  text?: string;           // ユーザー追加の型だけ本文を持つ（コードの型は本文がコードにある）
  purpose?: string;        // 目的1行（必須）
  place?: string;          // 使う場所（必須）
  bans?: string;           // 禁止（必須）
  sourceQuote?: string;    // 出どころの原文抜粋（必須。言い換え不可）
  sourceNote?: string;     // 出どころの名前（元台本名／Threads等）
  nuance?: string;
  feeling?: string;        // 誘発する感情
  metric?: string;         // 効く指標
  metricKind?: "仮説" | "実測";
  status: LedgerStatus;
  manualStatus?: boolean;  // オーナーが手で状態を決めた（自動の休眠判定をしない）
  offered: number;         // 設計書の候補に上がった回数
  chosen: number;          // 設計書で選ばれた回数
  ownerRemoved: number;    // オーナーが「使わない」とした回数（連続）
  addedBy?: string;
  createdAt: string;
  updatedAt: string;
}

const KEY = "bank_ledger";

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try { const row = await prisma.appSetting.findUnique({ where: { key } }); return row?.value ? (JSON.parse(row.value) as T) : fallback; } catch { return fallback; }
}
async function writeJson(key: string, value: unknown): Promise<void> {
  const v = JSON.stringify(value);
  await prisma.appSetting.upsert({ where: { key }, update: { value: v }, create: { key, value: v } });
}

export const ledgerKey = (bankId: string, head: string) => `${bankId}|${head}`;

export async function loadLedger(): Promise<LedgerEntry[]> {
  const list = await readJson<LedgerEntry[]>(KEY, []);
  return Array.isArray(list) ? list.filter((e) => e && e.key && e.bankId && e.head) : [];
}
export async function saveLedger(list: LedgerEntry[]): Promise<void> { await writeJson(KEY, list.slice(0, 3000)); }

// 自動の休眠判定（手で状態を決めた型は触らない）
export function applyRetirement(e: LedgerEntry): LedgerEntry {
  if (e.manualStatus || e.status === "pending") return e;
  const dormant = (e.offered >= 3 && e.chosen === 0) || e.ownerRemoved >= 2;
  return dormant && e.status === "active" ? { ...e, status: "dormant" } : e;
}

export interface MergedItem { bankId: string; bankLabel: string; head: string; text: string; fromCode: boolean; entry?: LedgerEntry }

// コードのバンク＋台帳（ユーザー追加）を合わせた一覧。休眠・承認待ちも含めて返す（絞るのは呼び出し側）
export async function mergedBanks(): Promise<{ id: string; label: string; category: string; items: MergedItem[] }[]> {
  const ledger = (await loadLedger()).map(applyRetirement);
  const byKey = new Map(ledger.map((e) => [e.key, e]));
  const banks = getScriptBanks();
  const out = banks.map((b) => {
    const items: MergedItem[] = [];
    for (const it of b.items) {
      const head = bankItemHead(it);
      if (!head || items.some((x) => x.head === head)) continue;
      items.push({ bankId: b.id, bankLabel: b.label, head, text: it, fromCode: true, entry: byKey.get(ledgerKey(b.id, head)) });
    }
    for (const e of ledger) if (e.bankId === b.id && e.text && !items.some((x) => x.head === e.head)) items.push({ bankId: b.id, bankLabel: b.label, head: e.head, text: e.text, fromCode: false, entry: e });
    return { id: b.id, label: b.label, category: b.category, items };
  });
  return out;
}

// 統合候補（同じバンク内で本文がよく似ている2件。提示だけ）
export function mergeCandidates(banks: { id: string; label: string; items: MergedItem[] }[], threshold = 0.3): { bankId: string; bankLabel: string; a: string; b: string; score: number }[] {
  const out: { bankId: string; bankLabel: string; a: string; b: string; score: number }[] = [];
  for (const b of banks) {
    const items = b.items.filter((x) => (x.entry?.status || "active") !== "dormant");
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const s = calcSimilarity(items[i].text.slice(0, 400), items[j].text.slice(0, 400));
      if (s >= threshold) out.push({ bankId: b.id, bankLabel: b.label, a: items[i].head, b: items[j].head, score: Math.round(s * 100) });
    }
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 40);
}

// 設計書の候補に上がった／選ばれた、を記録する
export async function recordOffer(offeredKeys: string[], chosenKeys: string[]): Promise<void> {
  const list = await loadLedger();
  const byKey = new Map(list.map((e) => [e.key, e]));
  const now = new Date().toISOString();
  const ensure = (key: string): LedgerEntry => {
    const cur = byKey.get(key);
    if (cur) return cur;
    const [bankId, ...rest] = key.split("|");
    const e: LedgerEntry = { key, bankId, head: rest.join("|"), status: "active", offered: 0, chosen: 0, ownerRemoved: 0, createdAt: now, updatedAt: now };
    byKey.set(key, e); list.push(e); return e;
  };
  for (const k of new Set(offeredKeys)) { const e = ensure(k); e.offered += 1; e.updatedAt = now; }
  for (const k of new Set(chosenKeys)) { const e = ensure(k); e.chosen += 1; e.ownerRemoved = 0; e.updatedAt = now; }
  await saveLedger(list.map(applyRetirement));
}

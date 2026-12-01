// ===== 売上スナップ（SNS用の売上カード）共通ロジック =====

export interface SnapDay {
  date: string; // YYYY-MM-DD
  today: number; // 今日の売上
  month: number; // その月の総売上
  total: number; // 累計売上
}

export interface SnapData {
  name: string; // 表示名（店名・屋号）
  days: SnapDay[]; // 日付の降順
}

export const SNAP_NAME_KEY = "snap_display_name";
export const DOW = ["日", "月", "火", "水", "木", "金", "土"];

// ===== 日付 =====
export function toKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function todayKey(): string {
  return toKey(new Date());
}

export function isDateKey(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function dateParts(key: string): { y: number; m: number; d: number; dow: string } {
  const [y, m, d] = key.split("-").map(Number);
  return { y, m, d, dow: DOW[new Date(y, m - 1, d).getDay()] };
}

// カード右上の日付表記: 2026.12.01 (月)
export function formatCardDate(key: string): string {
  const { y, m, d, dow } = dateParts(key);
  return `${y}.${String(m).padStart(2, "0")}.${String(d).padStart(2, "0")} (${dow})`;
}

// 12/1(月)
export function formatShortDate(key: string): string {
  const { m, d, dow } = dateParts(key);
  return `${m}/${d}(${dow})`;
}

export function monthLabel(key: string): string {
  return `${dateParts(key).m}月の総売上`;
}

export function sameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

// ===== 金額 =====
// 入力を 0 以上の整数に変換する（全角数字・カンマ・「円」を許容）。解釈できない場合は NaN。
export function parseAmount(input: unknown): number {
  if (typeof input === "number") {
    return Number.isFinite(input) ? Math.round(Math.abs(input)) : NaN;
  }
  if (typeof input !== "string") return NaN;
  const normalized = input
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9]/g, "");
  if (!normalized) return NaN;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : NaN;
}

export function yen(n: number): string {
  return `¥${Math.max(0, Math.round(n)).toLocaleString("ja-JP")}`;
}

// 入力欄用のカンマ区切り（0 は空文字）
export function formatInput(n: number): string {
  return n ? n.toLocaleString("ja-JP") : "";
}

// ===== 金額の自動縮小 =====
// 金額文字列の見かけの横幅を em で概算する（tabular-nums の欧文フォント基準。
// 数字 0.62em、カンマ 0.30em、¥ 0.70em）。
export function amountWidthEm(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") w += 0.62;
    else if (ch === ",") w += 0.3;
    else if (ch === "¥") w += 0.7;
    else w += 0.65;
  }
  return w;
}

// 幅 availCqw に収まるフォントサイズ（cqw）を返す。桁が増えるほど小さくなり、
// 短いときは baseCqw を上限にする。
export function fitFontSize(text: string, baseCqw: number, availCqw: number): number {
  const w = amountWidthEm(text);
  if (w <= 0) return baseCqw;
  const fitted = (availCqw * 0.96) / w;
  return Math.round(Math.min(baseCqw, fitted) * 100) / 100;
}

// 新しい日付を選んだときの初期値。直前の記録から累計を引き継ぎ、同じ月なら総売上も引き継ぐ。
export function carryOver(days: SnapDay[], date: string): SnapDay {
  const prev = days
    .filter((d) => d.date < date)
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  return {
    date,
    today: 0,
    month: prev && sameMonth(prev.date, date) ? prev.month : 0,
    total: prev ? prev.total : 0,
  };
}

// 投稿用テキスト
export function shareText(name: string, day: SnapDay): string {
  const lines = [`【${formatShortDate(day.date)} 売上報告】`];
  if (name.trim()) lines[0] = `【${name.trim()} ${formatShortDate(day.date)} 売上報告】`;
  lines.push(`今日の売上：${yen(day.today)}`);
  lines.push(`${monthLabel(day.date)}：${yen(day.month)}`);
  lines.push(`累計売上：${yen(day.total)}`);
  return lines.join("\n");
}

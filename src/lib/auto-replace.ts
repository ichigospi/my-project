// 表記ルールの自動置換（段1）。語単位で機械的に直せるものだけを、生成・修正の出口で必ず通す。
// 対象: 別世界観の存在名→守護天使様／決め台詞の表記ゆれ／「高評価」→「グッドボタン」／数えの漢数字→算用数字／全角数字→半角。
// 助詞が崩れるような文単位の置換はしない（それは検知して票に出す）。何を何回置き換えたかは必ずログに残して画面に出す。
import type { ReplaceLogEntry } from "@/lib/project-store";
import { FOREIGN_WORLDVIEW } from "@/lib/worldview";
import { KANJI_COUNT_RE, toArabic } from "@/lib/qc-blacklist";

interface Rule { rule: string; re: RegExp; to: string | ((m: string, ...g: string[]) => string) }

const RULES: Rule[] = [
  ...FOREIGN_WORLDVIEW.map((f) => ({ rule: `世界観（${f.label}）`, re: f.re, to: f.replace })),
  { rule: "決め台詞", re: /最高の未来/g, to: "最幸の未来" },
  { rule: "決め台詞", re: /最幸の未来へ、?一歩/g, to: "最幸の未来へと、一歩" },
  { rule: "グッドボタン", re: /高評価ボタン/g, to: "グッドボタン" },
  { rule: "グッドボタン", re: /高評価/g, to: "グッドボタン" },
  { rule: "算用数字", re: KANJI_COUNT_RE, to: (m: string) => toArabic(m) },
  { rule: "半角数字", re: /[０-９]/g, to: (m: string) => String.fromCharCode(m.charCodeAt(0) - 0xfee0) },
];

export function applyNotationFixes(text: string): { text: string; log: ReplaceLogEntry[] } {
  let s = text || "";
  const log: ReplaceLogEntry[] = [];
  for (const r of RULES) {
    const counts = new Map<string, { to: string; n: number }>();
    s = s.replace(new RegExp(r.re.source, r.re.flags.includes("g") ? r.re.flags : r.re.flags + "g"), (...args: unknown[]) => {
      const m = String(args[0]);
      const groups = args.slice(1, -2).map((g) => (g == null ? "" : String(g)));
      const to = typeof r.to === "function" ? r.to(m, ...groups) : r.to.replace(/\$(\d)/g, (_x, d: string) => groups[Number(d) - 1] || "");
      if (to === m) return m;
      const cur = counts.get(m) || { to, n: 0 };
      cur.n += 1; counts.set(m, cur);
      return to;
    });
    for (const [from, v] of counts) log.push({ rule: r.rule, from, to: v.to, count: v.n });
  }
  // 最後の一文（固定）。文末にだけ効かせる
  const fixedEnd = s.replace(/以上、?\s*アリサでした[。！!]?(?=\s*$)/m, "以上、アリサでした！");
  if (fixedEnd !== s) { log.push({ rule: "最後の一文", from: "以上、アリサでした", to: "以上、アリサでした！", count: 1 }); s = fixedEnd; }
  return { text: s, log };
}

export function formatReplaceLog(log: ReplaceLogEntry[]): string {
  if (!log.length) return "";
  return log.map((e) => `${e.rule}: 「${e.from}」→「${e.to}」×${e.count}`).join("\n");
}

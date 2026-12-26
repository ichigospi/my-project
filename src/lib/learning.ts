// 学習係（段7）。合格台本の信号（維持率・コメント・LINE）とオーナーの修正を、区間→型に帰属させて集計する。
// 主信号＝維持率の落ち位置とオーナー修正率。LINEは副信号。10本未満では型別の結論を出さない（画面には「参考値」と出す）。
import type { ScriptProject, ProjectSignals } from "@/lib/project-store";
import { calcSimilarity } from "@/lib/similarity";

export const MIN_PROJECTS_FOR_TYPE_CONCLUSION = 10;

export function median(nums: number[]): number | null {
  const xs = nums.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : Math.round(((xs[m - 1] + xs[m]) / 2) * 100) / 100;
}

export interface SignalRow { id: string; title: string; publishedAt?: string; intro30?: number; avgViewPct?: number; dropAt?: number; commentRate?: number; lineRate?: number; views?: number }
export function signalRow(p: ScriptProject): SignalRow {
  const s: ProjectSignals = p.signals || {};
  const rate = (n?: number) => (s.views && typeof n === "number" ? Math.round((n / s.views) * 10000) / 100 : undefined);
  return { id: p.id, title: p.title, publishedAt: s.publishedAt, intro30: s.intro30, avgViewPct: s.avgViewPct, dropAt: s.dropAt, commentRate: rate(s.comments), lineRate: rate(s.lineAdds), views: s.views };
}

// 直近10本（信号が入っているもの）の中央値
export function signalMedians(projects: ScriptProject[]): { n: number; intro30: number | null; avgViewPct: number | null; commentRate: number | null; lineRate: number | null } {
  const rows = projects.filter((p) => p.signals && (p.signals.intro30 || p.signals.avgViewPct || p.signals.views)).slice(0, 10).map(signalRow);
  const pick = (k: keyof SignalRow) => rows.map((r) => r[k]).filter((v): v is number => typeof v === "number");
  return { n: rows.length, intro30: median(pick("intro30")), avgViewPct: median(pick("avgViewPct")), commentRate: median(pick("commentRate")), lineRate: median(pick("lineRate")) };
}

export interface TypeStat { head: string; uses: number; paras: number; changed: number; editRate: number | null; dropHits: number; dropChecked: number; projects: string[] }
// 型ごとの実測: 使った回数、その区間のオーナー修正率、維持率の落ち位置がその区間に入った回数
export function typeStats(projects: ScriptProject[]): TypeStat[] {
  const m = new Map<string, TypeStat>();
  for (const p of projects) {
    const drop = p.signals?.dropAt;
    for (const se of p.sectionEdits || []) {
      if (!se.typeHead) continue;
      const cur = m.get(se.typeHead) || { head: se.typeHead, uses: 0, paras: 0, changed: 0, editRate: null, dropHits: 0, dropChecked: 0, projects: [] };
      cur.uses += 1; cur.paras += se.paras; cur.changed += se.changed; cur.projects.push(p.title);
      if (typeof drop === "number") { cur.dropChecked += 1; if (drop >= se.fromPct && drop <= se.toPct) cur.dropHits += 1; }
      m.set(se.typeHead, cur);
    }
  }
  return Array.from(m.values()).map((t) => ({ ...t, editRate: t.paras ? Math.round((t.changed / t.paras) * 100) : null })).sort((a, b) => b.uses - a.uses);
}

// 修正率の高い区間（型に関係なく）: 書き手がいつも崩す場所
export function sectionStats(projects: ScriptProject[]): { section: string; uses: number; editRate: number | null; dropHits: number }[] {
  const m = new Map<string, { uses: number; paras: number; changed: number; dropHits: number }>();
  for (const p of projects) for (const se of p.sectionEdits || []) {
    const key = se.section.replace(/\d+枚目/, "N枚目");
    const cur = m.get(key) || { uses: 0, paras: 0, changed: 0, dropHits: 0 };
    cur.uses += 1; cur.paras += se.paras; cur.changed += se.changed;
    if (typeof p.signals?.dropAt === "number" && p.signals.dropAt >= se.fromPct && p.signals.dropAt <= se.toPct) cur.dropHits += 1;
    m.set(key, cur);
  }
  return Array.from(m.entries()).map(([section, s]) => ({ section, uses: s.uses, editRate: s.paras ? Math.round((s.changed / s.paras) * 100) : null, dropHits: s.dropHits })).sort((a, b) => (b.editRate || 0) - (a.editRate || 0));
}

export interface RepeatedRule { title: string; content: string; category: string; count: number; projects: string[] }
// 合格時の仕分けで「ルール」になった直しが、連続する2本で似ていたら自動でルール候補
export function repeatedRuleCandidates(projectsNewestFirst: ScriptProject[]): RepeatedRule[] {
  const seq = projectsNewestFirst.slice().reverse();
  const rules: { content: string; title: string; category: string; project: string; i: number }[] = [];
  seq.forEach((p, i) => { for (const it of p.editTriage?.items || []) if (it.kind === "ルール" && (it.ruleContent || it.after)) rules.push({ content: it.ruleContent || it.after, title: it.ruleTitle || `段落${it.index}の直し`, category: it.category || "その他", project: p.title, i }); });
  const out: RepeatedRule[] = [];
  for (let a = 0; a < rules.length; a++) for (let b = a + 1; b < rules.length; b++) {
    if (rules[a].i === rules[b].i || Math.abs(rules[a].i - rules[b].i) > 1) continue;
    const s = calcSimilarity(rules[a].content, rules[b].content);
    if (s < 0.35 && rules[a].title !== rules[b].title) continue;
    const hit = out.find((o) => o.title === rules[b].title || calcSimilarity(o.content, rules[b].content) >= 0.35);
    if (hit) { if (!hit.projects.includes(rules[b].project)) { hit.projects.push(rules[b].project); hit.count += 1; } }
    else out.push({ title: rules[b].title, content: rules[b].content, category: rules[b].category, count: 2, projects: [rules[a].project, rules[b].project] });
  }
  return out;
}

export function pendingVoiceCandidates(projects: ScriptProject[]): { project: string; projectId: string; slot: string; text: string; reason?: string }[] {
  const out: { project: string; projectId: string; slot: string; text: string; reason?: string }[] = [];
  for (const p of projects) for (const it of p.editTriage?.items || []) if (it.kind === "声" && !it.applied) out.push({ project: p.title, projectId: p.id, slot: it.slot || "言い当て", text: it.after, reason: it.reason });
  return out.slice(0, 20);
}

export function signalsDue(p: ScriptProject): "due" | "entered" | "none" {
  const s = p.signals;
  if (!s?.publishedAt) return "none";
  if (s.enteredAt) return "entered";
  return Date.now() - new Date(s.publishedAt).getTime() >= 7 * 24 * 3600 * 1000 ? "due" : "none";
}

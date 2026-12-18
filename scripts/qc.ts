#!/usr/bin/env tsx
// 台本の品質チェックをコマンドラインから回す（ツールと同じエンジンを使う）。
//
//   npm run qc -- 台本.txt                      機械判定だけ（ネット不要・キー不要）
//   npm run qc -- 台本.txt --recent=./approved  直近の合格台本フォルダを渡すと「前回の文の使い回し」も見る
//   npm run qc -- 台本.txt --ai                 動いているアプリのAI判定も合わせて回す（要: --url と --key か環境変数）
//   npm run qc -- 台本.txt --json               結果をJSONで出す
//
// 環境変数: QC_URL（既定 http://localhost:3000）、QC_AI_KEY（AIのAPIキー）、QC_AI_MODEL（例 gemini:gemini-2.5-pro）、
//           QC_COOKIE（アプリはログイン必須なので、ブラウザのセッションCookieをそのまま渡す。例 "next-auth.session-token=..."）
// 台本ファイルはリポジトリに入れないこと（ユーザーコンテンツ）。
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { runMechanicalChecks } from "../src/lib/qc-blacklist";
import { countCardReveals, getCardImagery } from "../src/lib/tarot-draw";
import type { QualityCheckItem } from "../src/lib/project-store";

type Opts = { files: string[]; json: boolean; ai: boolean; url: string; key: string; model: string; cookie: string; recent?: string; target?: number; min?: number };

function parseArgs(argv: string[]): Opts {
  const o: Opts = { files: [], json: false, ai: false, url: process.env.QC_URL || "http://localhost:3000", key: process.env.QC_AI_KEY || "", model: process.env.QC_AI_MODEL || "", cookie: process.env.QC_COOKIE || "" };
  for (const a of argv) {
    if (a === "--json") o.json = true;
    else if (a === "--ai") o.ai = true;
    else if (a.startsWith("--url=")) o.url = a.slice(6);
    else if (a.startsWith("--key=")) o.key = a.slice(6);
    else if (a.startsWith("--cookie=")) o.cookie = a.slice(9);
    else if (a.startsWith("--model=")) o.model = a.slice(8);
    else if (a.startsWith("--recent=")) o.recent = a.slice(9);
    else if (a.startsWith("--target=")) o.target = Number(a.slice(9));
    else if (a.startsWith("--min=")) o.min = Number(a.slice(6));
    else if (a.startsWith("-")) { console.error(`不明なオプション: ${a}`); process.exit(2); }
    else o.files.push(a);
  }
  return o;
}

function loadRecent(dir?: string): string[] {
  if (!dir) return [];
  const p = resolve(dir);
  if (!existsSync(p) || !statSync(p).isDirectory()) { console.error(`--recent のフォルダが見つかりません: ${p}`); process.exit(2); }
  return readdirSync(p).filter((f) => /\.(txt|md)$/i.test(f)).sort().slice(-3)
    .map((f) => readFileSync(join(p, f), "utf8"));
}

function group(items: QualityCheckItem[]) {
  return {
    fail: items.filter((i) => i.status === "fail"),
    warn: items.filter((i) => i.status === "warn"),
    track: items.filter((i) => (i.status as string) !== "fail" && (i.status as string) !== "warn" && (i.status as string) !== "pass"),
  };
}

function printItems(title: string, mark: string, items: QualityCheckItem[]) {
  if (items.length === 0) return;
  console.log(`\n■ ${title}（${items.length}）`);
  for (const it of items) {
    console.log(`${mark} ${it.name}`);
    if (it.comment) console.log(`    ${it.comment}`);
    if (it.suggestion) console.log(`    → ${it.suggestion}`);
  }
}

async function runAi(o: Opts, script: string, recent: string[]) {
  if (!o.key) { console.error("--ai にはAPIキーが必要です（--key= か QC_AI_KEY）"); process.exit(2); }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (o.cookie) headers.Cookie = o.cookie;
  const res = await fetch(`${o.url.replace(/\/$/, "")}/api/script/quality-check`, {
    method: "POST", headers,
    body: JSON.stringify({ script, aiApiKey: o.key, aiModel: o.model || undefined, recentScripts: recent, targetChars: o.target, minChars: o.min }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) { console.error("AI判定はログインが必要です。ブラウザでログインした状態のCookie（next-auth.session-token=...）を --cookie= か QC_COOKIE で渡してください"); return null; }
  if (!res.ok) { console.error(`AI判定の呼び出しに失敗: HTTP ${res.status} ${String(data.error || "")}`); return null; }
  return data;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.files.length === 0) { console.error("使い方: npm run qc -- 台本.txt [--recent=./approved] [--ai] [--json]"); process.exit(2); }
  const recent = loadRecent(o.recent);
  let exit = 0;
  for (const f of o.files) {
    const path = resolve(f);
    if (!existsSync(path)) { console.error(`ファイルがありません: ${path}`); exit = 2; continue; }
    const script = readFileSync(path, "utf8");
    const len = script.replace(/\s/g, "").length;
    const revealed = countCardReveals(script);
    const imagery = revealed.cards.map((name) => ({ name, img: getCardImagery(name) }));
    const mech = runMechanicalChecks(script, recent, { revealed, imagery });
    // 文字数（ツールと同じ基準）
    if (o.min && len < o.min) mech.push({ name: `文字数不足（最低${o.min.toLocaleString()}字）`, status: "fail", comment: `実測${len.toLocaleString()}字` });
    else if (len > 9000) mech.push({ name: "文字数超過（上限9,000字）", status: "fail", comment: `実測${len.toLocaleString()}字。タロット台本は9,000字を超えない設計`, suggestion: "重複している説明・比喩・言い当てを削る" });
    else if (o.target && len < Math.ceil(o.target * 0.8)) mech.push({ name: `文字数が目標の80%未満（目標${o.target.toLocaleString()}字）`, status: "fail", comment: `実測${len.toLocaleString()}字` });

    const g = group(mech);
    const verdict = g.fail.length > 0 ? "不合格" : "合格";
    if (g.fail.length > 0) exit = 1;

    let ai: Record<string, unknown> | null = null;
    if (o.ai) ai = await runAi(o, script, recent);

    if (o.json) {
      console.log(JSON.stringify({ file: f, chars: len, cards: revealed.cards, verdict, counts: { fail: g.fail.length, warn: g.warn.length, track: g.track.length }, mechanical: mech, ai }, null, 2));
      continue;
    }
    console.log(`\n==== ${f}`);
    console.log(`字数 ${len.toLocaleString()}　カード ${revealed.count}枚: ${revealed.cards.join("／") || "（検出なし）"}`);
    console.log(`判定（機械）: ${verdict}　必須修正 ${g.fail.length}／直せるなら ${g.warn.length}／参考 ${g.track.length}`);
    printItems("必須修正（致命・構成ルール・禁止事項）", "✗", g.fail);
    printItems("直せるなら", "△", g.warn);
    printItems("参考（使い回し管理）", "・", g.track);
    if (ai) {
      console.log(`\n■ AI判定　総合 ${String(ai.overallScore ?? "-")}点`);
      if (ai.topPriority) console.log(`最優先: ${String(ai.topPriority)}`);
      const cats = Array.isArray(ai.categories) ? (ai.categories as { name: string; passed?: boolean; items?: QualityCheckItem[] }[]) : [];
      for (const c of cats) {
        if (/機械判定/.test(c.name)) continue; // 機械判定は上に出したので省く
        const its = (c.items || []).filter((i) => i.status !== "pass");
        if (its.length === 0) continue;
        console.log(`\n[${c.name}]`);
        for (const it of its) console.log(`${it.status === "fail" ? "✗" : "△"} ${it.name}${it.comment ? `: ${it.comment}` : ""}${it.suggestion ? `\n    → ${it.suggestion}` : ""}`);
      }
    }
  }
  process.exit(exit);
}

main().catch((e) => { console.error(e); process.exit(2); });

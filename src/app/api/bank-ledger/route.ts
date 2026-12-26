import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { loadLedger, saveLedger, mergedBanks, mergeCandidates, ledgerKey, applyRetirement, convertWorldview, type LedgerEntry } from "@/lib/bank-ledger";

// 倉庫の台帳（段6）
// GET → { banks（コード＋台帳）, mergeCandidates }
// POST { action: "upsert", key, fields } / { action: "add", bankId, head, text, purpose, place, bans, sourceQuote, sourceNote, convert } /
//      { action: "setStatus", key, status } / { action: "ownerRemoved", key } / { action: "remove", key }（ユーザー追加の型だけ）

export async function GET() {
  try {
    const auth = await requireAuth();
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const banks = await mergedBanks();
    return NextResponse.json({ banks, mergeCandidates: mergeCandidates(banks) });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth("admin");
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const body = await request.json();
    const action = String(body.action || "");
    const list = await loadLedger();
    const now = new Date().toISOString();
    const find = (key: string) => list.find((e) => e.key === key);
    const ensure = (key: string, bankId: string, head: string): LedgerEntry => {
      const cur = find(key);
      if (cur) return cur;
      const e: LedgerEntry = { key, bankId, head, status: "active", offered: 0, chosen: 0, ownerRemoved: 0, createdAt: now, updatedAt: now };
      list.push(e); return e;
    };
    if (action === "upsert") {
      const key = String(body.key || "");
      const [bankId, ...rest] = key.split("|");
      if (!bankId || rest.length === 0) return NextResponse.json({ error: "key が不正です" }, { status: 400 });
      const e = ensure(key, bankId, rest.join("|"));
      const f = (body.fields || {}) as Partial<LedgerEntry>;
      for (const k of ["purpose", "place", "bans", "sourceQuote", "sourceNote", "nuance", "feeling", "metric"] as const) if (typeof f[k] === "string") e[k] = String(f[k]).slice(0, 600);
      if (f.metricKind === "仮説" || f.metricKind === "実測") e.metricKind = f.metricKind;
      e.updatedAt = now;
      await saveLedger(list);
      return NextResponse.json({ ok: true, entry: e });
    }
    if (action === "add") {
      const bankId = String(body.bankId || "");
      const rawHead = String(body.head || "").trim();
      const head = rawHead ? (rawHead.startsWith("【") ? rawHead : `【${rawHead.replace(/】$/, "")}】`) : "";
      let text = String(body.text || "").trim();
      if (!bankId || !head || !text) return NextResponse.json({ error: "バンク・型名・本文が必要です" }, { status: 400 });
      if (body.convert !== false) text = convertWorldview(text);
      if (!text.startsWith(head)) text = `${head}${text}`;
      const key = ledgerKey(bankId, head);
      if (find(key)) return NextResponse.json({ error: "同じ型名が既にあります" }, { status: 400 });
      const e: LedgerEntry = {
        key, bankId, head, text: text.slice(0, 1500), status: "pending", offered: 0, chosen: 0, ownerRemoved: 0, createdAt: now, updatedAt: now,
        purpose: String(body.purpose || "").slice(0, 300), place: String(body.place || "").slice(0, 120), bans: String(body.bans || "").slice(0, 300),
        sourceQuote: String(body.sourceQuote || "").slice(0, 600), sourceNote: String(body.sourceNote || "").slice(0, 120), addedBy: String(body.addedBy || "owner"),
      };
      list.push(e);
      await saveLedger(list);
      return NextResponse.json({ ok: true, entry: e });
    }
    if (action === "setStatus") {
      const key = String(body.key || ""); const status = String(body.status || "");
      const [bankId, ...rest] = key.split("|");
      if (!["active", "dormant", "pending"].includes(status) || !bankId) return NextResponse.json({ error: "不正です" }, { status: 400 });
      const e = ensure(key, bankId, rest.join("|"));
      e.status = status as LedgerEntry["status"]; e.manualStatus = true; e.updatedAt = now;
      if (status === "active") { e.ownerRemoved = 0; }
      await saveLedger(list);
      return NextResponse.json({ ok: true, entry: e });
    }
    if (action === "ownerRemoved") {
      const key = String(body.key || "");
      const [bankId, ...rest] = key.split("|");
      if (!bankId) return NextResponse.json({ error: "不正です" }, { status: 400 });
      const e = ensure(key, bankId, rest.join("|"));
      e.ownerRemoved += 1; e.updatedAt = now;
      const next = applyRetirement(e);
      Object.assign(e, next);
      await saveLedger(list);
      return NextResponse.json({ ok: true, entry: e });
    }
    if (action === "remove") {
      const key = String(body.key || "");
      const e = find(key);
      if (!e || !e.text) return NextResponse.json({ error: "ユーザー追加の型だけ消せます（コードの型は休眠に）" }, { status: 400 });
      await saveLedger(list.filter((x) => x.key !== key));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

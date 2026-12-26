"use client";

// 設計書（面A）のパネル。ライターはこれだけを読んで「この設計で生成する」を押す。
// オーナーは3点（主層／実文3つ／無料鑑定に進む理由の行）だけ確認し、機械フラグが赤のときだけ見る。
import { useEffect, useState } from "react";
import type { DesignSheet } from "@/lib/design-sheet";
import { formatDesignSheetForDiscussion, SHEET_FIXED_CONSTRAINTS, openingScore, sheetChosenOpening } from "@/lib/design-sheet";
import { QC_BLACKLIST } from "@/lib/qc-blacklist";

export default function DesignSheetPanel({ sheet, projectId, channelId, busy, error, canGenerate, cannotReason, stale, onGenerate, onChange, onWriterApprove, onOwnerApprove }: {
  sheet: DesignSheet | null;
  projectId: string;
  channelId: string;
  busy: boolean;
  error: string;
  canGenerate: boolean;
  cannotReason?: string;
  stale: boolean;            // 設計表・盗むポイントが変わった後（作り直しを促す）
  onGenerate: (note?: string) => void;
  onChange: (s: DesignSheet) => void;
  onWriterApprove: () => void;
  onOwnerApprove: () => void;
}) {
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [sideBOpen, setSideBOpen] = useState(false);
  const [sideB, setSideB] = useState<{ rules: { no: number; rule: string; bad: string; good: string; enabled: boolean }[]; samples: { slot: string; text: string }[] } | null>(null);
  const [note, setNote] = useState("");
  const [paste, setPaste] = useState("");
  const [copied, setCopied] = useState(false);
  const [writerReason, setWriterReason] = useState("");
  const [showReason, setShowReason] = useState(false);

  useEffect(() => {
    if (!sideBOpen || sideB) return;
    fetch(`/api/voice?channelId=${encodeURIComponent(channelId)}`).then((r) => r.json()).then((d) => { if (!d.error) setSideB({ rules: d.rules || [], samples: d.samples || [] }); }).catch(() => {});
  }, [sideBOpen, sideB, channelId]);

  const banWords = QC_BLACKLIST.filter((r) => r.level === "fail" && r.label).map((r) => r.label as string);
  const copyForDiscussion = () => {
    if (!sheet) return;
    navigator.clipboard.writeText(formatDesignSheetForDiscussion(sheet, { projectId, fixedConstraints: SHEET_FIXED_CONSTRAINTS, banWords }));
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  };

  const writerOk = !!sheet?.writerApprovedAt;
  const ownerOk = !!sheet?.ownerApprovedAt;
  const reds = (sheet?.flags || []).filter((f) => f.level === "red");
  const infos = (sheet?.flags || []).filter((f) => f.level === "info");
  const ownerReady = !!sheet && !!sheet.ownerChecks.layer && !!sheet.ownerChecks.lines && typeof sheet.ownerChecks.reasonRow === "number";
  const canWriterGo = !!sheet && (!sheet.needsOwner || ownerOk);
  const totalChars = (sheet?.timeline || []).reduce((n, r) => n + (r.chars || 0), 0);

  const slotCls = (s?: string) => s?.startsWith("必須") ? "bg-rose-100 text-rose-800" : s === "導線" ? "bg-emerald-100 text-emerald-800" : s === "盗む" ? "bg-violet-100 text-violet-800" : s === "自由" ? "bg-sky-100 text-sky-800" : "bg-gray-100 text-gray-600";

  return (
    <div className="rounded-2xl border-2 border-indigo-300 bg-indigo-50/40 p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <h3 className="text-lg font-bold text-indigo-900">📋 設計書（面A）</h3>
        {sheet && <span className="text-[11px] px-2 py-0.5 rounded-full bg-white border border-indigo-200 text-indigo-800">第{sheet.version}版・{new Date(sheet.createdAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>}
        {sheet && (sheet.needsOwner ? <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${ownerOk ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{ownerOk ? "オーナー確認済み" : `オーナー確認待ち（${reds.length ? `赤${reds.length}` : "条件に該当"}）`}</span> : <span className="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">オーナー確認なしで進める企画</span>)}
        {sheet && <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${writerOk ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-600"}`}>{writerOk ? "ライターOK済み" : "ライター確認待ち"}</span>}
        {stale && sheet && <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">設計表か盗むポイントが変わっています。作り直してください</span>}
        <div className="ml-auto flex gap-2">
          {sheet && <button onClick={copyForDiscussion} className="text-xs px-3 py-1.5 rounded-lg bg-gray-900 text-white hover:bg-gray-800">{copied ? "コピーしました" : "壁打ち用にコピー"}</button>}
          <button onClick={() => { if (!sheet || confirm("設計書を作り直しますか？（OKと確認は外れます）")) onGenerate(); }} disabled={busy || !canGenerate} title={cannotReason}
            className="text-xs px-3 py-1.5 rounded-lg border border-indigo-300 bg-white text-indigo-800 hover:bg-indigo-50 disabled:opacity-40">{busy ? "選抜係が作っています…" : sheet ? "作り直す" : "設計書を作る"}</button>
        </div>
      </div>
      <p className="text-sm text-indigo-900/80 mb-3">元台本の盗むポイント・カード設計表・抽選・声と型から、選抜係が「今回の1本」を1枚にまとめたものです。ライターはこれだけを読んで生成します。{!canGenerate && cannotReason ? ` ${cannotReason}` : ""}</p>
      {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-3">{error}</p>}
      {busy && !sheet && <p className="text-sm text-gray-500">候補を絞って、枠を埋めています…（1〜2分）</p>}

      {sheet && (
        <div className="space-y-4">
          {/* 1. 約束・層・カード */}
          <div className="rounded-xl bg-white border border-indigo-100 p-4">
            <p className="text-xs text-gray-500">タイトル{sheet.thumbText ? "／サムネ" : ""}</p>
            <p className="text-base font-bold text-gray-900">{sheet.title}{sheet.thumbText ? <span className="font-normal text-gray-600">／{sheet.thumbText}</span> : null}</p>
            <p className="text-xs text-gray-500 mt-2">この台本の約束</p>
            <p className="text-lg font-bold text-indigo-900">{sheet.promise}</p>
            <div className="grid md:grid-cols-2 gap-3 mt-3 text-sm">
              <div>
                <p className="text-xs text-gray-500">主層</p>
                <p className="font-bold">{sheet.mainLayer || "—"}</p>
                {sheet.otherLayers.length > 0 && <ul className="mt-1 text-xs text-gray-700 space-y-0.5">{sheet.otherLayers.map((l, i) => <li key={i}>・{l.layer}: {l.where}で、{l.how}</li>)}</ul>}
              </div>
              <div>
                <p className="text-xs text-gray-500">カード・字数</p>
                <p className="text-sm">{sheet.cardsNote || "設計表どおり"}／目標 約{sheet.targetChars.toLocaleString()}字（時系列の合計 {totalChars.toLocaleString()}字）</p>
              </div>
            </div>
          </div>

          {/* 2. 実文3つ */}
          <div className="rounded-xl bg-white border border-indigo-100 p-4">
            <p className="text-sm font-bold text-gray-800 mb-2">新しく書く実文3つ</p>
            <p className="text-xs text-gray-500 mb-1">冒頭1行目（3案から選ぶ）{sheet.sourceOpening ? <span className="ml-2 text-gray-400">元台本の1行目: 「{sheet.sourceOpening}」</span> : null}</p>
            <div className="space-y-1 mb-3">
              {sheet.openingOptions.map((o, i) => {
                const sc = openingScore(o);
                return (
                  <label key={i} className={`flex items-start gap-2 text-sm rounded-lg px-2 py-1.5 cursor-pointer ${sheet.openingChosen === i ? "bg-indigo-50 border border-indigo-200" : "border border-transparent hover:bg-gray-50"}`}>
                    <input type="radio" name={`op-${projectId}`} checked={sheet.openingChosen === i} onChange={() => onChange({ ...sheet, openingChosen: i })} className="mt-1 accent-indigo-600" />
                    <span className="flex-1">{o}</span>
                    <span className="text-[11px] text-gray-400 shrink-0" title={sc.notes.join("・") || "目安を満たしています"}>指標 {sc.score}/4</span>
                  </label>
                );
              })}
            </div>
            <div className="grid md:grid-cols-2 gap-3 text-sm">
              <div><p className="text-xs text-gray-500">言い当ての核の1文</p><p className="font-medium">{sheet.hitCore || "—"}</p></div>
              <div><p className="text-xs text-gray-500">CTA直前の1文（名指し）</p><p className="font-medium">{sheet.preCta || "—"}</p></div>
            </div>
          </div>

          {/* 3. 時系列 */}
          <div className="rounded-xl bg-white border border-indigo-100 p-4 overflow-x-auto">
            <p className="text-sm font-bold text-gray-800 mb-2">時系列（この順番・この分量。言うことは台詞で）</p>
            <table className="w-full text-sm border-collapse min-w-[720px]">
              <thead><tr className="text-[11px] text-gray-500 border-b border-gray-100"><th className="text-left py-1 pr-2 w-28">区間・字数</th><th className="text-left py-1 pr-2">台詞1文＋実文の抜粋</th><th className="text-left py-1 pr-2 w-44">見終わった心の声</th><th className="text-left py-1 w-40">枠・型・層</th></tr></thead>
              <tbody>
                {sheet.timeline.map((r, i) => (
                  <tr key={i} className={`border-b border-dashed border-gray-100 align-top ${sheet.ownerChecks.reasonRow === i ? "bg-amber-50" : ""}`}>
                    <td className="py-2 pr-2"><p className="font-bold text-gray-800">{i + 1}. {r.section}</p><p className="text-[11px] text-gray-500">約{r.chars}字・{r.role}</p></td>
                    <td className="py-2 pr-2">
                      <p className="text-gray-900">{r.say}{r.sayMode === "そのまま" && <span className="ml-1 text-[10px] px-1 rounded bg-gray-800 text-white align-middle">そのまま</span>}</p>
                      {r.sample && <p className="text-xs text-gray-600 mt-1 bg-gray-50 rounded px-2 py-1">実文（{r.sampleSource || "参考"}）: {r.sample}</p>}
                    </td>
                    <td className="py-2 pr-2 text-xs text-gray-700">「{r.feel}」</td>
                    <td className="py-2 text-[11px] space-y-0.5">
                      {r.slot && <span className={`inline-block px-1.5 py-0.5 rounded ${slotCls(r.slot)}`}>{r.slot}</span>}
                      {r.typeHead && <p className="text-gray-700">{r.typeHead}</p>}
                      {r.layer && <p className="text-gray-500">層: {r.layer}</p>}
                      {r.weakness ? <p className="text-gray-500">弱点{r.weakness}: {sheet.weaknesses.find((w) => w.no === r.weakness)?.text || ""}</p> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 4. 導線・禁止 */}
          <div className="grid md:grid-cols-2 gap-3">
            <div className="rounded-xl bg-white border border-indigo-100 p-4 text-sm space-y-1">
              <p className="font-bold text-gray-800 mb-1">導線（固定。順番: コメントの問い→放置リスク→お守りアート→無料鑑定→締め）</p>
              <p><span className="text-xs text-gray-500">グッドボタン・登録:</span> {sheet.funnel.goodButton || "—"}</p>
              <p><span className="text-xs text-gray-500">コメントの問い:</span> {sheet.funnel.commentQ || "—"}</p>
              <p><span className="text-xs text-gray-500">お守りアート:</span> {sheet.funnel.omamori || "—"}</p>
              <p><span className="text-xs text-gray-500">無料鑑定で視る2つ:</span> {sheet.funnel.unknowns.map((u, i) => `${i + 1}) ${u}`).join("　") || "—"}</p>
              <p><span className="text-xs text-gray-500">時期:</span> {sheet.funnel.timing || "—"}</p>
            </div>
            <div className="rounded-xl bg-white border border-indigo-100 p-4 text-sm">
              <p className="font-bold text-gray-800 mb-1">この回だけの禁止・注意</p>
              <ul className="text-xs text-gray-700 space-y-0.5">{sheet.bansThisTime.map((b, i) => <li key={i}>・{b}</li>)}{sheet.bansThisTime.length === 0 && <li className="text-rose-700">（空です。作り直すか、オーナーに確認してください）</li>}</ul>
              <p className="font-bold text-gray-800 mt-3 mb-1">提出前に自分で見る3点</p>
              <ul className="text-xs text-gray-700 space-y-0.5"><li>☐ 全体が、人が喋っている文になっているか（1度聞いて分かるか）</li><li>☐ 主層だけでなく、残りの層も拾えているか</li><li>☐ 盗むものが3つ残っているか（元台本の原文のままではない）</li></ul>
            </div>
          </div>

          {/* 面B（変わらないもの） */}
          <div className="rounded-xl bg-white border border-gray-200">
            <button onClick={() => setSideBOpen((v) => !v)} className="w-full text-left px-4 py-2 text-sm font-bold text-gray-800">{sideBOpen ? "▲" : "▼"} 面B（文の形のルール・声の見本。毎回同じ）</button>
            {sideBOpen && (
              <div className="px-4 pb-3 text-xs text-gray-700 space-y-2">
                {!sideB && <p className="text-gray-400">読み込み中…</p>}
                {sideB && sideB.rules.filter((r) => r.enabled).map((r) => <p key={r.no}><b>{r.no}.</b> {r.rule}<br /><span className="text-rose-700">× {r.bad}</span><br /><span className="text-emerald-700">○ {r.good}</span></p>)}
                {sideB && sideB.samples.length > 0 && <div className="pt-2 border-t border-gray-100">{sideB.samples.map((s) => <p key={s.slot}><b>【{s.slot}の声】</b> {s.text}</p>)}</div>}
                {sideB && sideB.samples.length === 0 && <p className="text-gray-400">声の見本はまだ採用されていません（「声と型」ページで採用できます）</p>}
              </div>
            )}
          </div>

          {/* ライターの操作 */}
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={onWriterApprove} disabled={writerOk || !canWriterGo || stale} title={!canWriterGo ? "オーナーの確認待ちです" : undefined}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white font-bold hover:bg-indigo-700 disabled:opacity-40">{writerOk ? "✓ この設計で進めています" : "この設計で生成する（OK）"}</button>
            {!canWriterGo && !ownerOk && <span className="text-sm text-amber-800">オーナーの3点確認が終わると押せます</span>}
            <button onClick={() => setShowReason((v) => !v)} className="text-sm px-3 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50">この設計では書けない</button>
            {showReason && (
              <div className="w-full flex gap-2">
                <input value={writerReason} onChange={(e) => setWriterReason(e.target.value)} placeholder="理由を1行（例: 2枚目の台詞が主層に合わない）" className="flex-1 text-sm px-3 py-2 rounded-lg border border-gray-200" />
                <button onClick={() => { if (writerReason.trim()) { onGenerate(`ライターから: ${writerReason.trim()}`); setWriterReason(""); setShowReason(false); } }} disabled={busy} className="text-sm px-3 py-2 rounded-lg bg-gray-900 text-white disabled:opacity-40">選抜係に戻す</button>
              </div>
            )}
          </div>

          {/* オーナー欄 */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/60">
            <button onClick={() => setOwnerOpen((v) => !v)} className="w-full flex items-center gap-2 px-4 py-2 text-left">
              <span className="text-sm font-bold text-amber-900">{ownerOpen ? "▲" : "▼"} オーナーの確認（3点）と壁打ち</span>
              {reds.length > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold">赤{reds.length}</span>}
              {infos.length > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">注意{infos.length}</span>}
              {ownerOk && <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">確認済み</span>}
            </button>
            {ownerOpen && (
              <div className="px-4 pb-4 space-y-3">
                {(reds.length > 0 || infos.length > 0) && (
                  <ul className="text-xs space-y-1">
                    {reds.map((f, i) => <li key={`r${i}`} className="text-rose-800">🔴 {f.kind}: {f.message}</li>)}
                    {infos.map((f, i) => <li key={`i${i}`} className="text-amber-800">🟡 {f.kind}: {f.message}</li>)}
                  </ul>
                )}
                <div className="space-y-1.5 text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={!!sheet.ownerChecks.layer} onChange={(e) => onChange({ ...sheet, ownerChecks: { ...sheet.ownerChecks, layer: e.target.checked } })} className="accent-amber-600" />① 主層の寄せ先でよい（{sheet.mainLayer || "—"}）</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={!!sheet.ownerChecks.lines} onChange={(e) => onChange({ ...sheet, ownerChecks: { ...sheet.ownerChecks, lines: e.target.checked } })} className="accent-amber-600" />② 実文3つ（冒頭1行目「{sheetChosenOpening(sheet).slice(0, 30)}…」・言い当ての核・CTA直前）が元台本に勝っている</label>
                  <label className="flex items-center gap-2">③ 無料鑑定を申し込みたくなる理由がある行:
                    <select value={typeof sheet.ownerChecks.reasonRow === "number" ? sheet.ownerChecks.reasonRow : ""} onChange={(e) => onChange({ ...sheet, ownerChecks: { ...sheet.ownerChecks, reasonRow: e.target.value === "" ? undefined : Number(e.target.value) } })} className="text-sm px-2 py-1 rounded border border-amber-200 bg-white">
                      <option value="">選ぶ</option>
                      {sheet.timeline.map((r, i) => <option key={i} value={i}>{i + 1}. {r.section}</option>)}
                    </select>
                  </label>
                </div>
                {sheet.timeline.some((r) => r.typeHead) && (
                  <div className="text-xs">
                    <p className="text-amber-900 mb-1">今回使う型（「使わない」を押すと倉庫に記録され、2回続くと休眠。下の「直す」で作り直してください）</p>
                    <div className="flex flex-wrap gap-1.5">
                      {sheet.timeline.filter((r) => r.typeHead).map((r, i) => (
                        <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-amber-200">
                          <span>{r.typeHead}</span>
                          <button onClick={async () => { if (!confirm(`型「${r.typeHead}」を今回は使わない、と倉庫に記録しますか？`)) return; await fetch("/api/bank-ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "ownerRemoved", key: `${r.bankId || ""}|${r.typeHead}` }) }).catch(() => {}); setNote((n) => (n ? `${n}／` : "") + `型「${r.typeHead}」は使わない（別の型に）`); }}
                            className="text-amber-700 hover:text-rose-700" title="この型は使わない">✕</button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap gap-2 items-center">
                  <button onClick={onOwnerApprove} disabled={!ownerReady || ownerOk} className="px-3 py-2 rounded-lg bg-amber-600 text-white text-sm font-bold disabled:opacity-40">{ownerOk ? "確認済み" : "3点OK（ライターに渡す）"}</button>
                  <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="直す点を1行（選抜係に戻す）" className="flex-1 min-w-[240px] text-sm px-3 py-2 rounded-lg border border-amber-200 bg-white" />
                  <button onClick={() => { if (note.trim()) { onGenerate(`オーナーから: ${note.trim()}`); setNote(""); } }} disabled={busy || !note.trim()} className="px-3 py-2 rounded-lg border border-amber-300 bg-white text-amber-900 text-sm disabled:opacity-40">直す（選抜係に戻す）</button>
                </div>
                <div>
                  <p className="text-xs text-amber-900 mb-1">壁打ちの貼り戻し（外のAIの回答をそのまま貼る。選抜係が項目に仕分けて反映した版を作ります）</p>
                  <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={3} className="w-full text-sm px-3 py-2 rounded-lg border border-amber-200 bg-white" placeholder="例: 時系列3: 言い当てを『既読のまま…』に。導線:お守りアート: 役割が広がっているので『流れを維持する』だけに。" />
                  <button onClick={() => { if (paste.trim()) { onGenerate(`壁打ちの貼り戻し（採用するものだけ反映。固定の制約に触れる提案は捨てる）:\n${paste.trim()}`); setPaste(""); } }} disabled={busy || !paste.trim()} className="mt-1 px-3 py-2 rounded-lg bg-gray-900 text-white text-sm disabled:opacity-40">反映して作り直す</button>
                </div>
                {(sheet.doubts.length > 0 || sheet.strengths.length > 0 || sheet.dropped.length > 0) && (
                  <details className="text-xs text-gray-700">
                    <summary className="cursor-pointer font-bold">選抜係のメモ（迷った点・勝つ点・落とした候補）</summary>
                    {sheet.doubts.map((d, i) => <p key={`d${i}`} className="mt-1">迷い{i + 1}: {d.q}<br />→ 案: {d.pick}</p>)}
                    {sheet.strengths.length > 0 && <p className="mt-1">勝つ点: {sheet.strengths.join("／")}</p>}
                    {sheet.weaknesses.length > 0 && <p className="mt-1">元台本の弱点: {sheet.weaknesses.map((w) => `${w.no}. ${w.text}`).join("／")}</p>}
                    {sheet.dropped.length > 0 && <p className="mt-1">落とした候補: {sheet.dropped.map((d) => `${d.head}（${d.why}）`).join("／")}</p>}
                  </details>
                )}
                {sheet.notes.length > 0 && <p className="text-[11px] text-gray-500">履歴: {sheet.notes.map((n) => `${new Date(n.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} ${n.by}「${n.note.slice(0, 60)}」`).join(" ／ ")}</p>}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

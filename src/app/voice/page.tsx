"use client";

// 声と型（面B＝変わらないもの）。段2の下準備:
// A. 文の形を変えるルール（約10項目、悪い例→良い例つき。書き手が書く前に読む）
// B. 声の見本（冒頭・言い当て・アドバイス・CTAの4枠。合格台本からAIが候補を出し、オーナーが採用。差し替え制）
// C. 合格台本の型タグ付け（どの段落にどの型が使われたか。設計書の実文と「初めて使う型」の判定に使う）
import { useEffect, useMemo, useState } from "react";
import { useChannel } from "@/lib/channel-context";
import { getApiKey } from "@/lib/channel-store";
import { getAiModel } from "@/lib/ai-model";
import { pullSharedSettings, pushSharedSettings } from "@/lib/shared-sync";
import { getProjectsByChannel, saveProject, type ScriptProject } from "@/lib/project-store";
import { VOICE_SLOTS, formatSideBForPrompt, type FormRule, type VoiceSample, type VoiceSlot, type TypeTag } from "@/lib/voice-types";
import type { VoiceCandidate } from "@/app/api/script/voice-candidates/route";
import { signalRow, signalMedians, typeStats, sectionStats, repeatedRuleCandidates, pendingVoiceCandidates, signalsDue, MIN_PROJECTS_FOR_TYPE_CONCLUSION } from "@/lib/learning";
import { addPattern } from "@/lib/pattern-store";

const approvedText = (p: ScriptProject) => p.reviewedScript || p.submittedScript || p.generatedScript || "";

export default function VoicePage() {
  const { activeChannel } = useChannel();
  const channelId = activeChannel?.id || "";
  const [rules, setRules] = useState<FormRule[]>([]);
  const [samples, setSamples] = useState<VoiceSample[]>([]);
  const [projects, setProjects] = useState<ScriptProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const reloadProjects = () => setProjects(getProjectsByChannel(channelId).filter((p) => p.scriptReviewStatus === "approved" && approvedText(p))
    .sort((a, b) => (b.approvedAt || b.updatedAt || "").localeCompare(a.approvedAt || a.updatedAt || "")));

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        await pullSharedSettings();
        const r = await fetch(`/api/voice?channelId=${encodeURIComponent(channelId)}`);
        const d = await r.json();
        if (!alive) return;
        if (d.error) setErr(d.error);
        setRules(Array.isArray(d.rules) ? d.rules : []);
        setSamples(Array.isArray(d.samples) ? d.samples : []);
        reloadProjects();
      } catch { if (alive) setErr("読み込みに失敗しました"); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId]);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId, ...body }) });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    return d;
  };
  const flash = (s: string) => { setMsg(s); setTimeout(() => setMsg(""), 2500); };

  // ---- A. ルール
  const [rulesDirty, setRulesDirty] = useState(false);
  const editRule = (id: string, patch: Partial<FormRule>) => { setRules((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r))); setRulesDirty(true); };
  const addRule = () => { setRules((rs) => [...rs, { id: `fr${Date.now()}`, no: rs.length + 1, rule: "", bad: "", good: "", enabled: true }]); setRulesDirty(true); };
  const removeRule = (id: string) => { if (!confirm("このルールを消しますか？")) return; setRules((rs) => rs.filter((r) => r.id !== id).map((r, i) => ({ ...r, no: i + 1 }))); setRulesDirty(true); };
  const saveRules = async () => {
    try { const d = await post({ action: "saveRules", rules }); setRules(d.rules); setRulesDirty(false); flash("ルールを保存しました"); }
    catch (e) { setErr(e instanceof Error ? e.message : "保存に失敗"); }
  };
  const resetRules = async () => {
    if (!confirm("初期値（アリサの11項目）に戻しますか？今の編集は消えます")) return;
    try { const d = await post({ action: "resetRules" }); setRules(d.rules); setRulesDirty(false); flash("初期値に戻しました"); }
    catch (e) { setErr(e instanceof Error ? e.message : "失敗"); }
  };

  // ---- B. 声の見本
  const [cands, setCands] = useState<VoiceCandidate[]>([]);
  const [candBusy, setCandBusy] = useState(false);
  const [manual, setManual] = useState<{ slot: VoiceSlot; text: string }>({ slot: "冒頭", text: "" });
  const runCandidates = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setErr("AI APIキーを設定してください"); return; }
    if (projects.length === 0) { setErr("合格した台本がありません"); return; }
    setCandBusy(true); setErr("");
    try {
      const r = await fetch("/api/script/voice-candidates", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiApiKey, aiModel: getAiModel("check"), scripts: projects.slice(0, 5).map((p) => ({ id: p.id, title: p.title, text: approvedText(p) })) }) });
      const d = await r.json();
      if (d.error) { setErr(d.error); return; }
      setCands(Array.isArray(d.candidates) ? d.candidates : []);
      if (!d.candidates?.length) flash("候補が見つかりませんでした");
    } catch { setErr("候補の抽出に失敗しました"); }
    finally { setCandBusy(false); }
  };
  const adopt = async (s: { slot: VoiceSlot; text: string; projectId?: string; projectTitle?: string }) => {
    try { const d = await post({ action: "adoptSample", sample: s }); setSamples(d.samples); flash(`「${s.slot}の声」を採用しました`); }
    catch (e) { setErr(e instanceof Error ? e.message : "採用に失敗"); }
  };
  const removeSample = async (slot: VoiceSlot) => {
    try { const d = await post({ action: "removeSample", slot }); setSamples(d.samples); }
    catch (e) { setErr(e instanceof Error ? e.message : "失敗"); }
  };

  // ---- C. 型タグ付け
  const [tagBusy, setTagBusy] = useState<string>("");
  const [openProj, setOpenProj] = useState<string | null>(null);
  const tagOne = async (p: ScriptProject) => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setErr("AI APIキーを設定してください"); return false; }
    const r = await fetch("/api/script/tag-types", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ script: approvedText(p), aiApiKey, aiModel: getAiModel("check") }) });
    const d = await r.json();
    if (d.error) { setErr(`${p.title}: ${d.error}`); return false; }
    saveProject({ ...p, typeTags: d.tags as TypeTag[], typeTagsAt: new Date().toISOString() });
    return true;
  };
  const tagAllMissing = async () => {
    const targets = projects.filter((p) => !p.typeTagsAt);
    if (targets.length === 0) { flash("未実施の台本はありません"); return; }
    setErr("");
    for (const p of targets) {
      setTagBusy(`${p.title} を読んでいます…（残り${targets.length - targets.indexOf(p)}本）`);
      await tagOne(p);
      reloadProjects();
    }
    setTagBusy("");
    void pushSharedSettings();
    flash("型タグ付けが終わりました");
  };
  const retag = async (p: ScriptProject) => { setTagBusy(`${p.title} を読み直しています…`); await tagOne(p); reloadProjects(); setTagBusy(""); void pushSharedSettings(); };
  const toggleConfirm = (p: ScriptProject, idx: number) => {
    const tags = (p.typeTags || []).map((t, i) => (i === idx ? { ...t, confirmed: !t.confirmed } : t));
    saveProject({ ...p, typeTags: tags }); reloadProjects();
  };
  const dropTag = (p: ScriptProject, idx: number) => {
    const tags = (p.typeTags || []).filter((_, i) => i !== idx);
    saveProject({ ...p, typeTags: tags }); reloadProjects();
  };
  const confirmAll = (p: ScriptProject) => { saveProject({ ...p, typeTags: (p.typeTags || []).map((t) => ({ ...t, confirmed: true })) }); reloadProjects(); void pushSharedSettings(); };

  // 型ごとの実文（全合格台本を横断）
  const byType = useMemo(() => {
    const m = new Map<string, { bankLabel: string; itemHead: string; uses: { title: string; quote: string; confirmed?: boolean }[] }>();
    for (const p of projects) for (const t of p.typeTags || []) {
      const k = `${t.bankId}|${t.itemHead}`;
      const cur = m.get(k) || { bankLabel: t.bankLabel, itemHead: t.itemHead, uses: [] };
      cur.uses.push({ title: p.title, quote: t.quote, confirmed: t.confirmed });
      m.set(k, cur);
    }
    return Array.from(m.values()).sort((a, b) => b.uses.length - a.uses.length || a.bankLabel.localeCompare(b.bankLabel));
  }, [projects]);

  const sideB = useMemo(() => formatSideBForPrompt(rules, samples), [rules, samples]);

  if (!channelId) return <div className="p-6 text-sm text-gray-500">チャンネルを選んでください。</div>;

  return (
    <div className="p-6 max-w-5xl">
      <h1 className="text-2xl font-bold mb-1">声と型（面B＝変わらないもの）</h1>
      <p className="text-sm text-gray-500 mb-4">書き手が毎回読む「文の形を変えるルール」と「声の見本」、そして合格台本の型タグ。設計書（段3）はここから実文を引きます。</p>
      {err && <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err} <button onClick={() => setErr("")} className="ml-2 underline">閉じる</button></p>}
      {msg && <p className="mb-3 text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2">{msg}</p>}
      {loading && <p className="text-sm text-gray-400">読み込み中…</p>}

      {/* A. ルール */}
      <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5">
        <div className="flex items-center gap-3 mb-2">
          <h2 className="text-lg font-bold">A. 文の形を変えるルール（{rules.filter((r) => r.enabled).length}項目）</h2>
          <span className="text-xs text-gray-500">表記のルール（禁止語・算用数字・日付・固定句）は機械が直すので、ここには入れない</span>
          <div className="ml-auto flex gap-2">
            <button onClick={addRule} className="text-xs px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50">＋追加</button>
            <button onClick={resetRules} className="text-xs px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50">初期値に戻す</button>
            <button onClick={saveRules} disabled={!rulesDirty} className="text-xs px-3 py-1.5 rounded-lg bg-accent text-white disabled:opacity-40">保存</button>
          </div>
        </div>
        <div className="space-y-2">
          {rules.sort((a, b) => a.no - b.no).map((r) => (
            <div key={r.id} className={`rounded-xl border p-3 ${r.enabled ? "border-gray-200" : "border-gray-100 bg-gray-50 opacity-60"}`}>
              <div className="flex items-start gap-2">
                <span className="text-sm font-bold text-gray-500 w-6 shrink-0 pt-1.5">{r.no}</span>
                <textarea value={r.rule} onChange={(e) => editRule(r.id, { rule: e.target.value })} rows={2} className="flex-1 text-sm px-2 py-1 rounded border border-gray-200 leading-relaxed" placeholder="守ること（1〜2文）" />
                <label className="text-xs flex items-center gap-1 pt-1.5 shrink-0"><input type="checkbox" checked={r.enabled} onChange={(e) => editRule(r.id, { enabled: e.target.checked })} />使う</label>
                <button onClick={() => removeRule(r.id)} className="text-xs text-gray-400 hover:text-red-600 pt-1.5">×</button>
              </div>
              <div className="grid md:grid-cols-2 gap-2 mt-1.5 ml-8">
                <label className="text-xs text-rose-700">× 悪い例<input value={r.bad} onChange={(e) => editRule(r.id, { bad: e.target.value })} className="mt-0.5 w-full text-sm px-2 py-1 rounded border border-rose-200 bg-rose-50/40" /></label>
                <label className="text-xs text-emerald-700">○ 良い例<input value={r.good} onChange={(e) => editRule(r.id, { good: e.target.value })} className="mt-0.5 w-full text-sm px-2 py-1 rounded border border-emerald-200 bg-emerald-50/40" /></label>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* B. 声の見本 */}
      <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5">
        <div className="flex items-center gap-3 mb-2">
          <h2 className="text-lg font-bold">B. 声の見本（4枠・各1本・差し替え制）</h2>
          <span className="text-xs text-gray-500">ルールではなく「この人が喋っている」段落。合格台本からAIが候補を出し、あなたが採用します</span>
          <button onClick={runCandidates} disabled={candBusy || projects.length === 0} className="ml-auto text-xs px-3 py-1.5 rounded-lg bg-accent text-white disabled:opacity-40">{candBusy ? "読んでいます…" : `合格台本${Math.min(5, projects.length)}本から候補を出す`}</button>
        </div>
        <div className="grid md:grid-cols-2 gap-3 mb-4">
          {VOICE_SLOTS.map((slot) => {
            const s = samples.find((x) => x.slot === slot);
            const cs = cands.filter((c) => c.slot === slot);
            return (
              <div key={slot} className="rounded-xl border border-gray-200 p-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <span className="text-sm font-bold">【{slot}の声】</span>
                  {s ? <span className="text-[11px] text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">採用中{s.projectTitle ? `・${s.projectTitle}` : ""}</span> : <span className="text-[11px] text-gray-400">未採用</span>}
                  {s && <button onClick={() => removeSample(slot)} className="ml-auto text-xs text-gray-400 hover:text-red-600">外す</button>}
                </div>
                {s && <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed bg-gray-50 rounded-lg p-2">{s.text}</p>}
                {cs.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    <p className="text-[11px] text-gray-500">候補</p>
                    {cs.map((c, i) => (
                      <div key={i} className="rounded-lg border border-dashed border-gray-200 p-2">
                        <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed">{c.text}</p>
                        <p className="text-[11px] text-gray-500 mt-1">{c.projectTitle}｜{c.why}</p>
                        <button onClick={() => adopt({ slot, text: c.text, projectId: c.projectId, projectTitle: c.projectTitle })} className="mt-1 text-xs px-2.5 py-1 rounded-lg border border-emerald-300 text-emerald-800 bg-emerald-50 hover:bg-emerald-100">この段落を採用</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
          <p className="text-xs text-gray-600 mb-1">手で入れる（合格台本の段落をそのまま貼る）</p>
          <div className="flex gap-2 items-start">
            <select value={manual.slot} onChange={(e) => setManual({ ...manual, slot: e.target.value as VoiceSlot })} className="text-sm px-2 py-1.5 rounded border border-gray-200 bg-white">
              {VOICE_SLOTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <textarea value={manual.text} onChange={(e) => setManual({ ...manual, text: e.target.value })} rows={2} className="flex-1 text-sm px-2 py-1.5 rounded border border-gray-200" placeholder="段落を貼る" />
            <button onClick={() => { if (manual.text.trim()) { void adopt({ slot: manual.slot, text: manual.text.trim() }); setManual({ ...manual, text: "" }); } }} className="text-xs px-3 py-1.5 rounded-lg bg-accent text-white">採用</button>
          </div>
        </div>
      </section>

      {/* C. 型タグ付け */}
      <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5">
        <div className="flex items-center gap-3 mb-2">
          <h2 className="text-lg font-bold">C. 合格台本の型タグ付け（{projects.filter((p) => p.typeTagsAt).length}/{projects.length}本）</h2>
          <span className="text-xs text-gray-500">どの段落にどの型が使われたか。設計書の「型ごとの実文」と「初めて使う型」の判定に使う</span>
          <button onClick={tagAllMissing} disabled={!!tagBusy || projects.length === 0} className="ml-auto text-xs px-3 py-1.5 rounded-lg bg-accent text-white disabled:opacity-40">{tagBusy ? "実行中…" : "未実施をまとめて実行"}</button>
        </div>
        {tagBusy && <p className="text-xs text-gray-500 mb-2">{tagBusy}</p>}
        {projects.length === 0 && <p className="text-sm text-gray-400">このチャンネルで合格した台本がまだありません。</p>}
        <div className="space-y-2">
          {projects.map((p) => {
            const tags = p.typeTags || [];
            const nConf = tags.filter((t) => t.confirmed).length;
            const open = openProj === p.id;
            return (
              <div key={p.id} className="rounded-xl border border-gray-200">
                <button onClick={() => setOpenProj(open ? null : p.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left">
                  <span className="text-sm font-medium text-gray-800 truncate">{p.title}</span>
                  <span className="text-[11px] text-gray-500">{p.approvedAt ? new Date(p.approvedAt).toLocaleDateString("ja-JP") : ""}</span>
                  <span className={`ml-auto text-[11px] px-1.5 py-0.5 rounded ${!p.typeTagsAt ? "bg-gray-100 text-gray-500" : nConf === tags.length ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                    {!p.typeTagsAt ? "未実施" : `型${tags.length}件・確認${nConf}`}
                  </span>
                  <span className="text-xs text-gray-400">{open ? "▲" : "▼"}</span>
                </button>
                {open && (
                  <div className="px-3 pb-3">
                    <div className="flex gap-2 mb-2">
                      <button onClick={() => retag(p)} disabled={!!tagBusy} className="text-xs px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">{p.typeTagsAt ? "読み直す" : "型タグを付ける"}</button>
                      {tags.length > 0 && nConf < tags.length && <button onClick={() => confirmAll(p)} className="text-xs px-2.5 py-1 rounded-lg border border-emerald-300 text-emerald-800 bg-emerald-50">全部を確認済みにする</button>}
                    </div>
                    {tags.length === 0 && p.typeTagsAt && <p className="text-xs text-gray-400">はっきり当てはまる型が見つかりませんでした。</p>}
                    <div className="space-y-1">
                      {tags.map((t, i) => (
                        <div key={i} className="flex items-start gap-2 text-sm">
                          <input type="checkbox" checked={!!t.confirmed} onChange={() => toggleConfirm(p, i)} className="mt-1 accent-emerald-600" title="確認した" />
                          <span className="text-[11px] text-gray-500 w-10 shrink-0 pt-0.5">段落{t.paragraph}</span>
                          <div className="flex-1 min-w-0">
                            <span className="font-medium text-gray-800">{t.itemHead}</span>
                            <span className="text-[11px] text-gray-500 ml-1">（{t.bankLabel}・{Math.round(t.confidence * 100)}%）</span>
                            <p className="text-xs text-gray-600">「{t.quote}」</p>
                          </div>
                          <button onClick={() => dropTag(p, i)} className="text-xs text-gray-400 hover:text-red-600" title="この型ではない">×</button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {byType.length > 0 && (
          <div className="mt-4">
            <h3 className="text-sm font-bold text-gray-800 mb-1">型ごとの実文（合格台本を横断・{byType.length}型）</h3>
            <div className="max-h-[420px] overflow-y-auto rounded-xl border border-gray-100">
              {byType.map((g) => (
                <div key={`${g.bankLabel}|${g.itemHead}`} className="px-3 py-2 border-b border-dashed border-gray-100 last:border-0">
                  <p className="text-sm"><span className="font-medium text-gray-800">{g.itemHead}</span> <span className="text-[11px] text-gray-500">{g.bankLabel}・{g.uses.length}回</span></p>
                  {g.uses.slice(0, 3).map((u, i) => <p key={i} className="text-xs text-gray-600 ml-2">「{u.quote}」<span className="text-gray-400">（{u.title}{u.confirmed ? "・確認済" : ""}）</span></p>)}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* D. 倉庫 */}
      <WarehouseSection />

      {/* E. 学習 */}
      <LearningSection projects={projects} channelId={channelId} onAdopted={(s) => setSamples(s)} />

      {/* 書き手に渡る形 */}
      <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5">
        <div className="flex items-center gap-3 mb-2">
          <h2 className="text-lg font-bold">書き手に渡る形（面B・プレビュー）</h2>
          <button onClick={() => navigator.clipboard.writeText(sideB)} className="ml-auto text-xs px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50">コピー</button>
        </div>
        <pre className="text-xs text-gray-700 whitespace-pre-wrap leading-relaxed bg-gray-50 rounded-xl p-3 max-h-[360px] overflow-y-auto">{sideB}</pre>
      </section>
    </div>
  );
}

// D. 倉庫（段6）。コードの型＋台帳。1件ごとに必須4項目（出どころ・場所・目的・禁止）、状態（使う／休眠／承認待ち）、回数。統合候補は提示だけ。
type WItem = { bankId: string; bankLabel: string; head: string; text: string; fromCode: boolean; entry?: { key: string; status: "active" | "dormant" | "pending"; purpose?: string; place?: string; bans?: string; sourceQuote?: string; sourceNote?: string; offered: number; chosen: number; ownerRemoved: number; text?: string } };
type WBank = { id: string; label: string; category: string; items: WItem[] };
function WarehouseSection() {
  const [banks, setBanks] = useState<WBank[]>([]);
  const [merges, setMerges] = useState<{ bankId: string; bankLabel: string; a: string; b: string; score: number }[]>([]);
  const [openBank, setOpenBank] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ key: string; purpose: string; place: string; bans: string; sourceQuote: string; sourceNote: string } | null>(null);
  const [add, setAdd] = useState<{ bankId: string; head: string; text: string; purpose: string; place: string; bans: string; sourceQuote: string; sourceNote: string; convert: boolean }>({ bankId: "", head: "", text: "", purpose: "", place: "", bans: "", sourceQuote: "", sourceNote: "", convert: true });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [filter, setFilter] = useState<"all" | "dormant" | "pending" | "missing">("all");
  const load = async () => {
    try { const r = await fetch("/api/bank-ledger"); const d = await r.json(); if (!d.error) { setBanks(d.banks || []); setMerges(d.mergeCandidates || []); if (!add.bankId && d.banks?.length) setAdd((a) => ({ ...a, bankId: d.banks[0].id })); } } catch {}
  };
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    try { const r = await fetch("/api/bank-ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const d = await r.json(); if (d.error) { setMsg(d.error); return false; } await load(); return true; }
    finally { setBusy(false); }
  };
  const total = banks.reduce((n, b) => n + b.items.length, 0);
  const nDormant = banks.reduce((n, b) => n + b.items.filter((i) => i.entry?.status === "dormant").length, 0);
  const nPending = banks.reduce((n, b) => n + b.items.filter((i) => i.entry?.status === "pending").length, 0);
  const missing = (i: WItem) => !(i.entry?.purpose && i.entry?.place && i.entry?.sourceQuote);
  const visible = (i: WItem) => filter === "all" ? true : filter === "dormant" ? i.entry?.status === "dormant" : filter === "pending" ? i.entry?.status === "pending" : missing(i);
  const statusBadge = (i: WItem) => { const s = i.entry?.status || "active"; return s === "dormant" ? <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-200 text-gray-700">休眠</span> : s === "pending" ? <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">承認待ち</span> : <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">使う</span>; };
  return (
    <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5">
      <div className="flex items-center gap-3 mb-2 flex-wrap">
        <h2 className="text-lg font-bold">D. 倉庫（{banks.length}バンク・{total}型）</h2>
        <span className="text-xs text-gray-500">1件に 出どころの原文・使う場所・目的1行・禁止 を持つ。候補に3回上がって選ばれない、またはオーナーが2回続けて外した型は休眠</span>
        <div className="ml-auto flex gap-1 text-xs">
          {([["all", "すべて"], ["missing", "必須4項目が未記入"], ["dormant", `休眠 ${nDormant}`], ["pending", `承認待ち ${nPending}`]] as const).map(([k, label]) => (
            <button key={k} onClick={() => setFilter(k)} className={`px-2 py-1 rounded-lg border ${filter === k ? "bg-gray-900 text-white border-gray-900" : "border-gray-200 hover:bg-gray-50"}`}>{label}</button>
          ))}
        </div>
      </div>
      {msg && <p className="text-xs text-red-700 mb-2">{msg} <button onClick={() => setMsg("")} className="underline">閉じる</button></p>}

      {/* 新しい型を入れる */}
      <details className="mb-3 rounded-xl border border-dashed border-gray-300 p-3">
        <summary className="text-sm font-bold cursor-pointer">＋ 新しい型を入れる（目的とニュアンスで。受け入れ時に世界観を変換。承認するまで候補に入りません）</summary>
        <div className="grid md:grid-cols-2 gap-2 mt-2 text-sm">
          <select value={add.bankId} onChange={(e) => setAdd({ ...add, bankId: e.target.value })} className="px-2 py-1.5 rounded border border-gray-200 bg-white">{banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select>
          <input value={add.head} onChange={(e) => setAdd({ ...add, head: e.target.value })} placeholder="型名（例: 濁った輪型）" className="px-2 py-1.5 rounded border border-gray-200" />
          <textarea value={add.text} onChange={(e) => setAdd({ ...add, text: e.target.value })} rows={4} placeholder="本文（目的＝…。ニュアンス＝…。誘発する感情＝…。条件・禁止＝…）" className="md:col-span-2 px-2 py-1.5 rounded border border-gray-200" />
          <input value={add.purpose} onChange={(e) => setAdd({ ...add, purpose: e.target.value })} placeholder="目的1行（必須）" className="px-2 py-1.5 rounded border border-gray-200" />
          <input value={add.place} onChange={(e) => setAdd({ ...add, place: e.target.value })} placeholder="使う場所（例: 3枚目の常識破壊／終盤の放置リスク）" className="px-2 py-1.5 rounded border border-gray-200" />
          <input value={add.bans} onChange={(e) => setAdd({ ...add, bans: e.target.value })} placeholder="禁止（この型でやってはいけないこと）" className="px-2 py-1.5 rounded border border-gray-200" />
          <input value={add.sourceNote} onChange={(e) => setAdd({ ...add, sourceNote: e.target.value })} placeholder="出どころの名前（元台本名／Threads @…）" className="px-2 py-1.5 rounded border border-gray-200" />
          <textarea value={add.sourceQuote} onChange={(e) => setAdd({ ...add, sourceQuote: e.target.value })} rows={2} placeholder="出どころの原文抜粋（言い換えずにそのまま。必須）" className="md:col-span-2 px-2 py-1.5 rounded border border-gray-200" />
          <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={add.convert} onChange={(e) => setAdd({ ...add, convert: e.target.checked })} />世界観を変換する（氣・オーラ→波動、龍神・神様→守護天使様）</label>
          <div className="flex justify-end"><button onClick={async () => { if (await post({ action: "add", ...add })) { setAdd({ ...add, head: "", text: "", purpose: "", place: "", bans: "", sourceQuote: "", sourceNote: "" }); setMsg("承認待ちとして入れました"); } }} disabled={busy || !add.head || !add.text || !add.purpose || !add.sourceQuote} className="text-sm px-3 py-1.5 rounded-lg bg-accent text-white disabled:opacity-40">入れる</button></div>
        </div>
      </details>

      {/* 統合候補 */}
      {merges.length > 0 && (
        <details className="mb-3 rounded-xl border border-gray-100 bg-gray-50 p-3">
          <summary className="text-sm font-bold cursor-pointer">統合候補 {merges.length}件（本文がよく似ている2件。自動では統合しません）</summary>
          <ul className="mt-1 text-xs text-gray-700 space-y-0.5">{merges.map((m, i) => <li key={i}>・{m.bankLabel}: {m.a} ≒ {m.b}（{m.score}%）</li>)}</ul>
        </details>
      )}

      {/* 一覧 */}
      <div className="space-y-1.5">
        {banks.map((b) => {
          const items = b.items.filter(visible);
          if (filter !== "all" && items.length === 0) return null;
          const open = openBank === b.id;
          return (
            <div key={b.id} className="rounded-xl border border-gray-200">
              <button onClick={() => setOpenBank(open ? null : b.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left">
                <span className="text-sm font-medium text-gray-800">{b.label}</span>
                <span className="text-[11px] text-gray-400">{b.category}・{b.items.length}型{filter !== "all" ? `（該当${items.length}）` : ""}</span>
                <span className="ml-auto text-xs text-gray-400">{open ? "▲" : "▼"}</span>
              </button>
              {open && (
                <div className="px-3 pb-3 space-y-1.5">
                  {items.map((i) => {
                    const key = i.entry?.key || `${i.bankId}|${i.head}`;
                    const e = i.entry;
                    const editing = edit?.key === key;
                    return (
                      <div key={key} className={`rounded-lg border p-2 text-xs ${e?.status === "dormant" ? "border-gray-100 bg-gray-50 opacity-70" : "border-gray-100"}`}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {statusBadge(i)}
                          <span className="font-medium text-gray-800">{i.head}</span>
                          {!i.fromCode && <span className="text-[10px] px-1 rounded bg-sky-100 text-sky-800">追加</span>}
                          {missing(i) && <span className="text-[10px] px-1 rounded bg-rose-50 text-rose-700">必須4項目が未記入</span>}
                          <span className="text-[10px] text-gray-400">候補{e?.offered || 0}・選ばれた{e?.chosen || 0}・外された{e?.ownerRemoved || 0}</span>
                          <div className="ml-auto flex gap-1">
                            <button onClick={() => setEdit(editing ? null : { key, purpose: e?.purpose || "", place: e?.place || "", bans: e?.bans || "", sourceQuote: e?.sourceQuote || "", sourceNote: e?.sourceNote || "" })} className="px-1.5 py-0.5 rounded border border-gray-200 hover:bg-gray-50">{editing ? "閉じる" : "4項目を書く"}</button>
                            {e?.status === "pending" && <button onClick={() => post({ action: "setStatus", key, status: "active" })} disabled={busy} className="px-1.5 py-0.5 rounded border border-emerald-300 bg-emerald-50 text-emerald-800">承認して使う</button>}
                            {(e?.status || "active") === "active" && <button onClick={() => post({ action: "setStatus", key, status: "dormant" })} disabled={busy} className="px-1.5 py-0.5 rounded border border-gray-200 hover:bg-gray-50">休眠に</button>}
                            {e?.status === "dormant" && <button onClick={() => post({ action: "setStatus", key, status: "active" })} disabled={busy} className="px-1.5 py-0.5 rounded border border-emerald-300 bg-emerald-50 text-emerald-800">復帰</button>}
                            {!i.fromCode && <button onClick={() => { if (confirm("この追加した型を消しますか？")) void post({ action: "remove", key }); }} disabled={busy} className="px-1.5 py-0.5 rounded border border-gray-200 text-gray-500 hover:text-red-600">消す</button>}
                          </div>
                        </div>
                        <p className="text-gray-600 mt-1 line-clamp-2">{i.text.slice(i.head.length, i.head.length + 220)}</p>
                        {(e?.purpose || e?.place || e?.sourceQuote) && !editing && <p className="text-gray-500 mt-0.5">{e?.purpose ? `目的: ${e.purpose}　` : ""}{e?.place ? `場所: ${e.place}　` : ""}{e?.bans ? `禁止: ${e.bans}　` : ""}{e?.sourceQuote ? `出どころ: 「${e.sourceQuote.slice(0, 80)}」${e.sourceNote ? `（${e.sourceNote}）` : ""}` : ""}</p>}
                        {editing && edit && (
                          <div className="grid md:grid-cols-2 gap-1.5 mt-1.5">
                            <input value={edit.purpose} onChange={(ev) => setEdit({ ...edit, purpose: ev.target.value })} placeholder="目的1行" className="px-2 py-1 rounded border border-gray-200" />
                            <input value={edit.place} onChange={(ev) => setEdit({ ...edit, place: ev.target.value })} placeholder="使う場所" className="px-2 py-1 rounded border border-gray-200" />
                            <input value={edit.bans} onChange={(ev) => setEdit({ ...edit, bans: ev.target.value })} placeholder="禁止" className="px-2 py-1 rounded border border-gray-200" />
                            <input value={edit.sourceNote} onChange={(ev) => setEdit({ ...edit, sourceNote: ev.target.value })} placeholder="出どころの名前" className="px-2 py-1 rounded border border-gray-200" />
                            <textarea value={edit.sourceQuote} onChange={(ev) => setEdit({ ...edit, sourceQuote: ev.target.value })} rows={2} placeholder="出どころの原文抜粋（そのまま）" className="md:col-span-2 px-2 py-1 rounded border border-gray-200" />
                            <div className="md:col-span-2 flex justify-end"><button onClick={async () => { if (await post({ action: "upsert", key, fields: { purpose: edit.purpose, place: edit.place, bans: edit.bans, sourceQuote: edit.sourceQuote, sourceNote: edit.sourceNote } })) setEdit(null); }} disabled={busy} className="px-3 py-1 rounded-lg bg-accent text-white">保存</button></div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// E. 学習係（段7）。合格台本の信号（主信号＝維持率の落ち位置とオーナー修正率。LINEは副信号）を区間→型に帰属させて集計する。
// 10本未満では型別の結論を出さない（参考値と表示し、台帳への書き戻しは止める）。同じ直しが2本続いたルール候補と、未採用の声の候補を自動で出す。
function LearningSection({ projects, channelId, onAdopted }: { projects: ScriptProject[]; channelId: string; onAdopted: (samples: VoiceSample[]) => void }) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const withSignals = projects.filter((p) => p.signals && (p.signals.intro30 || p.signals.avgViewPct || p.signals.views));
  const med = useMemo(() => signalMedians(projects), [projects]);
  const types = useMemo(() => typeStats(projects), [projects]);
  const sections = useMemo(() => sectionStats(projects), [projects]);
  const rules = useMemo(() => repeatedRuleCandidates(projects), [projects]);
  const voices = useMemo(() => pendingVoiceCandidates(projects), [projects]);
  const due = projects.filter((p) => signalsDue(p) === "due");
  const enough = withSignals.length >= MIN_PROJECTS_FOR_TYPE_CONCLUSION;
  const cmp = (v?: number, m?: number | null) => (typeof v !== "number" || m === null || m === undefined ? "" : v > m ? "text-emerald-700" : v < m ? "text-rose-700" : "");
  const fmt = (v?: number | null, unit = "") => (typeof v === "number" ? `${v}${unit}` : "—");
  const writeBack = async () => {
    if (!enough) return;
    setBusy(true);
    try {
      let n = 0;
      for (const ts of types.filter((x) => x.uses >= 3)) {
        const heads = new Map<string, string>();
        for (const p of projects) for (const r of p.designSheet?.timeline || []) if (r.typeHead && r.bankId) heads.set(r.typeHead, r.bankId);
        const bankId = heads.get(ts.head); if (!bankId) continue;
        const metric = `修正率${ts.editRate ?? "—"}%（${ts.uses}回）・落ち位置の一致${ts.dropHits}/${ts.dropChecked}`;
        await fetch("/api/bank-ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upsert", key: `${bankId}|${ts.head}`, fields: { metric, metricKind: "実測" } }) });
        n += 1;
      }
      setMsg(`${n}型の実測を台帳に書き戻しました`);
    } finally { setBusy(false); }
  };
  const adoptRule = (r: { title: string; content: string; category: string }) => { addPattern({ category: r.category, title: r.title, content: r.content, channelId }); void pushSharedSettings(); setMsg(`「${r.title}」をパターンライブラリに入れました`); };
  const adoptVoice = async (v: { slot: string; text: string; projectId: string; project: string }) => {
    const r = await fetch("/api/voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId, action: "adoptSample", sample: { slot: v.slot, text: v.text, projectId: v.projectId, projectTitle: v.project } }) });
    const d = await r.json();
    if (d.error) { setMsg(d.error); return; }
    onAdopted(d.samples); setMsg(`「${v.slot}の声」を採用しました`);
  };
  return (
    <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-5">
      <div className="flex items-center gap-3 mb-2 flex-wrap">
        <h2 className="text-lg font-bold">E. 学習（合格{projects.length}本・数字あり{withSignals.length}本）</h2>
        <span className="text-xs text-gray-500">主信号＝維持率の落ち位置とオーナーの修正率。LINEは副信号。{MIN_PROJECTS_FOR_TYPE_CONCLUSION}本未満では型別の結論を出さない</span>
        {due.length > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">公開7日後の入力待ち {due.length}本（{due.slice(0, 2).map((p) => p.title).join("／")}）</span>}
      </div>
      {msg && <p className="text-xs text-emerald-700 mb-2">{msg} <button onClick={() => setMsg("")} className="underline">閉じる</button></p>}

      {/* 直近10本の数字 */}
      <div className="overflow-x-auto mb-4">
        <table className="w-full text-xs border-collapse min-w-[640px]">
          <thead><tr className="text-gray-500 border-b border-gray-100"><th className="text-left py-1 pr-2 font-medium">企画（直近10本）</th><th className="text-right py-1 px-2 font-medium">冒頭30秒</th><th className="text-right py-1 px-2 font-medium">平均視聴率</th><th className="text-right py-1 px-2 font-medium">落ち位置</th><th className="text-right py-1 px-2 font-medium">コメント率</th><th className="text-right py-1 px-2 font-medium">LINE登録率</th></tr></thead>
          <tbody>
            <tr className="bg-gray-50 font-bold"><td className="py-1 pr-2">中央値（{med.n}本）</td><td className="text-right px-2">{fmt(med.intro30, "%")}</td><td className="text-right px-2">{fmt(med.avgViewPct, "%")}</td><td className="text-right px-2">—</td><td className="text-right px-2">{fmt(med.commentRate, "%")}</td><td className="text-right px-2">{fmt(med.lineRate, "%")}</td></tr>
            {projects.slice(0, 10).map((p) => { const r = signalRow(p); return (
              <tr key={p.id} className="border-b border-dashed border-gray-100"><td className="py-1 pr-2 text-gray-700 truncate max-w-[22rem]">{p.title}</td><td className={`text-right px-2 ${cmp(r.intro30, med.intro30)}`}>{fmt(r.intro30, "%")}</td><td className={`text-right px-2 ${cmp(r.avgViewPct, med.avgViewPct)}`}>{fmt(r.avgViewPct, "%")}</td><td className="text-right px-2">{fmt(r.dropAt, "%")}</td><td className={`text-right px-2 ${cmp(r.commentRate, med.commentRate)}`}>{fmt(r.commentRate, "%")}</td><td className={`text-right px-2 ${cmp(r.lineRate, med.lineRate)}`}>{fmt(r.lineRate, "%")}</td></tr>
            ); })}
            {projects.length === 0 && <tr><td colSpan={6} className="py-2 text-gray-400">合格した企画がまだありません</td></tr>}
          </tbody>
        </table>
        <p className="text-[11px] text-gray-400 mt-1">数字は添削部屋（合格後）の「公開後の数字」から。緑＝中央値より上、赤＝下。</p>
      </div>

      {/* 型ごとの実測 */}
      <div className="grid md:grid-cols-2 gap-4 mb-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <p className="text-sm font-bold text-gray-800">型ごとの実測（{types.length}型）</p>
            {!enough && <span className="text-[11px] px-2 py-0.5 rounded bg-amber-50 text-amber-800">数字あり{withSignals.length}本。{MIN_PROJECTS_FOR_TYPE_CONCLUSION}本未満＝参考値</span>}
            <button onClick={writeBack} disabled={!enough || busy} title={enough ? "使用3回以上の型の実測を台帳に書く" : `${MIN_PROJECTS_FOR_TYPE_CONCLUSION}本に達すると書き戻せます`} className="ml-auto text-[11px] px-2 py-1 rounded-lg border border-gray-200 disabled:opacity-40">台帳に書き戻す（実測）</button>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-100">
            <table className="w-full text-xs border-collapse">
              <thead><tr className="text-gray-500 border-b border-gray-100"><th className="text-left py-1 px-2 font-medium">型</th><th className="text-right py-1 px-2 font-medium">使用</th><th className="text-right py-1 px-2 font-medium">修正率</th><th className="text-right py-1 px-2 font-medium">落ち一致</th></tr></thead>
              <tbody>{types.map((x) => <tr key={x.head} className="border-b border-dashed border-gray-100"><td className="py-1 px-2 text-gray-700">{x.head}</td><td className="text-right px-2">{x.uses}</td><td className={`text-right px-2 ${x.editRate !== null && x.editRate >= 50 ? "text-rose-700" : ""}`}>{fmt(x.editRate, "%")}</td><td className="text-right px-2">{x.dropChecked ? `${x.dropHits}/${x.dropChecked}` : "—"}</td></tr>)}{types.length === 0 && <tr><td colSpan={4} className="py-2 px-2 text-gray-400">設計書つきで合格した企画から溜まります</td></tr>}</tbody>
            </table>
          </div>
        </div>
        <div>
          <p className="text-sm font-bold text-gray-800 mb-1">区間ごとの修正率（書き手がいつも崩す場所）</p>
          <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-100">
            <table className="w-full text-xs border-collapse">
              <thead><tr className="text-gray-500 border-b border-gray-100"><th className="text-left py-1 px-2 font-medium">区間</th><th className="text-right py-1 px-2 font-medium">本数</th><th className="text-right py-1 px-2 font-medium">修正率</th><th className="text-right py-1 px-2 font-medium">落ち一致</th></tr></thead>
              <tbody>{sections.map((x) => <tr key={x.section} className="border-b border-dashed border-gray-100"><td className="py-1 px-2 text-gray-700">{x.section}</td><td className="text-right px-2">{x.uses}</td><td className={`text-right px-2 ${x.editRate !== null && x.editRate >= 50 ? "text-rose-700" : ""}`}>{fmt(x.editRate, "%")}</td><td className="text-right px-2">{x.dropHits || "—"}</td></tr>)}{sections.length === 0 && <tr><td colSpan={4} className="py-2 px-2 text-gray-400">—</td></tr>}</tbody>
            </table>
          </div>
        </div>
      </div>

      {/* 自動提案 */}
      <div className="grid md:grid-cols-2 gap-4">
        <div className="rounded-lg border border-violet-100 bg-violet-50/40 p-3">
          <p className="text-sm font-bold text-violet-900 mb-1">ルール候補（同じ直しが2本続いたもの {rules.length}件）</p>
          {rules.length === 0 ? <p className="text-xs text-gray-400">合格時の仕分けで「ルール」にした直しが、続く2本で似ていると出ます</p> : rules.map((r, i) => (
            <div key={i} className="text-xs mb-2"><p className="font-medium text-gray-800">【{r.title}】<span className="text-gray-400 font-normal">（{r.projects.join("・")}）</span></p><p className="text-gray-700">{r.content}</p><button onClick={() => adoptRule(r)} className="mt-1 px-2 py-0.5 rounded border border-violet-300 bg-white text-violet-900">パターンライブラリに入れる</button></div>
          ))}
        </div>
        <div className="rounded-lg border border-sky-100 bg-sky-50/40 p-3">
          <p className="text-sm font-bold text-sky-900 mb-1">声の候補（仕分けで「声」にしたが未採用 {voices.length}件）</p>
          {voices.length === 0 ? <p className="text-xs text-gray-400">—</p> : voices.map((v, i) => (
            <div key={i} className="text-xs mb-2"><p className="text-gray-800">{v.text.slice(0, 160)}</p><p className="text-gray-400">{v.project}・{v.slot}{v.reason ? `・${v.reason}` : ""}</p><button onClick={() => adoptVoice(v)} className="mt-1 px-2 py-0.5 rounded border border-sky-300 bg-white text-sky-900">{v.slot}の声に採用</button></div>
          ))}
        </div>
      </div>
    </section>
  );
}

"use client";

import { useState } from "react";
import { CURVE_KIND_LABEL, CURVE_KIND_SHORT, type CurveKind, type CurvePoint, type StealPlan } from "@/lib/steal-plan";

// 「盗むポイント」（上位互換設計）の画面。構成提案の前段。
// 上から: 感情の曲線の比較 → 仕掛けのつながり → この元台本ならではの上手さ（最大5） → 条件つき・省いたもの → 今回の流れ → OK
const KIND_COLOR: Record<CurveKind, string> = { up: "#7c3aed", tense: "#e11d48", ease: "#059669", act: "#d97706" };
const KINDS: CurveKind[] = ["up", "tense", "ease", "act"];

function Curve({ lines, labels, kinds, onEdit }: {
  lines: { vals: number[]; color: string; dash?: boolean }[];
  labels: string[]; kinds: CurveKind[];
  onEdit?: (i: number) => void;
}) {
  const n = Math.max(labels.length, 2);
  const W = 830, L = 30, R = 800, T = 15, H = 115;
  const step = (R - L) / (n - 1);
  const x = (i: number) => L + step * i;
  const y = (v: number) => T + ((100 - Math.max(0, Math.min(100, v))) / 100) * H;
  const pts = (vals: number[]) => vals.map((v, i) => `${x(i)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} 178`} className="w-full block">
      {[T, T + H / 2, T + H].map((yy, i) => (
        <g key={i}><line x1={L} y1={yy} x2={R} y2={yy} stroke="#eee" /><text x={4} y={yy + 4} fontSize={11} fill="#999">{i === 0 ? "高" : i === 2 ? "低" : ""}</text></g>
      ))}
      {lines.map((ln, i) => ln.vals.length >= 2 && (
        <polyline key={i} points={pts(ln.vals)} fill="none" stroke={ln.color} strokeWidth={3} strokeDasharray={ln.dash ? "6 5" : undefined} strokeLinejoin="round" />
      ))}
      {lines[0]?.vals.map((v, i) => (
        <g key={i} onClick={onEdit ? () => onEdit(i) : undefined} style={onEdit ? { cursor: "pointer" } : undefined}>
          <circle cx={x(i)} cy={y(v)} r={6} fill={KIND_COLOR[kinds[i] || "up"]} stroke="#fff" strokeWidth={2} />
          <text x={x(i)} y={152} fontSize={10.5} fill="#555" textAnchor="middle">{(labels[i] || "").slice(0, 7)}</text>
          {(labels[i] || "").length > 7 && <text x={x(i)} y={165} fontSize={10.5} fill="#555" textAnchor="middle">{labels[i].slice(7, 14)}</text>}
        </g>
      ))}
    </svg>
  );
}

const Legend = () => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600 mb-1">
    {KINDS.map((k) => <span key={k}><i className="inline-block w-3 h-3 rounded-full mr-1 align-[-1px]" style={{ background: KIND_COLOR[k] }} />{CURVE_KIND_LABEL[k]}</span>)}
  </div>
);

// 見出しの【】をマーカー表示に
function Marked({ text }: { text: string }) {
  const parts = text.split(/(【[^】]+】)/g).filter(Boolean);
  return <>{parts.map((p, i) => p.startsWith("【") ? <mark key={i} className="bg-transparent px-0.5" style={{ backgroundImage: "linear-gradient(transparent 60%, #fde68a 60%)" }}>{p.slice(1, -1)}</mark> : <span key={i}>{p}</span>)}</>;
}

export default function StealPlanPanel({ plan, sourceTitle, busy, error, canGenerate, isOwner, onGenerate, onApprove, onChange }: {
  plan: StealPlan | null | undefined;
  sourceTitle: string;
  busy: boolean;
  error: string;
  canGenerate: boolean;
  isOwner: boolean;
  onGenerate: (force: boolean) => void;
  onApprove: () => void;
  onChange: (p: StealPlan) => void;
}) {
  const [open, setOpen] = useState(true);
  const [editCurve, setEditCurve] = useState(false);
  const [noteDraft, setNoteDraft] = useState(plan?.ownerNote || "");
  const approved = !!plan?.approvedAt;

  const setPlanPoint = (i: number, patch: Partial<CurvePoint>) => {
    if (!plan) return;
    const next = plan.curves.plan.map((p, j) => (j === i ? { ...p, ...patch } : p));
    onChange({ ...plan, curves: { ...plan.curves, plan: next }, approvedAt: undefined });
  };

  return (
    <div className={`mb-2 rounded-2xl border-2 p-5 shadow-sm ${approved ? "border-violet-300 bg-violet-50/40" : "border-violet-400 bg-violet-50"}`}>
      <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
        <div className="flex items-center gap-3">
          <div className="shrink-0 w-14 h-14 rounded-2xl bg-violet-700 text-white flex items-center justify-center font-bold text-sm">盗む</div>
          <div>
            <h3 className="text-xl font-bold text-violet-950">この元台本ならではの上手さと、今回の作り方</h3>
            <p className="text-base text-violet-900/80">いつもの基本ルールでやっていること（結論を早く言う、離脱防止、口コミ、時期、導線など）は省いています。読んで納得したら、下の「OK、この設計で作る」を押してください。</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {busy && <span className="inline-flex items-center gap-1.5 text-sm text-violet-800"><span className="w-2 h-2 rounded-full bg-violet-700 animate-pulse" />読み比べています（1分ほど）...</span>}
          {canGenerate && (
            <button onClick={() => onGenerate(true)} disabled={busy} className="text-sm px-3 py-1.5 rounded-lg border border-violet-400 text-violet-900 hover:bg-violet-100 disabled:opacity-50">
              {plan ? "作り直す" : "盗むポイントを出す"}
            </button>
          )}
          {plan && <button onClick={() => setOpen((v) => !v)} className="text-sm px-3 py-1.5 rounded-lg border border-violet-400 text-violet-900 hover:bg-violet-100">{open ? "たたむ" : "開く"}</button>}
        </div>
      </div>
      {error && <p className="text-sm text-red-600 mb-2">{error}</p>}
      {!plan && !busy && <p className="text-sm text-violet-900/70">元台本「{sourceTitle}」を、うちの基本ルールと直近の合格台本と読み比べて、この動画だから伸びた部分だけを抜き出します。</p>}

      {plan && open && (
        <div className="space-y-5 mt-3">
          {/* 1. 感情の曲線 */}
          <section>
            <h4 className="text-lg font-bold text-gray-900">まず全体。見ている人の気持ちを、元台本はこう動かしている</h4>
            <p className="text-sm text-gray-600 mb-2">線の高さは「見ている人の気持ちの盛り上がり」。点の色は、その場面で何をしているか。</p>
            <div className="bg-white rounded-xl border border-gray-200 p-4">
              <p className="font-bold text-base mb-1">元台本（紫） と うちの直近の合格台本（灰色の点線）</p>
              <Legend />
              <Curve lines={[{ vals: plan.curves.source.map((p) => p.level), color: "#7c3aed" }, ...(plan.curves.ours.length >= 2 ? [{ vals: plan.curves.ours.map((p) => p.level), color: "#9aa0ad", dash: true }] : [])]}
                labels={plan.curves.source.map((p) => p.label)} kinds={plan.curves.source.map((p) => p.kind)} />
              {plan.curves.reading && <div className="mt-2 rounded-lg bg-violet-50 p-3 text-[15px] leading-7 text-gray-800"><b className="text-violet-800">ここが違い：</b>{plan.curves.reading}</div>}
            </div>
            {plan.curves.plan.length >= 2 && (
              <div className="bg-white rounded-xl border border-gray-200 p-4 mt-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <p className="font-bold text-base">今回の設計</p>
                  {isOwner && <button onClick={() => setEditCurve((v) => !v)} className="text-xs px-2.5 py-1 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50">{editCurve ? "編集を閉じる" : "点を直す（オーナー）"}</button>}
                </div>
                <p className="text-sm text-gray-600 mb-1">同じ起伏を、うちの構成に乗せ替えたもの。「揺らす」は2か所まで、直後は必ず安心に戻す。</p>
                <Curve lines={[{ vals: plan.curves.plan.map((p) => p.level), color: "#7c3aed" }]} labels={plan.curves.plan.map((p) => p.label)} kinds={plan.curves.plan.map((p) => p.kind)} />
                {editCurve && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-2">
                    {plan.curves.plan.map((p, i) => (
                      <div key={i} className="rounded-lg border border-gray-200 p-2 text-xs">
                        <p className="font-bold mb-1">{p.label}</p>
                        <div className="flex items-center gap-1">
                          <input type="number" min={0} max={100} value={p.level} onChange={(e) => setPlanPoint(i, { level: Number(e.target.value) })} className="w-16 border border-gray-300 rounded px-1 py-0.5" />
                          <select value={p.kind} onChange={(e) => setPlanPoint(i, { kind: e.target.value as CurveKind })} className="flex-1 border border-gray-300 rounded px-1 py-0.5">
                            {KINDS.map((k) => <option key={k} value={k}>{CURVE_KIND_SHORT[k]}</option>)}
                          </select>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 2. つながり */}
          {plan.links.length > 0 && (
            <section>
              <h4 className="text-lg font-bold text-gray-900">仕掛けはつながっている。バラバラに真似しても効かない</h4>
              <p className="text-sm text-gray-600 mb-2">「◯◯が効くのは、△△を先に言っているから」の関係です。今回の台本でも、この順番を守ります。</p>
              <div className="bg-white rounded-xl border border-gray-200 px-4 py-1">
                {plan.links.map((l, i) => (
                  <div key={i} className={`py-3 ${i > 0 ? "border-t border-dashed border-gray-200" : ""}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      {l.chain.map((c, j) => (
                        <span key={j} className="contents">
                          {j > 0 && <span className="text-gray-400 text-lg">→</span>}
                          <span className="rounded-lg bg-violet-50 px-3 py-1.5 text-sm font-bold text-gray-900">{c.where}<i className="block not-italic text-[11px] font-bold text-gray-500">{c.what}</i></span>
                        </span>
                      ))}
                    </div>
                    <p className="text-sm text-gray-600 mt-1.5">{l.why}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 3. 上手さ */}
          <section>
            <h4 className="text-lg font-bold text-gray-900">この動画ならではの上手さは{plan.strengths.length}つ</h4>
            <p className="text-sm text-gray-600 mb-2">紫＝うちの台本にまだ無かったもの　緑＝うちにもあるが、この動画の使い方のほうが上手いもの</p>
            <div className="space-y-3">
              {plan.strengths.map((s) => (
                <div key={s.n} className={`bg-white rounded-2xl border border-gray-200 p-5 border-t-[6px] ${s.kind === "better" ? "border-t-emerald-600" : "border-t-violet-600"}`}>
                  <p className="text-xs font-bold tracking-wider text-violet-700">{s.n}　{s.layer}</p>
                  <h5 className="text-xl font-bold leading-snug mt-0.5 mb-3 text-gray-900">
                    <Marked text={s.title} />
                    <span className={`ml-2 align-middle text-xs font-bold px-2 py-0.5 rounded ${s.kind === "better" ? "bg-emerald-50 text-emerald-700" : "bg-violet-50 text-violet-700"}`}>{s.kind === "better" ? "うちより上手い" : "新しい"}</span>
                  </h5>
                  {s.quote && (<>
                    <span className="inline-block text-[11px] font-bold text-white bg-gray-500 rounded px-2 py-0.5">元台本でやっていること</span>
                    <div className="mt-1 mb-3 text-[15px] leading-7 text-gray-700 bg-gray-50 border-l-4 border-violet-200 px-3 py-2 rounded-r-lg">{s.quote}</div>
                  </>)}
                  <span className="inline-block text-[11px] font-bold text-white bg-violet-700 rounded px-2 py-0.5">見ている人の中で起きること</span>
                  <p className="mt-1 mb-3 text-[15px] leading-7 text-gray-800">{s.effect}</p>
                  {s.linked && (<>
                    <span className="inline-block text-[11px] font-bold text-white bg-amber-700 rounded px-2 py-0.5">つながっている仕掛け</span>
                    <p className="mt-1 mb-3 text-[15px] leading-7 text-gray-800">{s.linked}</p>
                  </>)}
                  <div className="rounded-xl bg-gray-900 text-white px-4 py-3 text-[15px] leading-7"><b className="text-amber-300">今回はこうする：</b>{s.action}</div>
                </div>
              ))}
            </div>
          </section>

          {/* 4. 条件つき・省いたもの */}
          {(plan.conditional.length > 0 || plan.skipped.length > 0 || plan.weak.length > 0) && (
            <section className="space-y-2">
              {plan.conditional.map((c, i) => (
                <div key={i} className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[15px] text-gray-800"><b className="text-amber-800">条件つきで保留: </b>{c.title}。{c.note}</div>
              ))}
              {(plan.skipped.length > 0 || plan.weak.length > 0) && (
                <div className="rounded-xl border border-dashed border-gray-300 bg-white px-4 py-3 text-sm text-gray-600">
                  {plan.skipped.length > 0 && (<p><b className="text-gray-800">いつもの基本ルールなので載せていないもの: </b>{plan.skipped.map((s, i) => <span key={i} className="inline-block bg-gray-100 rounded-full px-2.5 py-0.5 mr-1.5 mt-1">{s}</span>)}</p>)}
                  {plan.weak.length > 0 && <p className="mt-1"><b className="text-gray-800">元台本の弱い部分（真似しない）: </b>{plan.weak.join("、")}</p>}
                </div>
              )}
            </section>
          )}

          {/* 5. 今回の流れ */}
          {plan.flow.length > 0 && (
            <section>
              <h4 className="text-lg font-bold text-gray-900">だから今回は、この流れで作ります</h4>
              <p className="text-sm text-gray-600 mb-2">番号＝上の上手さ　緑＝元台本に無い、うちの強み。黄色は、その場面で見ている人の気持ち。</p>
              <div className="bg-white rounded-xl border border-gray-200 px-5 py-1">
                {plan.flow.map((f, i) => (
                  <div key={i} className={`grid grid-cols-[88px_1fr] gap-3 py-3 ${i > 0 ? "border-t border-dashed border-gray-200" : ""}`}>
                    <div className="font-bold text-base text-gray-900 pt-0.5">{f.segment}<i className="block not-italic text-[11px] font-bold" style={{ color: KIND_COLOR[f.curve] }}>{CURVE_KIND_SHORT[f.curve]}</i></div>
                    <div className="text-[15px] leading-7 text-gray-800">
                      {f.text}
                      {f.refs.map((r) => <span key={r} className="ml-1.5 align-middle text-xs font-bold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700">{r}</span>)}
                      {f.ours.map((o, j) => <span key={j} className="ml-1.5 align-middle text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">{o}</span>)}
                      {f.feel && <><br /><span className="inline-block mt-1 text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800">{f.feel}</span></>}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* オーナーの補足 */}
          {isOwner && (
            <div className="rounded-xl border border-gray-200 bg-white p-3">
              <p className="text-xs font-bold text-gray-600 mb-1">オーナーの補足（任意。ライターに見え、骨組み・台本生成にもそのまま渡ります）</p>
              <textarea value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} onBlur={() => { if (plan && noteDraft !== (plan.ownerNote || "")) onChange({ ...plan, ownerNote: noteDraft }); }}
                rows={2} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="例: 前回報告型は今回は使わない。4枚目の休み方は『今夜は早く寝る』で。" />
            </div>
          )}
          {!isOwner && plan.ownerNote && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[15px]"><b className="text-amber-800">オーナーから：</b>{plan.ownerNote}</div>}

          {/* OK */}
          <div className="rounded-2xl bg-gray-900 text-white p-5 flex flex-wrap items-center gap-4">
            <div className="flex-1 min-w-[240px]">
              <p className="text-lg font-bold">{approved ? "この設計で台本を作ります（OK済み）" : "この設計で台本を作ります"}</p>
              <p className="text-sm text-gray-300 leading-6">{approved ? `OK: ${new Date(plan.approvedAt!).toLocaleString("ja-JP")}${plan.approvedBy ? `（${plan.approvedBy}）` : ""}。骨組みの各セクションに、上の番号と「上げる／揺らす／緩める」が注記として付きます。` : "OKを押すと骨組みが作れるようになり、各セクションに上の番号と「上げる／揺らす／緩める」が注記として付きます。分からないところは、押す前にオーナーに聞いてください。"}</p>
            </div>
            {!approved && <button onClick={onApprove} className="px-6 py-3.5 rounded-xl bg-violet-600 hover:bg-violet-500 font-bold text-base">OK、この設計で作る</button>}
          </div>
        </div>
      )}
    </div>
  );
}

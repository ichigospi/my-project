"use client";

// 数値指紋の比較表（段5）。元台本／提出原文／完成台本（あるもの）を並べ、文字で説明しにくい勢い・具体・リズムの差を見る
import { useMemo, useState } from "react";
import { computeFingerprint, FINGERPRINT_ROWS } from "@/lib/fingerprint";

export default function FingerprintTable({ columns, defaultOpen = false, title = "📐 数値指紋（勢い・具体・リズム）" }: { columns: { label: string; text: string }[]; defaultOpen?: boolean; title?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const fps = useMemo(() => columns.filter((c) => c.text && c.text.trim()).map((c) => ({ label: c.label, fp: computeFingerprint(c.text) })), [columns]);
  if (fps.length === 0) return null;
  const unp = fps.filter((f) => !f.fp.punctuated).map((f) => f.label);
  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-2 px-3 py-2 text-left">
        <span className="text-sm font-bold text-gray-800">{title}</span>
        <span className="text-[11px] text-gray-500">{fps.map((f) => `${f.label} ${f.fp.chars.toLocaleString()}字`).join("／")}</span>
        <span className="ml-auto text-xs text-gray-400">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 overflow-x-auto">
          {unp.length > 0 && <p className="text-[11px] text-amber-700 mb-1">{unp.join("・")}は句点で文が切れていないので、文の指標（1文の字数・60字超・説明口調）は参考値です</p>}
          <table className="w-full text-xs border-collapse min-w-[520px]">
            <thead><tr className="text-gray-500 border-b border-gray-100"><th className="text-left py-1 pr-2 font-medium">指標</th>{fps.map((f) => <th key={f.label} className="text-right py-1 px-2 font-medium">{f.label}</th>)}<th className="text-left py-1 pl-2 font-medium">読み方</th></tr></thead>
            <tbody>
              {FINGERPRINT_ROWS.map((row) => (
                <tr key={row.key} className="border-b border-dashed border-gray-100">
                  <td className="py-1 pr-2 text-gray-700">{row.label}</td>
                  {fps.map((f) => <td key={f.label} className="py-1 px-2 text-right tabular-nums text-gray-900">{row.fmt(f.fp[row.key] as number | null | boolean)}</td>)}
                  <td className="py-1 pl-2 text-gray-400">{row.hint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

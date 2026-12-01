"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import SnapNav from "@/components/snap/SnapNav";
import SnapCard from "@/components/snap/SnapCard";
import { useSnapData } from "@/components/snap/useSnapData";
import {
  carryOver,
  formatInput,
  formatShortDate,
  monthLabel,
  parseAmount,
  shareText,
  todayKey,
  yen,
  type SnapDay,
} from "@/lib/snap";

type AmountKey = "today" | "month" | "total";

const inputClass =
  "w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900 focus:border-gray-900";
const btnClass =
  "rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm font-medium text-gray-900 hover:border-gray-900 disabled:opacity-50 disabled:cursor-not-allowed";
const primaryBtnClass =
  "rounded-lg border border-gray-900 bg-gray-900 px-3 py-2.5 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed";

export default function SnapSettingsPage() {
  const { data, setData, loading, error: loadError, reload } = useSnapData();

  const [name, setName] = useState("");
  const [date, setDate] = useState(todayKey());
  const [form, setForm] = useState<SnapDay>({ date: todayKey(), today: 0, month: 0, total: 0 });
  const [initialized, setInitialized] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const days = useMemo(() => data?.days ?? [], [data]);
  const existing = useMemo(() => days.find((d) => d.date === date), [days, date]);

  // 初回読み込み時に、今日の記録（なければ直前からの引き継ぎ）をフォームに入れる
  useEffect(() => {
    if (!data || initialized) return;
    setName(data.name);
    const today = todayKey();
    setDate(today);
    setForm(data.days.find((d) => d.date === today) ?? carryOver(data.days, today));
    setInitialized(true);
  }, [data, initialized]);

  const selectDate = (next: string) => {
    if (!next) return;
    setDate(next);
    setForm(days.find((d) => d.date === next) ?? carryOver(days, next));
    setMessage("");
    setError("");
    setConfirmDelete(false);
  };

  const setAmount = (key: AmountKey, raw: string) => {
    const n = parseAmount(raw);
    setForm((f) => ({ ...f, [key]: Number.isFinite(n) ? n : 0 }));
    setMessage("");
  };

  const addToday = () => {
    setForm((f) => ({ ...f, month: f.month + f.today, total: f.total + f.today }));
    setMessage(`${yen(form.today)} を${monthLabel(date)}と累計売上に足しました（未保存）`);
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/snap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, date }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `保存に失敗しました (${res.status})`);
      }
      if (data && name.trim() !== data.name) {
        const r2 = await fetch("/api/snap", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        if (!r2.ok) throw new Error("表示名の保存に失敗しました");
      }
      await reload();
      setMessage(`${formatShortDate(date)} を保存しました`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/snap", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date }),
      });
      if (!res.ok) throw new Error(`削除に失敗しました (${res.status})`);
      const rest = days.filter((d) => d.date !== date);
      setData(data ? { ...data, days: rest } : data);
      setForm(carryOver(rest, date));
      setConfirmDelete(false);
      setMessage(`${formatShortDate(date)} の記録を削除しました`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    const text = shareText(name, { ...form, date });
    try {
      await navigator.clipboard.writeText(text);
      setMessage("投稿用テキストをコピーしました");
    } catch {
      setError("コピーできませんでした。下の文章を長押しして選択してください");
    }
  };

  const preview: SnapDay = { ...form, date };
  const recent = days.slice(0, 31);
  const maxToday = Math.max(1, ...recent.map((d) => d.today));

  return (
    <>
      <SnapNav date={date} />
      <div className="max-w-5xl mx-auto px-4 py-6 pb-[calc(2rem+env(safe-area-inset-bottom))]">
        {loadError && (
          <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>
        )}

        <div className="grid gap-8 md:grid-cols-[360px_minmax(0,1fr)] md:items-start">
          {/* 入力 */}
          <section className="grid gap-4 min-w-0" aria-label="入力">
            <label className="grid gap-1.5 text-sm font-medium">
              表示名（店名・屋号）
              <input
                id="snap-name"
                className={inputClass}
                type="text"
                maxLength={40}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setMessage("");
                }}
                disabled={loading}
              />
            </label>

            <label className="grid gap-1.5 text-sm font-medium">
              日付
              <input
                id="snap-date"
                className={inputClass}
                type="date"
                value={date}
                onChange={(e) => selectDate(e.target.value)}
                disabled={loading}
              />
            </label>

            {(
              [
                ["today", "今日の売上"],
                ["month", monthLabel(date)],
                ["total", "累計売上（これまでの合計）"],
              ] as [AmountKey, string][]
            ).map(([key, label]) => (
              <label key={key} className="grid gap-1.5 text-sm font-medium">
                {label}
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">¥</span>
                  <input
                    id={`snap-${key}`}
                    className={`${inputClass} pl-7 font-medium`}
                    style={{ fontVariantNumeric: "tabular-nums" }}
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={formatInput(form[key])}
                    onChange={(e) => setAmount(key, e.target.value)}
                    disabled={loading}
                  />
                </div>
              </label>
            ))}

            <button type="button" className={btnClass} onClick={addToday} disabled={loading || !form.today}>
              今日の売上を「{monthLabel(date)}」と「累計売上」に足す
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                className={`${primaryBtnClass} flex-1`}
                onClick={save}
                disabled={loading || saving}
              >
                {saving ? "保存中..." : "保存"}
              </button>
              <button type="button" className={`${btnClass} flex-1`} onClick={copy} disabled={loading}>
                テキストをコピー
              </button>
            </div>

            {existing && (
              <button
                type="button"
                className={`${btnClass} ${confirmDelete ? "border-red-600 text-red-700" : "text-gray-600"}`}
                onClick={remove}
                onBlur={() => setConfirmDelete(false)}
                disabled={saving}
              >
                {confirmDelete ? "もう一度押すと削除します" : `${formatShortDate(date)} の記録を削除`}
              </button>
            )}

            {message && <p className="text-sm text-gray-700">{message}</p>}
            {error && <p className="text-sm text-red-700">{error}</p>}

            <div className="flex gap-2 text-sm">
              <Link href={`/snap/app?date=${date}`} className="underline underline-offset-2">
                アプリ用画面を開く
              </Link>
              <Link href={`/snap/pc?date=${date}`} className="underline underline-offset-2">
                PC用画面を開く
              </Link>
            </div>

            <h2 className="mt-2 text-xs font-semibold tracking-widest text-gray-700 uppercase">記録</h2>
            {recent.length === 0 ? (
              <p className="text-sm text-gray-600">まだ記録がありません。「保存」すると日別にここに並びます。</p>
            ) : (
              <ol className="grid gap-0.5">
                {recent.map((d) => (
                  <li key={d.date}>
                    <button
                      type="button"
                      onClick={() => selectDate(d.date)}
                      aria-current={d.date === date ? "true" : undefined}
                      className={`grid w-full grid-cols-[4.5rem_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-gray-100 ${
                        d.date === date ? "bg-gray-100" : ""
                      }`}
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      <span className="text-gray-700">{formatShortDate(d.date)}</span>
                      <span className="h-1.5 overflow-hidden rounded-full bg-gray-200">
                        <span
                          className="block h-full bg-gray-900"
                          style={{ width: `${Math.round((d.today / maxToday) * 100)}%` }}
                        />
                      </span>
                      <span className="font-medium">{yen(d.today)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {/* プレビュー */}
          <section className="min-w-0" aria-label="プレビュー">
            <p className="mb-3 text-sm text-gray-700">プレビュー（アプリ用）。保存すると「アプリ用」「PC用」の画面に反映されます。</p>
            <div className="mx-auto max-w-[420px]">
              <SnapCard name={name} day={preview} variant="app" />
            </div>
            <pre className="mt-6 whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800">
              {shareText(name, preview)}
            </pre>
          </section>
        </div>
      </div>
    </>
  );
}

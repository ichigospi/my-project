"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import SnapNav from "@/components/snap/SnapNav";
import SnapCard from "@/components/snap/SnapCard";
import { useSnapData } from "@/components/snap/useSnapData";
import { isDateKey } from "@/lib/snap";

// アプリ用／PC用の画面本体。?date= があればその日、なければ最新の記録を表示する。
function Screen({ variant }: { variant: "app" | "pc" }) {
  const params = useSearchParams();
  const requested = params.get("date");
  const { data, loading, error } = useSnapData();

  const days = data?.days ?? [];
  const day = (isDateKey(requested) ? days.find((d) => d.date === requested) : undefined) ?? days[0];
  const isApp = variant === "app";

  return (
    <>
      <SnapNav date={day?.date} />
      <div className={`mx-auto px-4 py-6 pb-[calc(2rem+env(safe-area-inset-bottom))] ${isApp ? "max-w-[440px]" : "max-w-[1000px]"}`}>
        {error && <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {loading && !data ? (
          <div className="rounded-2xl border border-gray-200 bg-white" style={{ aspectRatio: isApp ? "4 / 5" : "16 / 9" }} />
        ) : day && data ? (
          <>
            <SnapCard name={data.name} day={day} variant={variant} />
            <p className="mt-4 text-center text-sm text-gray-600">
              {isApp ? "スマホのスクリーンショットでそのまま保存できます。" : "PCの画面キャプチャ用の横長レイアウトです。"}
            </p>
          </>
        ) : (
          <div className="rounded-2xl border border-gray-200 p-6 text-center text-sm text-gray-700">
            <p>まだ記録がありません。</p>
            <Link href="/snap" className="mt-3 inline-block underline underline-offset-2">
              設定で今日の売上を入力する
            </Link>
          </div>
        )}
      </div>
    </>
  );
}

export default function SnapCardScreen({ variant }: { variant: "app" | "pc" }) {
  return (
    <Suspense fallback={<SnapNav />}>
      <Screen variant={variant} />
    </Suspense>
  );
}

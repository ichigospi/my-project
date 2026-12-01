"use client";

import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { fitFontSize, formatCardDate, monthLabel, yen, type SnapDay } from "@/lib/snap";

type Variant = "app" | "pc";

// 金額が長くなっても枠からはみ出さない1行テキスト。
// 1. 文字数からフォントサイズを概算（cqw = カード幅に対する割合）
// 2. 描画後に実測し、まだ親からはみ出していれば比率で縮める
function FitText({
  text,
  base,
  avail,
  className,
  style,
}: {
  text: string;
  base: number; // 上限のフォントサイズ（cqw）
  avail: number; // 使える横幅（cqw）
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const estimate = fitFontSize(text, base, avail);

  // 概算で描いたあと実測し、親からはみ出していれば比率で縮める（DOMを直接調整するので再描画は起きない）
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const fit = () => {
      el.style.fontSize = `${estimate}cqw`;
      const pw = parent.clientWidth;
      const w = el.scrollWidth;
      if (pw > 0 && w > pw) {
        el.style.fontSize = `${Math.max(estimate * 0.2, estimate * (pw / w) * 0.98)}cqw`;
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [text, estimate]);

  return (
    <span
      ref={ref}
      className={className}
      style={{ ...style, display: "block", whiteSpace: "nowrap", fontSize: `${estimate}cqw` }}
    >
      {text}
    </span>
  );
}

const NUM: CSSProperties = {
  fontVariantNumeric: "tabular-nums",
  fontFeatureSettings: '"tnum"',
  letterSpacing: "-0.03em",
  lineHeight: 1,
};

// SNS用の売上カード。白地・黒文字のみ。
// variant=app は縦（4:5）、variant=pc は横（16:9）。幅は親で決める。
export default function SnapCard({ name, day, variant }: { name: string; day: SnapDay; variant: Variant }) {
  const isApp = variant === "app";
  const pad = isApp ? 7 : 5; // cqw
  const inner = 100 - pad * 2;

  const tiles = [
    { label: "今日の売上", value: yen(day.today) },
    { label: "累計売上", value: yen(day.total) },
  ];

  // タイル内で使える幅（cqw）: アプリ用は全幅、PC用は右カラム（約36cqw）
  const tileAvail = isApp ? inner - 9 : 36 - 5.5;
  const tileBase = isApp ? 7.5 : 4.6;
  const mainAvail = isApp ? inner : 50;
  const mainBase = isApp ? 15 : 11;

  return (
    <div style={{ containerType: "inline-size", width: "100%" }}>
      <div
        className="bg-white text-gray-950 border border-gray-200 flex flex-col overflow-hidden"
        style={{
          aspectRatio: isApp ? "4 / 5" : "16 / 9",
          padding: `${pad}cqw`,
          borderRadius: isApp ? "4cqw" : "2cqw",
          gap: isApp ? "4cqw" : "3cqw",
        }}
      >
        {/* 表示名と日付 */}
        <div className="flex items-center justify-between" style={{ gap: "3cqw", fontSize: isApp ? "3.4cqw" : "2.2cqw" }}>
          <span className="font-bold truncate min-w-0">{name || " "}</span>
          <span className="font-medium whitespace-nowrap" style={NUM}>{formatCardDate(day.date)}</span>
        </div>

        {/* 本体（見出しの下、残りの高さの中央に置く） */}
        <div
          className="grid min-w-0"
          style={
            isApp
              ? { gap: "6cqw", marginBlock: "auto" }
              : { gridTemplateColumns: "1.4fr 1fr", gap: "4cqw", alignItems: "center", marginBlock: "auto" }
          }
        >
          <div className="grid min-w-0" style={{ gap: isApp ? "2.2cqw" : "1.6cqw" }}>
            <div className="font-medium" style={{ fontSize: isApp ? "3.6cqw" : "2.3cqw" }}>{monthLabel(day.date)}</div>
            <div className="min-w-0">
              <FitText text={yen(day.month)} base={mainBase} avail={mainAvail} className="font-bold" style={NUM} />
            </div>
          </div>

          <div className="grid min-w-0" style={{ gap: isApp ? "3cqw" : "2cqw" }}>
            {tiles.map((t) => (
              <div
                key={t.label}
                className="border border-gray-200 grid min-w-0"
                style={{
                  borderRadius: isApp ? "3cqw" : "1.6cqw",
                  padding: isApp ? "4cqw 4.5cqw" : "2.2cqw 2.8cqw",
                  gap: isApp ? "1cqw" : "0.6cqw",
                }}
              >
                <div className="font-medium" style={{ fontSize: isApp ? "3cqw" : "1.8cqw" }}>{t.label}</div>
                <div className="min-w-0">
                  <FitText text={t.value} base={tileBase} avail={tileAvail} className="font-semibold" style={NUM} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/snap", label: "設定" },
  { href: "/snap/app", label: "アプリ用" },
  { href: "/snap/pc", label: "PC用" },
];

// 3画面の切り替え。date を渡すと、アプリ用／PC用に表示する日付を引き継ぐ。
export default function SnapNav({ date }: { date?: string }) {
  const pathname = usePathname();
  const query = date ? `?date=${encodeURIComponent(date)}` : "";

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xl border-b border-gray-200">
      <div
        className="max-w-5xl mx-auto px-4 pb-3 flex flex-wrap items-center justify-between gap-3"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)" }}
      >
        <h1 className="text-gray-900 font-bold tracking-tight">売上スナップ</h1>
        <nav className="flex gap-1 p-1 rounded-full bg-gray-100 border border-gray-200" aria-label="画面">
          {TABS.map((tab) => {
            const active = pathname === tab.href;
            return (
              <Link
                key={tab.href}
                href={tab.href === "/snap" ? tab.href : `${tab.href}${query}`}
                aria-current={active ? "page" : undefined}
                className={`text-sm font-medium px-4 py-1.5 rounded-full transition-colors ${
                  active ? "bg-gray-900 text-white" : "text-gray-700 hover:text-gray-900"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}

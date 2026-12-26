"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import { useSession, signOut } from "next-auth/react";
import { getApiKey } from "@/lib/channel-store";
import { getTaskManager } from "@/lib/analysis-task-manager";
import { onSyncStatus, getLastSyncError, pushSharedSettings, getSyncDiagnostics } from "@/lib/shared-sync";
import { useChannel } from "@/lib/channel-context";

const navItems = [
  { href: "/workflow", label: "\u5de5\u7a0b\u8868", icon: "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01", local: false },
  { href: "/", label: "\u30c0\u30c3\u30b7\u30e5\u30dc\u30fc\u30c9", icon: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-4 0a1 1 0 01-1-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 01-1 1", local: false },
  { href: "/channel", label: "\u30c1\u30e3\u30f3\u30cd\u30eb\u5206\u6790", icon: "M16 8v8m-4-5v5m-4-2v2m-2 4h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z", local: false },
  { href: "/search", label: "\u52d5\u753b\u691c\u7d22", icon: "M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z", local: false },
  { href: "/ideas", label: "\u4f01\u753b\u51fa\u3057", icon: "M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z", local: false },
  { href: "/ocr", label: "\u53f0\u672c\u8aad\u307f\u53d6\u308a", icon: "M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z", local: true },
  { href: "/analysis", label: "\u53f0\u672c\u5206\u6790", icon: "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4", local: true },
  { href: "/create", label: "\u53f0\u672c\u4f5c\u6210", icon: "M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z", local: false },
  { href: "/video", label: "\u52d5\u753b\u4f5c\u6210", icon: "M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z", local: false },
  { href: "/presets", label: "\u53f0\u672c\u30eb\u30fc\u30eb", icon: "M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4", local: false },
  { href: "/voice", label: "声と型", icon: "M7 8h10M7 12h6m-6 4h8M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z" },
  { href: "/hookdb", label: "\u30d5\u30c3\u30af&CTA", icon: "M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z", local: false },
  { href: "/performance", label: "\u30d1\u30d5\u30a9\u30fc\u30de\u30f3\u30b9", icon: "M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z", local: false },
  { href: "/usage", label: "API\u4f7f\u7528\u6599", icon: "M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 10v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z", local: false },
  { href: "/guide", label: "\u4f7f\u3044\u65b9", icon: "M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253", local: false },
  { href: "/settings", label: "\u8a2d\u5b9a", icon: "M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z", local: true },
];

const ROLE_LABELS: Record<string, string> = {
  owner: "オーナー",
  admin: "管理者",
  editor: "編集者",
  viewer: "閲覧者",
};

export default function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const { channels, activeChannel, setActiveChannelId, addChannel, renameChannel } = useChannel();
  const [ytStatus, setYtStatus] = useState(false);
  const [aiStatus, setAiStatus] = useState(false);
  const [analysisActive, setAnalysisActive] = useState(0);
  const [analysisProgress, setAnalysisProgress] = useState("");
  const [syncStatus, setSyncStatus] = useState<"" | "syncing" | "synced" | "error">("");
  const userRole = (session?.user as { role?: string } | undefined)?.role || "";

  useEffect(() => {
    setYtStatus(!!getApiKey("yt_api_key"));
    setAiStatus(!!getApiKey("ai_api_key"));

    const interval = setInterval(() => {
      setYtStatus(!!getApiKey("yt_api_key"));
      setAiStatus(!!getApiKey("ai_api_key"));
    }, 3000);

    // タスクマネージャーの進捗を購読
    const mgr = getTaskManager();
    const unsubscribe = mgr.subscribe((tasks) => {
      const active = tasks.filter((t) => t.status !== "done" && t.status !== "error");
      setAnalysisActive(active.length);
      const current = tasks.find((t) => t.status !== "done" && t.status !== "error" && t.status !== "queued");
      setAnalysisProgress(current ? current.progress : "");
    });

    const unsubscribeSync = onSyncStatus((status) => {
      setSyncStatus(status);
      if (status === "synced") {
        // 同期完了後にAPIキー状態も更新
        setYtStatus(!!getApiKey("yt_api_key"));
        setAiStatus(!!getApiKey("ai_api_key"));
        setTimeout(() => setSyncStatus(""), 3000);
      }
    });

    return () => { clearInterval(interval); unsubscribe(); unsubscribeSync(); };
  }, []);

  const isLocal = typeof window !== "undefined" && window.location.hostname === "localhost";

  return (
    <aside className={`w-64 min-h-screen ${isLocal ? "bg-[#1a2332]" : "bg-sidebar-bg"} text-sidebar-text flex flex-col shrink-0`}>
      <div className="p-6 border-b border-white/10">
        <div className="flex items-center gap-2">
          <h1 className="text-lg md:text-xl font-bold text-white leading-snug">YouTube×スピ<br className="md:hidden" />自動化ツール</h1>
          {isLocal && (
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-500 text-white">LOCAL</span>
          )}
        </div>
        <p className="text-xs text-sidebar-text/60 mt-1">
          {isLocal ? "ローカル環境（OCR作業用）" : "競合リサーチ & 台本作成"}
        </p>
      </div>
      <div className="px-4 pt-3 pb-1">
        <div className="flex items-center gap-1">
          <select
            value={activeChannel?.id || ""}
            onChange={(e) => setActiveChannelId(e.target.value)}
            className="flex-1 bg-white/10 text-white text-xs rounded px-2 py-1.5 border border-white/10 focus:outline-none focus:border-white/30"
          >
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id} className="bg-gray-800">
                {ch.name}
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              if (!activeChannel) return;
              const name = prompt("新しいチャンネル名:", activeChannel.name);
              if (name && name.trim() && name.trim() !== activeChannel.name) {
                renameChannel(activeChannel.id, name.trim());
                // リネームを即サーバーへ同期（他端末に旧名が残って重複表示になるのを防ぐ）
                setTimeout(() => { pushSharedSettings(); }, 300);
              }
            }}
            disabled={!activeChannel}
            className="shrink-0 w-7 h-7 flex items-center justify-center rounded bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white text-xs transition-colors"
            title="現在のチャンネル名を変更"
          >
            ✏️
          </button>
          <button
            onClick={() => {
              const name = prompt("新しいチャンネル名を入力:");
              if (name?.trim()) addChannel(name.trim());
            }}
            className="shrink-0 w-7 h-7 flex items-center justify-center rounded bg-white/10 hover:bg-white/20 text-white text-sm transition-colors"
            title="チャンネルを追加"
          >
            +
          </button>
        </div>
      </div>
      <nav className="flex-1 p-4 space-y-1">
        {navItems
          .filter((item) => isLocal ? item.local !== false : item.href !== "/ocr")
          .map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                isActive
                  ? "bg-sidebar-active text-white"
                  : "text-sidebar-text/80 hover:bg-white/5 hover:text-white"
              }`}
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d={item.icon} />
              </svg>
              {item.label}
              {analysisActive > 0 && (item.href === "/analysis" || item.href === "/create") && (
                <span className="ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-yellow-500 text-white animate-pulse">
                  {analysisActive}
                </span>
              )}
            </Link>
          );
        })}
        {!isLocal && (
          <div className="pt-4 mt-4 border-t border-white/10 space-y-1">
            <Link
              href="/launch"
              className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium text-sidebar-text/50 hover:bg-white/5 hover:text-white transition-colors"
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15.59 14.37a6 6 0 01-5.84 7.38v-4.8m5.84-2.58a14.98 14.98 0 006.16-12.12A14.98 14.98 0 009.631 8.41m5.96 5.96a14.926 14.926 0 01-5.841 2.58m-.119-8.54a6 6 0 00-7.381 5.84h4.8m2.581-5.84a14.927 14.927 0 00-2.58 5.84m2.699 2.7c-.103.021-.207.041-.311.06a15.09 15.09 0 01-2.448-2.448 14.9 14.9 0 01.06-.312m-2.24 2.39a4.493 4.493 0 00-1.757 4.306 4.493 4.493 0 004.306-1.758M16.5 9a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z" />
              </svg>
              ローンチツールへ
            </Link>
            <Link
              href="/x-post"
              onClick={onNavigate}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                pathname.startsWith("/x-post")
                  ? "bg-sidebar-active text-white"
                  : "text-sidebar-text/50 hover:bg-white/5 hover:text-white"
              }`}
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 4l11.733 16h4.267l-11.733 -16z M4 20l6.768 -6.768m2.46 -2.46l6.772 -6.772" />
              </svg>
              Xポストツールへ
            </Link>
            <Link
              href="/threads"
              onClick={onNavigate}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                pathname.startsWith("/threads")
                  ? "bg-sidebar-active text-white"
                  : "text-sidebar-text/50 hover:bg-white/5 hover:text-white"
              }`}
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 21a9 9 0 100-18 9 9 0 000 18z M15.5 12.5c0 2.5-1.5 4.5-3.5 4.5s-3.5-2-3.5-4.5S10 8 12 8c1.5 0 2.8 1 3.3 2.5" />
              </svg>
              Threads投稿作成ツールへ
            </Link>
            <Link
              href="/reply"
              onClick={onNavigate}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                pathname.startsWith("/reply")
                  ? "bg-sidebar-active text-white"
                  : "text-sidebar-text/50 hover:bg-white/5 hover:text-white"
              }`}
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
              顧客対応ツールへ
            </Link>
          </div>
        )}
      </nav>
      <div className="p-4 border-t border-white/10 space-y-3">
        <div className="bg-white/5 rounded-lg p-3 text-xs space-y-1.5">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${ytStatus ? "bg-green-400" : "bg-amber-400"}`} />
            <span className="text-sidebar-text/60">YouTube API: {ytStatus ? "接続済み" : "未設定"}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${aiStatus ? "bg-green-400" : "bg-amber-400"}`} />
            <span className="text-sidebar-text/60">AI API: {aiStatus ? "接続済み" : "未設定"}</span>
          </div>
          {analysisActive > 0 && (
            <div className="flex items-center gap-2 pt-1 border-t border-white/10">
              <span className="w-2 h-2 rounded-full bg-yellow-400 animate-pulse" />
              <span className="text-sidebar-text/60 truncate">分析中({analysisActive}) {analysisProgress}</span>
            </div>
          )}
          <div
            className="flex items-center gap-2 pt-1 border-t border-white/10 cursor-help"
            title={syncStatus === "error" ? `エラー詳細: ${getLastSyncError() || "(詳細不明)"}\nクリックで診断を表示（クリップボードにもコピー）` : "クリックで同期の診断を表示（接続先DB・サーバー上の台本数・時計のズレ）"}
            onClick={async () => {
              // エラー時も正常時も、切り分け用の診断を出す（オーナーと管理者で見比べる）
              const err = syncStatus === "error" ? getLastSyncError() : "";
              const diag = await getSyncDiagnostics();
              const text = `${err ? `同期エラー詳細:\n${err}\n\n` : ""}同期の診断:\n${diag}`;
              navigator.clipboard?.writeText(text).catch(() => {});
              alert(text);
            }}
          >
            <span className={`w-2 h-2 rounded-full ${
              syncStatus === "syncing" ? "bg-blue-400 animate-pulse" :
              syncStatus === "synced" ? "bg-green-400" :
              syncStatus === "error" ? "bg-red-400" :
              "bg-green-400/50"
            }`} />
            <span className="text-sidebar-text/60">
              {syncStatus === "syncing" ? "同期中..." :
               syncStatus === "synced" ? "同期済み ✓" :
               syncStatus === "error" ? "同期エラー" :
               "同期済み"}
            </span>
          </div>
        </div>
        {session?.user && (
          <div className="flex items-center justify-between">
            <div className="text-xs text-sidebar-text/60">
              <div className="text-white/90 font-medium">{session.user.name}</div>
              <div>{ROLE_LABELS[userRole] || userRole}</div>
            </div>
            <button
              onClick={() => signOut({ callbackUrl: "/login" })}
              className="text-xs text-sidebar-text/50 hover:text-white transition-colors"
            >
              ログアウト
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "売上スナップ",
  description: "今日の売上・月の総売上・累計売上を入力して、SNS用の売上カードを表示する",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "売上スナップ",
  },
};

export default function SnapLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-white text-gray-900">{children}</div>;
}

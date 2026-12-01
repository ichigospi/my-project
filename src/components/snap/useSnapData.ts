"use client";

import { useCallback, useEffect, useState } from "react";
import type { SnapData } from "@/lib/snap";

// /api/snap から表示名と全記録を読む。保存後は reload() で再取得する。
export function useSnapData() {
  const [data, setData] = useState<SnapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/snap", { cache: "no-store" });
      if (!res.ok) throw new Error(`読み込みに失敗しました (${res.status})`);
      const json = await res.json();
      setData({ name: typeof json.name === "string" ? json.name : "", days: Array.isArray(json.days) ? json.days : [] });
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { data, setData, loading, error, reload };
}

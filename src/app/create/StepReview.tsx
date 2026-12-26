"use client";

// ⑦ 添削部屋: ライターが提出した台本をオーナーが添削する部屋。
// - 提出時の台本(submittedScript)と添削中の台本(reviewedScript)の差分を紫色で表示
// - 紫色の箇所をクリックすると変更前テキスト＋オーナーコメント入力を表示
// - 追加ルール提案の確認・コピー・ライブラリ追加
// - 最後に「再提出を依頼」「合格」ボタン → プロジェクト一覧に反映

import { useMemo, useState, useEffect } from "react";
import { resyncSegments } from "@/lib/segments";
import { diffTexts, segKey, formatTranscript, type DiffSeg } from "@/lib/text-diff";
import { addPattern, removePattern, normalizeCategory } from "@/lib/pattern-store";
import { pushSharedSettings } from "@/lib/shared-sync";
import { reviewRoomUrl, refVideoUrls, notifyEvent } from "@/lib/notify";
import { getProfileByChannel, getAnalyses } from "@/lib/script-analysis-store";
import { getApiKey } from "@/lib/channel-store";
import { getAiModel } from "@/lib/ai-model";
import type { ScriptProject, ReviewComment, RuleProposal, FbVideo, FbInstruction, ReviewLearn, ReviewSummary, ReviewSummaryItem } from "@/lib/project-store";
import { getScriptHistory, loadScriptHistory, getProjects, wallCount, WALL_COUNT_DEFINITION, type ProjectMetrics } from "@/lib/project-store";
import { HEADING_MAX, headingLength, headingsToList, renderScriptWithHeadings, type ScriptHeading } from "@/lib/script-headings";
import TarotCardGallery from "@/components/TarotCardGallery";
import { paraDiff, diffStats, inlineDiff } from "@/lib/para-diff";
import { formatDesignSheetForDiscussion, SHEET_FIXED_CONSTRAINTS } from "@/lib/design-sheet";
import { QC_BLACKLIST } from "@/lib/qc-blacklist";
import FingerprintTable from "@/components/FingerprintTable";
import { sectionEditStats } from "@/lib/para-map";
import { signalsDue } from "@/lib/learning";
import type { ProjectSignals } from "@/lib/project-store";
import { VOICE_SLOTS, type VoiceSlot } from "@/lib/voice-types";
import type { EditTriageItem, ParaDiffRowLike } from "@/lib/project-store";

function textHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `${s.length}:${h}`;
}

export default function StepReview({ project, onUpdate }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void }) {
  const [tab, setTab] = useState<"preview" | "edit" | "compare">("preview");
  // 比較タブ: 修正ポイント（AI要約）の状態
  const [sumLoading, setSumLoading] = useState(false);
  const [sumError, setSumError] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [cmpChangedOnly, setCmpChangedOnly] = useState(false);
  const [cmpMarker, setCmpMarker] = useState(true); // 書き換え行の中で変わった言葉にマーカーを付けるか
  const [draft, setDraft] = useState(project.reviewedScript ?? project.submittedScript ?? "");
  const [openSeg, setOpenSeg] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  // FB動画置き場
  const [fbUrl, setFbUrl] = useState("");
  const [fbImages, setFbImages] = useState<Record<string, string[]>>({}); // videoId -> スクショdataURL（抽出用の一時保持）
  const [fbTranscripts, setFbTranscripts] = useState<Record<string, string>>({}); // videoId -> 貼り付けテキスト
  const [fbExtracting, setFbExtracting] = useState<string | null>(null);
  const [fbError, setFbError] = useState("");
  // サムネ指示（合格時にテロップ文言と参考デザイン元URLをディレクターへ送る）
  const [thumbTelop, setThumbTelop] = useState(project.thumbTelop ?? "");
  const [thumbDesignUrl, setThumbDesignUrl] = useState(project.thumbDesignUrl ?? "");

  const submitted = project.submittedScript || "";
  const reviewed = project.reviewedScript ?? submitted;

  // 編集内容の自動保存（1.5秒デバウンス）。
  // 以前は「保存してプレビュー」を押すまでメモリ上にしかなく、リロードや「元に戻す」誤爆で未保存分が消えていた
  useEffect(() => {
    if (tab !== "edit") return;
    if (draft === (project.reviewedScript ?? project.submittedScript ?? "")) return;
    const t = setTimeout(() => {
      onUpdate({ ...project, reviewedScript: draft });
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, tab]);
  const comments = project.reviewComments || [];
  // 同一内容（カテゴリ＋タイトル）の提案は最初の1件だけ表示（過去の重複送信データ対策）
  const proposals = (() => {
    const seen = new Set<string>();
    return (project.ruleProposals || []).filter((p) => {
      const key = `${p.category}|${p.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  })();

  const segs: DiffSeg[] = useMemo(() => diffTexts(submitted, reviewed), [submitted, reviewed]);
  const changedCount = segs.filter((s) => s.type !== "same").length;

  // 比較タブ: 段落単位の差分と、修正ポイントの鮮度（原文か完成台本が変わったら作り直す）
  const cmpRows = useMemo(() => paraDiff(submitted, reviewed), [submitted, reviewed]);
  const cmpStats = useMemo(() => diffStats(cmpRows), [cmpRows]);
  const cmpHash = textHash(submitted + "\u0000" + reviewed);
  const summary = project.reviewSummary;
  // 古い形式（items 無し）や台本が変わった後のものは作り直す
  const summaryValid = !!summary && summary.hash === cmpHash && Array.isArray(summary.items);
  const runReviewSummary = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setSumError("AI APIキーを設定してください"); return; }
    setSumLoading(true); setSumError("");
    try {
      const res = await fetch("/api/script/review-summary", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submitted, reviewed, comments: project.reviewComments || [], aiApiKey, aiModel: getAiModel("check") }),
      });
      const d = await res.json();
      if (d.error) { setSumError(d.error); return; }
      const s = d.summary as Pick<ReviewSummary, "items" | "nextTime" | "tagCounts" | "overall">;
      setTagFilter(null);
      onUpdate({ ...project, reviewSummary: { at: new Date().toISOString(), hash: cmpHash, items: s.items || [], nextTime: s.nextTime || [], tagCounts: s.tagCounts || {}, overall: s.overall } });
      pushSharedSettings();
    } catch (e) {
      setSumError(e instanceof Error ? e.message : "修正ポイントの作成に失敗しました");
    } finally { setSumLoading(false); }
  };

  // 元ネタ台本（台本の右隣に表示。文末で改行して読みやすく整形）
  const [refTab, setRefTab] = useState(0);
  const refScripts = useMemo(
    () => getAnalyses().filter((a) => project.analyses?.includes(a.id) && a.transcript),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project.id]
  );

  if (!submitted) {
    return (
      <div className="w-full max-w-3xl">
        <h2 className="text-xl font-bold mb-2">⑦ 添削部屋</h2>
        <div className="bg-card-bg rounded-xl p-8 text-center text-gray-400 border border-gray-100 mb-4">
          <p>まだ台本が提出されていません</p>
          <p className="text-sm mt-1">⑥台本出力で「台本を提出」を押すと、ここに反映されます</p>
        </div>
        {project.generatedScript && (
          <div className="bg-card-bg rounded-xl p-5 border border-gray-100 text-sm leading-7 whitespace-pre-wrap text-gray-700">
            {project.generatedScript}
          </div>
        )}
      </div>
    );
  }

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTick, setHistoryTick] = useState(0); // IndexedDB から履歴を読み終えたら再描画
  useEffect(() => { if (historyOpen) void loadScriptHistory(project.id).then(() => setHistoryTick((t) => t + 1)); }, [historyOpen, project.id]);
  // サーバー側の履歴（上書きで消えた台本の復元用。サーバーは本文が変わるたびに前の版を最大8件退避している）
  type ServerSnap = { at: string; savedAt: string; status?: string; title?: string; generatedScript?: string; submittedScript?: string; reviewedScript?: string };
  const [serverHist, setServerHist] = useState<ServerSnap[] | null>(null);
  const [serverHistBusy, setServerHistBusy] = useState(false);
  const [serverHistError, setServerHistError] = useState("");
  const loadServerHistory = async () => {
    setServerHistBusy(true); setServerHistError("");
    try {
      const res = await fetch(`/api/projects/inspect?id=${encodeURIComponent(project.id)}`);
      const d = await res.json();
      if (d.error) { setServerHistError(String(d.error)); return; }
      setServerHist(Array.isArray(d.history) ? (d.history as ServerSnap[]) : []);
    } catch (e) { setServerHistError(e instanceof Error ? e.message : "サーバー履歴の取得に失敗しました"); }
    finally { setServerHistBusy(false); }
  };
  // 編集タブの日本語校閲（オーナーの手直し後の誤字・崩れを確認する）
  type RvProofItem = { original: string; issue: string; fix: string; level: "broken" | "unnatural"; found: boolean };
  const [rvProofing, setRvProofing] = useState(false);
  const [rvProofItems, setRvProofItems] = useState<RvProofItem[] | null>(null);
  const [rvProofCounts, setRvProofCounts] = useState<{ broken: number; unnatural: number } | null>(null);
  const [rvProofError, setRvProofError] = useState("");
  const runReviewProofread = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setRvProofError("AI APIキーを設定してください"); return; }
    if (!draft.trim()) return;
    setRvProofing(true); setRvProofError("");
    try {
      const res = await fetch("/api/script/proofread", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: draft, aiApiKey, aiModel: getAiModel("check") }),
      });
      const d = await res.json();
      if (d.error) { setRvProofError(d.error); return; }
      setRvProofItems(d.items as RvProofItem[]);
      setRvProofCounts(d.counts as { broken: number; unnatural: number });
    } catch (e) {
      setRvProofError(e instanceof Error ? e.message : "日本語校閲に失敗しました");
    } finally { setRvProofing(false); }
  };
  const applyReviewProofFixes = (targets: RvProofItem[]) => {
    let text = draft;
    const remaining: RvProofItem[] = [];
    for (const it of rvProofItems || []) {
      if (targets.includes(it) && text.includes(it.original)) text = text.replace(it.original, it.fix);
      else remaining.push(targets.includes(it) ? { ...it, found: false } : it);
    }
    setDraft(text);
    setRvProofItems(remaining);
  };

  const saveDraft = () => {
    if (draft !== reviewed) onUpdate({ ...project, reviewedScript: draft });
  };

  const openComment = (key: string) => {
    setOpenSeg(key);
    setCommentDraft(comments.find((c) => c.id === key)?.comment || "");
  };

  const saveComment = (seg: DiffSeg) => {
    const key = segKey(seg);
    const rest = comments.filter((c) => c.id !== key);
    const next: ReviewComment[] = commentDraft.trim()
      ? [...rest, { id: key, original: seg.original, changed: seg.text, comment: commentDraft.trim(), createdAt: new Date().toISOString() }]
      : rest;
    onUpdate({ ...project, reviewComments: next });
    setOpenSeg(null);
  };

  // 添削から学ぶ: 提出台本と添削後の差分から、ルール候補・消された言い回し・型の有効性を取り出す（合格時に自動。手動でも可）
  const [learning, setLearning] = useState(false);
  const [learnError, setLearnError] = useState("");
  const learnFromReview = async (base?: ScriptProject): Promise<ReviewLearn | null> => {
    const aiApiKey = getApiKey("ai_api_key");
    const cur = base || project;
    if (!aiApiKey || !cur.submittedScript || !reviewed.trim()) return null;
    setLearning(true); setLearnError("");
    try {
      const res = await fetch("/api/script/review-learn", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submitted: cur.submittedScript, reviewed, techniques: cur.cardPlan?.techniques || [], channelId: cur.channelId || "", projectId: cur.id, comments: cur.reviewComments || [], aiApiKey, aiModel: getAiModel("check") }),
      });
      const data = await res.json().catch(() => ({ error: `サーバーエラー（HTTP ${res.status}）` }));
      if (data.error) { setLearnError(data.error); return null; }
      const learned: ReviewLearn = { at: new Date().toISOString(), rewritePatterns: data.learned?.rewritePatterns || [], bannedPhrases: data.learned?.bannedPhrases || [], techniques: data.learned?.techniques || [], candidates: data.candidates || [] };
      return learned;
    } catch { setLearnError("添削の分析に失敗しました"); return null; }
    finally { setLearning(false); }
  };
  const runLearn = async () => {
    const learned = await learnFromReview();
    if (learned) { onUpdate({ ...project, reviewLearn: learned }); pushSharedSettings(); }
  };
  // 学んだ書き直しの型を「追加ルール提案」に入れる（既存の採用フローでライブラリへ）
  const proposeLearned = (i: number) => {
    const rl = project.reviewLearn; if (!rl) return;
    const p = rl.rewritePatterns[i]; if (!p || p.proposed) return;
    const item: RuleProposal = { id: `rp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, category: normalizeCategory(p.category), title: p.title, content: p.content, reason: p.reason || "添削の差分から", status: "proposed", createdAt: new Date().toISOString() };
    onUpdate({ ...project, ruleProposals: [...(project.ruleProposals || []), item], reviewLearn: { ...rl, rewritePatterns: rl.rewritePatterns.map((x, k) => (k === i ? { ...x, proposed: true } : x)) } });
    pushSharedSettings();
  };
  const [banBusy, setBanBusy] = useState<string | null>(null);
  const registerBan = async (phrase: string, reason: string) => {
    setBanBusy(phrase);
    try {
      const res = await fetch("/api/custom-bans", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", phrase, reason }) });
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      if (data.error) { setLearnError(data.error); return; }
      const rl = project.reviewLearn; if (!rl) return;
      onUpdate({ ...project, reviewLearn: { ...rl, bannedPhrases: rl.bannedPhrases.map((b) => (b.phrase === phrase ? { ...b, registered: true } : b)), candidates: (rl.candidates || []).filter((c) => c.phrase !== phrase) } });
      pushSharedSettings();
    } catch { setLearnError("禁止表現の登録に失敗しました"); }
    finally { setBanBusy(null); }
  };

  // テロップ見出し（タロットのみ）: 合格時に自動生成。手動で再生成・編集できる
  const [headingsBusy, setHeadingsBusy] = useState(false);
  const [headingsError, setHeadingsError] = useState("");
  const [headingsCopied, setHeadingsCopied] = useState<"list" | "script" | null>(null);
  const generateHeadings = async (base?: ScriptProject): Promise<ScriptHeading[] | null> => {
    const cur = base || project;
    if (cur.style !== "tarot") return null;
    const script = cur.reviewedScript || cur.generatedScript || "";
    if (!script.trim()) return null;
    setHeadingsBusy(true); setHeadingsError("");
    try {
      const res = await fetch("/api/script/headings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script, title: cur.title, theme: cur.cardPlan?.backbone?.theme || "", cardCount: cur.cardPlan?.slots?.filter((s) => s.card).length || 0, aiApiKey: getApiKey("ai_api_key"), aiModel: getAiModel("check") }),
      });
      const data = await res.json().catch(() => ({ error: `サーバーエラー（HTTP ${res.status}）` }));
      if (data.error) { setHeadingsError(data.error); return null; }
      return Array.isArray(data.headings) ? (data.headings as ScriptHeading[]) : null;
    } catch { setHeadingsError("見出しの生成に失敗しました"); return null; }
    finally { setHeadingsBusy(false); }
  };
  const runHeadings = async () => {
    const hs = await generateHeadings();
    if (hs) { onUpdate({ ...project, scriptHeadings: hs, scriptHeadingsAt: new Date().toISOString() }); pushSharedSettings(); }
  };
  const editHeading = (i: number, text: string) => {
    const hs = (project.scriptHeadings || []).map((h, k) => (k === i ? { ...h, text } : h));
    onUpdate({ ...project, scriptHeadings: hs });
  };
  const copyHeadings = (mode: "list" | "script") => {
    const hs = project.scriptHeadings || [];
    const text = mode === "list" ? headingsToList(hs) : renderScriptWithHeadings(reviewed, hs);
    navigator.clipboard.writeText(text);
    setHeadingsCopied(mode);
    setTimeout(() => setHeadingsCopied(null), 2000);
  };

  const decide = (result: "approved" | "rejected") => {
    const telop = thumbTelop.trim();
    const designUrl = thumbDesignUrl.trim();
    if (result === "approved" && !telop && !confirm("サムネテロップが未入力です。テロップなしのまま合格にしますか？")) return;
    if (result === "approved") {
      // 計測（段0）: オーナーが書き換えた段落数（提出原文と完成台本の段落差分）
      const metrics: ProjectMetrics = { ...(project.metrics || {}), ownerChangedParas: cmpStats.changed + cmpStats.removed + cmpStats.added, ownerTotalParas: cmpRows.filter((r) => r.kind !== "added").length };
      // 段落↔区間の後付け（段7）: 提出原文の段落を設計書の行に当て、区間ごとの修正数を残す（型への帰属の元）
      const sectionEdits = project.designSheet ? sectionEditStats(cmpRows, project.designSheet, submitted) : undefined;
      const approvedProject: ScriptProject = {
        ...project,
        metrics,
        ...(sectionEdits ? { sectionEdits } : {}),
        thumbTelop: telop,
        thumbDesignUrl: designUrl,
        scriptReviewStatus: "approved",
        approvedAt: new Date().toISOString(),
        generatedScript: reviewed, // 添削後の台本を最終稿として反映
        scriptSegments: resyncSegments(project.scriptSegments, reviewed),
        status: "completed",
      };
      onUpdate(approvedProject);
      // 添削から学ぶ（差分の分析はAIなので非同期。結果はこの企画に保存して下のパネルに出す）
      // テロップ見出し（タロット）も合格時に生成する。2つの非同期結果は片方が片方を消さないよう、順に重ねて保存する
      let latest: ScriptProject = approvedProject;
      void learnFromReview(approvedProject).then((learned) => { if (learned) { latest = { ...latest, reviewLearn: learned }; onUpdate(latest); pushSharedSettings(); } });
      void generateHeadings(approvedProject).then((hs) => { if (hs) { latest = { ...latest, scriptHeadings: hs, scriptHeadingsAt: new Date().toISOString() }; onUpdate(latest); pushSharedSettings(); } });
    } else {
      // 計測（段0）: 再提出の依頼＝壁打ち1回
      onUpdate({ ...project, thumbTelop: telop, thumbDesignUrl: designUrl, scriptReviewStatus: "rejected", metrics: { ...(project.metrics || {}), rejectCount: (project.metrics?.rejectCount || 0) + 1 } });
    }
    notifyEvent(result, {
      title: project.title, channelName: getProfileByChannel(project.channelId || "").channelName || "", channelId: project.channelId,
      reviewUrl: reviewRoomUrl(project.id), refUrls: refVideoUrls(project.referenceVideos),
      assigneeAccountId: project.assigneeAccountId, assigneeName: project.assigneeName,
      ...(result === "approved" ? { thumbTelop: telop || undefined, thumbDesignUrl: designUrl || undefined } : {}),
    });
  };

  const updateProposal = (id: string, patch: Partial<RuleProposal>) => {
    onUpdate({ ...project, ruleProposals: proposals.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  };

  const copyProposal = (p: RuleProposal) => {
    navigator.clipboard.writeText(`【追加ルール要請】[${p.category}] ${p.title}\n${p.content}\n（理由: ${p.reason}）`);
    setCopied(p.id);
    setTimeout(() => setCopied(null), 2000);
  };

  const adoptToLibrary = (p: RuleProposal) => {
    const item = addPattern({ category: p.category, title: p.title, content: p.content, channelId: project.channelId });
    updateProposal(p.id, { status: "adopted", adoptedPatternId: item.id });
    setTimeout(() => { pushSharedSettings(); }, 300);
  };

  // ライブラリ追加の取り消し（パターンを削除して提案を未採用に戻す）
  const unadoptFromLibrary = (p: RuleProposal) => {
    if (!confirm(`「${p.title}」のライブラリ追加を取り消しますか？`)) return;
    if (p.adoptedPatternId) removePattern(p.adoptedPatternId);
    updateProposal(p.id, { status: "proposed", adoptedPatternId: undefined });
    setTimeout(() => { pushSharedSettings(); }, 300);
  };

  // ===== FB動画置き場 =====
  const fbVideos = project.fbVideos || [];

  const addFbVideo = () => {
    const v: FbVideo = { id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, url: fbUrl.trim(), createdAt: new Date().toISOString() };
    onUpdate({ ...project, fbVideos: [...fbVideos, v] });
    setFbUrl("");
  };

  const removeFbVideo = (id: string) => {
    if (!confirm("このFB動画を削除しますか？（抽出済みの指示も消えます）")) return;
    onUpdate({ ...project, fbVideos: fbVideos.filter((v) => v.id !== id) });
  };

  // スクショ読み込み（大きい画像は幅1600pxに縮小してから送る）
  const loadFbImages = (videoId: string, files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 1600;
          const scale = img.width > maxW ? maxW / img.width : 1;
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
          setFbImages((prev) => ({ ...prev, [videoId]: [...(prev[videoId] || []), dataUrl] }));
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  };

  // スクショ/テキストから指示を抽出
  const extractInstructions = async (v: FbVideo) => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setFbError("AI APIキーを設定してください"); return; }
    const images = fbImages[v.id] || [];
    const transcript = (fbTranscripts[v.id] ?? v.transcript ?? "").trim();
    if (images.length === 0 && !transcript) { setFbError("文字起こしのスクショを追加するか、テキストを貼り付けてください"); return; }
    setFbExtracting(v.id);
    setFbError("");
    try {
      const res = await fetch("/api/review/extract-instructions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: transcript || undefined, images: images.length > 0 ? images : undefined, aiApiKey, aiModel: getAiModel("check") }),
      });
      const data = await res.json();
      if (data.error) { setFbError(data.error); return; }
      const items = (data.items || []) as FbInstruction[];
      onUpdate({
        ...project,
        fbVideos: fbVideos.map((x) => (x.id === v.id ? { ...x, transcript: transcript || x.transcript, extracted: items } : x)),
      });
      setFbImages((prev) => ({ ...prev, [v.id]: [] }));
    } catch { setFbError("指示の抽出に失敗しました"); }
    finally { setFbExtracting(null); }
  };

  const copyInstruction = (it: FbInstruction, key: string) => {
    const head = it.type === "ツール修正" ? "【ツール修正要請】" : it.type === "台本ルール" ? "【台本ルール要請】" : "【台本修正指示】";
    navigator.clipboard.writeText(`${head}${it.category ? `[${it.category}] ` : ""}\n${it.content}\n（元発言: ${it.quote}）`);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  const statusBadge =
    project.scriptReviewStatus === "approved" ? { label: "✅ 合格", cls: "bg-green-100 text-green-700" }
    : project.scriptReviewStatus === "rejected" ? { label: "🔁 再提出待ち", cls: "bg-red-100 text-red-700" }
    : { label: "🟣 台本添削待ち", cls: "bg-purple-100 text-purple-700" };

  return (
    <div className={`w-full ${refScripts.length > 0 ? "max-w-[1500px]" : "max-w-3xl"}`}>
      <div className="flex items-center gap-3 mb-2 flex-wrap">
        <h2 className="text-xl font-bold">⑦ 添削部屋</h2>
        <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${statusBadge.cls}`}>{statusBadge.label}</span>
        {project.submittedWithWarnings && project.submittedWithWarnings.length > 0 ? (
          <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-amber-100 text-amber-800" title={project.submittedWithWarnings.join(" / ")}>
            ⚠ 提出前チェック未クリアのまま提出（{project.submittedWithWarnings.join("／")}）
          </span>
        ) : project.submittedWithWarnings ? (
          <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-green-100 text-green-700">✅ 提出前チェック両方クリア</span>
        ) : null}
      </div>
      <p className="text-sm text-gray-500 mb-4">
        紫色＝オーナーが変更した箇所（クリックで変更前とコメントを表示）。変更箇所: {changedCount}件 / コメント: {comments.length}件
      </p>

      {/* 計測（段0）: この企画の数字と、同チャンネルで合格した直近3本。設計を変えるたびに「壁打ちが減ったか」をここで比べる */}
      <MetricsPanel project={project} onUpdate={onUpdate} />

      <div className={`grid gap-4 mb-6 items-start ${refScripts.length > 0 && tab !== "compare" ? "lg:grid-cols-2" : ""}`}>
        {/* 左: 添削対象の台本 */}
        <div className="min-w-0">
      {/* タブ */}
      <div className="flex gap-2 mb-3">
        <button onClick={() => { saveDraft(); setTab("preview"); }}
          className={`px-3 py-1.5 rounded-lg text-sm ${tab === "preview" ? "bg-accent text-white" : "bg-gray-100 text-gray-600"}`}>
          添削プレビュー
        </button>
        <button onClick={() => { setDraft(reviewed); setTab("edit"); }}
          className={`px-3 py-1.5 rounded-lg text-sm ${tab === "edit" ? "bg-accent text-white" : "bg-gray-100 text-gray-600"}`}>
          添削する（編集）
        </button>
        <button onClick={() => { saveDraft(); setTab("compare"); }}
          className={`px-3 py-1.5 rounded-lg text-sm ${tab === "compare" ? "bg-accent text-white" : "bg-gray-100 text-gray-600"}`}
          title="提出台本の原文と完成台本を横並びで比較">
          比較（原文 ⇄ 完成）
        </button>
        {project.designSheet && (
          <button onClick={() => navigator.clipboard.writeText(formatDesignSheetForDiscussion(project.designSheet!, { projectId: project.id, fixedConstraints: SHEET_FIXED_CONSTRAINTS, banWords: QC_BLACKLIST.filter((r) => r.level === "fail" && r.label).map((r) => r.label as string), script: reviewed }))}
            title="設計書＋固定の制約＋この台本を、外のAIに貼れる形でコピー"
            className="ml-auto px-3 py-1.5 rounded-lg bg-gray-900 text-white text-sm hover:bg-gray-800">壁打ち用にコピー（設計書＋台本）</button>
        )}
        <button onClick={() => navigator.clipboard.writeText(reviewed)}
          className={`${project.designSheet ? "" : "ml-auto "}px-3 py-1.5 rounded-lg border border-gray-200 text-sm hover:bg-gray-50`}>コピー</button>
      </div>

      {/* タロット: 台本の本文から読み取った実際のカードの絵柄（差し替え後のカードもここで確認できる） */}
      {project.style === "tarot" && (
        <div className="max-w-3xl">
          <TarotCardGallery text={`${project.abstractLogic || ""}\n${project.structureProposal?.concept || ""}`} script={tab === "edit" ? draft : reviewed} hidden={project.galleryHiddenCards} onHide={(next) => { onUpdate({ ...project, galleryHiddenCards: next }); pushSharedSettings(); }} />
        </div>
      )}

      {/* 編集タブ */}
      {tab === "edit" && (
        <div className="mb-6">
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)}
            onBlur={() => { saveDraft(); pushSharedSettings(); }}
            className="w-full h-[480px] p-4 rounded-xl border border-gray-200 text-sm leading-6 focus:outline-none focus:border-accent font-sans" />
          <p className="text-xs text-gray-400 mt-1">※ 編集内容は自動保存されます（1.5秒ごと）</p>
          <div className="flex gap-2 mt-2">
            <button onClick={() => { saveDraft(); setTab("preview"); }}
              className="px-4 py-2 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent/90">保存してプレビュー</button>
            <button onClick={() => { if (confirm("編集中の内容を破棄して、最後に保存した状態に戻しますか？")) setDraft(reviewed); }}
              className="px-4 py-2 rounded-lg border border-gray-200 text-sm hover:bg-gray-50">元に戻す</button>
          </div>
          <div className="mt-2">
            <button onClick={() => setHistoryOpen((v) => !v)}
              className="text-xs text-gray-500 underline underline-offset-2 hover:text-accent">
              {historyOpen ? "▲ 履歴を閉じる" : "🕘 履歴から復元（上書きで消えた台本を戻す）"}
            </button>
            {historyOpen && (() => {
              void historyTick;
              const hist = getScriptHistory(project.id);
              const label = (f: string) => (f === "reviewedScript" ? "添削後" : f === "submittedScript" ? "提出時" : "台本出力");
              return (
                <div className="mt-2 bg-gray-50 rounded-xl p-4 border border-gray-200">
                  <p className="text-sm text-gray-600 mb-2">この端末に残っている、上書き前の台本です。選ぶと編集欄に読み込みます。読み込んだら「保存してプレビュー」で確定してください。</p>
                  {hist.length === 0 ? (
                    <p className="text-sm text-gray-400">履歴はまだありません（この機能の導入後に保存された台本から残ります）。</p>
                  ) : (
                    <ul className="space-y-2">
                      {hist.map((h, idx) => (
                        <li key={idx} className="flex items-center justify-between gap-3 bg-white rounded-lg p-2.5 border border-gray-100">
                          <div className="text-sm text-gray-700 min-w-0">
                            <span className="font-medium">{new Date(h.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</span>
                            <span className="ml-2 text-xs text-gray-500">{label(h.field)} / {h.text.replace(/\s/g, "").length.toLocaleString()}字</span>
                            <p className="text-xs text-gray-400 truncate">{h.text.slice(0, 60)}…</p>
                          </div>
                          <button onClick={() => { if (confirm("この版を編集欄に読み込みますか？（今の編集内容は置き換わります）")) { setDraft(h.text); setHistoryOpen(false); } }}
                            className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-accent text-white hover:bg-accent/90">読み込む</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {/* サーバーの履歴 */}
                  <div className="mt-4 pt-3 border-t border-gray-200">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm text-gray-600">サーバーに退避されている版（別の端末で上書きされた場合はこちら）</p>
                      <button onClick={() => void loadServerHistory()} disabled={serverHistBusy}
                        className="text-xs px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-100 disabled:opacity-50">
                        {serverHistBusy ? "取得中..." : serverHist ? "再取得" : "☁ サーバー履歴を取得"}
                      </button>
                      {serverHistError && <span className="text-xs text-red-600">{serverHistError}</span>}
                    </div>
                    {serverHist && (serverHist.length === 0 ? (
                      <p className="text-sm text-gray-400 mt-2">サーバーに退避された版はありません（本文が変わる上書きがサーバーで起きた時だけ残ります）。</p>
                    ) : (
                      <ul className="space-y-2 mt-2">
                        {serverHist.flatMap((h, idx) => (["reviewedScript", "submittedScript", "generatedScript"] as const)
                          .filter((f) => typeof h[f] === "string" && (h[f] as string).trim())
                          .map((f) => (
                            <li key={`${idx}-${f}`} className="flex items-center justify-between gap-3 bg-white rounded-lg p-2.5 border border-gray-100">
                              <div className="text-sm text-gray-700 min-w-0">
                                <span className="font-medium">{h.at ? new Date(h.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "日時不明"}</span>
                                <span className="ml-2 text-xs text-gray-500">{label(f)} / {(h[f] as string).replace(/\s/g, "").length.toLocaleString()}字{h.savedAt ? `（退避: ${new Date(h.savedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}）` : ""}</span>
                                <p className="text-xs text-gray-400 truncate">{(h[f] as string).slice(0, 60)}…</p>
                              </div>
                              <button onClick={() => { if (confirm("この版を編集欄に読み込みますか？（今の編集内容は置き換わります）")) { setDraft(h[f] as string); setHistoryOpen(false); } }}
                                className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-accent text-white hover:bg-accent/90">読み込む</button>
                            </li>
                          )))}
                      </ul>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
          <div className="mt-3">
            <button onClick={runReviewProofread} disabled={rvProofing}
              className="text-xs px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50">
              {rvProofing ? "校閲中..." : "✍️ 日本語校閲（この編集内容を一文ずつチェック）"}
            </button>
            {rvProofError && <p className="text-sm text-red-600 mt-2">{rvProofError}</p>}
            {rvProofItems && (
              <div className="mt-2 bg-rose-50 rounded-xl p-4 border border-rose-200">
                <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
                  <p className="text-sm font-semibold text-rose-900">崩壊 {rvProofCounts?.broken ?? 0} 件 ／ 不自然 {rvProofCounts?.unnatural ?? 0} 件</p>
                  <div className="flex gap-2">
                    {rvProofItems.some((it) => it.found) && (
                      <button onClick={() => applyReviewProofFixes(rvProofItems.filter((it) => it.found))}
                        className="text-xs px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700">見つかった修正をすべて適用</button>
                    )}
                    <button onClick={() => { setRvProofItems(null); setRvProofCounts(null); }}
                      className="text-xs px-3 py-1.5 rounded-lg border border-rose-300 text-rose-800 hover:bg-rose-100">閉じる</button>
                  </div>
                </div>
                {rvProofItems.length === 0 ? <p className="text-sm text-rose-900">✅ 未適用の指摘はありません。</p> : (
                  <ol className="space-y-2">
                    {rvProofItems.map((it, i) => (
                      <li key={i} className="bg-white rounded-lg p-3 border border-rose-100">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="text-sm"><span className={`inline-block px-1.5 py-0.5 rounded text-xs font-bold mr-2 ${it.level === "broken" ? "bg-red-600 text-white" : "bg-amber-400 text-white"}`}>{it.level === "broken" ? "崩壊" : "不自然"}</span><span className="text-gray-500">原文：</span>{it.original}</p>
                            <p className="text-sm text-rose-800">問題：{it.issue}</p>
                            <p className="text-sm"><span className="text-gray-500">修正案：</span><span className="font-medium">{it.fix}</span></p>
                            {!it.found && <p className="text-xs text-gray-400">※ 原文が一致しないため自動適用できません</p>}
                          </div>
                          {it.found && <button onClick={() => applyReviewProofFixes([it])} className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-rose-300 text-rose-800 hover:bg-rose-100">適用</button>}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
                <p className="text-xs text-gray-500 mt-2">※ 適用後は「保存してプレビュー」で確定してください。</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* プレビュータブ（差分表示） */}
      {tab === "preview" && (
        <div className="bg-card-bg rounded-xl p-5 border border-gray-100 mb-6 text-sm leading-7 whitespace-pre-wrap">
          {segs.map((seg, i) => {
            const key = segKey(seg);
            if (seg.type === "same") return <span key={i}>{seg.text}</span>;
            const hasComment = comments.some((c) => c.id === key);
            const label = seg.type === "removed" ? "【削除】" : seg.text;
            return (
              <span key={i} className="relative">
                <span onClick={() => openComment(key)}
                  className={`cursor-pointer rounded px-0.5 transition-colors ${seg.type === "removed" ? "bg-purple-200 text-purple-800 text-xs font-medium" : "bg-purple-100 text-purple-900 hover:bg-purple-200"} ${hasComment ? "underline decoration-purple-500 decoration-2" : ""}`}
                  title="クリックで変更前テキストとコメントを表示">
                  {label}{hasComment ? " 💬" : ""}
                </span>
                {openSeg === key && (
                  <span className="absolute left-0 top-full z-20 mt-1 block w-80 max-w-[80vw] bg-white rounded-xl shadow-xl border border-purple-200 p-3 text-xs leading-5" onClick={(e) => e.stopPropagation()}>
                    <span className="block font-semibold text-purple-700 mb-1">変更前:</span>
                    <span className="block bg-gray-50 rounded p-2 mb-2 max-h-32 overflow-y-auto whitespace-pre-wrap text-gray-700">{seg.original || "（新規追加のため変更前テキストなし）"}</span>
                    <span className="block font-semibold text-purple-700 mb-1">オーナーコメント:</span>
                    <textarea value={commentDraft} onChange={(e) => setCommentDraft(e.target.value)} placeholder="なぜ変えたか・ライターへの指導コメント"
                      className="w-full h-16 p-2 rounded border border-gray-200 focus:outline-none focus:border-purple-400" />
                    <span className="flex gap-2 mt-2">
                      <button onClick={() => saveComment(seg)} className="px-3 py-1 rounded bg-purple-600 text-white hover:bg-purple-700">保存</button>
                      <button onClick={() => setOpenSeg(null)} className="px-3 py-1 rounded border border-gray-200 hover:bg-gray-50">閉じる</button>
                    </span>
                  </span>
                )}
              </span>
            );
          })}
        </div>
      )}

      {/* 比較タブ: 提出台本原文と完成台本を横並び（文で揃える）。行ごとに「なぜ直したか」、下に次回の改善ポイント */}
      {tab === "compare" && (() => {
        const items = summaryValid ? summary!.items : [];
        const itemsByRow = new Map<number, ReviewSummaryItem[]>();
        for (const it of items) { const arr = itemsByRow.get(it.row) || []; arr.push(it); itemsByRow.set(it.row, arr); }
        const tagEntries = Object.entries(summaryValid ? summary!.tagCounts : {}).sort((a, b) => b[1] - a[1]);
        const hasDiff = cmpStats.changed + cmpStats.removed + cmpStats.added > 0;
        return (
        <div className="mb-6">
          <div className="mb-3">
            <FingerprintTable columns={[{ label: "元台本", text: refScripts[0]?.transcript || "" }, { label: "提出原文", text: submitted }, { label: "完成台本", text: reviewed }]} />
          </div>
          <div className="flex items-center gap-3 mb-2 text-xs text-gray-500 flex-wrap">
            <span>全{cmpRows.length}行</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded bg-amber-100 border border-amber-300" />書き換え {cmpStats.changed}</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded bg-red-100 border border-red-300" />削除 {cmpStats.removed}</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded bg-green-100 border border-green-300" />追加 {cmpStats.added}</span>
            <label className="ml-auto inline-flex items-center gap-1 cursor-pointer select-none">
              <input type="checkbox" checked={cmpMarker} onChange={(e) => setCmpMarker(e.target.checked)} />
              変わった言葉にマーカー
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer select-none">
              <input type="checkbox" checked={cmpChangedOnly} onChange={(e) => setCmpChangedOnly(e.target.checked)} />
              変わった行だけ
            </label>
          </div>

          {/* 修正ポイントの作成ボタン＋傾向（タグ別の件数。押すとその行だけに絞る） */}
          <div className="flex items-center gap-2 flex-wrap mb-2">
            <button onClick={() => void runReviewSummary()} disabled={sumLoading || !hasDiff}
              className="px-4 py-2 rounded-lg bg-purple-600 text-white text-sm font-medium hover:bg-purple-700 disabled:opacity-50">
              {sumLoading ? "AIが読んでいます…" : summaryValid ? "🔍 修正ポイントを作り直す" : summary ? "🔍 修正ポイントを出す（台本が変わっています）" : "🔍 修正ポイントを出す"}
            </button>
            {summary && <span className="text-xs text-gray-400">{new Date(summary.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} 作成</span>}
            {sumError && <span className="text-xs text-red-600">{sumError}</span>}
            {summaryValid && items.length === 0 && <span className="text-xs text-gray-500">根本的な直しは見つかりませんでした（細かい直しだけ）</span>}
          </div>
          {summaryValid && tagEntries.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap mb-2 text-sm">
              <span className="text-xs text-gray-500 mr-1">今回の傾向:</span>
              <button onClick={() => setTagFilter(null)} className={`px-2.5 py-1 rounded-full border ${!tagFilter ? "bg-purple-600 text-white border-purple-600" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"}`}>すべて</button>
              {tagEntries.map(([t, n]) => (
                <button key={t} onClick={() => setTagFilter(tagFilter === t ? null : t)}
                  className={`px-2.5 py-1 rounded-full border ${tagFilter === t ? "bg-purple-600 text-white border-purple-600" : "bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100"}`}>
                  {t} <span className="font-semibold">{n}</span>
                </button>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-gray-200 overflow-hidden">
            <div className="grid grid-cols-2 text-xs font-semibold bg-gray-50 border-b border-gray-200">
              <div className="px-3 py-2 border-r border-gray-200">📝 提出台本（原文）<span className="ml-2 font-normal text-gray-400">{submitted.replace(/\s/g, "").length}字</span></div>
              <div className="px-3 py-2">✅ 完成台本<span className="ml-2 font-normal text-gray-400">{reviewed.replace(/\s/g, "").length}字</span></div>
            </div>
            <div className="max-h-[75vh] overflow-y-auto text-[15px] leading-7">
              {cmpRows.map((r, i) => {
                const rowItems = itemsByRow.get(i + 1) || [];
                if (tagFilter) { if (!rowItems.some((it) => it.tag === tagFilter)) return null; }
                else if (cmpChangedOnly && r.kind === "same") return null;
                const lc = r.kind === "same" ? "" : r.kind === "changed" ? "bg-amber-50" : r.kind === "removed" ? "bg-red-50" : "bg-gray-50/60";
                const rc = r.kind === "same" ? "" : r.kind === "changed" ? "bg-amber-50" : r.kind === "added" ? "bg-green-50" : "bg-gray-50/60";
                const tag = r.kind === "changed" ? "書き換え" : r.kind === "removed" ? "削除" : r.kind === "added" ? "追加" : "";
                const inl = cmpMarker && r.kind === "changed" ? inlineDiff(r.left, r.right) : null;
                // この行に付いたオーナーコメント（プレビューで付けたもの。変更前か変更後の文がこの行に含まれるもの）
                const ownerNotes = r.kind === "same" ? [] : comments.filter((c) => c.comment && ((c.original && r.left.includes(c.original.trim().slice(0, 40))) || (c.changed && r.right.includes(c.changed.trim().slice(0, 40)))));
                return (
                  <div key={i} className={`grid grid-cols-2 border-b border-gray-100 last:border-b-0 ${rowItems.length ? "border-l-4 border-l-purple-400" : ""}`}>
                    <div className={`px-3 py-2 pr-4 border-r border-gray-100 whitespace-pre-wrap break-words ${lc} ${r.kind === "removed" && cmpMarker ? "text-red-800 line-through decoration-red-300" : "text-gray-700"}`}>
                      {inl ? inl.left.map((s, k) => s.mark ? <span key={k} className="bg-red-100 text-red-800 line-through decoration-red-300 rounded-sm">{s.text}</span> : <span key={k}>{s.text}</span>)
                        : (r.left || <span className="text-gray-300">—</span>)}
                    </div>
                    <div className={`px-3 py-2 pr-16 whitespace-pre-wrap break-words relative ${rc} ${r.kind === "added" ? "text-green-900" : "text-gray-800"}`}>
                      {tag && <span className={`absolute right-2 top-2 text-[11px] px-1.5 rounded-full ${r.kind === "changed" ? "bg-amber-200 text-amber-900" : r.kind === "removed" ? "bg-red-200 text-red-900" : "bg-green-200 text-green-900"}`}>{tag}</span>}
                      {inl ? inl.right.map((s, k) => s.mark ? <span key={k} className="bg-amber-200/80 text-amber-950 rounded-sm font-medium">{s.text}</span> : <span key={k}>{s.text}</span>)
                        : (r.right || <span className="text-gray-300">—</span>)}
                      {(ownerNotes.length > 0 || rowItems.length > 0) && (
                        <div className="mt-2 -mr-12 space-y-1.5 whitespace-normal">
                          {ownerNotes.map((c) => (
                            <div key={c.id} className="rounded-lg bg-white border border-purple-300 px-3 py-2 text-[15px] leading-6 text-gray-900">
                              <span className="inline-block text-[11px] px-1.5 py-0.5 rounded-full bg-purple-600 text-white font-medium mr-2 align-middle">オーナー</span>{c.comment}
                            </div>
                          ))}
                          {rowItems.map((it, k) => (
                            <div key={k} className="rounded-lg bg-white border border-purple-200 px-3 py-2 text-[15px] leading-6 text-gray-900">
                              <span className="inline-block text-[11px] px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-800 font-medium mr-2 align-middle">{it.tag}</span>
                              {it.quote && <span className="text-gray-500 mr-1">「{it.quote}」</span>}{it.note}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              {tagFilter && !items.some((it) => it.tag === tagFilter) && <p className="p-4 text-center text-gray-400 text-sm">この分類の行はありません</p>}
              {!tagFilter && cmpChangedOnly && !hasDiff && (
                <p className="p-4 text-center text-gray-400 text-sm">提出原文と完成台本に差分はありません</p>
              )}
            </div>
          </div>

          {/* 次回の改善ポイント（根本的な直しだけ。実例つき） */}
          {summaryValid && (summary!.nextTime.length > 0 || summary!.overall) && (
            <div className="mt-3 rounded-xl border border-purple-200 bg-purple-50/40 p-4 text-[15px] leading-7">
              {summary!.overall && <p className="font-semibold text-purple-900 mb-3">今回の添削: {summary!.overall}</p>}
              {summary!.nextTime.length > 0 && (
                <div>
                  <h4 className="text-sm font-semibold text-purple-700 mb-2">次回の改善ポイント（根本的なものだけ）</h4>
                  <ol className="space-y-2">
                    {summary!.nextTime.map((t, i) => (
                      <li key={i} className="bg-white rounded-lg border border-purple-100 px-3 py-2.5">
                        <div className="flex items-start gap-2">
                          <span className="shrink-0 w-6 h-6 rounded-full bg-purple-600 text-white text-xs flex items-center justify-center font-semibold mt-0.5">{i + 1}</span>
                          <div className="min-w-0">
                            <p className="text-gray-900 font-medium"><span className="inline-block text-[11px] px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-800 font-medium mr-2 align-middle">{t.tag}</span>{t.rule}</p>
                            {(t.before || t.after) && (
                              <div className="grid sm:grid-cols-2 gap-2 text-sm leading-6 mt-1.5">
                                <div className="rounded bg-red-50 border border-red-100 p-2 text-red-900"><span className="font-semibold text-red-600 mr-1">前</span>{t.before || "—"}</div>
                                <div className="rounded bg-green-50 border border-green-100 p-2 text-green-900"><span className="font-semibold text-green-700 mr-1">後</span>{t.after || "—"}</div>
                              </div>
                            )}
                            {t.basis && <p className="text-sm text-gray-600 mt-1">根拠: {t.basis}</p>}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              <div className="mt-3 flex gap-2">
                <button onClick={() => {
                  const text = [summary!.overall ? `■ 今回の添削: ${summary!.overall}` : "", "", "【どこを直したか】", ...items.map((it) => `・[${it.tag}] 「${it.quote}」 ${it.note}`), "", "【次回の改善ポイント】", ...summary!.nextTime.map((t, i) => `${i + 1}. [${t.tag}] ${t.rule}\n   前: ${t.before}\n   後: ${t.after}\n   根拠: ${t.basis}`)].join("\n");
                  navigator.clipboard.writeText(text); setCopied("summary"); setTimeout(() => setCopied(null), 1500);
                }} className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs hover:bg-gray-50">{copied === "summary" ? "コピーしました" : "テキストでコピー"}</button>
              </div>
            </div>
          )}
        </div>
        );
      })()}
        </div>

        {/* 右: 元ネタ台本（読みやすく整形して表示） */}
        {refScripts.length > 0 && tab !== "compare" && (() => {
          const a = refScripts[Math.min(refTab, refScripts.length - 1)];
          return (
            <div className="min-w-0 bg-card-bg rounded-xl border border-gray-100 p-4 h-fit lg:sticky lg:top-4">
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <h3 className="font-semibold text-sm">📄 元ネタ台本</h3>
                {refScripts.length > 1 && refScripts.map((r, i) => (
                  <button key={r.id} onClick={() => setRefTab(i)}
                    className={`px-2 py-1 rounded text-[11px] ${Math.min(refTab, refScripts.length - 1) === i ? "bg-accent text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
                    title={r.videoTitle}>
                    {i + 1}
                  </button>
                ))}
                <button onClick={() => navigator.clipboard.writeText(a.transcript)}
                  className="ml-auto text-xs text-accent hover:underline shrink-0">コピー</button>
              </div>
              <p className="text-xs text-gray-500 mb-2 truncate" title={a.videoTitle}>
                「{a.videoTitle}」（{a.channelName} / {a.transcript.replace(/\s/g, "").length}字）
              </p>
              <div className="max-h-[70vh] overflow-y-auto text-sm leading-7 whitespace-pre-wrap text-gray-700 border-t border-gray-100 pt-3">
                {formatTranscript(a.transcript)}
              </div>
            </div>
          );
        })()}
      </div>

      {/* コメント一覧 */}
      {comments.length > 0 && (
        <div className="bg-purple-50 rounded-xl p-4 border border-purple-100 mb-6">
          <h3 className="font-semibold text-sm text-purple-700 mb-2">💬 オーナーコメント一覧（{comments.length}件）</h3>
          <div className="space-y-2">
            {comments.map((c) => (
              <div key={c.id} className="bg-white rounded-lg p-3 text-xs leading-5">
                {c.original && <p className="text-gray-400 line-through mb-0.5">{c.original.slice(0, 80)}{c.original.length > 80 ? "…" : ""}</p>}
                {c.changed && <p className="text-purple-800 mb-1">{c.changed.slice(0, 80)}{c.changed.length > 80 ? "…" : ""}</p>}
                <p className="text-gray-700">👤 {c.comment}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 添削から学んだこと */}
      {project.submittedScript && (
        <div className="bg-card-bg rounded-xl p-4 border border-violet-100 mb-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <h3 className="font-semibold text-sm">📚 添削から学んだこと{project.reviewLearn ? `（${new Date(project.reviewLearn.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}）` : ""}</h3>
            <button onClick={runLearn} disabled={learning || !reviewed.trim()} className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 disabled:opacity-50">
              {learning ? "分析中..." : project.reviewLearn ? "もう一度分析する" : "添削の差分から学ぶ"}
            </button>
          </div>
          <p className="text-xs text-gray-400 mb-3">提出台本と添削後の差分から、書き直しの型（ルール候補）・消された言い回し（禁止表現の候補）・抽選した型が残ったかを取り出します。合格時は自動で走ります。型の有効性は次回の抽選の重みに反映済みです。</p>
          {learnError && <p className="text-xs text-red-600 mb-2">⚠ {learnError}</p>}
          {project.reviewLearn && (
            <div className="space-y-4 text-sm">
              <div>
                <p className="text-xs font-bold text-gray-600 mb-1">書き直しの型（{project.reviewLearn.rewritePatterns.length}件）→「提案に追加」で下の追加ルール提案に入り、ライブラリへ採用できます</p>
                {project.reviewLearn.rewritePatterns.length === 0 && <p className="text-xs text-gray-400">（なし）</p>}
                {project.reviewLearn.rewritePatterns.map((p, i) => (
                  <div key={i} className="flex items-start gap-2 rounded-lg border border-gray-100 p-2 mb-1.5">
                    <div className="flex-1 min-w-0">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 mr-1">{p.category}</span><span className="font-semibold">{p.title}</span>
                      <p className="text-xs text-gray-700 mt-0.5">{p.content}</p>
                      {p.reason && <p className="text-[11px] text-gray-400 mt-0.5">理由: {p.reason}</p>}
                    </div>
                    <button onClick={() => proposeLearned(i)} disabled={!!p.proposed} className="shrink-0 px-2 py-1 rounded text-xs border border-violet-200 text-violet-800 hover:bg-violet-50 disabled:opacity-50">{p.proposed ? "追加済み" : "提案に追加"}</button>
                  </div>
                ))}
              </div>
              <div>
                <p className="text-xs font-bold text-gray-600 mb-1">消された言い回し（{project.reviewLearn.bannedPhrases.length}件）→「禁止表現に登録」すると、品質チェックで不合格になり、生成・修正の禁止一覧にも入ります</p>
                {project.reviewLearn.bannedPhrases.length === 0 && <p className="text-xs text-gray-400">（なし）</p>}
                <div className="flex flex-wrap gap-1.5">
                  {project.reviewLearn.bannedPhrases.map((b, i) => {
                    const cand = (project.reviewLearn?.candidates || []).find((c) => c.phrase === b.phrase.replace(/\s+/g, ""));
                    return (
                      <span key={i} className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full border ${b.registered ? "bg-red-50 border-red-200 text-red-800" : "bg-white border-gray-200 text-gray-700"}`} title={b.reason}>
                        「{b.phrase}」{cand && cand.count >= 2 && <span className="text-[10px] text-amber-700 font-bold">×{cand.count}本</span>}
                        {b.registered ? <span className="text-[10px]">登録済み</span> : (
                          <button onClick={() => registerBan(b.phrase, b.reason)} disabled={banBusy === b.phrase} className="text-[10px] px-1.5 py-0.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">{banBusy === b.phrase ? "…" : "禁止表現に登録"}</button>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>
              {project.reviewLearn.techniques.length > 0 && project.cardPlan?.techniques && (
                <div>
                  <p className="text-xs font-bold text-gray-600 mb-1">抽選した型の行方（残った: 次回も出やすく／消された: 次回は出にくく）</p>
                  <div className="flex flex-wrap gap-1.5">
                    {project.reviewLearn.techniques.map((v, i) => {
                      const tq = project.cardPlan?.techniques?.[v.index]; if (!tq) return null;
                      const cls = v.verdict === "kept" ? "bg-emerald-50 border-emerald-200 text-emerald-800" : v.verdict === "removed" ? "bg-red-50 border-red-200 text-red-800" : "bg-amber-50 border-amber-200 text-amber-800";
                      return <span key={i} title={`${tq.label}: ${v.note}`} className={`text-[11px] px-2 py-0.5 rounded-full border ${cls}`}>{v.verdict === "kept" ? "✓" : v.verdict === "removed" ? "✕" : "△"} {tq.short}</span>;
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 追加ルール提案 */}
      {proposals.length > 0 && (
        <div className="bg-card-bg rounded-xl p-4 border border-gray-100 mb-6">
          <h3 className="font-semibold text-sm mb-1">💡 追加ルール提案（ライターから {proposals.length}件）</h3>
          <p className="text-xs text-gray-400 mb-3">内容を編集→「コピー」でClaudeチャットに貼り付けてルール化要請、または「ライブラリに追加」で構成提案から選べるパターンになります</p>
          <div className="space-y-3">
            {proposals.map((p) => (
              <div key={p.id} className={`rounded-lg border p-3 ${p.status === "adopted" ? "border-green-200 bg-green-50/50" : p.status === "dismissed" ? "border-gray-100 opacity-50" : "border-gray-200"}`}>
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/10 text-accent font-medium">{p.category}</span>
                  <span className="text-sm font-semibold">{p.title}</span>
                  {p.status === "adopted" && <span className="text-[10px] text-green-600 font-medium">✓ ライブラリ追加済み</span>}
                  {p.status === "dismissed" && <span className="text-[10px] text-gray-400">却下</span>}
                </div>
                <textarea value={p.content} onChange={(e) => updateProposal(p.id, { content: e.target.value })}
                  className="w-full h-24 p-2 rounded border border-gray-200 text-xs leading-5 focus:outline-none focus:border-accent" />
                <p className="text-[11px] text-gray-500 mt-1">理由: {p.reason}</p>
                <div className="flex gap-2 mt-2">
                  <button onClick={() => copyProposal(p)} className="px-3 py-1 rounded text-xs border border-gray-300 hover:bg-gray-50">{copied === p.id ? "✓ コピーしました" : "コピー"}</button>
                  {p.status !== "adopted" && (
                    <button onClick={() => adoptToLibrary(p)} className="px-3 py-1 rounded text-xs bg-accent text-white hover:bg-accent/90">ライブラリに追加</button>
                  )}
                  {p.status === "adopted" && (
                    <button onClick={() => unadoptFromLibrary(p)} className="px-3 py-1 rounded text-xs border border-red-200 text-red-500 hover:bg-red-50">追加を取り消す</button>
                  )}
                  {p.status === "proposed" && (
                    <button onClick={() => updateProposal(p.id, { status: "dismissed" })} className="px-3 py-1 rounded text-xs text-gray-400 hover:text-gray-600">却下</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* FB動画置き場 */}
      <div className="bg-card-bg rounded-xl p-4 border border-gray-100 mb-6">
        <h3 className="font-semibold text-sm mb-1">🎥 FB動画（Loom）</h3>
        <p className="text-xs text-gray-400 mb-3">
          FB動画のリンクを置き、Loomの文字起こしのスクショを貼ると、AIが「ツール修正／台本ルール／この台本の修正」に分類して指示を抜き出します
        </p>
        <div className="flex gap-2 mb-3">
          <input type="text" value={fbUrl} onChange={(e) => setFbUrl(e.target.value)} placeholder="LoomのURL（https://www.loom.com/share/...）"
            className="flex-1 px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:border-accent" />
          <button onClick={addFbVideo} className="px-4 py-2 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent/90 shrink-0">追加</button>
        </div>
        {fbError && <p className="text-xs text-red-500 mb-2">{fbError}</p>}
        <div className="space-y-3">
          {fbVideos.map((v) => (
            <div key={v.id} className="rounded-lg border border-gray-200 p-3">
              <div className="flex items-center gap-2 mb-2">
                {v.url ? (
                  <a href={v.url} target="_blank" rel="noreferrer" className="text-sm text-accent hover:underline truncate">{v.url}</a>
                ) : (
                  <span className="text-sm text-gray-400">（リンクなし）</span>
                )}
                <span className="text-[10px] text-gray-400 shrink-0">{new Date(v.createdAt).toLocaleDateString("ja-JP")}</span>
                <button onClick={() => removeFbVideo(v.id)} className="ml-auto text-gray-300 hover:text-red-500 text-sm shrink-0">✕</button>
              </div>

              {/* スクショ取り込み＋テキスト貼り付け */}
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <label className="px-3 py-1.5 rounded-lg border border-gray-300 text-xs cursor-pointer hover:bg-gray-50">
                  📷 文字起こしのスクショを追加
                  <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { loadFbImages(v.id, e.target.files); e.target.value = ""; }} />
                </label>
                {(fbImages[v.id] || []).length > 0 && (
                  <span className="text-xs text-gray-500">{(fbImages[v.id] || []).length}枚選択中
                    <button onClick={() => setFbImages((prev) => ({ ...prev, [v.id]: [] }))} className="ml-1 text-gray-400 hover:text-red-500">（クリア）</button>
                  </span>
                )}
                <button onClick={() => extractInstructions(v)} disabled={fbExtracting === v.id}
                  className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-medium hover:bg-purple-700 disabled:opacity-50">
                  {fbExtracting === v.id ? "読み取り・抽出中..." : "🧠 指示を抽出"}
                </button>
              </div>
              <textarea value={fbTranscripts[v.id] ?? v.transcript ?? ""}
                onChange={(e) => setFbTranscripts((prev) => ({ ...prev, [v.id]: e.target.value }))}
                placeholder="（任意）文字起こしテキストを直接貼り付けてもOK"
                className="w-full h-16 p-2 rounded border border-gray-200 text-xs leading-5 focus:outline-none focus:border-accent mb-2" />

              {/* 抽出結果 */}
              {(v.extracted || []).length > 0 && (
                <div className="space-y-2">
                  {(["ツール修正", "台本ルール", "台本修正"] as const).map((t) => {
                    const items = (v.extracted || []).filter((it) => it.type === t);
                    if (items.length === 0) return null;
                    const style = t === "ツール修正" ? { icon: "🔧", cls: "bg-blue-50 border-blue-100" }
                      : t === "台本ルール" ? { icon: "📏", cls: "bg-amber-50 border-amber-100" }
                      : { icon: "✏️", cls: "bg-gray-50 border-gray-100" };
                    return (
                      <div key={t} className={`rounded-lg border p-2.5 ${style.cls}`}>
                        <p className="text-xs font-bold mb-1.5">{style.icon} {t}（{items.length}件）{t === "ツール修正" && <span className="font-normal text-gray-500">— コピーしてClaudeチャットへ</span>}</p>
                        <div className="space-y-1.5">
                          {items.map((it, ii) => {
                            const key = `${v.id}_${t}_${ii}`;
                            return (
                              <div key={ii} className="bg-white rounded p-2 text-xs leading-5">
                                <p className="text-gray-800">{it.content}</p>
                                <p className="text-[10px] text-gray-400 mt-0.5">元発言:「{it.quote}」</p>
                                <div className="flex gap-2 mt-1">
                                  <button onClick={() => copyInstruction(it, key)} className="text-accent hover:underline text-[11px]">{copied === key ? "✓ コピーしました" : "コピー"}</button>
                                  {t === "台本ルール" && (
                                    <button onClick={() => {
                                        addPattern({ category: normalizeCategory(it.category || "その他"), title: it.content.slice(0, 24), content: it.content, channelId: project.channelId });
                                        setTimeout(() => { pushSharedSettings(); }, 300);
                                        setCopied(key + "_lib");
                                        setTimeout(() => setCopied(null), 2000);
                                      }} className="text-accent hover:underline text-[11px]">
                                      {copied === key + "_lib" ? "✓ 追加しました" : "ライブラリに追加"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* サムネ指示（合格時にディレクターへ届く） */}
      <div className="bg-card-bg rounded-xl p-4 border border-gray-100 mb-6">
        <h3 className="font-semibold text-sm mb-1">🖼 サムネ指示</h3>
        <p className="text-xs text-gray-400 mb-3">
          「合格」を押すと、ここに入力したテロップの文言と参考デザイン元のURLが、合格通知と一緒にChatworkでディレクターに届きます
        </p>
        <label className="block text-xs font-medium text-gray-600 mb-1">サムネテロップの文言</label>
        <textarea value={thumbTelop} onChange={(e) => setThumbTelop(e.target.value)}
          onBlur={() => { if (thumbTelop !== (project.thumbTelop ?? "") || thumbDesignUrl !== (project.thumbDesignUrl ?? "")) onUpdate({ ...project, thumbTelop, thumbDesignUrl }); }}
          placeholder={"例:\n選ばれたあなたへ\n止まった運命の輪が回り出します"}
          className="w-full h-20 p-2 rounded-lg border border-gray-200 text-sm leading-6 focus:outline-none focus:border-accent mb-3" />
        <label className="block text-xs font-medium text-gray-600 mb-1">参考デザイン元のURL</label>
        <input type="text" value={thumbDesignUrl} onChange={(e) => setThumbDesignUrl(e.target.value)}
          onBlur={() => { if (thumbTelop !== (project.thumbTelop ?? "") || thumbDesignUrl !== (project.thumbDesignUrl ?? "")) onUpdate({ ...project, thumbTelop, thumbDesignUrl }); }}
          placeholder="https://...（真似したいサムネのURL）"
          className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:border-accent" />
      </div>

      {/* 残票（異議・未処理）: オーナーは採否だけ判断する。設計レベルの問題はここから設計に差し戻せる */}
      <LeftoverTickets project={project} onUpdate={onUpdate} />

      {/* 判定ボタン */}
      {project.scriptReviewStatus !== "approved" && (
        <div className="flex flex-col sm:flex-row gap-3">
          <button onClick={() => decide("approved")}
            className="flex-1 px-5 py-3 rounded-xl bg-green-600 text-white font-medium hover:bg-green-700">
            ✅ 合格（添削後の台本を最終稿にする）
          </button>
          <button onClick={() => decide("rejected")}
            className="flex-1 px-5 py-3 rounded-xl border-2 border-red-300 text-red-600 font-medium hover:bg-red-50">
            🔁 再提出を依頼（コメントを参考に修正してもらう）
          </button>
        </div>
      )}
      {project.scriptReviewStatus === "approved" && (
        <div className="bg-green-50 rounded-xl p-4 border border-green-200 text-sm text-green-700 font-medium">
          ✅ 合格済み。添削後の台本が最終稿として反映されています
        </div>
      )}
      {project.scriptReviewStatus === "approved" && (
        <EditTriagePanel project={project} onUpdate={onUpdate} rows={cmpRows} />
      )}
      {project.scriptReviewStatus === "approved" && (
        <SignalsBox project={project} onUpdate={onUpdate} />
      )}

      {/* テロップ見出し（タロットの合格台本のみ）: 画面右上に出す「N枚目　何を占っているか」 */}
      {project.scriptReviewStatus === "approved" && project.style === "tarot" && (
        <div className="mt-4 bg-card-bg rounded-xl p-5 shadow-sm border border-gray-100">
          <div className="flex items-start justify-between gap-3 mb-1">
            <div>
              <h3 className="font-semibold text-sm">🏷 テロップ見出し（画面右上）</h3>
              <p className="text-xs text-gray-500 mt-1">
                導入＝今回のテーマ／カード＝「N枚目　何を占うか」（最後は「最後の1枚」）／まとめ・終盤は固定。各{HEADING_MAX}字以内、カード名は入れない。合格時に自動生成。直したい行はそのまま書き換えられます
              </p>
            </div>
            <button onClick={runHeadings} disabled={headingsBusy}
              className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 hover:border-accent hover:text-accent disabled:opacity-50">
              {headingsBusy ? "生成中…" : project.scriptHeadings?.length ? "作り直す" : "見出しを作る"}
            </button>
          </div>
          {headingsError && <p className="text-xs text-danger mb-2">{headingsError}</p>}
          {!project.scriptHeadings?.length && !headingsBusy && (
            <p className="text-xs text-gray-400 py-2">まだ見出しがありません。「見出しを作る」を押してください</p>
          )}
          {!!project.scriptHeadings?.length && (
            <div className="space-y-1.5 mt-2">
              {project.scriptHeadings.map((h, i) => {
                const len = headingLength(h.text);
                const over = len > HEADING_MAX;
                const tag = h.kind === "intro" ? "導入" : h.kind === "card" ? `${h.index}枚目` : h.kind === "summary" ? "まとめ" : "終盤";
                return (
                  <div key={`${h.kind}-${h.index ?? 0}`} className="flex items-center gap-2">
                    <span className="w-14 shrink-0 text-[11px] text-gray-500 text-right">{tag}</span>
                    <input type="text" value={h.text} onChange={(e) => editHeading(i, e.target.value)} onBlur={() => pushSharedSettings()}
                      className={`flex-1 px-3 py-1.5 rounded-lg border text-sm focus:outline-none focus:border-accent ${over ? "border-red-300 bg-red-50" : "border-gray-200"}`} />
                    <span className={`w-12 shrink-0 text-[11px] text-right ${over ? "text-red-500 font-semibold" : "text-gray-400"}`}>{len}/{HEADING_MAX}</span>
                  </div>
                );
              })}
              <div className="flex flex-wrap gap-2 pt-2">
                <button onClick={() => copyHeadings("list")} className="text-xs px-3 py-1.5 rounded-lg bg-accent text-white hover:bg-accent/90">
                  {headingsCopied === "list" ? "コピーしました" : "見出し一覧をコピー（テロップ用）"}
                </button>
                <button onClick={() => copyHeadings("script")} className="text-xs px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 hover:border-accent hover:text-accent">
                  {headingsCopied === "script" ? "コピーしました" : "見出し入りの台本をコピー（編集用）"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {project.scriptReviewStatus === "rejected" && (
        <p className="text-xs text-gray-500 mt-3">
          ※ライターはコメントを確認し、⑥台本出力に戻って修正→再度「台本を提出」してください（再提出すると差分がリセットされます）
        </p>
      )}
    </div>
  );
}

// 計測パネル（段0）。壁打ちは「再提出を依頼」で自動加算、ツール外の壁打ちは手で足す
function MetricsPanel({ project, onUpdate }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void }) {
  const [open, setOpen] = useState(false);
  const m = project.metrics || {};
  const recent = getProjects()
    .filter((p) => p.id !== project.id && p.channelId === project.channelId && p.scriptReviewStatus === "approved")
    .sort((a, b) => (b.approvedAt || b.updatedAt || "").localeCompare(a.approvedAt || a.updatedAt || ""))
    .slice(0, 3);
  const bump = (d: number) => onUpdate({ ...project, metrics: { ...m, wallManual: Math.max(0, (m.wallManual || 0) + d) } });
  const ratio = (x?: ProjectMetrics) => (x?.ownerTotalParas ? `${Math.round(((x.ownerChangedParas || 0) / x.ownerTotalParas) * 100)}%` : "—");
  const cell = "px-2 py-1 text-xs text-right tabular-nums";
  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-3 px-3 py-2 text-left">
        <span className="text-sm font-bold text-gray-800">📏 計測</span>
        <span className="text-xs text-gray-600">壁打ち {wallCount(m)}回（再提出{m.rejectCount || 0}＋ツール外{m.wallManual || 0}）・初回チェック 🔴{m.firstQcFail ?? "—"} 🟡{m.firstQcWarn ?? "—"}・チェック{m.qcRuns || 0}回・修正段落 {ratio(m)}</span>
        <span className="ml-auto text-xs text-gray-400">{open ? "▲" : "▼ 直近3本と比べる"}</span>
      </button>
      {open && (
        <div className="px-3 pb-3">
          <p className="text-[11px] text-gray-500 mb-2">{WALL_COUNT_DEFINITION}。ツール外（チャット・Gemini）で修正指示を返したら、ここで足してください。</p>
          <div className="flex items-center gap-2 mb-3">
            <span className="text-xs text-gray-600">ツール外の壁打ち: {m.wallManual || 0}回</span>
            <button onClick={() => bump(1)} className="text-xs px-2 py-0.5 rounded border border-gray-200 hover:bg-gray-50">＋1</button>
            <button onClick={() => bump(-1)} className="text-xs px-2 py-0.5 rounded border border-gray-200 hover:bg-gray-50">−1</button>
          </div>
          <table className="w-full border-collapse">
            <thead><tr className="text-[11px] text-gray-500 border-b border-gray-100"><th className="text-left px-2 py-1 font-medium">企画</th><th className={cell}>壁打ち</th><th className={cell}>初回🔴</th><th className={cell}>初回🟡</th><th className={cell}>チェック</th><th className={cell}>修正段落</th></tr></thead>
            <tbody>
              <tr className="bg-purple-50/40"><td className="px-2 py-1 text-xs font-medium text-gray-800 truncate max-w-[22rem]">この企画: {project.title}</td><td className={cell}>{wallCount(m)}</td><td className={cell}>{m.firstQcFail ?? "—"}</td><td className={cell}>{m.firstQcWarn ?? "—"}</td><td className={cell}>{m.qcRuns || 0}</td><td className={cell}>{ratio(m)}</td></tr>
              {recent.map((p) => (
                <tr key={p.id} className="border-t border-dashed border-gray-100"><td className="px-2 py-1 text-xs text-gray-600 truncate max-w-[22rem]">{p.title}</td><td className={cell}>{wallCount(p.metrics)}</td><td className={cell}>{p.metrics?.firstQcFail ?? "—"}</td><td className={cell}>{p.metrics?.firstQcWarn ?? "—"}</td><td className={cell}>{p.metrics?.qcRuns || 0}</td><td className={cell}>{ratio(p.metrics)}</td></tr>
              ))}
              {recent.length === 0 && <tr><td colSpan={6} className="px-2 py-2 text-xs text-gray-400">同チャンネルで合格した企画がまだありません（この設計で作った1本目から数字が溜まります）</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// 残票（段4）。提出時に「異議」が付いた指摘と、再検査打ち切りで残った必須の指摘。オーナーは採用／却下だけ押す。
function LeftoverTickets({ project, onUpdate }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void }) {
  const [note, setNote] = useState("");
  const t = project.ticket;
  const r = project.qualityCheckResult;
  const rows: { key: string; cat: string; name: string; comment: string; objection: string; verdict?: "accept" | "reject" }[] = [];
  if (t && r) for (const c of r.categories) for (const it of c.items) {
    const key = `${c.name}|${it.name}`;
    const st = t.states[key];
    if (st?.action === "objection") rows.push({ key, cat: c.name, name: it.name, comment: it.comment, objection: st.objection || "異議", verdict: st.ownerVerdict });
  }
  const setVerdict = (key: string, v: "accept" | "reject") => {
    if (!t) return;
    onUpdate({ ...project, ticket: { ...t, states: { ...t.states, [key]: { ...(t.states[key] || {}), ownerVerdict: v } } } });
    pushSharedSettings();
  };
  const returnDesign = () => {
    if (!project.designSheet) { alert("この企画には設計書がありません"); return; }
    if (!note.trim()) return;
    const base = t || { states: {}, rewriteCount: 0, recheckCount: 0, designReturnCount: 0, lockedParas: [] };
    if (!confirm("設計書に差し戻します（ライターの「この設計で生成する」が外れます）。よろしいですか？")) return;
    onUpdate({ ...project, scriptReviewStatus: project.scriptReviewStatus === "approved" ? project.scriptReviewStatus : "rejected",
      ticket: { ...base, designReturnCount: base.designReturnCount + 1, designReturn: { at: new Date().toISOString(), by: "owner", note: note.trim() } },
      designSheet: { ...project.designSheet, writerApprovedAt: undefined, notes: [...project.designSheet.notes, { at: new Date().toISOString(), by: "owner", note: `添削部屋から差し戻し: ${note.trim().slice(0, 120)}` }] },
      metrics: { ...(project.metrics || {}), rejectCount: (project.metrics?.rejectCount || 0) + 1 } });
    setNote("");
    pushSharedSettings();
  };
  if (rows.length === 0 && !project.designSheet) return null;
  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white p-4">
      <p className="text-sm font-bold text-gray-800 mb-1">🎫 残票（{rows.length}件）{t ? <span className="ml-2 text-[11px] font-normal text-gray-500">書き直し{t.rewriteCount}/1・再検査{t.recheckCount}/2・設計差し戻し{t.designReturnCount}/1</span> : null}</p>
      {rows.length === 0 ? <p className="text-xs text-gray-400 mb-2">ライターからの異議・未処理の必須票はありません。</p> : (
        <ul className="space-y-1.5 mb-2">
          {rows.map((row) => (
            <li key={row.key} className="text-sm border-t border-dashed border-gray-100 pt-1.5 first:border-0 first:pt-0">
              <p className="font-medium text-gray-800">{row.name} <span className="text-[11px] text-gray-400">{row.cat}</span></p>
              <p className="text-xs text-gray-500">{row.comment}</p>
              <p className="text-xs text-gray-700">ライターの異議: {row.objection}</p>
              <div className="flex gap-1.5 mt-1">
                <button onClick={() => setVerdict(row.key, "accept")} className={`text-[11px] px-2 py-0.5 rounded border ${row.verdict === "accept" ? "bg-emerald-600 text-white border-emerald-600" : "border-emerald-300 bg-emerald-50 text-emerald-800"}`}>異議を認める（指摘を取り下げ）</button>
                <button onClick={() => setVerdict(row.key, "reject")} className={`text-[11px] px-2 py-0.5 rounded border ${row.verdict === "reject" ? "bg-rose-600 text-white border-rose-600" : "border-rose-300 bg-rose-50 text-rose-800"}`}>直してもらう</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {project.designSheet && (
        <div className="flex gap-2 items-center pt-2 border-t border-gray-100">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="設計の段階で直すこと（約束・1行目・導線・層）を1行" className="flex-1 text-sm px-3 py-1.5 rounded-lg border border-violet-200" />
          <button onClick={returnDesign} disabled={!note.trim()} className="text-sm px-3 py-1.5 rounded-lg bg-violet-700 text-white disabled:opacity-40">設計に差し戻す</button>
        </div>
      )}
    </div>
  );
}

// 合格時の直しの仕分け（段5）。オーナーが書き換えた段落を一覧にし、AIが「声／ルール／この回だけ」の候補を付ける。
// 既定は「この回だけ」。チェックしたものだけ、声は「声と型」の見本へ、ルールは追加ルール提案へ入る。1回だけ出す。
function EditTriagePanel({ project, onUpdate, rows }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void; rows: ParaDiffRowLike[] }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(!project.editTriage?.doneAt);
  const changed = rows.map((r, i) => ({ i, r })).filter(({ r }) => r.kind === "changed" || r.kind === "added");
  const triage = project.editTriage;
  const items: EditTriageItem[] = triage?.items || changed.map(({ i, r }) => ({ index: i + 1, before: r.left, after: r.right, kind: "この回だけ" as const }));
  const save = (next: EditTriageItem[], extra?: Partial<ScriptProject>) => { onUpdate({ ...project, ...(extra || {}), editTriage: { at: triage?.at || new Date().toISOString(), items: next, doneAt: triage?.doneAt } }); pushSharedSettings(); };
  const classify = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setErr("AI APIキーを設定してください"); return; }
    setBusy(true); setErr("");
    try {
      const res = await fetch("/api/script/classify-edits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pairs: items.map((it) => ({ index: it.index, before: it.before, after: it.after })), aiApiKey, aiModel: getAiModel("check") }) });
      const d = await res.json();
      if (d.error) { setErr(d.error); return; }
      const byIdx = new Map<number, { kind: EditTriageItem["kind"]; reason: string; slot?: string; ruleTitle?: string; ruleContent?: string; category?: string }>();
      for (const c of (d.classes || []) as { index: number; kind: EditTriageItem["kind"]; reason: string; slot?: string; ruleTitle?: string; ruleContent?: string; category?: string }[]) byIdx.set(c.index, c);
      save(items.map((it) => { const c = byIdx.get(it.index); return c ? { ...it, kind: c.kind, reason: c.reason, slot: c.slot, ruleTitle: c.ruleTitle, ruleContent: c.ruleContent, category: c.category } : it; }));
    } catch { setErr("仕分けに失敗しました"); }
    finally { setBusy(false); }
  };
  const setKind = (index: number, kind: EditTriageItem["kind"]) => save(items.map((it) => (it.index === index ? { ...it, kind } : it)));
  const setSlot = (index: number, slot: string) => save(items.map((it) => (it.index === index ? { ...it, slot } : it)));
  const apply = async () => {
    setBusy(true); setErr("");
    try {
      const next = [...items];
      const proposals = [...(project.ruleProposals || [])];
      for (const it of next) {
        if (it.applied || it.kind === "この回だけ") continue;
        if (it.kind === "声") {
          const slot = (VOICE_SLOTS.includes(it.slot as VoiceSlot) ? it.slot : "言い当て") as VoiceSlot;
          const r = await fetch("/api/voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId: project.channelId || "", action: "adoptSample", sample: { slot, text: it.after, projectId: project.id, projectTitle: project.title } }) });
          const d = await r.json();
          if (d.error) { setErr(`声の見本（${slot}）: ${d.error}`); continue; }
          it.applied = true;
        } else if (it.kind === "ルール") {
          proposals.push({ id: `rp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, category: normalizeCategory(it.category || "その他"), title: it.ruleTitle || `添削から: 段落${it.index}`, content: it.ruleContent || `前「${it.before.slice(0, 60)}」→後「${it.after.slice(0, 60)}」の形を守る`, reason: it.reason || "合格時の直しから", status: "proposed", createdAt: new Date().toISOString() });
          it.applied = true;
        }
      }
      onUpdate({ ...project, ruleProposals: proposals, editTriage: { at: triage?.at || new Date().toISOString(), items: next, doneAt: new Date().toISOString() } });
      pushSharedSettings();
      setOpen(false);
    } finally { setBusy(false); }
  };
  if (changed.length === 0) return null;
  const nVoice = items.filter((it) => it.kind === "声" && !it.applied).length;
  const nRule = items.filter((it) => it.kind === "ルール" && !it.applied).length;
  return (
    <div className="mt-4 rounded-xl border border-emerald-200 bg-white">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-2 px-4 py-2 text-left">
        <span className="text-sm font-bold text-gray-800">🗂 今回の直しの仕分け（{changed.length}段落）</span>
        <span className="text-[11px] text-gray-500">声は「声の見本」へ、ルールは「追加ルール提案」へ。既定は「この回だけ」</span>
        {triage?.doneAt && <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">仕分け済み</span>}
        <span className="ml-auto text-xs text-gray-400">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="px-4 pb-4">
          {err && <p className="text-xs text-red-700 mb-2">{err}</p>}
          <div className="flex gap-2 mb-2">
            <button onClick={classify} disabled={busy} className="text-xs px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">{busy ? "読んでいます…" : "AIに候補を付けさせる"}</button>
            <button onClick={apply} disabled={busy || (nVoice + nRule === 0)} className="text-xs px-3 py-1.5 rounded-lg bg-emerald-600 text-white disabled:opacity-40">チェックしたものを反映（声{nVoice}・ルール{nRule}）</button>
          </div>
          <div className="space-y-2 max-h-[480px] overflow-y-auto">
            {items.map((it) => (
              <div key={it.index} className={`rounded-lg border p-2 text-xs ${it.applied ? "border-emerald-200 bg-emerald-50/40" : "border-gray-100"}`}>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-gray-400">段落{it.index}</span>
                  {(["この回だけ", "声", "ルール"] as const).map((k) => (
                    <label key={k} className={`px-2 py-0.5 rounded border cursor-pointer ${it.kind === k ? (k === "声" ? "bg-sky-100 border-sky-300 text-sky-900" : k === "ルール" ? "bg-violet-100 border-violet-300 text-violet-900" : "bg-gray-100 border-gray-300 text-gray-800") : "border-gray-200 text-gray-500"}`}>
                      <input type="radio" name={`tri-${it.index}`} className="hidden" checked={it.kind === k} onChange={() => setKind(it.index, k)} disabled={!!it.applied} />{k}
                    </label>
                  ))}
                  {it.kind === "声" && !it.applied && (
                    <select value={it.slot || "言い当て"} onChange={(e) => setSlot(it.index, e.target.value)} className="px-1.5 py-0.5 rounded border border-sky-200 bg-white">{VOICE_SLOTS.map((s) => <option key={s} value={s}>{s}の声</option>)}</select>
                  )}
                  {it.applied && <span className="text-emerald-700">反映済み</span>}
                  {it.reason && <span className="text-gray-500">— {it.reason}</span>}
                </div>
                {it.before && <p className="text-gray-400 line-through">{it.before.slice(0, 160)}</p>}
                <p className="text-gray-800">{it.after.slice(0, 220)}</p>
                {it.kind === "ルール" && it.ruleContent && <p className="text-violet-800 mt-0.5">ルール案: {it.ruleTitle ? `【${it.ruleTitle}】` : ""}{it.ruleContent}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// 公開後の信号の入力（段7）。手入力は3項目に絞る: 冒頭30秒の維持率／平均視聴率／最大の落ち位置（%）。再生数・コメント・LINE登録は任意。
// 公開7日後に「入力時期」のバッジが出る。数字は直近10本の中央値と比べて「声と型」の学習欄に出る
function SignalsBox({ project, onUpdate }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void }) {
  const s: ProjectSignals = project.signals || {};
  const [draft, setDraft] = useState<ProjectSignals>(s);
  const due = signalsDue(project);
  const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
  const save = () => { onUpdate({ ...project, signals: { ...draft, enteredAt: (draft.intro30 || draft.avgViewPct || draft.dropAt || draft.views) ? new Date().toISOString() : draft.enteredAt } }); pushSharedSettings(); };
  const field = (label: string, key: keyof ProjectSignals, placeholder: string, unit?: string) => (
    <label className="text-xs text-gray-600">
      {label}
      <div className="flex items-center gap-1">
        <input type="number" value={typeof draft[key] === "number" ? String(draft[key]) : ""} onChange={(e) => setDraft({ ...draft, [key]: num(e.target.value) })} placeholder={placeholder} className="w-24 px-2 py-1 rounded border border-gray-200 text-sm" />
        {unit && <span className="text-gray-400">{unit}</span>}
      </div>
    </label>
  );
  return (
    <div className="mt-4 rounded-xl border border-sky-200 bg-white p-4">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <p className="text-sm font-bold text-gray-800">📈 公開後の数字（主信号3つ）</p>
        {due === "due" && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">公開7日後です。入力時期</span>}
        {due === "entered" && <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">入力済み{s.enteredAt ? `・${new Date(s.enteredAt).toLocaleDateString("ja-JP")}` : ""}</span>}
        <span className="text-[11px] text-gray-500">YouTube Studio の値をそのまま。落ち位置は維持率グラフで一番落ちた所の位置（%）</span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-gray-600">公開日<div><input type="date" value={draft.publishedAt ? draft.publishedAt.slice(0, 10) : ""} onChange={(e) => setDraft({ ...draft, publishedAt: e.target.value ? new Date(e.target.value).toISOString() : undefined })} className="px-2 py-1 rounded border border-gray-200 text-sm" /></div></label>
        {field("冒頭30秒の維持率", "intro30", "例: 72", "%")}
        {field("平均視聴率", "avgViewPct", "例: 38", "%")}
        {field("最大の落ち位置", "dropAt", "例: 45", "%")}
        {field("再生数", "views", "例: 12000")}
        {field("コメント数", "comments", "例: 85")}
        {field("LINE友だち追加数（この動画の経路）", "lineAdds", "例: 40")}
        <button onClick={save} className="px-3 py-1.5 rounded-lg bg-sky-600 text-white text-sm font-bold">保存</button>
      </div>
    </div>
  );
}

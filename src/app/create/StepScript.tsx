"use client";

import { useState, useEffect, useRef } from "react";
import { locateFirst, canLocate, type TextRange } from "@/lib/locate";
import HighlightText from "@/components/HighlightText";
import { getApiKey } from "@/lib/channel-store";
import { getAiModel } from "@/lib/ai-model";
import { getProfileByChannel, getAnalyses } from "@/lib/script-analysis-store";
import { extractCtaExamples } from "@/lib/cta-examples";
import { pullSharedSettings } from "@/lib/shared-sync";
import { getPresetFor, getPerformanceRecordsByChannel, getProjects, TAROT_MIN_CHARS, TAROT_HARD_MAX, clampTargetChars } from "@/lib/project-store";
import { getWinningPatternsByChannel } from "@/lib/winning-patterns-store";
import { pushSharedSettings } from "@/lib/shared-sync";
import { calcSimilarity } from "@/lib/similarity";
import { buildInjectedRules, formatRulesForPrompt, withChannelVocabRules } from "@/lib/rules-injector";
import { buildSelectedPatternsBlock, getPatterns } from "@/lib/pattern-store";
import { resyncSegments } from "@/lib/segments";
import { formatTranscript } from "@/lib/text-diff";
import { reviewRoomUrl, refVideoUrls, notifyEvent } from "@/lib/notify";
import TarotCardGallery from "@/components/TarotCardGallery";
import { scriptInsertInstruction, type CardAddition } from "@/lib/card-additions";
import { countCardReveals, extractDrawnCards, extractCardsFromProse, syncDrawSpecToCards } from "@/lib/tarot-draw";
import { parseSkeletonSections } from "@/lib/skeleton-chars";
import type { ScriptProject, TelopLine, Genre, Style, QualityCheckResult, QualityCheckCategory, QualityCheckItem, QualityComparisonRow, ProofreadItem, ProofreadResult } from "@/lib/project-store";
import { isProofreadPassed, PROOFREAD_MAX_UNNATURAL, type ReplaceLogEntry } from "@/lib/project-store";
import { buildTicket, isRewriteScope } from "@/lib/qc-ticket";
import { emptyTicket, type TicketLog, type TicketItemState } from "@/lib/project-store";
import { splitParagraphs } from "@/lib/paragraph-edit";
import { formatReplaceLog } from "@/lib/auto-replace";
import FingerprintTable from "@/components/FingerprintTable";

// 簡易ハッシュ（チェック時の台本と現在の台本が一致するか判定用）
function simpleHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return h.toString(36);
}

// マークダウン記法を除いた純粋なテキスト文字数
function pureTextLength(text: string): number {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*/g, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/---+/g, "")
    .replace(/\s+/g, "")   // 空白・改行は数えない（品質チェック・目標文字数と同じ基準）
    .length;
}

// セクション別文字数
// 「## 見出し」だけでなく、チャンネルルールに沿った「❶〜❿」マーカーや
// 「【前半】【中盤】【終盤】」ラベルでのセクション区切りにも対応する
const SECTION_HEADER_RE = /^(?=##\s|[❶❷❸❹❺❻❼❽❾❿]|【(?:前半|中盤|終盤)[^】]*】)/m;

function getSectionStats(text: string): { name: string; chars: number }[] {
  const sections: { name: string; chars: number }[] = [];
  const parts = text.split(SECTION_HEADER_RE);
  for (const part of parts) {
    if (!part.trim()) continue;
    const lines = part.split("\n");
    const name = (lines[0]?.replace(/^##\s+/, "").trim()) || "（セクション名なし）";
    const body = lines.slice(1).join("\n");
    sections.push({ name, chars: pureTextLength(body) });
  }
  return sections;
}

// 骨組み(マークダウン)を n 個の連続グループに分割する（分割出力モード用）
// セクション見出しを境界に、なるべく文字数が均等になるよう連続したまとまりで分ける
function splitSkeletonText(skeleton: string, n: number): string[] {
  if (n <= 1) return [skeleton];
  const parts = skeleton.split(SECTION_HEADER_RE).filter((p) => p.trim());
  if (parts.length <= 1) {
    // 見出しが無い骨組みは行数で等分にフォールバック
    const lines = skeleton.split("\n");
    const per = Math.ceil(lines.length / n);
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(lines.slice(i * per, (i + 1) * per).join("\n"));
    return out.filter((p) => p.trim());
  }
  const total = parts.reduce((s, p) => s + p.length, 0);
  const target = total / n;
  const groups: string[] = [];
  let cur = "";
  let curLen = 0;
  let made = 0;
  for (let i = 0; i < parts.length; i++) {
    cur += parts[i];
    curLen += parts[i].length;
    const remainingGroups = n - made - 1;
    const remainingParts = parts.length - i - 1;
    if (made < n - 1 && curLen >= target && remainingParts >= remainingGroups) {
      groups.push(cur);
      cur = ""; curLen = 0; made++;
    }
  }
  if (cur.trim()) groups.push(cur);
  return groups;
}

// 目標文字数のクランプ（共通定数は project-store）。タロットは 6,000〜8,000字（9,000字は超えない）、それ以外は4,500〜5,000字
const MIN_SCRIPT_CHARS_TAROT = TAROT_MIN_CHARS;
function targetRangeLabel(style?: string): string {
  return style === "tarot" ? "6,000〜8,000" : "4,500〜5,000";
}

// 推定動画尺（千代婆ベース: 後で調整、デフォルト250文字/分）
const CHARS_PER_MINUTE = 250;

export default function StepScript({ project, onUpdate }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void }) {
  // 台本生成時に共通ルール/NG表現が古い/空のままだと別チャンネルの世界観が混入するため、
  // マウント時に必ず共有設定をpullしてlocalStorageを最新化する
  useEffect(() => {
    pullSharedSettings().catch(() => { /* pull失敗時もローカル分で続行 */ });
  }, []);

  const [generating, setGenerating] = useState(false);
  // 品質チェックの「該当箇所を見る」: 本文を閲覧表示に切り替えてマーカーで示す
  const [locate, setLocate] = useState<TextRange | null>(null);
  const [genProgress, setGenProgress] = useState("");
  const locateInScript = (comment: string): boolean => {
    const r = locateFirst(project.generatedScript || "", comment);
    if (!r) { setError("該当の文が今の台本に見つかりません（修正済みか、言い回しが変わっています）"); return false; }
    setError(""); setLocate(r);
    return true;
  };
  // 元ネタ台本の表示（畳める）
  const [showRefScript, setShowRefScript] = useState(false);
  const [refScriptTab, setRefScriptTab] = useState(0);
  const refScripts = getAnalyses().filter((a) => project.analyses?.includes(a.id) && a.transcript);
  const [convertingTelop, setConvertingTelop] = useState(false);
  const [suggestingThumb, setSuggestingThumb] = useState(false);
  const [revising, setRevising] = useState(false);
  const [error, setError] = useState("");
  const [revisionNote, setRevisionNote] = useState("");
  // 文字数不足時の増筆提案（警告バナーの1ポチ機能）
  const [expandSuggestion, setExpandSuggestion] = useState<string | null>(null);
  const [expandSuggesting, setExpandSuggesting] = useState(false);
  // 文字数不足（1,000字以上）のときの「カードを1枚追加する」候補
  const [cardAdditions, setCardAdditions] = useState<CardAddition[]>(project.cardAdditionProposals || []);
  const [suggestingCards, setSuggestingCards] = useState(false);
  const [addingCard, setAddingCard] = useState<number | null>(null);
  const [revisionSummary, setRevisionSummary] = useState("");
  const [patchNotice, setPatchNotice] = useState(""); // 部分修正に入れなかった「書き直し」の指摘
  // --- 票の3つの出口（段4）: 局所＝AIに直す／自分で直す、書き直し＝区間を白紙から（上限1回・2本比較）、設計＝設計書に差し戻す（1企画1回）
  const ticket: TicketLog = project.ticket || emptyTicket();
  const setTicket = (patch: Partial<TicketLog>, extra?: Partial<ScriptProject>) => { onUpdate({ ...project, ...(extra || {}), ticket: { ...ticket, ...patch } }); pushSharedSettings(); };
  const ticketKey = (cat: string, name: string) => `${cat}|${name}`;
  const setTicketState = (key: string, s: Partial<TicketItemState>) => setTicket({ states: { ...ticket.states, [key]: { ...(ticket.states[key] || {}), ...s, at: new Date().toISOString() } } });
  const autoCheckRef = useRef(false);                          // 生成・採用の直後に検査を自動で回す
  const setAutoCheck = (v: boolean) => { autoCheckRef.current = v; };
  const [rewriteDraft, setRewriteDraft] = useState<{ key: string; start: number; end: number; brief: string; feel: string } | null>(null);
  const [rewriteBusy, setRewriteBusy] = useState(false);
  const editStartRef = useRef<string>("");                      // 手直しの前の台本（ロック対象の段落を割り出す）
  const findParagraph = (quote?: string): number => {
    if (!quote) return 0;
    const n = (s: string) => s.replace(/\s+/g, "");
    const q = n(quote).slice(0, 40);
    const paras = splitParagraphs(project.generatedScript || "");
    const i = paras.findIndex((p) => n(p).includes(q));
    return i >= 0 ? i + 1 : 0;
  };
  // 票の出口: AIに直す（その指摘だけを最小差分で）
  const ticketFixByAi = async (cat: string, item: QualityCheckItem) => {
    const key = ticketKey(cat, item.name);
    const note = `以下の指摘箇所「だけ」を最小差分で修正してください。このリストに無い箇所は1文字たりとも変えないこと。\n\n【${cat} - ${item.name}】\n  該当: ${item.quote || "(引用なし)"}\n  問題: ${item.comment}${item.rule ? `\n  根拠: ${item.rule}` : ""}\n  修正案: ${item.fix || item.suggestion || ""}`;
    setTicketState(key, { action: "ai" });
    await handleRevise(note);
    setTicketState(key, { action: "ai", done: true });
  };
  // 票の出口: 書き直し（区間を白紙から。上限1回）
  const openRewrite = (cat: string, item: QualityCheckItem) => {
    const key = ticketKey(cat, item.name);
    const p = findParagraph(item.quote) || findParagraph(item.comment);
    const total = splitParagraphs(project.generatedScript || "").length;
    const start = p || 1, end = Math.min(total, (p || 1) + 1);
    const row = project.designSheet?.timeline.find((r) => item.name.includes(r.section) || (item.quote && r.say && item.quote.includes(r.say.slice(0, 12))));
    setRewriteDraft({ key, start, end, brief: `${item.name}: ${item.comment}${item.fix ? `\n何を変えるか: ${item.fix}` : ""}`.slice(0, 1200), feel: row?.feel || "" });
    setTicketState(key, { action: "self" });
  };
  const runRewrite = async () => {
    if (!rewriteDraft || !project.generatedScript) return;
    if (ticket.rewriteCount >= 1) { setError("書き直しは1企画1回までです。同じ指摘が残るなら「設計に戻す」で設計書から直します"); return; }
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    setRewriteBusy(true); setError("");
    try {
      const res = await fetch("/api/script/rewrite-section", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: project.generatedScript, start: rewriteDraft.start, end: rewriteDraft.end, brief: rewriteDraft.brief, feel: rewriteDraft.feel, channelId: project.channelId || "", aiApiKey, aiModel: getAiModel("generate") }) });
      const d = await res.json();
      if (d.error) { setError(d.error); return; }
      const paras = splitParagraphs(project.generatedScript);
      const before = paras.slice(rewriteDraft.start - 1, rewriteDraft.end).join("\n\n");
      setTicket({ rewriteCount: ticket.rewriteCount + 1, rewriteCandidate: { start: rewriteDraft.start, end: rewriteDraft.end, before, after: String(d.text), brief: rewriteDraft.brief, createdAt: new Date().toISOString() } });
      if (d.warn) setPatchNotice(`書き直し案: ${d.warn}`);
    } catch { setError("書き直しに失敗しました"); }
    finally { setRewriteBusy(false); }
  };
  const pickRewrite = (useAfter: boolean) => {
    const c = ticket.rewriteCandidate;
    if (!c) return;
    if (useAfter && project.generatedScript) {
      const paras = splitParagraphs(project.generatedScript);
      const cur = paras.slice(c.start - 1, c.end).join("\n\n");
      if (cur.replace(/\s+/g, "") !== c.before.replace(/\s+/g, "")) { setError("書き直し案を作った後に台本が変わっています。もう一度、区間を確かめてください"); return; }
      const next = [...paras.slice(0, c.start - 1), ...splitParagraphs(c.after), ...paras.slice(c.end)].join("\n\n");
      setScriptHistory((prev) => [...prev, project.generatedScript]);
      const states = { ...ticket.states };
      if (rewriteDraft?.key) states[rewriteDraft.key] = { ...(states[rewriteDraft.key] || {}), action: "self", done: true, at: new Date().toISOString() };
      setTicket({ rewriteCandidate: undefined, states }, { generatedScript: next, scriptSegments: resyncSegments(project.scriptSegments, next), qualityCheckResult: undefined, proofreadResult: undefined });
      setAutoCheck(true);
    } else {
      setTicket({ rewriteCandidate: undefined });
    }
    setRewriteDraft(null);
  };
  // 票の出口: 設計差し戻し（1企画1回。2回目はオーナー判断）
  const returnToDesign = (note: string) => {
    if (!project.designSheet) { setError("この企画には設計書がありません（設計書がある企画だけ差し戻せます）"); return; }
    if (ticket.designReturnCount >= 1) { setError("設計差し戻しは1企画1回までです。2回目はオーナー判断になります（添削部屋か壁打ちで相談してください）"); return; }
    if (!confirm("設計書に差し戻します。設計書の「この設計で生成する」が外れ、選抜係が理由を反映した版を作ります。よろしいですか？")) return;
    setTicket({ designReturnCount: ticket.designReturnCount + 1, designReturn: { at: new Date().toISOString(), by: "検査", note } }, { designSheet: { ...project.designSheet, writerApprovedAt: undefined, notes: [...project.designSheet.notes, { at: new Date().toISOString(), by: "writer", note: `検査から差し戻し: ${note.slice(0, 120)}` }] } });
    setPatchNotice("設計書に差し戻しました。「構成提案」の設計書パネルで、理由を反映した版を作ってから生成し直してください");
  };
  // 必須の票で未処理のもの（提出の条件）
  const unresolvedRequired = (): { key: string; name: string }[] => {
    const r = project.qualityCheckResult;
    if (!r) return [];
    const out: { key: string; name: string }[] = [];
    for (const c of r.categories) for (const it of c.items) {
      if (it.status !== "fail" && it.label !== "必須") continue;
      if (it.status === "pass") continue;
      const st = ticket.states[ticketKey(c.name, it.name)];
      if (st?.done || st?.action === "objection") continue;
      out.push({ key: ticketKey(c.name, it.name), name: it.name });
    }
    return out;
  };
  // 生成・採用の直後に検査を自動で回す
  useEffect(() => {
    if (!autoCheckRef.current || !project.generatedScript || checkingQuality || generating) return;
    autoCheckRef.current = false;
    const timer = setTimeout(() => { void handleQualityCheck(); }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.generatedScript]);
  const [scriptHistory, setScriptHistory] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [checkingQuality, setCheckingQuality] = useState(false);
  // 日本語校閲（一文ずつの日本語チェック。品質チェックとは別パス。結果は企画に保存し、台本ハッシュで鮮度を管理）
  const [proofreading, setProofreading] = useState(false);
  const [proofError, setProofError] = useState("");
  const [proofPanelOpen, setProofPanelOpen] = useState(true);
  const currentHash = simpleHash(project.generatedScript || "");
  const proof = project.proofreadResult;
  const proofStale = !!proof && proof.scriptHash !== currentHash;
  const proofPassed = !!proof && !proofStale && proof.passed;
  const qcResult = project.qualityCheckResult;
  const qcStale = !!qcResult?.scriptHash && qcResult.scriptHash !== currentHash;
  const qcHasFail = !!qcResult && qcResult.categories.some((c) => c.items.some((it) => it.status === "fail"));
  const qcPassed = !!qcResult && !qcStale && !qcHasFail;

  // 校閲を実行（2回目以降は前回結果を渡して差分モード: 直した文は蒸し返さず、新規は崩壊級のみ）
  const handleProofread = async (opts?: { scriptOverride?: string; base?: ScriptProject }) => {
    const base = opts?.base ?? project;
    const script = opts?.scriptOverride ?? base.generatedScript;
    if (!script) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setProofError("AI APIキーを設定してください"); return; }
    setProofreading(true);
    setProofError("");
    setProofPanelOpen(true);
    try {
      const prev = base.proofreadResult;
      const previousSummary = prev
        ? [`前回: 崩壊${prev.counts.broken}件・不自然${prev.counts.unnatural}件（${prev.rounds}回目）`,
           ...prev.items.map((it) => `- [${it.level === "broken" ? "崩壊" : "不自然"}] ${it.original} → ${it.issue}`)].join("\n").slice(0, 6000)
        : undefined;
      const res = await fetch("/api/script/proofread", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script, aiApiKey, aiModel: getAiModel("check"), previousSummary }),
      });
      const d = await res.json();
      if (d.error) { setProofError(d.error); return; }
      const counts = d.counts as { broken: number; unnatural: number };
      const result: ProofreadResult = {
        scriptHash: simpleHash(script),
        counts,
        items: d.items as ProofreadItem[],
        passed: isProofreadPassed(counts),
        checkedAt: new Date().toISOString(),
        rounds: (prev?.rounds || 0) + 1,
      };
      onUpdate({ ...base, generatedScript: script, scriptSegments: resyncSegments(base.scriptSegments, script), proofreadResult: result });
      pushSharedSettings();
    } catch (e) {
      setProofError(e instanceof Error ? e.message : "日本語校閲に失敗しました");
    } finally {
      setProofreading(false);
    }
  };

  // 校閲の修正を台本に適用（原文→修正案の完全一致置換）。
  // 置換は構成を変えないので、品質チェックの合格は引き継ぐ（ハッシュを更新して「要再チェック」にしない）。
  const applyProofFixes = (targets: ProofreadItem[], opts?: { thenRecheck?: boolean }) => {
    if (!proof) return;
    let text = project.generatedScript || "";
    let applied = 0;
    const remaining: ProofreadItem[] = [];
    for (const it of proof.items) {
      if (targets.includes(it) && text.includes(it.original)) {
        text = text.replace(it.original, it.fix);
        applied++;
      } else if (targets.includes(it)) {
        remaining.push({ ...it, found: false });
      } else {
        remaining.push(it);
      }
    }
    if (applied === 0) return;
    const newHash = simpleHash(text);
    const next: ScriptProject = {
      ...project,
      generatedScript: text,
      scriptSegments: resyncSegments(project.scriptSegments, text),
      proofreadResult: { ...proof, items: remaining, scriptHash: newHash, passed: false },
      qualityCheckResult: project.qualityCheckResult ? { ...project.qualityCheckResult, scriptHash: newHash } : undefined,
    };
    onUpdate(next);
    pushSharedSettings();
    if (opts?.thenRecheck) void handleProofread({ scriptOverride: text, base: next });
  };
  const [showQualityDetail, setShowQualityDetail] = useState(true);
  const [syncDone, setSyncDone] = useState(false);

  // 分割出力（出力回数 1〜3）
  const [splitCount, setSplitCount] = useState(project.splitCount || 1);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [segmentChecking, setSegmentChecking] = useState<number | null>(null);
  const [segmentRevising, setSegmentRevising] = useState<number | null>(null);
  const [segmentReviseNote, setSegmentReviseNote] = useState<Record<number, string>>({});
  // パートQCの指摘ごとの「転記対象から外す」状態（key = "segIdx:catIdx:itemIdx"。デフォルトは含める=未除外）
  const [excludedFixes, setExcludedFixes] = useState<Record<string, boolean>>({});
  // 全体QC（8観点）の指摘ごとの除外状態（key = "catIdx-itemIdx"。デフォルトは含める）
  const [mainExcludedFixes, setMainExcludedFixes] = useState<Record<string, boolean>>({});

  // 一致率チェック
  const [similarities, setSimilarities] = useState<{ title: string; rate: number }[]>([]);

  useEffect(() => {
    if (!project.generatedScript) return;
    const allAnalyses = getAnalyses();
    const refs = allAnalyses.filter((a) => project.analyses.includes(a.id));
    const sims = refs
      .filter((a) => a.transcript)
      .map((a) => ({
        title: a.videoTitle,
        rate: Math.round(calcSimilarity(project.generatedScript, a.transcript) * 100),
      }));
    setSimilarities(sims);
  }, [project.generatedScript, project.analyses]);

  const handleGenerate = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    if (!project.structureProposal) { setError("構成提案がありません"); return; }

    // 現在の台本を履歴に保存
    if (project.generatedScript) {
      setScriptHistory((prev) => [...prev, project.generatedScript]);
    }

    setGenerating(true);
    setError("");
    const preset = getPresetFor(project.genre, project.style, project.channelId);

    // 元ネタの分析データ（上位互換生成のため、超えるべき基準値として渡す）
    const referenceAnalyses = getAnalyses()
      .filter((a) => project.analyses?.includes(a.id))
      .map((a) => ({
        videoTitle: a.videoTitle,
        channelName: a.channelName,
        views: a.views,
        analysisResult: a.analysisResult,
        essence: a.essence ?? null, // 元ネタの本質（必達で反映）
      }));

    try {
      const res = await fetch("/api/script/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proposal: project.structureProposal,
          channelProfile: getProfileByChannel(project.channelId || ""),
          style: project.style,
          topic: project.title,
          genre: project.genre,
          // 骨組みに書かれているカードに抽選ブロックを合わせて渡す（骨組みでカードを変えた後も台本が同じカードになる）
          drawSpec: syncDrawSpecToCards(project.drawSpec, extractDrawnCards(project.structureProposal?.concept || "")),
          cardPlan: project.cardPlan,
          additionalNotes: preset ? `【台本ルール】\n${preset.rules}\n\n【ベースプロンプト】\n${preset.prompt}\n\n【目標文字数】${clampTargetChars(preset.targetWordCount, project.style)}文字（${targetRangeLabel(project.style)}字の範囲。超えない）\n\n【フックパターン】${preset.hookPattern}\n\n【CTAパターン】${preset.ctaPattern}` : "",
          rulesText: formatRulesForPrompt(buildInjectedRules(project.genre as Genre, project.style as Style, project.channelId)) + buildSelectedPatternsBlock(project.selectedPatternIds),
          referenceAnalyses,
          structureMode: project.structureMode,
          aiApiKey,
          aiModel: getAiModel("generate"),
          refCharCount: getEffectiveTargetChars(),
        }),
      });
      const data = await res.json();
      if (data.error) { setError(data.error); }
      else if (data.script) { onUpdate({ ...project, generatedScript: data.script, status: "completed", scriptSegments: undefined, splitCount: 1 }); pushSharedSettings(); }
    } catch { setError("台本生成に失敗"); }
    finally { setGenerating(false); }
  };

  // 主軸元ネタの書き起こし文字数。±500字ルールの基準（メイン指定があればそれ、無ければ最多再生）
  // 骨組みに書かれた「目標文字数」を読む（ユーザーが骨組み上で下方修正した場合、元ネタ実測より優先する）
  const getSkeletonTargetChars = (): number | undefined => {
    const concept = project.structureProposal?.concept || "";
    const line = concept.match(/目標文字数[:：][^\n]*/);
    if (!line) return undefined;
    const nums = (line[0].match(/[\d,，]{3,}/g) || [])
      .map((s) => Number(s.replace(/[,，]/g, "")))
      .filter((n) => Number.isFinite(n) && n >= 1000 && n <= 50000);
    return nums.length ? Math.max(...nums) : undefined;
  };

  // 生成・推奨分割で使う実効目標文字数: 骨組みの目標 > 元ネタ実測 > プリセット
  const getEffectiveTargetChars = (): number | undefined => {
    const raw = getSkeletonTargetChars() ?? getRefCharCount();
    // タロットは元ネタの長さに関わらず 6,000〜8,000 に収める（短くても底上げ、長くても 9,000 を超えない）
    if (project.style === "tarot") return clampTargetChars(raw ?? 7000, "tarot");
    return raw;
  };

  const getRefCharCount = (): number | undefined => {
    const refs = getAnalyses().filter((a) => project.analyses?.includes(a.id) && a.transcript);
    if (refs.length === 0) return undefined;
    const primary = refs.find((a) => a.id === project.primaryAnalysisId)
      || refs.reduce((m, a) => ((a.views || 0) > (m.views || 0) ? a : m), refs[0]);
    return primary.transcript.replace(/\s/g, "").length;
  };

  // 元ネタ分析の整形（分割生成・パートチェックで共用）。メイン/サブの役割も付与する
  const buildRefs = () => {
    const refs = getAnalyses().filter((a) => project.analyses?.includes(a.id));
    const primaryId = refs.some((a) => a.id === project.primaryAnalysisId)
      ? project.primaryAnalysisId
      : (refs.length > 0 ? refs.reduce((m, a) => ((a.views || 0) > (m.views || 0) ? a : m), refs[0]).id : undefined);
    return refs.map((a) => ({
      videoTitle: a.videoTitle, channelName: a.channelName, views: a.views, analysisResult: a.analysisResult,
      role: refs.length > 1 ? (a.id === primaryId ? "main" : "sub") : undefined,
    }));
  };

  // 計画上の総パート数（骨組みと出力回数で決まる。逐次生成の途中でも一定）
  const plannedTotalParts = () => {
    const concept = project.structureProposal?.concept || "";
    const count = project.splitCount || splitCount;
    if (count <= 1 || !concept) return 1;
    return splitSkeletonText(concept, count).length;
  };

  // 分割出力：指定インデックスのパートだけを生成して返す（前パートを文脈に続きを書く）
  const generateSegmentText = async (index: number, previousScript: string, aiApiKey: string, count: number): Promise<string | null> => {
    const preset = getPresetFor(project.genre, project.style, project.channelId);
    const channelProfile = getProfileByChannel(project.channelId || "");
    const additionalNotes = preset ? `【台本ルール】\n${preset.rules}\n\n【ベースプロンプト】\n${preset.prompt}\n\n【目標文字数】${clampTargetChars(preset.targetWordCount, project.style)}文字（${targetRangeLabel(project.style)}字の範囲。超えない）\n\n【フックパターン】${preset.hookPattern}\n\n【CTAパターン】${preset.ctaPattern}` : "";
    const rulesText = formatRulesForPrompt(buildInjectedRules(project.genre as Genre, project.style as Style, project.channelId)) + buildSelectedPatternsBlock(project.selectedPatternIds);
    const parts = splitSkeletonText(project.structureProposal?.concept || "", count);
    // 総目標文字数（プリセット）を、骨組みの各パートの分量比で重み付けして per-part に配分
    // 元ネタの文字数が分かる場合はそれを総目標に（±500字ルール）。無ければスタイル別レンジ
    const refCharCount = getEffectiveTargetChars();
    const totalTargetChars = refCharCount ?? clampTargetChars(preset?.targetWordCount, project.style);
    const totalLen = parts.reduce((s, p) => s + p.length, 0) || 1;
    const partTargetChars = Math.round(totalTargetChars * ((parts[index]?.length || 0) / totalLen));
    const res = await fetch("/api/script/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        proposal: project.structureProposal, channelProfile, style: project.style, topic: project.title,
        additionalNotes, rulesText, referenceAnalyses: buildRefs(), structureMode: project.structureMode, aiApiKey, aiModel: getAiModel("generate"),
        segment: { index, total: parts.length, skeletonPart: parts[index], previousScript, partTargetChars, totalTargetChars },
        refCharCount,
      }),
    });
    const data = await res.json();
    if (data.error) { setError(`パート${index + 1}の生成に失敗: ${data.error}`); return null; }
    return (data.script || "").trim();
  };

  // 生成ボタン：単発、または分割の「パート1」を生成（分割は以降「次のパート」で続ける）
  // タロット（新方式）: 分割せず1回で書く。ブリーフ（設計表・骨組み・型の割り当て・元ネタの要点）と語り手と短い規範だけを渡す
  const handleGenerateTarot = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    if (!project.structureProposal?.concept) { setError("骨組みがありません。先に構成提案で骨組みを作ってください"); return; }
    if (!project.cardPlan?.slots?.length) { setError("カード設計表がありません"); return; }
    if (project.generatedScript) setScriptHistory((prev) => [...prev, project.generatedScript]);
    setGenerating(true); setError("");
    try {
      const preset = getPresetFor(project.genre, project.style, project.channelId);
      const analyses = getAnalyses().filter((a) => project.analyses?.includes(a.id));
      const main = analyses.find((a) => a.id === project.primaryAnalysisId) || analyses.slice().sort((a, b) => (b.views || 0) - (a.views || 0))[0];
      // 語り手の文体サンプル: 同チャンネルの直近の合格台本から、長さの揃った段落を冒頭・中盤・終盤から1つずつ
      const approved = getProjects()
        .filter((p) => p.id !== project.id && p.channelId === project.channelId && p.scriptReviewStatus === "approved" && (p.reviewedScript || p.submittedScript || p.generatedScript))
        .sort((a, b) => (b.approvedAt || b.updatedAt || "").localeCompare(a.approvedAt || a.updatedAt || ""))[0];
      const styleSamples: { text: string }[] = [];
      if (approved) {
        const paras = (approved.reviewedScript || approved.submittedScript || approved.generatedScript || "").split(/\n\s*\n/).map((s) => s.trim()).filter((s) => s.length >= 110 && s.length <= 280);
        if (paras.length >= 3) [0, Math.floor(paras.length / 2), paras.length - 1].forEach((i) => styleSamples.push({ text: paras[i] }));
      }
      const patterns = getPatterns().filter((p) => (project.selectedPatternIds || []).includes(p.id)).map((p) => ({ title: p.title, category: p.category, content: p.content }));
      const targetChars = getEffectiveTargetChars() ?? clampTargetChars(preset?.targetWordCount, project.style);
      const res = await fetch("/api/script/create-tarot", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: project.title, genre: project.genre, structureMode: project.structureMode,
          skeleton: project.structureProposal.concept, cardPlan: project.cardPlan,
          channelProfile: getProfileByChannel(project.channelId || ""),
          essence: main?.essence ?? null, patterns, styleSamples, targetChars,
          stealPlan: project.stealPlan && (project.stealPlan.approvedAt || project.designSheet?.writerApprovedAt) ? project.stealPlan : null,
          // 設計書（面A。ライターOK済み）と、面B（サーバー側でチャンネルから読む）
          designSheet: project.designSheet?.writerApprovedAt ? project.designSheet : null,
          channelId: project.channelId || "",
          ctaExamples: extractCtaExamples(getAnalyses(), { limit: 8 }),
          instruction: preset?.prompt || "",
          aiApiKey, aiModel: getAiModel("generate"),
        }),
      });
      // ストリーム応答: 「progress: …」の行で進捗を出し、最後の「@@RESULT@@{json}」を結果として読む
      let data: Record<string, unknown> = {};
      if (!res.ok || !res.body) {
        data = { error: `サーバーエラー（HTTP ${res.status}）` };
      } else {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          for (const ln of lines) if (ln.startsWith("progress: ")) setGenProgress(ln.slice(10));
        }
        const at = buf.lastIndexOf("@@RESULT@@");
        if (at < 0) data = { error: "生成の途中で接続が切れました。もう一度「台本を生成する」を押してください" };
        else { try { data = JSON.parse(buf.slice(at + 10).trim()); } catch { data = { error: "生成結果の読み取りに失敗しました" }; } }
      }
      setGenProgress("");
      if (data.error) { setError(String(data.error)); return; }
      if (!data.script) { setError("台本が空でした"); return; }
      const mismatch: string[] = Array.isArray(data.cardMismatch) ? data.cardMismatch : [];
      // 型の「狙い」（AI要約）を設計表に保存。次回からは要約をスキップできる
      let cardPlan = project.cardPlan;
      const intents = Array.isArray(data.techniqueIntents) ? (data.techniqueIntents as { index: number; intent: string }[]) : [];
      if (cardPlan?.techniques && intents.length) {
        const techniques = cardPlan.techniques.map((tq, i) => { const hit = intents.find((x) => x.index === i); return hit ? { ...tq, intent: hit.intent } : tq; });
        cardPlan = { ...cardPlan, techniques };
      }
      onUpdate({ ...project, cardPlan, generatedScript: String(data.script), status: "completed", scriptSegments: undefined, splitCount: 1, qualityCheckResult: undefined, proofreadResult: undefined, replaceLog: Array.isArray(data.replaceLog) ? (data.replaceLog as ReplaceLogEntry[]) : [] });
      pushSharedSettings();
      if (data.consistencySummary) setRevisionSummary(`【整合編集（生成直後の自動）】\n${data.consistencySummary}`);
      setAutoCheck(true); // 検査は生成完了で自動実行
      if (mismatch.length) setError(`⚠ カードが指定と食い違っています（${mismatch.join("／")}）。「再生成」するか、該当箇所を修正指示で直してください`);
    } catch { setError("台本生成に失敗しました"); }
    finally { setGenerating(false); }
  };

  const handleGenerateMain = async () => {
    if (project.style === "tarot") { handleGenerateTarot(); return; }
    if (splitCount <= 1) { handleGenerate(); return; }
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    if (!project.structureProposal?.concept) { setError("構成提案（骨組み）がありません"); return; }
    if (project.generatedScript) setScriptHistory((prev) => [...prev, project.generatedScript]);
    setGenerating(true);
    setError("パート1を生成中...");
    try {
      const part = await generateSegmentText(0, "", aiApiKey, splitCount);
      if (part == null) return;
      onUpdate({ ...project, generatedScript: part, scriptSegments: [{ script: part }], splitCount, status: "completed" });
      pushSharedSettings();
      setError("");
    } catch { setError("分割生成に失敗しました"); }
    finally { setGenerating(false); }
  };

  // 次のパートを生成（前パートまでを文脈に続きを書く）
  const handleGenerateNextSegment = async () => {
    const segs = project.scriptSegments || [];
    const count = project.splitCount || splitCount;
    const parts = splitSkeletonText(project.structureProposal?.concept || "", count);
    const index = segs.length;
    if (index >= parts.length) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    setGenerating(true);
    setError(`パート${index + 1}/${parts.length}を生成中...`);
    try {
      const previousScript = segs.map((s) => s.script).join("\n\n");
      const part = await generateSegmentText(index, previousScript, aiApiKey, count);
      if (part == null) return;
      const newSegs = [...segs, { script: part }];
      const combined = newSegs.map((s) => s.script).join("\n\n");
      onUpdate({ ...project, scriptSegments: newSegs, generatedScript: combined, status: "completed" });
      pushSharedSettings();
      setError("");
    } catch { setError("パート生成に失敗しました"); }
    finally { setGenerating(false); }
  };

  // パートごとの品質チェック（軽量・パート向け観点）
  const handleSegmentCheck = async (idx: number) => {
    const segs = project.scriptSegments;
    if (!segs || !segs[idx]) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    setSegmentChecking(idx);
    setError("");
    try {
      const rulesText = formatRulesForPrompt(buildInjectedRules(project.genre as Genre, project.style as Style, project.channelId));
      const previousScript = segs.slice(0, idx).map((s) => s.script).join("\n\n");
      // 同チャンネルで合格した直近2本（パートでも繰り返し表現の3本連続を機械判定する）
      const recentScripts = getProjects()
        .filter((p) => p.id !== project.id && p.channelId === project.channelId && p.scriptReviewStatus === "approved" && (p.reviewedScript || p.submittedScript || p.generatedScript))
        .sort((a, b) => (b.approvedAt || b.updatedAt || "").localeCompare(a.approvedAt || a.updatedAt || ""))
        .slice(0, 2)
        .map((p) => (p.reviewedScript || p.submittedScript || p.generatedScript || "").slice(0, 9000));
      const body = JSON.stringify({
        segmentScript: segs[idx].script, partIndex: idx, partTotal: plannedTotalParts(),
        previousScript, referenceAnalyses: buildRefs(), rulesText, style: project.style, structureMode: project.structureMode, aiApiKey, aiModel: getAiModel("check"),
        recentScripts,
      });
      let data: Record<string, unknown> | null = null;
      let lastErr = "";
      for (let attempt = 0; attempt < 4; attempt++) {
        let httpStatus = 0; let parseErr: string | null = null;
        try {
          const res = await fetch("/api/script/quality-check-segment", { method: "POST", headers: { "Content-Type": "application/json" }, body });
          httpStatus = res.status;
          const raw = await res.text();
          try { data = JSON.parse(raw); } catch { parseErr = raw.slice(0, 120) || "(空レスポンス)"; }
        } catch (e) { parseErr = `通信エラー: ${String(e).slice(0, 100)}`; }
        // JSONとして読めない場合のみ真のタイムアウトとしてリトライ。JSON付きのエラーはそのまま表示する。
        if (parseErr && !data) {
          lastErr = parseErr || `HTTP ${httpStatus}`;
          if (attempt < 3) { setError(`パート${idx + 1}チェック リトライ中... (${attempt + 1}/4)`); await new Promise((r) => setTimeout(r, 6000 * (attempt + 1))); continue; }
          setError(`パート${idx + 1}のチェックがタイムアウト: ${lastErr}`); return;
        }
        if (data && (data as { retryable?: boolean }).retryable) {
          if (attempt < 3) { setError(`AI混雑のためリトライ中... (${attempt + 1}/4)`); await new Promise((r) => setTimeout(r, 6000 * (attempt + 1))); continue; }
        }
        break;
      }
      if (!data) { setError(`パート${idx + 1}のチェックに失敗: ${lastErr}`); return; }
      if (data.error) { setError(data.error as string); return; }
      setError("");
      const result: QualityCheckResult = {
        categories: (data.categories as QualityCheckCategory[]) || [],
        overallScore: (data.overallScore as number) || 0,
        topPriority: (data.topPriority as string) || "",
        checkedAt: new Date().toISOString(),
        scriptHash: simpleHash(segs[idx].script),
      };
      const newSegs = segs.map((s, i) => (i === idx ? { ...s, qualityCheckResult: result } : s));
      onUpdate({ ...project, scriptSegments: newSegs });
      pushSharedSettings();
    } catch { setError(`パート${idx + 1}のチェックに失敗しました`); }
    finally { setSegmentChecking(null); }
  };

  // パートごとの修正（差分パッチ方式の revise を流用）。修正後はそのパートのチェック結果を破棄し結合台本を更新
  const handleSegmentRevise = async (idx: number) => {
    const segs = project.scriptSegments;
    if (!segs || !segs[idx]) return;
    const note = segmentReviseNote[idx];
    if (!note?.trim()) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    setSegmentRevising(idx);
    setError("");
    try {
      const res = await fetch("/api/script/revise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: segs[idx].script, revisionNote: note, referenceAnalyses: buildRefs(), aiApiKey, aiModel: getAiModel("generate"), ...(project.style === "tarot" ? { mode: "paragraph" } : {}) }),
      });
      const data = await res.json();
      if (data.error) { setError(data.error); return; }
      if (data.script) {
        const revised = (data.script as string).split("---修正箇所---")[0].trim();
        const newSegs = segs.map((s, i) => (i === idx ? { script: revised } : s));
        const combined = newSegs.map((s) => s.script).join("\n\n");
        onUpdate({ ...project, scriptSegments: newSegs, generatedScript: combined });
        pushSharedSettings();
        setSegmentReviseNote((p) => ({ ...p, [idx]: "" }));
      }
    } catch { setError(`パート${idx + 1}の修正に失敗しました`); }
    finally { setSegmentRevising(null); }
  };

  // 出力を最初からやり直す：台本・分割パート・チェック結果をクリアし、出力回数の選択画面に戻す
  // （現在の台本は履歴に退避するので、必要なら履歴から復元できる）
  const handleResetOutput = () => {
    if (!window.confirm("台本の出力を最初からやり直しますか？\n現在の台本・分割パート・品質チェック結果はクリアされます（台本は履歴に保存されます）。")) return;
    if (project.generatedScript) setScriptHistory((prev) => [...prev, project.generatedScript]);
    setExcludedFixes({});
    setMainExcludedFixes({});
    setSegmentReviseNote({});
    setRevisionNote("");
    setRevisionSummary("");
    setError("");
    onUpdate({ ...project, generatedScript: "", scriptSegments: undefined, qualityCheckResult: undefined, telopScript: null, status: "script" });
    pushSharedSettings();
  };

  // パートのチェック指摘を、そのパートの修正指示欄に転記する
  const handleSegmentApplyFix = (idx: number) => {
    const qc = project.scriptSegments?.[idx]?.qualityCheckResult;
    if (!qc) return;
    const issues: string[] = [];
    qc.categories.forEach((cat, ci) => {
      cat.items.forEach((it, ii) => {
        // チェックを外した（excluded=true）指摘は転記しない。pass・修正案無し・書き直しの指摘（パッチ禁止）も除外
        if (it.status !== "pass" && (it.fix || it.suggestion) && !isRewriteScope(it, cat.name) && !excludedFixes[`${idx}:${ci}:${ii}`]) {
          issues.push(`【${cat.name} - ${it.name}】\n  該当: ${it.quote || "(引用なし)"}\n  問題: ${it.comment}\n  修正案: ${it.fix || it.suggestion}`);
        }
      });
    });
    if (issues.length === 0) { setError("転記する指摘が選択されていません（チェックを確認してください）"); return; }
    const note = `以下の指摘箇所「だけ」を最小差分で修正してください。\n\n【絶対ルール】\n・このリストに無い箇所は1文字たりとも変えないこと\n・指摘箇所以外の言い回し・並び順・改行は元のまま維持\n・「該当:」に挙がった文は台本の同じ文をそのまま find にする。「（N箇所）」の指摘は全部の文を直す（1つだけ直して残さない）\n・元の文を残したまま直した文を足さない（同じ文が2回並ぶ）\n\n【修正すべき指摘】\n${issues.join("\n\n")}`;
    setSegmentReviseNote((p) => ({ ...p, [idx]: note }));
  };

  // 整合編集（手動）: 重複・矛盾・場所違い・AIっぽさだけを段落単位で直す
  const [consistencyRunning, setConsistencyRunning] = useState(false);
  const handleConsistency = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
    if (!project.generatedScript) return;
    setScriptHistory((prev) => [...prev, project.generatedScript]);
    setConsistencyRunning(true); setError("");
    try {
      const res = await fetch("/api/script/consistency", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ script: project.generatedScript, cardPlan: project.cardPlan, genre: project.genre, aiApiKey, aiModel: getAiModel("generate") }) });
      const data = await res.json().catch(() => ({ error: `サーバーエラー（HTTP ${res.status}）` }));
      if (data.error) { setError(data.error); return; }
      if (data.script && data.script !== project.generatedScript) {
        onUpdate({ ...project, generatedScript: data.script, scriptSegments: resyncSegments(project.scriptSegments, data.script), qualityCheckResult: undefined, proofreadResult: undefined });
        pushSharedSettings();
      }
      setRevisionSummary(`【整合編集】\n${data.summary || "（変更はありませんでした）"}`);
    } catch { setError("整合編集に失敗しました"); }
    finally { setConsistencyRunning(false); }
  };

  // 修正指示で台本を修正
  const handleRevise = async (noteOverride?: string) => {
    const note = (noteOverride ?? revisionNote).trim();
    if (!note || !project.generatedScript) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }

    setScriptHistory((prev) => [...prev, project.generatedScript]);
    setRevising(true);
    setError("");

    // 元ネタの分析データ（修正時も基準値として渡す）
    const referenceAnalyses = getAnalyses()
      .filter((a) => project.analyses?.includes(a.id))
      .map((a) => ({
        videoTitle: a.videoTitle,
        analysisResult: a.analysisResult,
      }));

    try {
      const res = await fetch("/api/script/revise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: project.generatedScript, revisionNote: note, referenceAnalyses, aiApiKey, aiModel: getAiModel("generate"), lockedParagraphs: (project.ticket?.lockedParas || []), ...(project.style === "tarot" ? { mode: "paragraph" } : {}) }),
      });
      const data = await res.json();
      if (data.error) { setError(data.error); }
      else if (data.script) {
        // 修正箇所サマリーを分離
        const parts = data.script.split("---修正箇所---");
        const revisedScript = parts[0].trim();
        const summary = parts[1]?.trim() || "";
        const rlog = Array.isArray(data.replaceLog) && data.replaceLog.length ? (data.replaceLog as ReplaceLogEntry[]) : undefined;
        onUpdate({ ...project, generatedScript: revisedScript, scriptSegments: resyncSegments(project.scriptSegments, revisedScript), ...(rlog ? { replaceLog: rlog } : {}) });
        pushSharedSettings();
        setRevisionSummary(summary);
        setRevisionNote("");
      }
    } catch { setError("修正に失敗"); }
    finally { setRevising(false); }
  };

  // 文字数が足りないとき: AIが「どこをどう増やすか」を判断して加筆し、再計測して足りなければもう1周（最大2周）
  const [autoExpanding, setAutoExpanding] = useState<string | null>(null);
  // 「カードを1枚追加する」候補を取得（1,000字以上の不足のとき）
  const requestCardAdditions = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey || !project.generatedScript) { setError("AI APIキーを設定してください"); return; }
    setSuggestingCards(true);
    setError("");
    try {
      const target = getEffectiveTargetChars() ?? clampTargetChars(undefined, project.style);
      const referenceTranscripts = getAnalyses().filter((a) => project.analyses?.includes(a.id) && a.transcript).map((a) => a.transcript || "").slice(0, 2);
      const res = await fetch("/api/script/suggest-card-additions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: project.generatedScript, kind: "script", targetChars: target, referenceTranscripts, aiApiKey, aiModel: getAiModel("check") }),
      });
      const data = await res.json();
      if (data.error) { setError(data.error); return; }
      const adds = (data.additions || []) as CardAddition[];
      setCardAdditions(adds);
      onUpdate({ ...project, cardAdditionProposals: adds });
      if (adds.length === 0) setError("追加カードの候補が作れませんでした（元ネタの書き起こしがあると候補が出やすくなります）");
    } catch { setError("追加カードの提案に失敗しました"); }
    finally { setSuggestingCards(false); }
  };
  // 選んだ候補を台本に差し込む（差分パッチ。既存のカードは減らさない）
  const applyCardAddition = async (idx: number) => {
    const a = cardAdditions[idx]; if (!a || !project.generatedScript) return;
    setAddingCard(idx);
    try {
      const total = countCardReveals(project.generatedScript).count;
      await handleRevise(scriptInsertInstruction(a, total));
      setCardAdditions([]);
      onUpdate({ ...project, cardAdditionProposals: [] });
    } finally { setAddingCard(null); }
  };

  const handleAutoExpand = async () => {
    const target = getEffectiveTargetChars() ?? clampTargetChars(undefined, project.style);
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey || !project.generatedScript) { setError("AI APIキーを設定してください"); return; }
    const refs = getAnalyses().filter((a) => project.analyses?.includes(a.id)).map((a) => ({ videoTitle: a.videoTitle, analysisResult: a.analysisResult }));
    let current = project.generatedScript;
    let base: ScriptProject = project;
    setScriptHistory((prev) => [...prev, current]);
    setError("");
    try {
      for (let round = 1; round <= 2; round++) {
        const len = current.replace(/\s/g, "").length;
        if (len >= target) break;
        setAutoExpanding(`${round}周目: 増筆ポイントを分析中...（現在${len.toLocaleString()}字 / 目標${target.toLocaleString()}字）`);
        const sres = await fetch("/api/script/suggest-expansion", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            script: current, skeleton: project.structureProposal?.concept || "", targetChars: target, aiApiKey, aiModel: getAiModel("check"),
            // 増筆の材料: 元ネタの書き起こし（新しいリーディング内容の抜粋元）と、同チャンネルの合格台本（アドバイスの抜粋元）
            referenceTranscripts: getAnalyses().filter((a) => project.analyses?.includes(a.id) && a.transcript).map((a) => a.transcript || "").slice(0, 2),
            recentScripts: getProjects()
              .filter((p) => p.id !== project.id && p.channelId === project.channelId && p.scriptReviewStatus === "approved" && (p.reviewedScript || p.submittedScript || p.generatedScript))
              .sort((a, b) => (b.approvedAt || b.updatedAt || "").localeCompare(a.approvedAt || a.updatedAt || ""))
              .slice(0, 2)
              .map((p) => (p.reviewedScript || p.submittedScript || p.generatedScript || "")),
          }),
        });
        const sdata = await sres.json();
        if (sdata.error || !sdata.suggestion) { setError(sdata.error || "増筆提案が空でした"); break; }
        setAutoExpanding(`${round}周目: 加筆中...（目標${target.toLocaleString()}字）`);
        const note = `【増筆指示】目標は約${target.toLocaleString()}字（現在${len.toLocaleString()}字）。以下の提案に従って該当箇所を増筆し、目標に届かせてください。既存の文・流れ・CTA・カードの順番は変えないこと。水増しの繰り返し・同じ内容の言い換えは禁止（具体シーン・感情のディテール・理由づけで厚くする）。\n\n${sdata.suggestion}`;
        const rres = await fetch("/api/script/revise", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ script: current, revisionNote: note, referenceAnalyses: refs, aiApiKey, aiModel: getAiModel("generate"), ...(project.style === "tarot" ? { mode: "paragraph" } : {}) }),
        });
        const rdata = await rres.json();
        if (rdata.error || !rdata.script) { setError(rdata.error || "加筆に失敗しました"); break; }
        const revised = String(rdata.script).split("---修正箇所---")[0].trim();
        if (revised.replace(/\s/g, "").length <= len) { setError("加筆しても文字数が増えませんでした。増筆ポイントを提案から手動で指定してください"); break; }
        current = revised;
        base = { ...base, generatedScript: current, scriptSegments: resyncSegments(base.scriptSegments, current), qualityCheckResult: undefined, proofreadResult: undefined };
        onUpdate(base);
        pushSharedSettings();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "自動加筆に失敗しました");
    } finally {
      setAutoExpanding(null);
    }
  };

  const handleRestoreHistory = (idx: number) => {
    if (project.generatedScript) {
      setScriptHistory((prev) => [...prev, project.generatedScript]);
    }
    onUpdate({ ...project, generatedScript: scriptHistory[idx], scriptSegments: resyncSegments(project.scriptSegments, scriptHistory[idx]) });
    pushSharedSettings();
  };

  // 品質チェック実行
  const handleQualityCheck = async () => {
    if (!project.generatedScript) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }

    setCheckingQuality(true);
    setError("");
    try {
      // 元ネタの分析データを取得
      const allAnalyses = getAnalyses();
      const referenceAnalyses = allAnalyses.filter((a) => project.analyses?.includes(a.id));
      // チャンネル固有語彙ルール（氣流・神氣等）を共通ルールに合成してチェックに渡す
      const profile = withChannelVocabRules(getProfileByChannel(project.channelId || ""), project.style as Style);
      const preset = getPresetFor(project.genre as Genre, project.style as Style, project.channelId);
      const winningPatterns = getWinningPatternsByChannel(project.channelId || "");

      const body = JSON.stringify({
        script: project.generatedScript,
        title: project.title || "",
        profile, preset, winningPatterns,
        referenceAnalyses: referenceAnalyses.map((a) => ({
          videoTitle: a.videoTitle,
          views: a.views,
          analysisResult: a.analysisResult,
          transcript: a.transcript,
        })),
        aiApiKey,
        aiModel: getAiModel("check"),
        style: project.style,
        structureMode: project.structureMode,
        genre: project.genre,
        drawSpec: syncDrawSpecToCards(project.drawSpec, extractDrawnCards(project.structureProposal?.concept || "")),
        cardPlan: project.cardPlan,
        // カードを引いたときに抽選した型と、選択中の登録パターン（反映の構造化チェック用）
        techniques: project.cardPlan?.techniques || [],
        patterns: getPatterns().filter((p) => (project.selectedPatternIds || []).includes(p.id)).map((p) => ({ id: p.id, title: p.title, category: p.category, content: p.content })),
        targetChars: getEffectiveTargetChars() ?? clampTargetChars(undefined, project.style),
        minChars: project.style === "tarot" ? MIN_SCRIPT_CHARS_TAROT : undefined,
        // 元ネタの本質（必ず反映する要素）: メイン元ネタの抽出結果を渡し、反映チェックに使う
        essence: (() => {
          const main = referenceAnalyses.find((a) => a.id === project.primaryAnalysisId)
            || referenceAnalyses.slice().sort((a, b) => (b.views || 0) - (a.views || 0))[0];
          return main?.essence ?? null;
        })(),
        // 盗むポイント（承認済みの上位互換設計）: 各項目の反映・感情の曲線・余白の回収を M. で判定
        stealPlan: project.stealPlan?.approvedAt ? project.stealPlan : null,
        // グッドボタン・登録の意味づけの実例（出どころの判定用）
        ctaExamples: extractCtaExamples(getAnalyses(), { limit: 8 }),
        // 同チャンネルで「合格した」直近2本（繰り返し表現の連続判定・同一文検出用。取り下げ・不合格は数えない）
        recentScripts: getProjects()
          .filter((p) => p.id !== project.id && p.channelId === project.channelId && p.scriptReviewStatus === "approved" && (p.reviewedScript || p.submittedScript || p.generatedScript))
          .sort((a, b) => (b.approvedAt || b.updatedAt || "").localeCompare(a.approvedAt || a.updatedAt || ""))
          .slice(0, 2)
          .map((p) => (p.reviewedScript || p.submittedScript || p.generatedScript || "").slice(0, 9000)),
        // 再チェック時は前回結果を渡し、差分再評価（pass維持・解消確認優先）にする
        previousSummary: project.qualityCheckResult ? [
          `前回スコア: ${project.qualityCheckResult.overallScore}`,
          `前回の最優先指摘: ${project.qualityCheckResult.topPriority || "(なし)"}`,
          ...project.qualityCheckResult.categories.map((c) => {
            const issues = c.items.filter((it) => it.status !== "pass").map((it) => `${it.status === "fail" ? "🔴" : "🟡"}${it.name}: ${it.comment || ""}`);
            return `${c.name}: ${issues.length === 0 ? "全pass" : issues.join(" / ")}`;
          }),
        ].join("\n").slice(0, 3000) : undefined,
      });

      // Railway proxy が "upstream error"(プレーンテキスト) を返すと res.json() が
      // 失敗するため、text() で受けて safe parse。upstream/5xx は自動リトライ。
      let data: Record<string, unknown> | null = null;
      let lastErr = "";
      for (let attempt = 0; attempt < 4; attempt++) {
        let httpStatus = 0;
        let parseErr: string | null = null;
        try {
          const res = await fetch("/api/script/quality-check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          });
          httpStatus = res.status;
          const raw = await res.text();
          try { data = JSON.parse(raw); }
          catch { parseErr = raw.slice(0, 120) || "(空レスポンス)"; }
        } catch (e) {
          parseErr = `通信エラー: ${String(e).slice(0, 100)}`;
        }

        // パース失敗 or 5xx は upstream タイムアウト → リトライ
        if (parseErr || httpStatus >= 500) {
          lastErr = parseErr || `HTTP ${httpStatus}`;
          if (attempt < 3) {
            setError(`品質チェック リトライ中... (${attempt + 1}/4: ${lastErr})`);
            await new Promise((r) => setTimeout(r, 8000 * (attempt + 1)));
            continue;
          }
          setError(`品質チェックがタイムアウトしました（4回失敗）: ${lastErr}`);
          return;
        }
        // retryable フラグ(APIの混雑)もリトライ
        if (data && (data as { retryable?: boolean }).retryable) {
          if (attempt < 3) {
            setError(`AI混雑のためリトライ中... (${attempt + 1}/4)`);
            await new Promise((r) => setTimeout(r, 8000 * (attempt + 1)));
            continue;
          }
        }
        break;
      }

      if (!data) { setError(`品質チェックに失敗しました: ${lastErr}`); return; }
      if (data.error) { setError(data.error as string); return; }
      setError("");
      const newHash = simpleHash(project.generatedScript);
      const categories = (data.categories as QualityCheckCategory[]) || [];
      // 同じ不合格が「台本を直した後も」続いているかを数える。
      // 前回と台本が変わっていれば（＝修正を試みた後なら）前回も fail だった項目の回数を +1。台本が同じなら前回の回数をそのまま引き継ぐ
      const prev = project.qualityCheckResult;
      const prevFails = new Set((prev?.categories || []).flatMap((c) => c.items.filter((it) => it.status === "fail").map((it) => it.name)));
      const failStreak: Record<string, number> = {};
      for (const c of categories) for (const it of c.items) {
        if (it.status !== "fail") continue;
        const before = prev?.failStreak?.[it.name] ?? (prevFails.has(it.name) ? 1 : 0);
        failStreak[it.name] = prev && prev.scriptHash !== newHash ? (prevFails.has(it.name) ? before + 1 : 1) : Math.max(before, 1);
      }
      const result: QualityCheckResult = {
        categories,
        comparison: (data.comparison as QualityComparisonRow[]) || [],
        overallScore: (data.overallScore as number) || 0,
        topPriority: (data.topPriority as string) || "",
        checkedAt: new Date().toISOString(),
        scriptHash: newHash,
        failStreak,
      };
      // 計測（段0）: 初回チェックの fail/warn 件数と、チェック回数
      const allItems = categories.flatMap((c) => c.items || []);
      const nFail = allItems.filter((it) => it.status === "fail").length;
      const nWarn = allItems.filter((it) => it.status === "warn").length;
      const m0 = project.metrics || {};
      const metrics = { ...m0, qcRuns: (m0.qcRuns || 0) + 1, ...(m0.firstQcAt ? {} : { firstQcAt: new Date().toISOString(), firstQcFail: nFail, firstQcWarn: nWarn }) };
      // 票を受けた後の再検査の回数（台本が変わっていれば1回と数える。2回で打ち切り）
      const t0 = project.ticket || emptyTicket();
      const recheck = prev && prev.scriptHash !== newHash && Object.keys(t0.states).length > 0 ? t0.recheckCount + 1 : t0.recheckCount;
      onUpdate({ ...project, qualityCheckResult: result, metrics, ticket: { ...t0, recheckCount: recheck } });
      setShowQualityDetail(true);
      pushSharedSettings();
    } catch {
      setError("品質チェックに失敗しました");
    } finally {
      setCheckingQuality(false);
    }
  };

  // 品質チェック結果を修正指示欄に流し込む（既存の修正フローを再利用）
  const handleApplyQualityFix = () => {
    const r = project.qualityCheckResult;
    if (!r) return;
    const issues: string[] = [];
    const skipped: string[] = [];
    r.categories.forEach((cat, ci) => {
      cat.items.forEach((item, ii) => {
        if (item.status === "pass" || !(item.fix || item.suggestion)) return;
        // 書き直しの指摘（流れ・層・温度・構成）は部分修正で直さない（パッチ禁止）
        if (isRewriteScope(item, cat.name)) { skipped.push(item.name); return; }
        // チェックを外した（excluded）指摘は転記しない
        if (!mainExcludedFixes[`${ci}-${ii}`]) {
          issues.push(`【${cat.name} - ${item.name}】\n  該当: ${item.quote || "(引用なし)"}\n  問題: ${item.comment}${item.rule ? `\n  根拠: ${item.rule}` : ""}\n  修正案: ${item.fix || item.suggestion}`);
        }
      });
    });
    setPatchNotice(skipped.length ? `書き直しの指摘${skipped.length}件（${skipped.slice(0, 3).join("／")}${skipped.length > 3 ? " ほか" : ""}）は部分修正に入れていません。流れ・層・温度は文の差し替えで直さず、該当区間を作り直します` : "");
    if (issues.length === 0) { setError(skipped.length ? "局所で直せる指摘がありません（残りは書き直しの指摘です）" : "転記する指摘が選択されていません（チェックを確認してください）"); return; }
    // AIに「指摘箇所だけ最小差分で修正」と明確に指示
    // pass項目を全部列挙すると逆に冗長で AI が混乱するため、ルールだけ書いて任せる
    const note = `以下の指摘箇所「だけ」を最小差分で修正してください。\n\n` +
      `【絶対ルール】\n` +
      `・このリストに無い箇所は1文字たりとも変えないこと\n` +
      `・指摘箇所以外の言い回し・並び順・改行は元のまま維持\n` +
      `・修正前後の差分を最小化すること\n` +
      `・「該当:」に挙がった文は台本の同じ文をそのまま find にする。「（N箇所）」の指摘は全部の文を直す（1つだけ直して残さない）\n` +
      `・元の文を残したまま直した文を足さない（同じ文が2回並ぶ）\n\n` +
      `【修正すべき指摘】\n${issues.join("\n\n")}`;
    setRevisionNote(note);
    // スクロールして修正指示欄を見せる
    setTimeout(() => {
      const el = document.querySelector("textarea[placeholder*=\"フック\"]") as HTMLElement | null;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 100);
  };

  const handleConvertTelop = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey || !project.generatedScript) return;
    setConvertingTelop(true);
    try {
      const res = await fetch("/api/script/to-telop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: project.generatedScript, aiApiKey }),
      });
      const data = await res.json();
      if (data.telops) onUpdate({ ...project, telopScript: data.telops });
    } catch { setError("テロップ変換に失敗"); }
    finally { setConvertingTelop(false); }
  };

  const [thumbSuggestions, setThumbSuggestions] = useState<{ text: string; reason: string; source?: string }[]>([]);

  const handleSuggestThumbnail = async () => {
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) return;
    setSuggestingThumb(true);
    try {
      // 競合の人気動画タイトルを取得
      const allAnalyses = getAnalyses();
      const refAnalyses = allAnalyses.filter((a) => project.analyses.includes(a.id));
      const competitorTitles = refAnalyses.map((a) => a.videoTitle);

      const res = await fetch("/api/script/thumbnail-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: project.title,
          hooks: project.structureProposal?.suggestedHooks,
          script: project.generatedScript?.substring(0, 500),
          competitorTitles,
          aiApiKey,
        }),
      });
      const data = await res.json();
      if (data.suggestions) {
        setThumbSuggestions(data.suggestions);
        onUpdate({ ...project, thumbnailTexts: data.suggestions.map((s: { text: string }) => s.text) });
      }
    } catch { setError("サムネ提案に失敗"); }
    finally { setSuggestingThumb(false); }
  };

  const handleCopy = () => { navigator.clipboard.writeText(project.generatedScript); };

  // 台本を添削部屋に提出（進捗=台本添削待ち。再提出時は差分・コメントをリセットして新しい基準にする）
  // 提出前チェックの未クリア理由（品質チェック→日本語校閲の順。空なら提出OK）
  const submitBlockers = (): string[] => {
    const r: string[] = [];
    if (!qcResult) r.push("品質チェック未実施");
    else if (qcStale) r.push("品質チェックが古い（台本変更後に再チェックしていない）");
    else if (qcHasFail) r.push("品質チェックに fail が残っている");
    if (!proof) r.push("日本語校閲未実施");
    else if (proofStale) r.push("日本語校閲が古い（台本変更後に再校閲していない）");
    else if (!proof.passed) r.push(`日本語校閲が未クリア（崩壊${proof.counts.broken}件・不自然${proof.counts.unnatural}件）`);
    return r;
  };

  const handleSubmitForReview = () => {
    if (!project.generatedScript?.trim()) { setError("台本がありません"); return; }
    // 票の条件: 必須の指摘がすべて「直した／異議」になるまで提出できない。再検査2回で打ち切り、残りは異議扱いにして添削部屋へ渡す
    const left = unresolvedRequired();
    if (left.length && ticket.recheckCount < 2) {
      alert(`必須の票が${left.length}件、未処理です。「AIに直す」「自分で直す」か「異議」を付けてから提出してください:\n${left.map((x) => "・" + x.name).join("\n")}\n（再検査が2回に達すると、残りは異議扱いで提出できます。今${ticket.recheckCount}回）`);
      return;
    }
    if (left.length) {
      const states = { ...ticket.states };
      for (const x of left) states[x.key] = { ...(states[x.key] || {}), action: "objection", objection: states[x.key]?.objection || "再検査2回で打ち切り（残票）", at: new Date().toISOString() };
      onUpdate({ ...project, ticket: { ...ticket, states } });
    }
    const blockers = submitBlockers();
    const msg = blockers.length === 0
      ? "提出前チェックは両方クリアしています。台本を添削部屋に提出しますか？（進捗が「台本添削待ち」になります）"
      : `提出前チェックが未クリアです:\n${blockers.map((b) => "・" + b).join("\n")}\n\nこのまま提出しますか？（添削部屋に「未クリアのまま提出」と表示されます）`;
    if (!confirm(msg)) return;
    onUpdate({
      ...project,
      submittedScript: project.generatedScript,
      reviewedScript: project.generatedScript,
      reviewComments: [],
      scriptReviewStatus: "pending",
      status: "review",
      submittedWithWarnings: blockers,
    });
    // 提出はサーバーに届いて初めて「反映」される。送信結果を確認して、失敗なら本人に分かるようにする
    setTimeout(async () => {
      try {
        const r = await pushSharedSettings();
        if (!r.ok) {
          alert(`提出はこの端末に保存されましたが、サーバーへの送信に失敗しました。\n画面の「同期」ボタンを押して再送してください。\n\n理由: ${r.error || "不明"}`);
        }
      } catch (e) {
        alert(`提出はこの端末に保存されましたが、サーバーへの送信に失敗しました。\n画面の「同期」ボタンを押して再送してください。\n\n理由: ${e instanceof Error ? e.message : String(e)}`);
      }
    }, 0);
    notifyEvent("submitted", {
      title: project.title, channelName: getProfileByChannel(project.channelId || "").channelName || "", channelId: project.channelId,
      reviewUrl: reviewRoomUrl(project.id), refUrls: refVideoUrls(project.referenceVideos),
      assigneeAccountId: project.assigneeAccountId, assigneeName: project.assigneeName,
    });
  };

  const handleSync = async () => {
    setSyncing(true);
    setSyncDone(false);
    try {
      const result = await pushSharedSettings();
      if (result.ok) {
        setSyncDone(true);
        setTimeout(() => setSyncDone(false), 3000);
      } else {
        setError(result.error || "同期に失敗しました");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "同期に失敗しました");
    }
    finally { setSyncing(false); }
  };
  const handleExport = () => {
    const header = `# ${project.title}\nジャンル: ${project.genre} / スタイル: ${project.style}\n作成日: ${new Date().toLocaleDateString("ja-JP")}\n\n---\n\n`;
    const blob = new Blob([header + project.generatedScript], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url;
    a.download = `台本-${project.title}-${new Date().toISOString().split("T")[0]}.md`;
    a.click(); URL.revokeObjectURL(url);
  };

  const pureChars = project.generatedScript ? pureTextLength(project.generatedScript) : 0;
  const estimatedMinutes = Math.round(pureChars / CHARS_PER_MINUTE);
  const sections = project.generatedScript ? getSectionStats(project.generatedScript) : [];
  // 骨組みのセクションごとの目安字数（骨組みに「約N字」がある場合）。台本のセクション別文字数と並べて差を見る
  const planSectionsAll = parseSkeletonSections(project.structureProposal?.concept || "").filter((s) => s.chars);
  // 骨組みと台本のセクション数が合うときだけ目安と並べる（合わないと別のセクションの目安を見せてしまう）
  const planSections = planSectionsAll.length === sections.length ? planSectionsAll : [];
  const totalSeconds = project.telopScript?.reduce((sum, t) => sum + t.displaySeconds, 0) || 0;

  return (
    <div>
      <h2 className="text-xl font-bold mb-6">⑥ 台本出力</h2>

      <ScriptProfileWarning channelId={project.channelId} />

      {/* タロット: 今回引いたカードの実際の絵柄を確認できるギャラリー */}
      {project.style === "tarot" && (
        <div className="max-w-3xl">
          <TarotCardGallery text={`${project.abstractLogic || ""}\n${project.structureProposal?.concept || ""}`} script={project.generatedScript || ""} hidden={project.galleryHiddenCards} onHide={(next) => { onUpdate({ ...project, galleryHiddenCards: next }); pushSharedSettings(); }} />
          {(() => {
            // 骨組みのカードと台本本文のカードが食い違っていたら警告（枚数・カード名・向き）
            const planned = extractDrawnCards(project.structureProposal?.concept || "");
            const actual = extractCardsFromProse(project.generatedScript || "");
            if (planned.length < 3 || actual.length < 3) return null;
            const diffs: string[] = [];
            if (planned.length !== actual.length) diffs.push(`枚数: 骨組み${planned.length}枚 → 台本${actual.length}枚`);
            const n = Math.max(planned.length, actual.length);
            for (let i = 0; i < n; i++) {
              const p = planned[i]; const a = actual[i];
              if (!p || !a) { diffs.push(`${i + 1}枚目: 骨組み「${p ? `${p.name}（${p.orientation}）` : "なし"}」／台本「${a ? `${a.name}（${a.orientation}）` : "なし"}」`); continue; }
              if (p.name !== a.name || p.orientation !== a.orientation) diffs.push(`${i + 1}枚目: 骨組み「${p.name}（${p.orientation}）」／台本「${a.name}（${a.orientation}）」`);
            }
            if (diffs.length === 0) return null;
            return (
              <div className="mb-4 rounded-lg bg-red-50 border border-red-300 p-3 text-sm text-red-800">
                <p className="font-bold">⚠ 台本のカードが骨組みと違います</p>
                <ul className="mt-1 list-disc pl-5 text-xs space-y-0.5">{diffs.slice(0, 8).map((d, i) => <li key={i}>{d}</li>)}</ul>
                <p className="mt-1 text-xs">骨組みのカードが正です。修正指示で「骨組みどおりのカード・枚数・向きに直す」と指示するか、台本を作り直してください</p>
              </div>
            );
          })()}
        </div>
      )}

      {/* 元ネタ台本（畳める。文末改行で整形表示） */}
      {refScripts.length > 0 && (
        <div className="bg-card-bg rounded-xl border border-gray-100 mb-4 max-w-3xl">
          <button onClick={() => setShowRefScript(!showRefScript)}
            className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold">
            <span>📄 元ネタ台本（{refScripts.length}本）</span>
            <span className="text-gray-400 font-normal text-xs">{showRefScript ? "▲ 閉じる" : "▼ 表示"}</span>
          </button>
          {showRefScript && (() => {
            const a = refScripts[Math.min(refScriptTab, refScripts.length - 1)];
            return (
              <div className="px-4 pb-4">
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                  {refScripts.length > 1 && refScripts.map((r, i) => (
                    <button key={r.id} onClick={() => setRefScriptTab(i)}
                      className={`px-2 py-1 rounded text-[11px] ${Math.min(refScriptTab, refScripts.length - 1) === i ? "bg-accent text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
                      title={r.videoTitle}>
                      {i + 1}
                    </button>
                  ))}
                  <span className="text-xs text-gray-500 truncate" title={a.videoTitle}>
                    「{a.videoTitle}」（{a.channelName} / {a.transcript.replace(/\s/g, "").length}字）
                  </span>
                  <button onClick={() => navigator.clipboard.writeText(a.transcript)}
                    className="ml-auto text-xs text-accent hover:underline shrink-0">コピー</button>
                </div>
                <div className="max-h-[55vh] overflow-y-auto text-sm leading-7 whitespace-pre-wrap text-gray-700 border-t border-gray-100 pt-3">
                  {formatTranscript(a.transcript)}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {!project.generatedScript && (
        <div className="text-center py-12">
          {/* 出力回数（分割）セレクタ。タロットは1回生成に固定（分割は重複と矛盾の原因になるため） */}
          {project.style === "tarot" ? (
            <div className="mb-5 max-w-2xl mx-auto text-left rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600">
              <p className="font-bold text-gray-700 mb-1">1回で全文を書きます</p>
              <p className="text-xs leading-5">渡すのは、カード設計表（背骨・伝えること）、骨組み（セクション別の字数）、カードを引いたときに割り当てた型（使う場所つき）、元ネタの訴求の要点、語り手の人格と文体サンプル、短い規範、禁止表現の一覧です。元ネタの本文と型の例文は渡しません。生成後にカードの一致と文字数を機械で確認し、外れていれば理由を添えて書き直します。</p>
            </div>
          ) : (
          <div className="mb-5">
            <p className="text-sm text-gray-500 mb-2">出力回数（分割数）</p>
            {(() => {
              // 目標文字数からおすすめの分割数を算出（1回の生成で品質が安定するのは約3,000字までのため）
              const presetForRec = getPresetFor(project.genre, project.style, project.channelId);
              const targetChars = getEffectiveTargetChars() ?? clampTargetChars(presetForRec?.targetWordCount, project.style);
              const recommended = Math.min(3, Math.max(1, Math.round(targetChars / 3000)));
              return (
                <>
                  <div className="inline-flex gap-2">
                    {[1, 2, 3].map((n) => (
                      <button key={n} onClick={() => setSplitCount(n)}
                        className={`relative w-14 h-10 rounded-lg text-sm font-medium border ${splitCount === n ? "bg-accent text-white border-accent" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"}`}>
                        {n}回
                        {n === recommended && (
                          <span className="absolute -top-2 -right-2 text-[9px] px-1.5 py-0.5 rounded-full bg-amber-400 text-white font-bold shadow-sm">推奨</span>
                        )}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-amber-600 mt-2 font-medium">
                    💡 目標 約{targetChars.toLocaleString()}字 → おすすめは{recommended}分割（1回の生成で品質が安定するのは約3,000字までのため）
                  </p>
                </>
              );
            })()}
            <p className="text-xs text-gray-400 mt-1">
              {splitCount === 1
                ? "一括で全文を生成します"
                : `骨組みを${splitCount}分割。まずパート1を生成し、品質チェック・修正してから「次のパート」を生成（前パートを引き継いで続きを書きます）`}
            </p>
          </div>
          )}
          <button onClick={handleGenerateMain} disabled={generating}
            className="px-8 py-4 rounded-xl bg-accent text-white text-lg font-medium hover:bg-accent/90 disabled:opacity-50">
            {generating ? (
              <span className="flex items-center gap-2">
                <span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                {splitCount > 1 && project.style !== "tarot" ? "パート1を生成中..." : (genProgress || "台本を生成中...")}
              </span>
            ) : (splitCount > 1 && project.style !== "tarot" ? `パート1を生成する（全${splitCount}分割）` : "台本を生成する")}
          </button>

          {/* 既存の台本を貼り付けて使う（生成済みの台本が消えた時・外部で仕上げた台本を添削部屋へ回す時） */}
          <div className="mt-8 max-w-3xl mx-auto text-left">
            <button onClick={() => setPasteOpen((v) => !v)}
              className="text-sm text-gray-500 underline underline-offset-2 hover:text-accent">
              {pasteOpen ? "▲ 閉じる" : "▼ 既存の台本を貼り付けて使う（生成せずに添削部屋へ進む）"}
            </button>
            {pasteOpen && (
              <div className="mt-3 bg-card-bg rounded-xl p-4 border border-gray-200 shadow-sm">
                <p className="text-sm text-gray-600 mb-2">
                  仕上がった台本をここに貼り付けると、この企画の「台本」として保存され、そのまま「添削部屋に提出」できます（サーバーにも同期されます）。
                </p>
                <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)}
                  placeholder="ここに台本の全文を貼り付け"
                  className="w-full h-64 p-3 rounded-lg border border-gray-200 text-sm leading-6 focus:outline-none focus:border-accent font-sans" />
                <div className="flex items-center justify-between mt-2 flex-wrap gap-2">
                  <span className="text-xs text-gray-400">{pasteText.replace(/\s/g, "").length.toLocaleString()}字</span>
                  <button disabled={!pasteText.trim()}
                    onClick={() => {
                      const text = pasteText.trim();
                      if (!text) return;
                      onUpdate({ ...project, generatedScript: text, scriptSegments: resyncSegments(project.scriptSegments, text), qualityCheckResult: undefined });
                      pushSharedSettings();
                      setPasteText("");
                      setPasteOpen(false);
                    }}
                    className="px-5 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent/90 disabled:opacity-50">
                    この台本を使う
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {error && <p className="text-danger text-sm mb-4">{error}</p>}

      {project.generatedScript && (
        <div className="space-y-6">

          {/* 統計バー */}
          <div className="bg-card-bg rounded-xl p-5 shadow-sm border border-gray-100">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
              <div>
                <p className="text-xl md:text-2xl font-bold">{pureChars}</p>
                <p className="text-xs text-gray-500">文字数（本文のみ）</p>
              </div>
              <div>
                <p className="text-xl md:text-2xl font-bold">約{estimatedMinutes}分</p>
                <p className="text-xs text-gray-500">推定動画尺</p>
              </div>
              <div>
                <p className="text-xl md:text-2xl font-bold">{sections.length}</p>
                <p className="text-xs text-gray-500">セクション数</p>
              </div>
              <div>
                <p className={`text-xl md:text-2xl font-bold ${similarities.every((s) => s.rate <= 25) ? "text-green-600" : "text-red-500"}`}>
                  {similarities.length > 0 ? (similarities.every((s) => s.rate <= 25) ? "安全" : "要確認") : "—"}
                </p>
                <p className="text-xs text-gray-500">一致率チェック</p>
              </div>
            </div>

            {/* セクション別文字数 */}
            {sections.length >= 2 && (
              <div className="mt-4 pt-4 border-t border-gray-100">
                <p className="text-xs text-gray-500 mb-2">セクション別文字数</p>
                <div className="flex gap-1 items-end h-16">
                  {sections.map((s, i) => {
                    const maxChars = Math.max(...sections.map((x) => x.chars), 1);
                    const height = Math.max((s.chars / maxChars) * 100, 5);
                    return (
                      <div key={i} className="flex-1 flex flex-col items-center gap-0.5" title={`${s.name}: ${s.chars}文字${planSections[i]?.chars ? `（骨組みの目安 ${planSections[i].chars}字）` : ""}`}>
                        <span className={`text-[10px] ${planSections[i]?.chars && s.chars < planSections[i].chars * 0.8 ? "text-red-600 font-bold" : "text-gray-400"}`}>{s.chars}{planSections[i]?.chars ? `/${planSections[i].chars}` : ""}</span>
                        <div className="w-full bg-accent/70 rounded-t" style={{ height: `${height}%` }} />
                        <span className="text-[10px] text-gray-400 truncate w-full text-center">{s.name.substring(0, 6)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 一致率詳細 */}
            {similarities.length > 0 && (
              <div className="mt-4 pt-4 border-t border-gray-100">
                <p className="text-xs text-gray-500 mb-2">参考台本との一致率（25%以下が安全圏）</p>
                <div className="space-y-1.5">
                  {similarities.map((s, i) => (
                    <div key={i} className="flex items-center gap-3">
                      <span className="text-xs text-gray-600 flex-1 truncate">{s.title}</span>
                      <div className="w-32 h-2 bg-gray-100 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full ${s.rate <= 25 ? "bg-green-500" : s.rate <= 40 ? "bg-yellow-500" : "bg-red-500"}`}
                          style={{ width: `${Math.min(s.rate, 100)}%` }} />
                      </div>
                      <span className={`text-xs font-bold w-10 text-right ${s.rate <= 25 ? "text-green-600" : s.rate <= 40 ? "text-yellow-600" : "text-red-500"}`}>
                        {s.rate}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 分割パート（パート1→チェック/修正→次のパート、と逐次に進める） */}
          {project.scriptSegments && project.scriptSegments.length >= 1 && (project.splitCount || 1) > 1 && (
            <div className="space-y-4">
              {/* 全体の台本とパートが食い違っている（全体修正・加筆の後など）ときは、合わせ直すまでパートを信用しない */}
              {project.scriptSegments.map((s) => s.script).join("\n\n").replace(/\s+/g, "") !== project.generatedScript.replace(/\s+/g, "") && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 flex flex-wrap items-center gap-2">
                  <span className="font-bold">⚠ パートの内容が全体の台本と食い違っています</span>
                  <span className="text-xs">全体への修正・加筆・校閲の後に起きます。上の文字数は全体の台本、パートは古い内容です。</span>
                  <button onClick={() => {
                      const synced = resyncSegments(project.scriptSegments, project.generatedScript);
                      if (synced) { onUpdate({ ...project, scriptSegments: synced }); pushSharedSettings(); setError(""); }
                      else if (confirm("パートの切れ目を全体の台本の中に見つけられませんでした。パート分けを解除して全体の台本だけにしますか？（本文は消えません）")) { onUpdate({ ...project, scriptSegments: undefined, splitCount: 1 }); pushSharedSettings(); }
                    }}
                    className="px-3 py-1 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700">全体の台本にパートを合わせる</button>
                </div>
              )}
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-gray-700">分割パート（{project.scriptSegments.length}/{plannedTotalParts()} 生成済み・各パートをチェック/修正してから次へ）</p>
                <button onClick={handleResetOutput} disabled={generating}
                  className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 text-xs hover:bg-red-50 disabled:opacity-50 shrink-0">
                  🔄 最初からやり直す
                </button>
              </div>
              {project.scriptSegments.map((seg, idx) => {
                const total = plannedTotalParts();
                const label = idx === 0 ? "前半" : idx === total - 1 ? "終盤" : "中盤";
                const qc = seg.qualityCheckResult;
                return (
                  <div key={idx} className="bg-card-bg rounded-xl shadow-sm border border-gray-100">
                    <div className="p-3 border-b border-gray-100 flex items-center justify-between">
                      <p className="text-sm font-semibold">パート{idx + 1}/{total}（{label}）<span className="text-xs text-gray-400 ml-2">{pureTextLength(seg.script)}文字</span></p>
                      <button onClick={() => handleSegmentCheck(idx)} disabled={segmentChecking === idx}
                        className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-medium hover:bg-purple-700 disabled:opacity-50">
                        {segmentChecking === idx ? "チェック中..." : qc ? "再チェック" : "🔍 品質チェック"}
                      </button>
                    </div>
                    <div className="p-3 relative">
                      {segmentRevising === idx && (
                        <div className="absolute inset-0 bg-white/80 rounded flex items-center justify-center z-10">
                          <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                        </div>
                      )}
                      <textarea value={seg.script}
                        onBlur={() => pushSharedSettings()}
                        onChange={(e) => {
                          const newSegs = project.scriptSegments!.map((s, i) => (i === idx ? { ...s, script: e.target.value } : s));
                          onUpdate({ ...project, scriptSegments: newSegs, generatedScript: newSegs.map((s) => s.script).join("\n\n") });
                        }}
                        rows={8} className="w-full text-sm leading-7 outline-none resize-y" />

                      {/* パートの品質チェック結果 */}
                      {qc && (
                        <div className="mt-3 p-3 rounded-lg bg-gray-50 border border-gray-100">
                          <div className="flex items-center justify-between mb-2">
                            <p className="text-sm font-bold">パート品質 <span className="text-accent">{qc.overallScore}/10</span></p>
                          </div>
                          {qc.topPriority && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 mb-2">最優先: {qc.topPriority}</p>}
                          <div className="space-y-1.5">
                            {qc.categories.map((cat, ci) => (
                              <div key={ci}>
                                <p className="text-xs font-semibold text-gray-600">{cat.name}</p>
                                {cat.items.map((it, ii) => {
                                  const fixKey = `${idx}:${ci}:${ii}`;
                                  const checkable = it.status !== "pass" && !!it.suggestion;
                                  return (
                                    <div key={ii} className="flex gap-1.5 text-xs ml-2">
                                      {checkable ? (
                                        <input type="checkbox" checked={!excludedFixes[fixKey]}
                                          onChange={() => setExcludedFixes((p) => ({ ...p, [fixKey]: !p[fixKey] }))}
                                          className="mt-0.5 accent-accent cursor-pointer" title="この指摘を修正指示に含める" />
                                      ) : <span className="w-3 shrink-0" />}
                                      <span>{it.status === "pass" ? "🟢" : it.status === "warn" ? "🟡" : "🔴"}</span>
                                      <div className="flex-1">
                                        <span className="text-gray-700">{it.name}</span>
                                        {it.comment && <span className="text-gray-500"> — {it.comment}</span>}
                                        {it.status !== "pass" && it.suggestion && <p className="text-purple-700">→ {it.suggestion}</p>}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* パートの修正指示 */}
                      <div className="mt-3">
                        {qc && (
                          <button onClick={() => handleSegmentApplyFix(idx)}
                            className="mb-2 text-xs text-blue-600 hover:underline">✔ チェックした指摘を修正指示に転記</button>
                        )}
                        <textarea value={segmentReviseNote[idx] || ""}
                          onChange={(e) => setSegmentReviseNote((p) => ({ ...p, [idx]: e.target.value }))}
                          placeholder={`パート${idx + 1}への修正指示（このパートだけを差分修正します）`}
                          rows={8} className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-accent resize-y leading-6" />
                        <div className="flex justify-end mt-2">
                          <button onClick={() => handleSegmentRevise(idx)} disabled={segmentRevising === idx || !segmentReviseNote[idx]?.trim()}
                            className="px-5 py-2 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent/90 disabled:opacity-50">
                            {segmentRevising === idx ? "修正中..." : "このパートを修正"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* 次のパートを生成（前パートを引き継ぐ） */}
              {project.scriptSegments.length < plannedTotalParts() && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center justify-between">
                  <p className="text-sm text-emerald-900">
                    パート{project.scriptSegments.length}までを確認・修正できました。次は<strong>パート{project.scriptSegments.length + 1}/{plannedTotalParts()}</strong>（{project.scriptSegments.length}までの続き）を生成します。
                  </p>
                  <button onClick={handleGenerateNextSegment} disabled={generating}
                    className="px-5 py-2.5 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 disabled:opacity-50 shrink-0">
                    {generating ? "生成中..." : `▶ 次のパートを生成`}
                  </button>
                </div>
              )}
              {project.scriptSegments.length >= plannedTotalParts() && (
                <p className="text-xs text-emerald-700">✅ 全パート生成済み。下の「台本本体」が結合した最終版です（全体の品質チェックもできます）。</p>
              )}
              <p className="text-xs text-gray-400">※ 下の「台本本体」は各パートを結合した最終版です（パートを編集すると自動で反映されます）。</p>
            </div>
          )}

          {/* 提出前チェック: 品質チェック（構成）→ 日本語校閲（表面）→ 提出 */}
          <div className="bg-card-bg rounded-xl p-5 shadow-sm border border-gray-100">
            <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
              <h3 className="font-semibold text-base">🚦 提出前チェック</h3>
              <span className="text-xs text-gray-500">順番: ①品質チェック（構成・訴求）→ ②日本語校閲（一文ずつ）→ 提出</span>
            </div>
            {/* 前回の添削での改善ポイント（添削部屋の比較タブで作った「修正ポイント」。全員に見せる。根本的なものだけ） */}
            {(() => {
              const withSummary = getProjects()
                .filter((p) => p.id !== project.id && p.reviewSummary && Array.isArray(p.reviewSummary.items) && (p.reviewSummary.nextTime.length > 0 || p.reviewSummary.items.length > 0))
                .sort((a, b) => (b.reviewSummary!.at > a.reviewSummary!.at ? 1 : -1));
              const sameCh = withSummary.filter((p) => p.channelId === project.channelId);
              const list = sameCh.length > 0 ? sameCh : withSummary;
              const last = list[0];
              if (!last) return null;
              const prevTags = new Set(Object.keys(list[1]?.reviewSummary?.tagCounts || {}));
              const rs = last.reviewSummary!;
              const tags = Object.entries(rs.tagCounts || {}).sort((a, b) => b[1] - a[1]);
              return (
                <details className="mb-3 rounded-lg border border-purple-200 bg-purple-50/40 open:pb-3">
                  <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-purple-900">
                    📚 前回の添削での改善ポイント
                    <span className="ml-2 font-normal text-xs text-gray-500">「{last.title || "無題"}」 {new Date(rs.at).toLocaleDateString("ja-JP")}{rs.overall ? ` ／ ${rs.overall}` : ""}</span>
                  </summary>
                  <div className="px-3 text-[15px] leading-7">
                    {tags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2 text-sm">
                        {tags.map(([t, n]) => (
                          <span key={t} className="px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-800">
                            {t} {n}{prevTags.has(t) ? <span className="ml-1 text-[11px] text-red-600 font-semibold">前回も</span> : null}
                          </span>
                        ))}
                      </div>
                    )}
                    <ol className="space-y-1.5">
                      {rs.nextTime.map((t, i) => (
                        <li key={i} className="bg-white rounded-lg border border-purple-100 px-3 py-2">
                          <p className="text-gray-900"><span className="inline-block text-[11px] px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-800 font-medium mr-2 align-middle">{t.tag}</span>{t.rule}</p>
                          {(t.before || t.after) && <p className="text-sm text-gray-600 mt-0.5">例: <span className="text-red-700">{t.before}</span> → <span className="text-green-700">{t.after}</span></p>}
                        </li>
                      ))}
                    </ol>
                  </div>
                </details>
              );
            })()}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* ① 品質チェック */}
              <div className={`rounded-lg p-3 border ${qcPassed ? "bg-green-50 border-green-200" : "bg-gray-50 border-gray-200"}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm">
                    <p className="font-medium">① 品質チェック</p>
                    <p className="text-gray-600 mt-0.5">
                      {!qcResult ? "未実施" : qcStale ? "⚠ 台本変更後に未再チェック" : qcHasFail ? "🔴 failあり：要修正" : `✅ 提出基準クリア（${qcResult.overallScore.toFixed(1)}点）`}
                    </p>
                  </div>
                  <button onClick={handleQualityCheck} disabled={checkingQuality}
                    className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50">
                    {checkingQuality ? "チェック中..." : qcResult ? "再チェック" : "実行"}
                  </button>
                </div>
                {(() => {
                  const repeated = Object.entries(qcResult?.failStreak || {}).filter(([, n]) => n >= 2);
                  if (repeated.length === 0 || qcStale) return null;
                  return (
                    <div className="mt-2 rounded-lg bg-red-50 border border-red-200 p-2 text-xs text-red-800">
                      <p className="font-medium">⚠ 修正後も同じ不合格が続いています。自動修正では直せない可能性が高いので、該当箇所を目視で確認して手で直してください</p>
                      <ul className="mt-1 list-disc pl-4 space-y-0.5">
                        {repeated.map(([name, n]) => <li key={name}>{name}（{n}回連続）</li>)}
                      </ul>
                    </div>
                  );
                })()}
              </div>
              {/* ② 日本語校閲 */}
              <div className={`rounded-lg p-3 border ${proofPassed ? "bg-green-50 border-green-200" : "bg-gray-50 border-gray-200"}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm">
                    <p className="font-medium">② 日本語校閲</p>
                    <p className="text-gray-600 mt-0.5">
                      {!proof ? "未実施" : proofStale ? "⚠ 台本変更後に未再校閲" : proof.passed ? `✅ クリア（崩壊0・不自然${proof.counts.unnatural}）` : `🔴 崩壊${proof.counts.broken}・不自然${proof.counts.unnatural}（合格: 崩壊0・不自然${PROOFREAD_MAX_UNNATURAL}以下）`}
                    </p>
                  </div>
                  <div className="flex flex-col gap-1 shrink-0">
                    <button onClick={() => handleProofread()} disabled={proofreading}
                      className="text-xs px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50">
                      {proofreading ? "校閲中..." : proof ? "再校閲" : "実行"}
                    </button>
                    {proof && !proofStale && proof.items.some((it) => it.found) && (
                      <button onClick={() => applyProofFixes(proof.items.filter((it) => it.found), { thenRecheck: true })} disabled={proofreading}
                        className="text-xs px-3 py-1.5 rounded-lg border border-rose-300 text-rose-800 hover:bg-rose-100 disabled:opacity-50">
                        全部適用→再校閲
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
            <AssigneePicker project={project} onUpdate={onUpdate} />
            <div className="mt-3 flex items-center justify-between flex-wrap gap-2">
              <p className="text-xs text-gray-500">
                {submitBlockers().length === 0 ? "✅ 両方クリア。提出できます。" : `未クリア: ${submitBlockers().join(" ／ ")}（未クリアでも提出は可能。添削部屋に表示されます）`}
              </p>
              <button onClick={handleSubmitForReview}
                className={`px-4 py-2 rounded-lg text-sm font-medium ${submitBlockers().length === 0 ? "bg-purple-600 text-white hover:bg-purple-700" : "bg-gray-200 text-gray-600 hover:bg-gray-300"}`}>
                📤 台本を提出
              </button>
            </div>
          </div>

          {/* 日本語校閲の結果（指摘一覧） */}
          {(proofError || (proof && proofPanelOpen)) && (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-5 shadow-sm">
              <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
                <h3 className="font-semibold text-base text-rose-900">✍️ 日本語校閲
                  {proof && (
                    <span className="ml-3 text-sm font-normal text-rose-800">
                      崩壊 {proof.counts.broken} 件 ／ 不自然 {proof.counts.unnatural} 件（{proof.rounds}回目{proofStale ? "・台本変更後" : ""}）
                    </span>
                  )}
                </h3>
                <div className="flex items-center gap-2">
                  {proof && !proofStale && proof.items.some((it) => it.found) && (
                    <button onClick={() => applyProofFixes(proof.items.filter((it) => it.found))}
                      className="text-sm px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700">
                      見つかった修正をすべて適用
                    </button>
                  )}
                  <button onClick={() => { setProofPanelOpen(false); setProofError(""); }}
                    className="text-sm px-3 py-1.5 rounded-lg border border-rose-300 text-rose-800 hover:bg-rose-100">閉じる</button>
                </div>
              </div>
              {proofError && <p className="text-sm text-red-600">{proofError}</p>}
              {proof && proof.items.length === 0 && <p className="text-base text-rose-900">✅ 未適用の指摘はありません。</p>}
              {proof && proof.items.length > 0 && (
                <ol className="space-y-3">
                  {proof.items.map((it, i) => (
                    <li key={i} className="bg-white rounded-lg p-3 border border-rose-100">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <p className="text-sm">
                            <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-bold mr-2 ${it.level === "broken" ? "bg-red-600 text-white" : "bg-amber-400 text-white"}`}>
                              {it.level === "broken" ? "崩壊" : "不自然"}
                            </span>
                            <span className="text-gray-500">原文：</span><span className="text-gray-800">{it.original}</span>
                          </p>
                          <p className="text-sm text-rose-800">問題：{it.issue}</p>
                          <p className="text-sm"><span className="text-gray-500">修正案：</span><span className="text-gray-900 font-medium">{it.fix}</span></p>
                          {!it.found && <p className="text-xs text-gray-400">※ 原文が台本内で一致しないため自動適用できません（手動で直してください）</p>}
                        </div>
                        {it.found && !proofStale && (
                          <button onClick={() => applyProofFixes([it])}
                            className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-rose-300 text-rose-800 hover:bg-rose-100">適用</button>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {/* 台本本体 */}
          <div className="bg-card-bg rounded-xl shadow-sm border border-gray-100 relative">
            {/* 修正中オーバーレイ */}
            {revising && (
              <div className="absolute inset-0 bg-white/80 rounded-xl flex items-center justify-center z-10">
                <div className="text-center">
                  <div className="w-8 h-8 border-3 border-accent border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  <p className="text-sm font-medium text-accent">台本を修正中...</p>
                </div>
              </div>
            )}
            <div className="p-4 border-b border-gray-100 flex items-center justify-between">
              <h3 className="font-semibold">{project.title}</h3>
              <div className="flex gap-2">
                <button onClick={handleSubmitForReview}
                  className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-medium hover:bg-purple-700"
                  title="添削部屋に台本を提出し、進捗を「台本添削待ち」にします">
                  📤 台本を提出
                </button>
                <button onClick={() => handleProofread()} disabled={proofreading}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium hover:bg-rose-700 disabled:opacity-50"
                  title="一文ずつ日本語の崩れ（助詞・係り受け・不自然な言い回し）だけを厳密にチェックします">
                  {proofreading ? "校閲中..." : "✍️ 日本語校閲"}
                </button>
                <button onClick={handleCopy} className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs hover:bg-gray-50">コピー</button>
                <button onClick={handleExport} className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs hover:bg-gray-50">エクスポート</button>
                <button onClick={handleSync} disabled={syncing}
                  className={`px-3 py-1.5 rounded-lg text-xs ${syncDone ? "bg-green-500 text-white" : "bg-blue-500 text-white hover:bg-blue-600"} disabled:opacity-50`}>
                  {syncing ? "同期中..." : syncDone ? "同期済み" : "同期"}
                </button>
                {project.style !== "tarot" && (
                <select value={splitCount} onChange={(e) => setSplitCount(Number(e.target.value))}
                  className="px-2 py-1.5 rounded-lg border border-gray-200 text-xs bg-white" title="出力回数（分割数）">
                  <option value={1}>1回出力</option>
                  <option value={2}>2分割</option>
                  <option value={3}>3分割</option>
                </select>
                )}
                <button onClick={handleGenerateMain} disabled={generating} className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs hover:bg-gray-50">
                  {generating ? "生成中..." : "再生成"}
                </button>
                {project.style === "tarot" && (
                  <button onClick={handleConsistency} disabled={consistencyRunning || generating || revising}
                    className="px-3 py-1.5 rounded-lg border border-violet-300 text-violet-800 bg-violet-50 text-xs hover:bg-violet-100 disabled:opacity-50"
                    title="重複・矛盾・場所違い・AIっぽさだけを段落単位で直します。問題の無い段落は変わりません">
                    {consistencyRunning ? "整合編集中..." : "🧹 整合編集"}
                  </button>
                )}
                <button onClick={handleResetOutput} disabled={generating}
                  className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 text-xs hover:bg-red-50 disabled:opacity-50">
                  🔄 やり直す
                </button>
              </div>
            </div>
            <div className="p-6">
              {locate ? (
                <div>
                  <div className="flex items-center gap-2 mb-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    <span>📍 該当箇所をマーカーで表示しています（閲覧モード）</span>
                    <button onClick={() => setLocate(null)} className="ml-auto px-2 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100">✏️ 編集に戻る</button>
                  </div>
                  <HighlightText text={project.generatedScript} range={locate} className="text-sm leading-7 max-h-[70vh] overflow-y-auto" />
                </div>
              ) : (
              <textarea value={project.generatedScript}
                onChange={(e) => onUpdate({ ...project, generatedScript: e.target.value, scriptSegments: resyncSegments(project.scriptSegments, e.target.value) })}
                onFocus={() => { editStartRef.current = project.generatedScript || ""; }}
                onBlur={() => {
                  // 手で直した段落はロック（AIの部分修正が触らない）。元に無い段落＝書き換えた段落
                  const beforeSet = new Set(splitParagraphs(editStartRef.current).map((p) => p.replace(/\s+/g, "")));
                  const nowParas = splitParagraphs(project.generatedScript || "");
                  const changed = nowParas.filter((p) => !beforeSet.has(p.replace(/\s+/g, "")));
                  const nowSet = new Set(nowParas.map((p) => p.replace(/\s+/g, "")));
                  const kept = (project.ticket?.lockedParas || []).filter((p) => nowSet.has(p.replace(/\s+/g, "")));
                  if (changed.length || kept.length !== (project.ticket?.lockedParas || []).length) setTicket({ lockedParas: Array.from(new Set([...kept, ...changed])).slice(-40) });
                  else pushSharedSettings();
                }}
                rows={20} className="w-full text-sm leading-7 outline-none resize-y" />
              )}
            </div>
          </div>

          {/* 文字数の超過警告（タロットは9,000字を超えない設計） */}
          {project.style === "tarot" && project.generatedScript && (project.generatedScript || "").replace(/\s/g, "").length > TAROT_HARD_MAX && (
            <div className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
              ⚠️ 文字数が多すぎます: 現在 <b>{(project.generatedScript || "").replace(/\s/g, "").length.toLocaleString()}字</b>。タロット台本は 9,000字を超えない設計です（目標 6,000〜8,000字）。同じ主張の繰り返しや説明の重複を削ってください。このままでは品質チェックで fail になります
            </div>
          )}
          {/* 文字数の乖離警告（目標の8割未満なら増筆提案→1ポチ加筆ができる） */}
          {(() => {
            const target = getEffectiveTargetChars() ?? clampTargetChars(undefined, project.style);
            const len = (project.generatedScript || "").replace(/\s/g, "").length;
            const minChars = project.style === "tarot" ? MIN_SCRIPT_CHARS_TAROT : 0;
            const need = Math.max(minChars, Math.ceil(target * 0.8));
            if (!project.generatedScript || len >= need) return null;
            const handleSuggestExpansion = async () => {
              const aiApiKey = getApiKey("ai_api_key");
              if (!aiApiKey) { setError("AI APIキーを設定してください"); return; }
              setExpandSuggesting(true);
              setError("");
              try {
                const res = await fetch("/api/script/suggest-expansion", {
                  method: "POST", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    script: project.generatedScript,
                    skeleton: project.structureProposal?.concept || "",
                    targetChars: target,
                    aiApiKey, aiModel: getAiModel("check"),
                  }),
                });
                const data = await res.json();
                if (data.error) setError(data.error);
                else setExpandSuggestion(data.suggestion || "");
              } catch { setError("増筆提案に失敗しました"); }
              finally { setExpandSuggesting(false); }
            };
            return (
              <div className="px-4 py-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="flex-1 min-w-[240px]">
                    ⚠️ 文字数が足りません: 現在 <b>{len.toLocaleString()}字</b> / 目標 約{target.toLocaleString()}字（{Math.round((len / target) * 100)}%）
                    {minChars > 0 && len < minChars ? `・最低${minChars.toLocaleString()}字未満` : ""}。このままでは品質チェックで fail になります
                  </span>
                  {expandSuggestion === null && (
                    <>
                      <button onClick={handleAutoExpand} disabled={!!autoExpanding || expandSuggesting || revising}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-50 shrink-0">
                        {autoExpanding ? autoExpanding : "🪄 AIが判断して加筆（自動）"}
                      </button>
                      <button onClick={handleSuggestExpansion} disabled={!!autoExpanding || expandSuggesting || revising}
                        className="px-3 py-1.5 rounded-lg border border-amber-300 text-amber-700 text-xs hover:bg-amber-100 disabled:opacity-50 shrink-0">
                        {expandSuggesting ? "分析中..." : "提案だけ見る"}
                      </button>
                    </>
                  )}
                </div>
                {expandSuggestion !== null && (
                  <div className="mt-3">
                    <p className="text-xs text-amber-700 mb-1.5">AIの増筆提案（編集してから実行してもOK）:</p>
                    <textarea value={expandSuggestion} onChange={(e) => setExpandSuggestion(e.target.value)}
                      rows={8} className="w-full p-3 rounded-lg border border-amber-200 bg-white text-xs leading-5 text-gray-700 focus:outline-none focus:border-amber-400 resize-y" />
                    <div className="flex gap-2 mt-2">
                      <button onClick={() => { const note = `【増筆指示】以下の指示に従って該当箇所を増筆してください。既存の文・流れ・CTAは変えないこと。\n\n${expandSuggestion}`; setExpandSuggestion(null); handleRevise(note); }}
                        disabled={revising || !expandSuggestion.trim()}
                        className="px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-50">
                        ✍️ この内容で加筆する
                      </button>
                      <button onClick={handleSuggestExpansion} disabled={expandSuggesting || revising}
                        className="px-3 py-2 rounded-lg border border-amber-300 text-amber-700 text-xs hover:bg-amber-100 disabled:opacity-50">
                        {expandSuggesting ? "分析中..." : "提案し直す"}
                      </button>
                      <button onClick={() => setExpandSuggestion(null)}
                        className="px-3 py-2 rounded-lg text-amber-500 text-xs hover:bg-amber-100">閉じる</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* 文字数不足が1,000字以上のとき: カードを1枚追加する候補（元ネタで占っていた内容）。選ぶと差分パッチで本文に差し込む */}
          {(() => {
            const target = getEffectiveTargetChars() ?? clampTargetChars(undefined, project.style);
            const len = (project.generatedScript || "").replace(/\s/g, "").length;
            const deficit = target - len;
            if (!project.generatedScript || project.style !== "tarot" || deficit < 1000) return null;
            return (
              <div className="rounded-xl p-4 border-2 border-dashed border-rose-300 bg-rose-50/60">
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div>
                    <p className="text-base font-bold text-rose-900">➕ カードを1枚追加する提案（不足 約{deficit.toLocaleString()}字）</p>
                    <p className="text-sm text-rose-800">1,000字以上足りないときは、既存のカードを膨らませるのではなく、元ネタで占っていたのにこの台本に無い内容をカード1枚分として足します。候補を選ぶと本文に差し込み、後ろのカードの番号とまとめも直します。</p>
                  </div>
                  <button onClick={requestCardAdditions} disabled={suggestingCards || addingCard !== null || revising}
                    className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50">
                    {suggestingCards ? "提案中..." : cardAdditions.length ? "候補を出し直す" : "候補を出す"}
                  </button>
                </div>
                {cardAdditions.length > 0 && (
                  <ul className="space-y-2">
                    {cardAdditions.map((a, i) => (
                      <li key={i} className="rounded-lg bg-white border border-rose-200 p-3 flex items-start gap-3">
                        <div className="flex-1 min-w-0">
                          <p className="text-base font-bold text-gray-900">
                            {a.title}
                            <span className="ml-2 text-xs font-normal text-gray-500">{a.afterIndex ? `${a.afterIndex}枚目` : a.after}の後に入ります　／　約{a.chars}字</span>
                          </p>
                          <p className="text-sm text-rose-800 mt-0.5">カード: <b>{a.card.name}（{a.card.orientation}）</b>　{a.cardReason}</p>
                          <p className="text-sm text-gray-800 mt-1">{a.content}</p>
                          <p className="text-xs text-gray-500 mt-0.5">出どころ：{a.source || "元ネタ"}</p>
                        </div>
                        <button onClick={() => applyCardAddition(i)} disabled={addingCard !== null || revising}
                          className="shrink-0 px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 disabled:opacity-40">
                          {addingCard === i ? "差し込み中..." : "このカードを追加"}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })()}

          {/* 全体の品質チェック（分割が未完了の間は混乱を避けるため隠す） */}
          {((project.splitCount || 1) <= 1 || (project.scriptSegments?.length || 0) >= plannedTotalParts()) ? (
            <>
            <QualityCheckPanel
              project={project}
              onUpdate={onUpdate}
              checking={checkingQuality}
              showDetail={showQualityDetail}
              onToggleDetail={() => setShowQualityDetail(!showQualityDetail)}
              onCheck={handleQualityCheck}
              onApplyFix={handleApplyQualityFix}
              currentScriptHash={simpleHash(project.generatedScript || "")}
              onLocate={locateInScript}
              excludedFixes={mainExcludedFixes}
              onToggleExclude={(key) => setMainExcludedFixes((p) => ({ ...p, [key]: !p[key] }))}
              ticket={ticket}
              onTicketAi={ticketFixByAi}
              onTicketSelf={(cat, it) => { const k = ticketKey(cat, it.name); const st = ticket.states[k]; setTicketState(k, { action: "self", done: !(st?.action === "self" && st?.done) }); }}
              onTicketObjection={(cat, it) => { const k = ticketKey(cat, it.name); const v = prompt("異議の理由を1行（合格時にオーナーへまとめて届きます）", ticket.states[k]?.objection || ""); if (v !== null) setTicketState(k, { action: "objection", objection: v.trim() || "異議" }); }}
              onTicketRewrite={openRewrite}
              onTicketDesign={(cat, it) => returnToDesign(`${cat} - ${it.name}: ${it.comment}`)}
              busyRevise={revising}
            />
          {/* 書き直し（区間を白紙から）。上限1回。案ができたら元と並べて選ぶ */}
          {rewriteDraft && !ticket.rewriteCandidate && (
            <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50/50 p-4">
              <p className="text-sm font-bold text-rose-900 mb-2">✍️ 区間を書き直す（部分修正ではなく、白紙から言い直す。{ticket.rewriteCount >= 1 ? "この企画の書き直しは使い切りました" : "残り1回"}）</p>
              {(() => { const total = splitParagraphs(project.generatedScript || "").length; const sel = "text-sm px-2 py-1 rounded border border-rose-200 bg-white"; return (
                <div className="flex flex-wrap items-center gap-2 text-sm mb-2">
                  <span>段落</span>
                  <select value={rewriteDraft.start} onChange={(e) => setRewriteDraft({ ...rewriteDraft, start: Number(e.target.value), end: Math.max(Number(e.target.value), rewriteDraft.end) })} className={sel}>{Array.from({ length: total }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
                  <span>〜</span>
                  <select value={rewriteDraft.end} onChange={(e) => setRewriteDraft({ ...rewriteDraft, end: Number(e.target.value) })} className={sel}>{Array.from({ length: total }, (_, i) => <option key={i} value={i + 1} disabled={i + 1 < rewriteDraft.start}>{i + 1}</option>)}</select>
                  <span className="text-xs text-gray-500">（最大8段落）</span>
                </div>
              ); })()}
              <p className="text-xs text-gray-600 mb-1">書き手に渡すのは「何が壊れているか」と「見終わった心の声」だけです（ルール文は渡しません）</p>
              <textarea value={rewriteDraft.brief} onChange={(e) => setRewriteDraft({ ...rewriteDraft, brief: e.target.value })} rows={3} className="w-full text-sm px-3 py-2 rounded-lg border border-rose-200 bg-white mb-1" />
              <input value={rewriteDraft.feel} onChange={(e) => setRewriteDraft({ ...rewriteDraft, feel: e.target.value })} placeholder="見終わった心の声（任意。設計書の行から自動で入ることがあります）" className="w-full text-sm px-3 py-2 rounded-lg border border-rose-200 bg-white mb-2" />
              <div className="flex gap-2">
                <button onClick={runRewrite} disabled={rewriteBusy || ticket.rewriteCount >= 1 || rewriteDraft.end - rewriteDraft.start > 7} className="px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-bold disabled:opacity-40">{rewriteBusy ? "書き直しています…" : "書き直し案を作る"}</button>
                <button onClick={() => setRewriteDraft(null)} className="px-3 py-2 rounded-lg border border-gray-200 bg-white text-sm">やめる</button>
                {ticket.rewriteCount >= 1 && <span className="text-xs text-rose-800 self-center">同じ指摘が残るなら「設計に戻す」へ（設計書から直します）</span>}
              </div>
            </div>
          )}
          {ticket.rewriteCandidate && (
            <div className="mt-3 rounded-xl border border-rose-300 bg-white p-4">
              <p className="text-sm font-bold text-rose-900 mb-1">2本を並べて選ぶ（段落{ticket.rewriteCandidate.start}〜{ticket.rewriteCandidate.end}）{project.designSheet?.needsOwner && !project.designSheet.ownerApprovedAt ? <span className="ml-2 text-xs font-normal text-amber-800">要確認の企画です。迷ったらオーナーに選んでもらってください</span> : null}</p>
              <p className="text-xs text-gray-500 mb-2">指摘: {ticket.rewriteCandidate.brief.slice(0, 160)}</p>
              <div className="grid md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-gray-200 p-3"><p className="text-xs font-bold text-gray-500 mb-1">A. 元のまま（{ticket.rewriteCandidate.before.replace(/\s/g, "").length}字）</p><p className="text-sm whitespace-pre-wrap leading-6 max-h-72 overflow-y-auto">{ticket.rewriteCandidate.before}</p><button onClick={() => pickRewrite(false)} className="mt-2 text-sm px-3 py-1.5 rounded-lg border border-gray-300 hover:bg-gray-50">Aを残す</button></div>
                <div className="rounded-lg border border-rose-300 bg-rose-50/40 p-3"><p className="text-xs font-bold text-rose-700 mb-1">B. 書き直し案（{ticket.rewriteCandidate.after.replace(/\s/g, "").length}字）</p><p className="text-sm whitespace-pre-wrap leading-6 max-h-72 overflow-y-auto">{ticket.rewriteCandidate.after}</p><button onClick={() => pickRewrite(true)} className="mt-2 text-sm px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700">Bを採用（採用後に検査を自動で回します）</button></div>
              </div>
            </div>
          )}
            </>
          ) : (
            <p className="text-xs text-gray-400">※ 全体の品質チェックは全パート生成後に表示されます（今は各パートごとのチェックを使ってください）。</p>
          )}

          {/* 修正指示欄 */}
          <div className={`bg-card-bg rounded-xl p-5 shadow-sm border ${revising ? "border-accent" : "border-accent/20"}`}>
            <div className="flex items-center gap-2 mb-2">
              <h3 className="font-semibold text-sm">修正指示</h3>
              {revising && (
                <span className="inline-flex items-center gap-1.5 text-xs text-accent font-medium">
                  <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
                  修正中...
                </span>
              )}
            </div>
            {patchNotice && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-2">ℹ {patchNotice}</p>
            )}
            <div className="flex gap-3">
              <textarea value={revisionNote} onChange={(e) => setRevisionNote(e.target.value)}
                placeholder="例: 冒頭のフックをもっと強くして / CTAの部分を予祝形式に変えて / 文法を修正して"
                rows={8} className="flex-1 px-4 py-2.5 rounded-lg border border-gray-200 text-sm focus:border-accent outline-none resize-y leading-6" disabled={revising} />
              <button onClick={() => handleRevise()} disabled={revising || !revisionNote.trim()}
                className="px-5 py-2.5 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent/90 disabled:opacity-50 shrink-0 self-end min-w-24">
                {revising ? (
                  <span className="flex items-center gap-2">
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    修正中
                  </span>
                ) : "修正する"}
              </button>
            </div>
          </div>

          {/* 元台本と壁打ちチャット */}
          <ScriptChatPanel project={project} />

          {/* 数値指紋（段5）: 元台本と今の台本の勢い・具体・リズムを並べる */}
          {project.generatedScript && (
            <FingerprintTable columns={[{ label: "元台本", text: getAnalyses().find((a) => a.id === project.primaryAnalysisId)?.transcript || getAnalyses().find((a) => project.analyses?.includes(a.id) && a.transcript)?.transcript || "" }, { label: "今の台本", text: project.generatedScript }]} />
          )}

          {/* 表記の自動置換ログ（生成・修正の出口で機械が直したもの。勝手に変わった、にしないために必ず見せる） */}
          {project.replaceLog && project.replaceLog.length > 0 && (
            <div className="bg-sky-50 rounded-xl p-4 border border-sky-200">
              <h3 className="font-semibold text-sm text-sky-800 mb-1">🔁 表記の自動置換（{project.replaceLog.reduce((n, e) => n + e.count, 0)}箇所）</h3>
              <p className="text-xs text-sky-700 mb-2">世界観の語・決め台詞・グッドボタン・算用数字は、生成と修正の出口で機械が直します。文の形は変えていません。</p>
              <pre className="text-xs text-sky-900 whitespace-pre-wrap font-sans leading-relaxed">{formatReplaceLog(project.replaceLog)}</pre>
            </div>
          )}

          {/* 修正箇所サマリー */}
          {revisionSummary && (
            <div className="bg-green-50 rounded-xl p-5 border border-green-200">
              <h3 className="font-semibold text-sm text-green-800 mb-2">修正箇所</h3>
              <pre className="text-sm text-green-900 whitespace-pre-wrap font-sans leading-relaxed">{revisionSummary}</pre>
              <button onClick={() => setRevisionSummary("")} className="text-xs text-green-600 hover:underline mt-2">閉じる</button>
            </div>
          )}

          {/* 修正履歴 */}
          {scriptHistory.length > 0 && (
            <div className="bg-card-bg rounded-xl p-5 shadow-sm border border-gray-100">
              <button onClick={() => setShowHistory(!showHistory)} className="flex items-center gap-2 text-sm text-gray-500 hover:text-gray-700">
                <svg className={`w-4 h-4 transition-transform ${showHistory ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
                修正履歴（{scriptHistory.length}件）
              </button>
              {showHistory && (
                <div className="mt-3 space-y-2">
                  {scriptHistory.map((s, i) => (
                    <div key={i} className="flex items-center justify-between bg-gray-50 rounded-lg px-4 py-2">
                      <span className="text-xs text-gray-500">バージョン{i + 1} · {pureTextLength(s)}文字</span>
                      <button onClick={() => handleRestoreHistory(i)} className="text-xs text-accent hover:underline">復元</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ツール */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* テロップ変換 */}
            <div className="bg-card-bg rounded-xl p-5 shadow-sm border border-gray-100">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-sm">テロップ形式</h3>
                <div className="flex items-center gap-2">
                  <a href={`/video?projectId=${project.id}`}
                    className="px-3 py-1.5 rounded-lg border border-accent text-accent text-xs font-medium hover:bg-accent hover:text-white transition-colors">
                    🎬 この台本で動画を作る
                  </a>
                  <button onClick={handleConvertTelop} disabled={convertingTelop}
                    className="px-3 py-1.5 rounded-lg bg-accent text-white text-xs font-medium hover:bg-accent/90 disabled:opacity-50">
                    {convertingTelop ? "変換中..." : "テロップに変換"}
                  </button>
                </div>
              </div>
              {project.telopScript && (
                <>
                  <div className="flex items-center justify-between mb-2 text-xs text-gray-500">
                    <span>{project.telopScript.length}テロップ · 約{Math.floor(totalSeconds / 60)}分{totalSeconds % 60}秒</span>
                    <button onClick={() => { const t = project.telopScript!.map((x) => x.text).join("\n"); navigator.clipboard.writeText(t); }} className="text-accent hover:underline">コピー</button>
                  </div>
                  <div className="max-h-60 overflow-y-auto bg-gray-50 rounded-lg p-3 space-y-1">
                    {project.telopScript.map((t, i) => (
                      <div key={i} className="flex items-start gap-2 text-xs">
                        <span className="text-gray-400 w-6 shrink-0 text-right">{t.displaySeconds}s</span>
                        <span className="text-gray-700">{t.text}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* サムネテキスト */}
            <div className="bg-card-bg rounded-xl p-5 shadow-sm border border-gray-100">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-sm">サムネテキスト提案</h3>
                <button onClick={handleSuggestThumbnail} disabled={suggestingThumb}
                  className="px-3 py-1.5 rounded-lg bg-accent text-white text-xs font-medium hover:bg-accent/90 disabled:opacity-50">
                  {suggestingThumb ? "提案中..." : "提案する"}
                </button>
              </div>
              {thumbSuggestions.length > 0 && (
                <div className="space-y-2">
                  {thumbSuggestions.map((s, i) => (
                    <div key={i} className="bg-gray-50 rounded-lg px-3 py-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold">{s.text}</span>
                        <button onClick={() => navigator.clipboard.writeText(s.text)} className="text-xs text-accent hover:underline shrink-0 ml-2">コピー</button>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">{s.reason}</p>
                      {s.source && <p className="text-xs text-accent/70 mt-0.5">参考: {s.source}</p>}
                    </div>
                  ))}
                </div>
              )}
              {thumbSuggestions.length === 0 && project.thumbnailTexts.length > 0 && (
                <div className="space-y-2">
                  {project.thumbnailTexts.map((t, i) => (
                    <div key={i} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                      <span className="text-sm font-medium">{t}</span>
                      <button onClick={() => navigator.clipboard.writeText(t)} className="text-xs text-accent hover:underline shrink-0 ml-2">コピー</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3 mt-6 items-start">
        <button onClick={() => onUpdate({ ...project, status: "proposal" })} className="px-6 py-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50">← 戻る</button>
        {/* 台本チェック依頼ワークフロー（台本生成済みの場合のみ） */}
        {!!project.generatedScript && (
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <span className="text-xs text-gray-400">台本チェック</span>
            {(!project.scriptReviewStatus || project.scriptReviewStatus === "none") && (
              <button onClick={() => { onUpdate({ ...project, scriptReviewStatus: "pending" }); pushSharedSettings(); }}
                className="px-3 py-1.5 rounded-lg text-xs border border-blue-300 text-blue-600 hover:bg-blue-50">
                台本チェック依頼
              </button>
            )}
            {project.scriptReviewStatus === "pending" && (
              <>
                <span className="text-xs px-2 py-1 rounded-full bg-blue-100 text-blue-700 font-medium">チェック待ち</span>
                <select
                  value="pending"
                  onChange={(e) => {
                    const val = e.target.value as "pending" | "approved" | "rejected" | "none";
                    const note = val === "rejected" ? prompt("差し戻し理由:") || "" : "";
                    onUpdate({ ...project, scriptReviewStatus: val, scriptReviewNote: note });
                    pushSharedSettings();
                  }}
                  className="text-xs border border-gray-200 rounded-lg px-2 py-1.5 outline-none"
                >
                  <option value="pending">チェック待ち</option>
                  <option value="approved">承認</option>
                  <option value="rejected">差し戻し</option>
                  <option value="none">取り消し</option>
                </select>
              </>
            )}
            {project.scriptReviewStatus === "approved" && (
              <>
                <span className="text-xs px-2 py-1 rounded-full bg-green-100 text-green-700 font-medium">承認済み</span>
                <button onClick={() => { onUpdate({ ...project, scriptReviewStatus: "none", scriptReviewNote: "" }); pushSharedSettings(); }}
                  className="text-xs text-gray-400 hover:text-gray-600">リセット</button>
              </>
            )}
            {project.scriptReviewStatus === "rejected" && (
              <>
                <span className="text-xs px-2 py-1 rounded-full bg-red-100 text-red-700 font-medium">差し戻し</span>
                {project.scriptReviewNote && <span className="text-xs text-red-500">{project.scriptReviewNote}</span>}
                <button onClick={() => { onUpdate({ ...project, scriptReviewStatus: "pending", scriptReviewNote: "" }); pushSharedSettings(); }}
                  className="px-2 py-1 rounded text-xs border border-blue-300 text-blue-600 hover:bg-blue-50">
                  再依頼
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function QualityCheckPanel({
  project, onUpdate, checking, showDetail, onToggleDetail, onCheck, onApplyFix, currentScriptHash, excludedFixes, onToggleExclude, onLocate,
  ticket, onTicketAi, onTicketSelf, onTicketObjection, onTicketRewrite, onTicketDesign, busyRevise,
}: {
  ticket?: TicketLog;
  onTicketAi?: (cat: string, item: QualityCheckItem) => void;
  onTicketSelf?: (cat: string, item: QualityCheckItem) => void;
  onTicketObjection?: (cat: string, item: QualityCheckItem) => void;
  onTicketRewrite?: (cat: string, item: QualityCheckItem) => void;
  onTicketDesign?: (cat: string, item: QualityCheckItem) => void;
  busyRevise?: boolean;
  project: ScriptProject;
  onUpdate: (p: ScriptProject) => void;
  checking: boolean;
  showDetail: boolean;
  onToggleDetail: () => void;
  onCheck: () => void;
  onApplyFix: () => void;
  currentScriptHash: string;
  excludedFixes: Record<string, boolean>;
  onToggleExclude: (key: string) => void;
  onLocate?: (comment: string) => boolean;
}) {
  const r = project.qualityCheckResult;
  const stale = r?.scriptHash && r.scriptHash !== currentScriptHash;
  const scoreColor = (s: number) =>
    s >= 8 ? "text-green-600" : s >= 6 ? "text-amber-600" : "text-red-600";
  const statusBadge = (status: QualityCheckItem["status"]) => {
    if (status === "pass") return <span className="text-green-600 shrink-0">✓</span>;
    if (status === "warn") return <span className="text-amber-600 shrink-0">⚠</span>;
    return <span className="text-red-600 shrink-0">✗</span>;
  };

  // 編集中のキー: "ci-ii" or "new-ci"
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<QualityCheckItem>({ name: "", status: "warn", comment: "", suggestion: "" });
  const [editingPriority, setEditingPriority] = useState(false);
  const [topPriorityDraft, setTopPriorityDraft] = useState("");

  // 結果を更新するヘルパー
  const updateResult = (next: QualityCheckResult) => {
    // categories の passed を items から再計算
    next.categories = next.categories.map((c) => ({
      ...c,
      passed: c.items.every((it) => it.status === "pass"),
    }));
    onUpdate({ ...project, qualityCheckResult: next });
  };

  const startEdit = (ci: number, ii: number) => {
    if (!r) return;
    const item = r.categories[ci].items[ii];
    setDraft({ ...item });
    setEditingKey(`${ci}-${ii}`);
  };
  const startAdd = (ci: number) => {
    setDraft({ name: "", status: "warn", comment: "", suggestion: "" });
    setEditingKey(`new-${ci}`);
  };
  const cancelEdit = () => {
    setEditingKey(null);
  };
  const saveEdit = () => {
    if (!r || !editingKey) return;
    if (!draft.name.trim() || !draft.comment.trim()) return;
    const next: QualityCheckResult = JSON.parse(JSON.stringify(r));
    if (editingKey.startsWith("new-")) {
      const ci = parseInt(editingKey.slice(4), 10);
      next.categories[ci].items.push({ ...draft, suggestion: draft.suggestion?.trim() || undefined });
    } else {
      const [ciStr, iiStr] = editingKey.split("-");
      const ci = parseInt(ciStr, 10);
      const ii = parseInt(iiStr, 10);
      next.categories[ci].items[ii] = { ...draft, suggestion: draft.suggestion?.trim() || undefined };
    }
    updateResult(next);
    setEditingKey(null);
  };
  const deleteItem = (ci: number, ii: number) => {
    if (!r) return;
    if (!confirm("この指摘を削除しますか？")) return;
    const next: QualityCheckResult = JSON.parse(JSON.stringify(r));
    next.categories[ci].items.splice(ii, 1);
    updateResult(next);
  };
  const startEditPriority = () => {
    setTopPriorityDraft(r?.topPriority || "");
    setEditingPriority(true);
  };
  const savePriority = () => {
    if (!r) return;
    updateResult({ ...r, topPriority: topPriorityDraft });
    setEditingPriority(false);
  };

  const editForm = () => (
    <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 space-y-2">
      <div className="flex gap-2 flex-wrap">
        <input type="text" value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="項目名（例: 冒頭フックの強さ）"
          className="flex-1 min-w-32 px-2 py-1.5 rounded border border-gray-200 text-base outline-none focus:border-accent" />
        <select value={draft.status}
          onChange={(e) => setDraft({ ...draft, status: e.target.value as QualityCheckItem["status"] })}
          className="px-2 py-1.5 rounded border border-gray-200 text-base outline-none">
          <option value="pass">✓ pass</option>
          <option value="warn">⚠ warn</option>
          <option value="fail">✗ fail</option>
        </select>
      </div>
      <textarea value={draft.comment} rows={2}
        onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
        placeholder="評価内容（該当箇所引用 等）"
        className="w-full px-2 py-1.5 rounded border border-gray-200 text-base outline-none focus:border-accent" />
      <textarea value={draft.suggestion || ""} rows={2}
        onChange={(e) => setDraft({ ...draft, suggestion: e.target.value })}
        placeholder="改善案（warn/fail のとき記入）"
        className="w-full px-2 py-1.5 rounded border border-gray-200 text-base outline-none focus:border-accent" />
      <div className="flex justify-end gap-2">
        <button onClick={cancelEdit}
          className="px-3 py-1 rounded text-sm border border-gray-200 hover:bg-gray-50">キャンセル</button>
        <button onClick={saveEdit}
          disabled={!draft.name.trim() || !draft.comment.trim()}
          className="px-3 py-1 rounded text-sm bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50">保存</button>
      </div>
    </div>
  );

  const repeatedFails = Object.entries(r?.failStreak || {}).filter(([, n]) => n >= 2);

  return (
    <div className="bg-card-bg rounded-xl p-5 shadow-sm border border-purple-200">
      {repeatedFails.length > 0 && !stale && (
        <div className="mb-4 rounded-lg bg-red-50 border border-red-300 p-3 text-sm text-red-800">
          <p className="font-bold">⚠ 目視チェックが必要です</p>
          <p className="mt-1 text-xs">次の指摘は、台本を直した後の再チェックでも不合格のままです。自動修正（指摘を反映）では直せない可能性が高いので、該当箇所を本文で探して手で直してください。直らない場合は、指摘のチェックを外して提出することもできます。</p>
          <ul className="mt-2 list-disc pl-5 text-xs space-y-0.5">
            {repeatedFails.map(([name, n]) => <li key={name}><span className="font-medium">{name}</span>（{n}回連続）</li>)}
          </ul>
        </div>
      )}
      <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold text-base">品質チェック</h3>
          {r && (
            <span className={`text-base font-bold ${scoreColor(r.overallScore)}`}>
              {r.overallScore.toFixed(1)} / 10
            </span>
          )}
          {r && !stale && (() => {
            const hasFail = r.categories.some((c) => c.items.some((it) => it.status === "fail"));
            const warnCount = r.categories.reduce((n, c) => n + c.items.filter((it) => it.status === "warn").length, 0);
            if (hasFail) return <span className="text-sm px-2.5 py-1 rounded-full bg-red-100 text-red-700 font-medium">🔴 failあり：要修正</span>;
            if (r.overallScore >= 7) return (
              <span className="text-sm px-2.5 py-1 rounded-full bg-green-100 text-green-700 font-medium" title="warnは「直すとより良い」の任意改善。2回修正しても消えないwarnは好みの範囲なので、無理に消さず提出してOKです">
                ✅ 提出基準クリア{warnCount > 0 ? `（warn${warnCount}件は任意改善）` : ""}
              </span>
            );
            return null;
          })()}
          {r && stale && <span className="text-sm text-amber-600">※ 台本が変更されています。再チェックを推奨</span>}
          {checking && (
            <span className="inline-flex items-center gap-1.5 text-sm text-purple-600 font-medium">
              <span className="w-2 h-2 rounded-full bg-purple-600 animate-pulse" />
              分析中...
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {r && (
            <button onClick={onToggleDetail} className="text-sm text-gray-500 hover:text-gray-700">
              {showDetail ? "詳細を閉じる" : "詳細を見る"}
            </button>
          )}
          <button onClick={onCheck} disabled={checking}
            className="px-4 py-2 rounded-lg bg-purple-600 text-white text-base font-medium hover:bg-purple-700 disabled:opacity-50">
            {checking ? "チェック中..." : (r ? "再チェック" : "品質チェック実行")}
          </button>
        </div>
      </div>

      {!r && !checking && (
        <p className="text-base text-gray-500">
          元ネタ要素の継承 / CTAロジック / LINE鑑定の強度 / 重複・矛盾 / マーケター総合 などの観点で台本を評価し、元ネタとの比較マトリクスを表示します。
        </p>
      )}

      {r && (
        <>
          {/* 最優先で直すべき */}
          <div className="mb-3 p-3 rounded-lg bg-amber-50 border border-amber-200">
            <div className="flex items-center justify-between mb-1">
              <p className="text-sm font-medium text-amber-700">最優先で直すべき</p>
              {!editingPriority && (
                <button onClick={startEditPriority}
                  className="text-sm text-amber-600 hover:text-amber-800">編集</button>
              )}
            </div>
            {editingPriority ? (
              <>
                <textarea value={topPriorityDraft} rows={2}
                  onChange={(e) => setTopPriorityDraft(e.target.value)}
                  className="w-full px-2 py-1 rounded border border-amber-300 text-base outline-none" />
                <div className="flex justify-end gap-2 mt-1">
                  <button onClick={() => setEditingPriority(false)}
                    className="px-3 py-1 rounded text-sm border border-gray-200 hover:bg-gray-50">キャンセル</button>
                  <button onClick={savePriority}
                    className="px-3 py-1 rounded text-sm bg-amber-600 text-white hover:bg-amber-700">保存</button>
                </div>
              </>
            ) : (
              <p className="text-base text-amber-900">{r.topPriority || "（未設定）"}</p>
            )}
          </div>

          {/* ===== 票（最大7件）: 係の優先順（ストッパー＞校閲＞ルール照合＞表記）、必須が先。直さず返す ===== */}
          {(() => {
            const tk = buildTicket(r.categories);
            if (tk.rows.length === 0) return null;
            const scopeCls = (s?: string) => s === "書き直し" ? "bg-rose-100 text-rose-800" : s === "設計" ? "bg-violet-100 text-violet-800" : "bg-sky-100 text-sky-800";
            return (
              <div className="mb-4 rounded-xl border border-gray-200 bg-white p-3">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-sm font-bold text-gray-800">🎫 今回の票（{tk.rows.length}件{tk.rest ? `・残り${tk.rest}件は下の詳細に` : ""}）</h4>
                  <span className="text-[11px] text-gray-500">局所＝文の差し替えで直す／書き直し＝区間を作り直す（部分修正しない）</span>
                </div>
                <ol className="space-y-2">
                  {tk.rows.map((row, i) => (
                    <li key={`${row.ci}-${row.ii}`} className="text-sm border-t border-dashed border-gray-100 pt-2 first:border-0 first:pt-0">
                      <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                        <span className="text-gray-400 text-xs w-4">{i + 1}</span>
                        <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${row.item.label === "必須" ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-600"}`}>{row.item.label || (row.item.status === "fail" ? "必須" : "任意")}</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{row.item.source || "校閲"}</span>
                        <span className={`text-[11px] px-1.5 py-0.5 rounded ${scopeCls(row.item.scope)}`}>{row.item.scope || "局所"}</span>
                        <span className="font-medium text-gray-800">{row.item.name}</span>
                      </div>
                      {row.item.quote && <p className="text-xs text-gray-600 ml-6">該当: 「{row.item.quote}」</p>}
                      {row.item.rule && <p className="text-xs text-gray-500 ml-6">根拠: {row.item.rule}</p>}
                      {(row.item.fix || row.item.suggestion) && (
                        <p className={`text-xs ml-6 ${row.item.scope === "書き直し" ? "text-rose-700" : "text-blue-700"}`}>
                          {row.item.scope === "書き直し" ? "何を変えるか: " : "直し例: "}{row.item.fix || row.item.suggestion}
                        </p>
                      )}
                      <div className="ml-6 mt-1 flex flex-wrap items-center gap-1.5">
                        {onLocate && canLocate(row.item.quote || row.item.comment) && (
                          <button onClick={() => onLocate(row.item.quote || row.item.comment)}
                            className="text-[11px] px-2 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100">📍 該当箇所</button>
                        )}
                        {(() => {
                          const st = ticket?.states[`${row.cat}|${row.item.name}`];
                          const done = !!st?.done;
                          const obj = st?.action === "objection";
                          const scope = row.item.scope || "局所";
                          const b = "text-[11px] px-2 py-0.5 rounded border";
                          return (
                            <>
                              {done && <span className={`${b} border-emerald-300 bg-emerald-50 text-emerald-800`}>✓ 直した{st?.action === "ai" ? "（AI）" : ""}</span>}
                              {obj && <span className={`${b} border-gray-300 bg-gray-50 text-gray-700`} title={st?.objection}>異議: {(st?.objection || "").slice(0, 24)}</span>}
                              {!done && !obj && scope === "局所" && onTicketAi && <button onClick={() => onTicketAi(row.cat, row.item)} disabled={busyRevise} className={`${b} border-blue-300 bg-blue-50 text-blue-800 hover:bg-blue-100 disabled:opacity-40`}>AIに直す</button>}
                              {!obj && scope === "局所" && onTicketSelf && <button onClick={() => onTicketSelf(row.cat, row.item)} className={`${b} ${done && st?.action === "self" ? "border-gray-200 text-gray-500" : "border-gray-300 bg-white text-gray-800 hover:bg-gray-50"}`}>{done && st?.action === "self" ? "直したを取り消す" : "自分で直した"}</button>}
                              {!done && !obj && scope === "書き直し" && onTicketRewrite && <button onClick={() => onTicketRewrite(row.cat, row.item)} className={`${b} border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100`}>区間を書き直す</button>}
                              {!done && !obj && scope === "書き直し" && onTicketSelf && <button onClick={() => onTicketSelf(row.cat, row.item)} className={`${b} border-gray-300 bg-white text-gray-800 hover:bg-gray-50`}>自分で直した</button>}
                              {!done && !obj && (scope === "設計" || (scope === "書き直し" && (ticket?.rewriteCount || 0) >= 1)) && onTicketDesign && <button onClick={() => onTicketDesign(row.cat, row.item)} className={`${b} border-violet-300 bg-violet-50 text-violet-800 hover:bg-violet-100`}>設計に戻す</button>}
                              {!obj && onTicketObjection && <button onClick={() => onTicketObjection(row.cat, row.item)} className={`${b} border-gray-200 bg-white text-gray-600 hover:bg-gray-50`}>異議</button>}
                            </>
                          );
                        })()}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            );
          })()}

          {/* ===== サマリー（常時表示）: 8観点の信号機 + 要改善の比較行だけ ===== */}
          {/* 8観点バッジ横並び */}
          <div className="mb-3 flex flex-wrap gap-1.5">
            {r.categories.map((cat: QualityCheckCategory, ci: number) => {
              const worst = cat.items.some((it) => it.status === "fail")
                ? "fail" : cat.items.some((it) => it.status === "warn") ? "warn" : "pass";
              const icon = worst === "fail" ? "🔴" : worst === "warn" ? "🟡" : "🟢";
              // カテゴリ名から接頭辞(A. 等)を除いた短縮名
              const shortName = cat.name.replace(/^[A-H]\.\s*/, "");
              return (
                <button key={ci}
                  onClick={() => { if (!showDetail) onToggleDetail(); }}
                  title={shortName}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-sm border ${
                    worst === "fail" ? "bg-red-50 border-red-200 text-red-700"
                    : worst === "warn" ? "bg-amber-50 border-amber-200 text-amber-700"
                    : "bg-green-50 border-green-200 text-green-700"
                  }`}>
                  <span>{icon}</span>
                  <span className="truncate max-w-[8rem]">{shortName}</span>
                </button>
              );
            })}
          </div>

          {/* 要改善の比較行だけ（⚠️/❌）を常時表示 */}
          {r.comparison && r.comparison.some((row) => row.verdict !== "good") && (
            <div className="mb-3">
              <p className="text-sm font-medium text-gray-500 mb-1.5">
                改善が必要な要素（{r.comparison.filter((row) => row.verdict !== "good").length}件）
              </p>
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full text-sm border-collapse">
                  <tbody>
                    {r.comparison.filter((row) => row.verdict !== "good").map((row: QualityComparisonRow, ri: number) => (
                      <tr key={ri} className="border-b border-gray-100 last:border-0">
                        <td className="px-2 py-1.5 font-medium text-gray-700 whitespace-nowrap">{row.element}</td>
                        <td className="px-2 py-1.5 text-center text-gray-500 whitespace-nowrap">元: {row.source}</td>
                        <td className="px-2 py-1.5 text-center text-gray-500 whitespace-nowrap">生成: {row.generated}</td>
                        <td className="px-2 py-1.5">
                          <span className="whitespace-nowrap">
                            {row.verdict === "warn" ? "⚠️" : "❌"}{row.note ? ` ${row.note}` : ""}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===== 詳細（折りたたみ）: 比較マトリクス全行 + 8観点の各項目 ===== */}
          {showDetail && r.comparison && r.comparison.length > 0 && (
            <div className="mb-4">
              <h4 className="text-base font-semibold mb-2">📊 元ネタ比較マトリクス（全{r.comparison.length}要素）</h4>
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-gray-50 text-gray-600">
                      <th className="text-left px-2 py-1.5 border-b border-gray-200 font-medium">ハマり要素</th>
                      <th className="text-center px-2 py-1.5 border-b border-gray-200 font-medium">元ネタ</th>
                      <th className="text-center px-2 py-1.5 border-b border-gray-200 font-medium">生成台本</th>
                      <th className="text-left px-2 py-1.5 border-b border-gray-200 font-medium">評価</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.comparison.map((row: QualityComparisonRow, ri: number) => (
                      <tr key={ri} className="border-b border-gray-100 last:border-0">
                        <td className="px-2 py-1.5 font-medium text-gray-700">{row.element}</td>
                        <td className="px-2 py-1.5 text-center text-gray-600">{row.source}</td>
                        <td className="px-2 py-1.5 text-center text-gray-600">{row.generated}</td>
                        <td className="px-2 py-1.5">
                          <span className="whitespace-nowrap">
                            {row.verdict === "good" ? "✅" : row.verdict === "warn" ? "⚠️" : "❌"}
                            {row.note ? ` ${row.note}` : ""}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {showDetail && r.categories.map((cat: QualityCheckCategory, ci: number) => (
            <div key={ci} className="mb-3 last:mb-0">
              <h4 className="text-base font-semibold mb-1">
                {cat.passed ? "✅" : "⚠️"} {cat.name}
              </h4>
              <div className="space-y-1.5 ml-1">
                {cat.items.map((item: QualityCheckItem, ii: number) => {
                  const key = `${ci}-${ii}`;
                  if (editingKey === key) {
                    return <div key={ii}>{editForm()}</div>;
                  }
                  const rewrite = item.status !== "pass" && isRewriteScope(item, cat.name);
                  const checkable = item.status !== "pass" && !!(item.fix || item.suggestion) && !rewrite;
                  return (
                    <div key={ii} className="group flex items-start gap-2 text-base">
                      {checkable ? (
                        <input type="checkbox" checked={!excludedFixes[key]}
                          onChange={() => onToggleExclude(key)}
                          className="mt-1 accent-purple-600 cursor-pointer shrink-0" title="この指摘を修正指示に含める" />
                      ) : <span className="w-3 shrink-0" />}
                      {statusBadge(item.status)}
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-gray-700">
                          {item.name}
                          {rewrite && <span className="ml-2 text-[11px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 align-middle" title="流れ・層・温度の指摘は部分修正で直さず、該当区間を作り直す">書き直し</span>}
                        </p>
                        {item.quote && item.status !== "pass" && <p className="text-sm text-gray-600 mt-0.5">該当: 「{item.quote}」</p>}
                        <p className="text-sm text-gray-500 mt-0.5 whitespace-pre-line">{item.comment}</p>
                        {item.suggestion && item.status !== "pass" && (
                          <p className="text-sm text-blue-700 mt-0.5">→ {item.suggestion}</p>
                        )}
                        {onLocate && item.status !== "pass" && canLocate(item.comment) && (
                          <button onClick={() => onLocate(item.comment)}
                            className="mt-1 text-xs px-2 py-1 rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100">📍 該当箇所を見る</button>
                        )}
                      </div>
                      <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1 shrink-0">
                        <button onClick={() => startEdit(ci, ii)}
                          className="text-sm text-gray-500 hover:text-gray-800 px-1.5 py-0.5 rounded hover:bg-gray-100">編集</button>
                        <button onClick={() => deleteItem(ci, ii)}
                          className="text-sm text-gray-400 hover:text-red-600 px-1.5 py-0.5 rounded hover:bg-gray-100">×</button>
                      </div>
                    </div>
                  );
                })}
                {/* 新規追加フォーム */}
                {editingKey === `new-${ci}` && editForm()}
                {/* 追加ボタン */}
                {editingKey !== `new-${ci}` && (
                  <button onClick={() => startAdd(ci)}
                    className="text-sm text-purple-600 hover:text-purple-800 hover:bg-purple-50 px-2 py-1 rounded">
                    + 指摘を追加
                  </button>
                )}
              </div>
            </div>
          ))}

          <div className="flex items-center gap-3 mt-4 pt-3 border-t border-gray-100">
            <button onClick={onApplyFix} disabled={!!stale}
              className="px-4 py-2 rounded-lg bg-blue-100 text-blue-700 text-base font-medium hover:bg-blue-200 disabled:opacity-50 disabled:cursor-not-allowed">
              ✔ チェックした指摘を修正指示に転記
            </button>
            <span className="text-sm text-gray-400">{stale ? "⚠ 台本が変わっているので、この結果は古いです。もう一度品質チェックを実行してから転記してください（古い指摘を転記すると、直した箇所を戻す修正が走ります）" : "※ チェックを外した指摘は転記されません（デフォルトは全てON）"}</span>
          </div>
        </>
      )}
    </div>
  );
}

// 元台本と比較しながら台本を壁打ちするチャット。
// 生成台本・骨組み・元台本の書き起こし全文を文脈として持ち、
// 「元台本ではどうだった？」「ヒーリングまでの文字数は？」等に答える。
function ScriptChatPanel({ project }: { project: ScriptProject }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");

  const send = async () => {
    const q = input.trim();
    if (!q || sending) return;
    const aiApiKey = getApiKey("ai_api_key");
    if (!aiApiKey) { setChatError("AI APIキーを設定してください"); return; }
    const newMessages = [...messages, { role: "user" as const, content: q }];
    setMessages(newMessages);
    setInput("");
    setSending(true);
    setChatError("");
    try {
      const referenceAnalyses = getAnalyses()
        .filter((a) => project.analyses?.includes(a.id))
        .map((a) => ({
          videoTitle: a.videoTitle, channelName: a.channelName, views: a.views,
          transcript: a.transcript,
          analysisResult: a.analysisResult ? { overallPattern: a.analysisResult.overallPattern } : null,
        }));
      const rulesText = formatRulesForPrompt(buildInjectedRules(project.genre as Genre, project.style as Style, project.channelId));
      const res = await fetch("/api/script/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: newMessages,
          script: project.generatedScript,
          skeleton: project.structureProposal?.concept,
          title: project.title,
          style: project.style,
          rulesText,
          referenceAnalyses,
          aiApiKey,
          aiModel: getAiModel("check"),
        }),
      });
      const data = await res.json();
      if (data.error) { setChatError(data.error); setMessages(messages); return; }
      setMessages([...newMessages, { role: "assistant", content: data.reply as string }]);
    } catch {
      setChatError("送信に失敗しました。もう一度お試しください");
      setMessages(messages);
    } finally { setSending(false); }
  };

  return (
    <div className="bg-card-bg rounded-xl shadow-sm border border-gray-100">
      <button onClick={() => setOpen(!open)} className="w-full p-5 flex items-center justify-between text-left">
        <div>
          <h3 className="font-semibold text-sm">💬 元台本と壁打ち</h3>
          <p className="text-xs text-gray-500 mt-0.5">元台本の書き起こしと生成台本を見比べながらAIに質問できます（例:「ヒーリングまでの文字数、元台本では？」）</p>
        </div>
        <svg className={`w-4 h-4 text-gray-400 transition-transform shrink-0 ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>

      {open && (
        <div className="px-5 pb-5">
          {/* 履歴 */}
          {messages.length > 0 && (
            <div className="mb-3 space-y-3 max-h-96 overflow-y-auto pr-1">
              {messages.map((m, i) => (
                <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[85%] rounded-xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                    m.role === "user" ? "bg-accent text-white" : "bg-gray-50 border border-gray-100 text-gray-800"
                  }`}>
                    {m.content}
                  </div>
                </div>
              ))}
              {sending && (
                <div className="flex justify-start">
                  <div className="bg-gray-50 border border-gray-100 rounded-xl px-4 py-2.5 text-sm text-gray-400">
                    <span className="inline-flex items-center gap-2">
                      <span className="w-3 h-3 border-2 border-gray-300 border-t-accent rounded-full animate-spin" />
                      元台本を確認中...
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* よくある質問チップ（履歴が空のときだけ） */}
          {messages.length === 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {[
                "ヒーリングパート開始までの文字数を元台本と比較して",
                "冒頭のCTAの入れ方、元台本ではどうだった？",
                "元台本の変化の過程（部位と内側の変化の対応）を整理して",
                "生成台本と元台本で構成の順番に違いはある？",
              ].map((s) => (
                <button key={s} onClick={() => setInput(s)}
                  className="px-3 py-1.5 rounded-full bg-gray-50 border border-gray-200 text-xs text-gray-600 hover:bg-gray-100">
                  {s}
                </button>
              ))}
            </div>
          )}

          {chatError && <p className="text-danger text-xs mb-2">{chatError}</p>}

          {/* 入力 */}
          <div className="flex gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
              }}
              placeholder="例: ここ、元台本ではどうだったっけ？（Enterで送信 / Shift+Enterで改行）"
              rows={2}
              className="flex-1 px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-accent resize-none"
              disabled={sending}
            />
            <button onClick={send} disabled={sending || !input.trim()}
              className="px-4 py-2 rounded-lg bg-accent text-white text-sm font-medium hover:bg-accent/90 disabled:opacity-50 shrink-0 self-end">
              送信
            </button>
          </div>
          {messages.length > 0 && (
            <button onClick={() => { setMessages([]); setChatError(""); }}
              className="mt-2 text-xs text-gray-400 hover:text-gray-600">履歴をクリア</button>
          )}
        </div>
      )}
    </div>
  );
}

function ScriptProfileWarning({ channelId }: { channelId?: string }) {
  const [warn, setWarn] = useState<string | null>(null);
  const [narratorName, setNarratorName] = useState("");
  useEffect(() => {
    const profile = getProfileByChannel(channelId || "");
    setNarratorName(profile.channelName || "");
    const missing: string[] = [];
    if (!profile.channelName) missing.push("チャンネル名");
    if (!profile.concept) missing.push("コンセプト");
    if (!profile.tone) missing.push("口調");
    setWarn(missing.length > 0 ? `未設定: ${missing.join(" / ")}` : null);
  }, [channelId]);
  if (!warn) {
    // 問題がなくても「どの語り手で生成されるか」を常時表示する
    // （チャンネルIDズレで別チャンネルのプロフィールが使われる事故を一目で検知できるように）
    return (
      <p className="mb-4 text-xs text-gray-500">
        語り手プロフィール: <span className="font-semibold text-gray-700">{narratorName || "（未設定）"}</span>
        <span className="text-gray-400 ml-1">— このチャンネル設計で台本を生成します。名前が違う場合はチャンネル選択かチャンネル設計を確認してください。</span>
      </p>
    );
  }
  return (
    <div className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-3">
      <span>⚠️</span>
      <div className="flex-1">
        <p className="text-sm font-medium text-amber-800">自チャンネルプロフィール {warn}</p>
        <p className="text-xs text-amber-700 mt-0.5">未設定のままだと、AIが参考動画の人物像をコピーしてしまうことがあります。</p>
        <a href="/analysis?tab=profile" className="inline-block mt-1 text-xs text-amber-700 underline hover:text-amber-900">
          → 自チャンネル設計を開く
        </a>
      </div>
    </div>
  );
}

// この企画の担当ライター（Chatwork通知の「担当ライター」宛先）。設定のライター名簿から選ぶ
function AssigneePicker({ project, onUpdate }: { project: ScriptProject; onUpdate: (p: ScriptProject) => void }) {
  const [writers, setWriters] = useState<{ name: string; accountId: string }[] | null>(null);
  useEffect(() => {
    fetch("/api/notify/rules").then((r) => r.json()).then((d) => setWriters(Array.isArray(d?.config?.writers) ? d.config.writers : [])).catch(() => setWriters([]));
  }, []);
  if (writers === null || writers.length === 0) return null;
  return (
    <div className="mt-3 flex items-center gap-2 text-xs text-gray-600">
      <span>担当ライター（通知の宛先）:</span>
      <select value={project.assigneeAccountId || ""} onChange={(e) => { const w = writers.find((x) => x.accountId === e.target.value); onUpdate({ ...project, assigneeAccountId: w?.accountId || undefined, assigneeName: w?.name || undefined }); pushSharedSettings(); }}
        className="px-2 py-1 rounded border border-gray-200 bg-white text-xs">
        <option value="">（未設定: 名簿の全員へ）</option>
        {writers.map((w) => <option key={w.accountId} value={w.accountId}>{w.name || w.accountId}</option>)}
      </select>
    </div>
  );
}

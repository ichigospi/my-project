// グッドボタン・チャンネル登録の意味づけの実例。
// 分析済みの元台本（書き起こし）から、グッドボタン・登録を求めている箇所を理由づけごと抜き出す。
// 軽CTAの意味づけは自作せず、ここから理屈を借りる（言い回し・固有名は台本ごとに作り直す）。

export interface CtaExample {
  channel: string;
  views: number;
  title: string;
  snippet: string;
}

interface AnalysisLike { channelName?: string; views?: number; videoTitle?: string; transcript?: string }

const CTA_WORD = /(高評価|グッドボタン|いいねボタン|チャンネル登録)/g;
// 理由づけ（意味づけ）の手がかり。単なる「お願いします」「嬉しいです」は拾わない
const REASON_CUE = /(ため|ので|から|ことで|ことによって|合図|サイン|繋が|つなが|与え|受け取|流れ|印|宣言|準備|届|変わ|動き|申請|儀式|覚悟|スピード|リンク|エネルギー|周波数|波動)/;
const PLEA_ONLY = /(お願い(いた)?します|嬉しいです|励みになります|応援|また会いに)/;

function clean(s: string): string {
  return s.replace(/\[(音楽|笑い|拍手|息をのむ音)\]/g, "").replace(/\s+/g, " ").trim();
}

// CTA語を含む文から始めて、続く2文まで（最大240字）。字幕由来で句点が無い書き起こしは、CTA語の前後の文字数で切る
function cutAround(tr: string, idx: number): string {
  const prevSep = Math.max(tr.lastIndexOf("。", idx), tr.lastIndexOf("！", idx), tr.lastIndexOf("？", idx));
  const from = prevSep >= 0 && idx - prevSep <= 160 ? prevSep + 1 : Math.max(0, idx - 60);
  let to = from;
  let count = 0;
  for (let i = idx; i < tr.length && count < 3; i++) {
    if ("。！？".includes(tr[i])) { count++; to = i + 1; if (count >= 3) break; }
  }
  if (count === 0 || to - from > 240) to = Math.min(tr.length, from + 240);
  return tr.slice(from, to).trim();
}

// 分析一覧から、再生数順に最大 limit 件。同じ動画（タイトル）は1件、同じチャンネルは2件まで
export function extractCtaExamples(analyses: AnalysisLike[], opts: { limit?: number } = {}): CtaExample[] {
  const limit = opts.limit ?? 8;
  const out: CtaExample[] = [];
  const seenTitle = new Set<string>();
  const seenSnippet = new Set<string>();
  const perChannel = new Map<string, number>();
  const sorted = [...analyses].filter((a) => a && typeof a.transcript === "string" && a.transcript.length >= 500).sort((a, b) => (b.views || 0) - (a.views || 0));
  for (const a of sorted) {
    const titleKey = (a.videoTitle || "").replace(/\s+/g, "").slice(0, 24);
    if (seenTitle.has(titleKey)) continue;
    const ch = a.channelName || "（不明）";
    if ((perChannel.get(ch) || 0) >= 2) continue;
    const tr = clean(a.transcript || "");
    // CTA語の出現ごとに見て、理由づけがある最初の箇所を採る
    let picked = "";
    CTA_WORD.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CTA_WORD.exec(tr)) !== null) {
      const snip = cutAround(tr, m.index);
      const after = snip.slice(Math.max(0, snip.indexOf(m[0])));
      const near = after.slice(0, 130);
      if (!REASON_CUE.test(near)) continue;
      if (PLEA_ONLY.test(after.slice(0, 70)) && !/(ため|合図|サイン|繋が|与え|受け取|流れ|印|宣言|届|申請|儀式|覚悟|スピード|リンク)/.test(near)) continue;
      picked = snip; break;
    }
    if (!picked || !new RegExp(CTA_WORD.source).test(picked)) continue;
    const snipKey = picked.replace(/\s+/g, "").slice(0, 40);
    if (seenSnippet.has(snipKey)) continue;
    seenSnippet.add(snipKey);
    seenTitle.add(titleKey);
    perChannel.set(ch, (perChannel.get(ch) || 0) + 1);
    out.push({ channel: ch, views: a.views || 0, title: (a.videoTitle || "").slice(0, 40), snippet: picked });
    if (out.length >= limit) break;
  }
  return out;
}

export function formatCtaExamplesForPrompt(list: CtaExample[]): string {
  if (!list.length) return "";
  const L: string[] = [];
  L.push("【グッドボタン・チャンネル登録の意味づけ（必達・実例から借りる）】");
  L.push("- 呼び方は「グッドボタン」。「高評価」とは言わない（アルゴリズムの話に聞こえる）");
  L.push("- 意味づけは自作しない。下の実例（分析済みの伸びた台本）から、今回のテーマに合う理屈を1つ選んで借りる。言い回し・固有名・世界観の語は自分の台本に合わせて作り直す（文を写さない）");
  L.push("- グッドボタンと登録で意味を分け、コメントCTA（予祝・宣言）とは重ねない。「お願いします」と頼まず、アドバイス形で言う");
  L.push("- 抽選された【軽CTAの求め方の型】は切り口の参考。理屈は実例を優先する");
  for (const x of list) L.push(`- （${x.views.toLocaleString()}回／${x.channel}）「${x.snippet}」`);
  return L.join("\n");
}

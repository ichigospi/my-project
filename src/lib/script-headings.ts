// テロップ見出し（画面右上に出す「今何枚目で何を占っているか」）。
// 合格した台本に対して生成し、区間ごとに1つ。導入＝今回のテーマ、カード＝「N枚目　問い」、まとめ＝固定、終盤＝固定。
// 文字数は全角20字以内（接頭の「N枚目　」を含む）。カード名・正逆は出さない（めくる前に見えるため）。

export type HeadingKind = "intro" | "card" | "summary" | "outro";
export interface ScriptHeading { kind: HeadingKind; index?: number; text: string }

export const HEADING_MAX = 20;
export const SUMMARY_HEADING = "今日のカードのまとめ";
export const OUTRO_HEADING = "流れを途切れさせないために";

export const cardPrefix = (n: number, total: number) => (n === total ? "最後の1枚　" : `${n}枚目　`);

const norm = (s: string) => s.replace(/\s+/g, "");
export const headingLength = (s: string) => Array.from(norm(s)).length;

// 20字に収める（「のか」で終われる位置を優先して切る）
export function clipHeading(prefix: string, question: string, max = HEADING_MAX): string {
  const q = question.replace(/\s+/g, "").replace(/[。！？!?]+$/, "");
  const room = max - headingLength(prefix);
  if (room <= 0) return prefix.trimEnd();
  if (Array.from(q).length <= room) return prefix + q;
  const chars = Array.from(q);
  // 「のか」「ますか」「こと」で終わる最長の切り方（「惹か」のような語の途中の「か」では切らない）
  for (let i = Math.min(room, chars.length); i >= 4; i--) {
    const cut = chars.slice(0, i).join("");
    if (/のか$|ますか$|ですか$|のは$|こと$|とき$|理由$|本音$|気持ち$/.test(cut)) return prefix + cut;
  }
  // 読点・助詞の切れ目で落とす
  for (let i = Math.min(room, chars.length); i >= 4; i--) {
    const cut = chars.slice(0, i).join("");
    if (/[、はがをにでとの]$/.test(cut)) return prefix + cut.replace(/[、はがをにでとの]$/, "");
  }
  return prefix + chars.slice(0, room).join("");
}

// 「N枚目」の宣言を含む段落の位置。最後のカードは「最後の1枚」「いよいよ最後」でも書かれるので、それも探す
const LAST_CARD_RE = /最後の(1|一)枚|いよいよ最後|最後のカード/;
export function findCardMark(normText: string, n: number, total: number, from = 0): number {
  const a = normText.indexOf(`${n}枚目`, from);
  if (a >= 0 && /正位置|逆位置/.test(normText.slice(a, a + 400))) return a;
  if (n === total) {
    const m = normText.slice(from).search(LAST_CARD_RE);
    if (m >= 0) { const pos = from + m; if (/正位置|逆位置/.test(normText.slice(pos, pos + 500))) return pos; }
  }
  return a;
}

// 本文の橋（「〜を次のカードで視ます」「N枚目では〜を視ます」）から問いを機械的に作る（AIが使えないときの代替）
export function fallbackHeadings(script: string, cardCount: number, theme: string): ScriptHeading[] {
  const t = norm(script);
  const out: ScriptHeading[] = [{ kind: "intro", text: clipHeading("", theme || "今日のリーディング") }];
  let from = 0;
  for (let n = 1; n <= cardCount; n++) {
    const pos = findCardMark(t, n, cardCount, from);
    let q = "";
    if (pos >= 0) {
      from = pos + 1;
      // 宣言は「N枚目」を含む文と、その直前の文（橋）。「〜のか」で終わる節を優先して拾う
      const sentStart = Math.max(t.lastIndexOf("。", pos - 1) + 1, 0);
      const prevStart = Math.max(t.lastIndexOf("。", sentStart - 2) + 1, 0);
      const window = t.slice(prevStart, Math.min(t.length, pos + 160));
      const cands = Array.from(window.matchAll(/([^。「」]{4,30}?(のか|のだろうか|のでしょうか))(を|、|。|$)/g)).map((m) => m[1]);
      const pick = cands.find((c) => /視|聞|確かめ|いつ|なぜ|どれくらい|どこ|何を|どんな|どうな/.test(c)) || cands[0] || "";
      q = pick.replace(/^(では|まず|じゃあ|それなのに|そして|その前に|残っているのは|3つ目の問い|2つ目の問い|1つ目の問い)[、]?/, "").replace(/(のだろうか|のでしょうか)$/, "のか");
    }
    out.push({ kind: "card", index: n, text: clipHeading(cardPrefix(n, cardCount), q || "このカードが示すこと") });
  }
  out.push({ kind: "summary", text: SUMMARY_HEADING });
  out.push({ kind: "outro", text: OUTRO_HEADING });
  return out;
}

export interface HeadingIssue { kind: HeadingKind; index?: number; text: string; reason: string }
// 文字数・カード名・固定見出しの検査
export function validateHeadings(headings: ScriptHeading[], cardCount: number, cardNames: string[]): HeadingIssue[] {
  const issues: HeadingIssue[] = [];
  const names = cardNames.map((c) => c.replace(/\s+/g, "")).filter((c) => c.length >= 2);
  for (const h of headings) {
    const len = headingLength(h.text);
    if (len === 0) issues.push({ ...h, reason: "空です" });
    else if (len > HEADING_MAX) issues.push({ ...h, reason: `${len}字（${HEADING_MAX}字以内）` });
    if (h.kind === "card") {
      const body = norm(h.text);
      if (names.some((c) => body.includes(c)) || /正位置|逆位置/.test(body)) issues.push({ ...h, reason: "カード名・正逆が入っている（めくる前に見える）" });
      if (/\d{1,2}月\d{1,2}日/.test(body)) issues.push({ ...h, reason: "日付が入っている" });
    }
  }
  const cards = headings.filter((h) => h.kind === "card");
  if (cards.length !== cardCount) issues.push({ kind: "card", text: "", reason: `カードの見出しが${cards.length}個（${cardCount}枚）` });
  return issues;
}

// 台本の各区間の先頭に見出し行を差し込む（テロップ担当・編集向けの表示用）
export function renderScriptWithHeadings(script: string, headings: ScriptHeading[], label = "【テロップ見出し】"): string {
  const paras = script.split(/\n\s*\n/);
  const n = (s: string) => s.replace(/\s+/g, "");
  const summaryIdx = paras.findIndex((p) => /さて、?(今日の)?カード|カードの(まとめ|おさらい)|今日のカードの(まとめ|おさらい)/.test(n(p)));
  const limit = summaryIdx >= 0 ? summaryIdx : paras.length;
  const cardIdx = new Map<number, number>();
  let from = 0;
  const cardHeads = headings.filter((h) => h.kind === "card" && h.index).sort((a, b) => (a.index || 0) - (b.index || 0));
  const total = cardHeads.length ? Math.max(...cardHeads.map((h) => h.index || 0)) : 0;
  for (const h of cardHeads) {
    const k = h.index || 0;
    for (let i = from; i < limit; i++) {
      const p = n(paras[i]);
      const isMark = p.includes(`${k}枚目`) || (k === total && LAST_CARD_RE.test(p));
      if (!isMark) continue;
      const ahead = n(paras.slice(i, i + 3).join(""));
      if (!/正位置|逆位置/.test(ahead)) continue;
      cardIdx.set(k, i); from = i + 1; break;
    }
  }
  let outroIdx = -1;
  for (let i = Math.max(0, limit); i < paras.length; i++) {
    if (/お守りアート/.test(paras[i])) { outroIdx = i; break; }
  }
  if (outroIdx < 0) for (let i = Math.max(0, limit); i < paras.length; i++) { if (/無料の霊視鑑定|無料鑑定/.test(paras[i])) { outroIdx = i; break; } }
  const intro = headings.find((h) => h.kind === "intro");
  const summary = headings.find((h) => h.kind === "summary");
  const outro = headings.find((h) => h.kind === "outro");
  const out: string[] = [];
  paras.forEach((p, i) => {
    const lines: string[] = [];
    if (i === 0 && intro) lines.push(`${label}${intro.text}`);
    for (const [k, idx] of cardIdx) if (idx === i) { const h = cardHeads.find((x) => x.index === k); if (h) lines.push(`${label}${h.text}`); }
    if (i === summaryIdx && summary) lines.push(`${label}${summary.text}`);
    if (i === outroIdx && outro) lines.push(`${label}${outro.text}`);
    out.push(lines.length ? `${lines.join("\n")}\n${p}` : p);
  });
  return out.join("\n\n");
}

export function headingsToList(headings: ScriptHeading[]): string {
  return headings.map((h) => h.text).join("\n");
}

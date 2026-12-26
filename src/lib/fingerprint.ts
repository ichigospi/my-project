// 数値指紋（段5）。元台本の「上手さ」のうち、言葉で説明しにくい勢い・具体・リズムを数字にして、
// 元台本／提出原文／完成台本を並べる。形態素解析は使わず、文字列で取れる近似値。
// 字幕の書き起こし（句点が無い）は文の区切りが取れないので、文の指標は参考値になる。

export interface Fingerprint {
  chars: number;              // 本文字数（空白除く）
  sentences: number;
  avgSentence: number;        // 1文の平均字数
  longSentenceRate: number;   // 60字を超える文の割合（%）
  paragraphs: number;
  paraCv: number;             // 段落字数のばらつき（変動係数 %。均等すぎると平板）
  conjPer1k: number;          // 接続詞の数／1,000字
  explainPer1k: number;       // 「ということ」「のです」など説明口調／1,000字
  nounEndRate: number;        // 名詞止め・言い切り不明の文の割合（%）
  concretePer1k: number;      // 具体語（数字・時間帯・場所・物・体）／1,000字
  youPer1k: number;           // 「あなた」／1,000字
  episodePer1k: number;       // 脱線・実話の合図（私も／弟子／鑑定した方／言われたんです）／1,000字
  firstEpisodeAt: number | null; // 最初の脱線の位置（全体の%）
  firstCardAt: number | null;    // 最初のカードの位置（%）
  ctaAt: number | null;          // 無料鑑定・LINEが最初に出る位置（%）
  punctuated: boolean;        // 句点で文が切れているか（false なら文の指標は参考値）
}

const CONJ = /(でも|だから|そして|つまり|ただ|それに|しかし|なので|ですから|それで|というのも|ちなみに)/g;
const EXPLAIN = /(ということ|というもの|のです|わけです|のだ)/g;
const CONCRETE = /([0-9０-９]+|朝|昼|夜|夕方|深夜|週末|曜日|時間|◯時|職場|部屋|駅|ベッド|台所|電車|会社|玄関|布団|スマホ|画面|LINE|既読|通知|カレンダー|写真|メッセージ|電話|肩|胸|喉|指先|涙|ため息|コンビニ|お風呂|帰り道)/g;
const EPISODE = /(私も昔|私も、?昔|私も最初|弟子|鑑定した(方|人)|相談者|言われたんです|って言われ|さんが|笑っちゃ|笑ってしま)/g;
const SENT_END_OK = /(です|ます|ません|でした|ました|ね|よ|か|よね|んです|ください|しょう|だよ|だね|ですよ|ますよ|ますね|いますか|ませんか|たい|ない|た|る|う)[。！？!?」]*$/;

const count = (s: string, re: RegExp) => (s.match(re) || []).length;
const per1k = (n: number, chars: number) => (chars ? Math.round((n / chars) * 1000 * 10) / 10 : 0);
const pct = (i: number, len: number) => (len && i >= 0 ? Math.round((i / len) * 100) : null);

export function computeFingerprint(raw: string): Fingerprint {
  const text = (raw || "").replace(/\r/g, "");
  const body = text.replace(/\s+/g, "");
  const chars = body.length;
  const punctCount = count(text, /[。！？!?]/g);
  const punctuated = chars > 0 && punctCount >= chars / 150;
  const sentences = (punctuated ? text.split(/(?<=[。！？!?])/) : text.split(/\n+/)).map((s) => s.trim()).filter((s) => s.replace(/\s/g, "").length >= 2);
  const sLens = sentences.map((s) => s.replace(/\s/g, "").length);
  const avgSentence = sLens.length ? Math.round(sLens.reduce((a, b) => a + b, 0) / sLens.length) : 0;
  const longSentenceRate = sLens.length ? Math.round((sLens.filter((n) => n > 60).length / sLens.length) * 100) : 0;
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const pLens = paras.map((p) => p.replace(/\s/g, "").length);
  const pMean = pLens.length ? pLens.reduce((a, b) => a + b, 0) / pLens.length : 0;
  const pSd = pLens.length ? Math.sqrt(pLens.reduce((a, b) => a + (b - pMean) ** 2, 0) / pLens.length) : 0;
  const paraCv = pMean ? Math.round((pSd / pMean) * 100) : 0;
  const nounEnd = punctuated ? sentences.filter((s) => !SENT_END_OK.test(s.replace(/\s/g, ""))).length : 0;
  const firstIdx = (re: RegExp) => { const m = body.match(re); return m && typeof m.index === "number" ? m.index : -1; };
  return {
    chars, sentences: sentences.length, avgSentence, longSentenceRate,
    paragraphs: paras.length, paraCv,
    conjPer1k: per1k(count(body, CONJ), chars),
    explainPer1k: per1k(count(body, EXPLAIN), chars),
    nounEndRate: sentences.length && punctuated ? Math.round((nounEnd / sentences.length) * 100) : 0,
    concretePer1k: per1k(count(body, CONCRETE), chars),
    youPer1k: per1k(count(body, /あなた/g), chars),
    episodePer1k: per1k(count(body, EPISODE), chars),
    firstEpisodeAt: pct(firstIdx(new RegExp(EPISODE.source)), chars),
    firstCardAt: pct(firstIdx(/(正位置|逆位置)/), chars),
    ctaAt: pct(firstIdx(/(無料鑑定|無料の霊視鑑定|公式LINE|概要欄)/), chars),
    punctuated,
  };
}

export interface FingerprintRow { key: keyof Fingerprint; label: string; hint: string; fmt: (v: number | null | boolean) => string }
export const FINGERPRINT_ROWS: FingerprintRow[] = [
  { key: "avgSentence", label: "1文の平均字数", hint: "短いほど勢い。元台本より長いなら文を切る", fmt: (v) => (v === null ? "—" : `${v}字`) },
  { key: "longSentenceRate", label: "60字超の文", hint: "耳で1度に取れない文の割合", fmt: (v) => (v === null ? "—" : `${v}%`) },
  { key: "paraCv", label: "段落字数のばらつき", hint: "小さすぎると表を写した平板さ。見せ場に厚く", fmt: (v) => (v === null ? "—" : `${v}%`) },
  { key: "conjPer1k", label: "接続詞／千字", hint: "多いと説明口調。元台本は少なめのことが多い", fmt: (v) => (v === null ? "—" : String(v)) },
  { key: "explainPer1k", label: "説明口調／千字", hint: "「ということ」「のです」の密度", fmt: (v) => (v === null ? "—" : String(v)) },
  { key: "concretePer1k", label: "具体語／千字", hint: "数字・時間帯・場所・物・体。生々しさ", fmt: (v) => (v === null ? "—" : String(v)) },
  { key: "youPer1k", label: "「あなた」／千字", hint: "1人に向けて喋っているか", fmt: (v) => (v === null ? "—" : String(v)) },
  { key: "episodePer1k", label: "脱線・実話の合図／千字", hint: "「私も昔」「弟子」「言われたんです」。人間味", fmt: (v) => (v === null ? "—" : String(v)) },
  { key: "firstEpisodeAt", label: "最初の脱線の位置", hint: "全体のどこで最初に実話が出るか", fmt: (v) => (v === null ? "なし" : `${v}%`) },
  { key: "firstCardAt", label: "最初のカードの位置", hint: "結論までの前置きの長さ", fmt: (v) => (v === null ? "なし" : `${v}%`) },
  { key: "ctaAt", label: "無料鑑定が最初に出る位置", hint: "導線の出る場所", fmt: (v) => (v === null ? "なし" : `${v}%`) },
];

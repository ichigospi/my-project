// 時期訴求の基準日。台本は制作から約1週間後に投稿される前提で、「今日」ではなく「投稿日」を基点に時期を言う。
// 生成・骨組み・修正の各プロンプトと、抽選ブロック（時期の予言の型）、品質チェック（時系列矛盾の機械判定）で共有する。

export const POSTING_OFFSET_DAYS = 7;

// 日本時間の「今日」を 0:00 JST の Date（UTC表現）で返す
export function jstNow(): Date {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
export function formatJa(d: Date): string {
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}
export function jstTodayText(): string { return formatJa(jstNow()); }
// 投稿日（制作日＋約1週間）
export function postingDate(from: Date = jstNow(), offsetDays = POSTING_OFFSET_DAYS): Date {
  return new Date(from.getTime() + offsetDays * 86400 * 1000);
}
export function postingDateText(): string { return formatJa(postingDate()); }

// 季節の節目・年中行事（時期の予言「イベント・季節節目型」のアンカー、および時系列矛盾の判定に使う）
// day は目安。月の中旬の行事は 15 日で代表させる
export const SEASONAL_EVENTS: { name: string; month: number; day: number; aliases?: string[] }[] = [
  { name: "お正月", month: 1, day: 1, aliases: ["正月", "元旦", "年明け", "新年"] },
  { name: "成人の日", month: 1, day: 13 },
  { name: "節分", month: 2, day: 3 },
  { name: "バレンタイン", month: 2, day: 14, aliases: ["バレンタインデー"] },
  { name: "ひな祭り", month: 3, day: 3 },
  { name: "ホワイトデー", month: 3, day: 14 },
  { name: "春分の日", month: 3, day: 20, aliases: ["春分"] },
  { name: "新年度", month: 4, day: 1, aliases: ["年度初め", "新学期"] },
  { name: "お花見", month: 4, day: 5, aliases: ["花見", "桜の季節", "桜が咲く頃"] },
  { name: "ゴールデンウィーク", month: 5, day: 3, aliases: ["GW", "連休"] },
  { name: "母の日", month: 5, day: 11 },
  { name: "父の日", month: 6, day: 15 },
  { name: "夏至", month: 6, day: 21 },
  { name: "七夕", month: 7, day: 7 },
  { name: "夏休み", month: 7, day: 20, aliases: ["夏休みが始まる"] },
  { name: "お盆", month: 8, day: 13, aliases: ["盆休み"] },
  { name: "花火大会", month: 8, day: 10, aliases: ["花火の季節"] },
  { name: "敬老の日", month: 9, day: 15 },
  { name: "中秋の名月", month: 9, day: 17, aliases: ["十五夜"] },
  { name: "秋分の日", month: 9, day: 23, aliases: ["秋分"] },
  { name: "衣替え", month: 10, day: 1 },
  { name: "ハロウィン", month: 10, day: 31 },
  { name: "七五三", month: 11, day: 15 },
  { name: "紅葉の季節", month: 11, day: 20, aliases: ["紅葉"] },
  { name: "クリスマス", month: 12, day: 25, aliases: ["クリスマスイブ", "イブ"] },
  { name: "年末", month: 12, day: 28, aliases: ["大晦日", "年の瀬", "仕事納め"] },
];

// ある日付から見た、行事の「次の到来日」
export function nextOccurrence(ev: { month: number; day: number }, from: Date): Date {
  const y = from.getUTCFullYear();
  let d = new Date(Date.UTC(y, ev.month - 1, ev.day));
  if (d.getTime() < from.getTime()) d = new Date(Date.UTC(y + 1, ev.month - 1, ev.day));
  return d;
}
export function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / (86400 * 1000));
}

// 投稿日から見て「使ってよい節目」（投稿日の10日後〜90日後）を列挙する
export function usableEvents(post: Date = postingDate(), minDays = 10, maxDays = 90): { name: string; date: Date; days: number }[] {
  return SEASONAL_EVENTS
    .map((ev) => { const date = nextOccurrence(ev, post); return { name: ev.name, date, days: daysBetween(post, date) }; })
    .filter((x) => x.days >= minDays && x.days <= maxDays)
    .sort((a, b) => a.days - b.days);
}

// 本文中の行事名を見つける（別名含む）。返すのは正式名・出現位置
export function findEventsInText(text: string): { name: string; index: number; month: number; day: number }[] {
  const out: { name: string; index: number; month: number; day: number }[] = [];
  for (const ev of SEASONAL_EVENTS) {
    for (const w of [ev.name, ...(ev.aliases || [])]) {
      let i = text.indexOf(w);
      while (i >= 0) { out.push({ name: ev.name, index: i, month: ev.month, day: ev.day }); i = text.indexOf(w, i + w.length); }
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

// プロンプトに入れる「時期訴求の基準日」ブロック（生成・骨組み・修正で共通）
export function timingBasisBlock(): string {
  const today = jstNow();
  const post = postingDate(today);
  const events = usableEvents(post);
  const evLine = events.length
    ? events.slice(0, 6).map((e) => `${e.name}（投稿日から約${e.days}日後）`).join("／")
    : "該当する節目が近くに無いので、節目型は使わず「◯週目」「◯のつく日」で言う";
  return `【時期訴求の基準日（必達）】
- 今日は${formatJa(today)}（日本時間・制作日）。この台本は制作から約1週間後の${formatJa(post)}ごろに投稿される前提で書く。時期の訴求・予言はすべて「投稿日に見た視聴者」から見て未来になるように言う
- 「今日」「今週」「今月中」「明日」のように、投稿日には過ぎている・直近すぎる日程は禁止。最短でも「見終えてから◯日後」「◯週目」のような、投稿日起点でも成立する言い方にする
- 月・季節・行事を出す場合は投稿日から10日以上先のものだけ使う。使ってよい節目: ${evLine}
- すでに過ぎた月・行事を未来の予言として語るのは禁止（例: 12月下旬投稿で「クリスマスまでに」はNG）。複数の節目を並べるときは時系列の順（近い方→遠い方）で言い、順番を入れ違えない
- 元ネタや骨組みに具体的な月・季節・行事が書かれていても、そのままコピーせず投稿日起点の時期に置き換える`;
}

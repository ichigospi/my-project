// 品質チェックの「機械判定」: AIの主観に頼らず、文字列で検出できる違反を確実に拾う。
// - 禁止した定型文（毎回出る決まり文句）
// - 漢数字（算用数字ルール）
// - 直近の台本との同一文（前回の文の流用）
import type { QualityCheckItem } from "@/lib/project-store";
import { scanWorldviewItems } from "@/lib/worldview";
import { getScriptBanks, extractDrawnCards, extractCardsFromProse } from "@/lib/tarot-draw";
import { jstNow, postingDate, nextOccurrence, daysBetween, findEventsInText, formatJa } from "@/lib/timing";

// level: fail=常に禁止（意味不明・ルール違反）／warn=注意／track=繰り返し管理（合格した直近2本の両方で使っていたら3連続→fail。2連続まではOK）
export interface BlacklistRule { pattern: RegExp; level: "fail" | "warn" | "track"; reason: string; fix?: string; label?: string /* プロンプト表示用の読める形（正規表現が崩しにくいとき） */ }

export const QC_BLACKLIST: BlacklistRule[] = [
  { pattern: /加護を[、]?(確かに)?受け取ります/, level: "fail", reason: "軽CTAの意味づけが「守護天使様の加護を受け取る合図」のデフォルト（禁止）", fix: "その動画のコンセプト語（扉・周波数・天秤 等）から意味づけを作る。高評価＝チューニング、コメント＝宣言、のように役割を分ける" },
  { pattern: /言い当て(させ)?ても(いい|よろしい)(ですか|でしょうか)/, level: "fail", reason: "言い当ての前置き「あなたのことを言い当ててもいいですか」（禁止。わざとらしく、視聴者に許可を求める形になる）", fix: "前置きなしで場面から入る（「人と会った帰り道、玄関のドアを閉めた瞬間に、どっと疲れが出ることがありませんか」）" },
  { pattern: /違いますか[？?。、]/, level: "fail", reason: "言い当ての確認形「違いますか？」（禁止。詰問に聞こえる）", fix: "確認は「〜ことがありませんか」「〜はずです」の形で。確認そのものを置かなくてもよい" },
  { pattern: /これ、?本当なんです/, level: "track", reason: "打ち明け口調「これ、本当なんですよ」（毎回入れる決まり文句ではない。2連続まで）", fix: "温度は別の手段で出す（感嘆符つきの口コミ、縮約、呼びかけ）。この句は省く" },
  { pattern: /あなただけのための無料の霊視鑑定/, level: "fail", reason: "LINE誘導の定型文（禁止。「行っています」「お受けしています」等、後ろの言い回しを変えても同じ）", fix: "動画の内容に接続した言い回しに（例:「あなたの場合はどうなのか、概要欄のLINEから友だち追加してくれたら、一人ずつ無料で視ています」）" },
  { pattern: /概要欄のLINEから受け取ってください/, level: "warn", reason: "LINE誘導の定型句", fix: "「概要欄のLINEから友だち追加してくださいね」等、言い回しを変える" },
  { pattern: /コメントは.{0,4}全部読んで/, level: "track", reason: "常連化の定型文（3回に1回・抽選に従う）", fix: "今回は省くか、抽選で指定された常連化の一言に差し替える" },
  { pattern: /あなたのことが[、]?(私は)?とても大切/, level: "track", reason: "常連化の定型文", fix: "省くか別の言い回しに" },
  { pattern: /明日もこの枠が残っている保証/, level: "track", reason: "枠切迫の定型文（禁止）", fix: "抽選で指定された希少性の型（先着順／人数限り／受付縮小 等）に従う" },
  { pattern: /毎日数十件のお申し込み/, level: "track", reason: "枠切迫の定型句", fix: "希少性の型を変える" },
  { pattern: /追(う|いかける|いかけ)の?をやめ.{0,20}途端/, level: "track", reason: "社会的証明の決まり文句「追うのをやめた途端」（言い換え含む）", fix: "きっかけ→行動→結果の筋が通る具体に書き換える" },
  { pattern: /守護天使様に[、]?(はっきりと)?選ばれた一人/, level: "track", reason: "冒頭の選民宣言「選ばれた一人です」（型の1つ。2連続まで）", fix: "抽選で指定された冒頭の型（断言・緊急撮影型／先出し逆説フック型／サイン直撃スタート型／静かな確信型）に変える" },
  { pattern: /受け取る準備ができ/, level: "track", reason: "魂の正当化の定型（4回に1回のみ。抽選指定が「使わない」なら fail）", fix: "採用した選民フックの切り口で正当化する" },
  { pattern: /その証拠に、?守護天使様/, level: "warn", reason: "「その証拠に」が何の証拠か繋がらない接続（意味不明）", fix: "「守護天使様が今、このカードを運んでくださいました」だけにするか、別の演出に" },
  { pattern: /結婚の話まで進/, level: "track", reason: "実績表現の使い回し", fix: "別の具体（何が・どう変わった）に" },
  { pattern: /[0-9０-９三]週間ほどで/, level: "track", reason: "時期の言い回しの使い回し", fix: "期間・言い回しを変える" },
  { pattern: /無駄になってしまう|無駄にしてほしくない/, level: "track", reason: "終盤の汎用句（脈絡なく挟まない）", fix: "心配の内容を本編のカード・訴求から導く" },
  { pattern: /置かれている状況も、まるで違|条件も、あなた自身も/, level: "track", reason: "前回台本の文の流用", fix: "別の言い回しに" },
  { pattern: /そっと棚に戻し/, level: "fail", reason: "金運の定番シーン「値札を見て棚に戻す」の使い回し（テーマ不整合の温床）", fix: "テーマに合う言い当てシーンに差し替える" },
  { pattern: /朝日と夕暮れ/, level: "fail", reason: "対比比喩のデフォルト（禁止）", fix: "抽選で指定された対比の比喩に従う" },
  { pattern: /天と地ほどの差/, level: "fail", reason: "対比比喩のデフォルト（禁止）", fix: "抽選で指定された対比の比喩に従う" },
  { pattern: /言い当てさせて(ください|くださいね|もらいます|いただきます)/, level: "fail", reason: "言い当ての前置き（「言い当ててもいいですか」と同じ。言い当ては前置きなしで言う）", fix: "前置きを削除して、場面の描写から入る" },
  { pattern: /(ここで|ここから)回収しますね|回収しますね。/, level: "warn", reason: "台本の設計を口に出すメタ発言（「回収」は構成用語）", fix: "「さっきの〜、覚えていますか」のように視聴者の言葉で言い直す" },
  { pattern: /諦めていた臨時収入|止まっていた入金/, level: "fail", reason: "曖昧で意味の取れない実績表現（禁止）", fix: "何が・どう変わったかの具体（例: 問い合わせが月1件→5件）に" },
  { pattern: /シャッフルの手が|シャッフルの途中|シャッフル(を)?していたら/, level: "fail", reason: "録画解説調の演出（禁止）", fix: "「この1枚から強いメッセージ性を感じます」等、その場で引いている言い方に（「お、」「あ、」の出だしは使わない）" },
  { pattern: /箱から飛び出/, level: "fail", reason: "シャッフルと矛盾する演出（禁止）", fix: "束から現れる言い方に" },
  { pattern: /心に入れた/, level: "fail", reason: "造語的で意味の取れない表現（禁止）", fix: "「大切に思った」等の普通の言葉に" },
  { pattern: /問いかけさせてください/, level: "warn", reason: "書き言葉（話し言葉に）", fix: "「ひとつ聞いてもいいですか」" },
  { pattern: /受け取る準備ができた[」』]と告げた/, level: "warn", reason: "魂の正当化の定型（3〜4回に1回のみ）", fix: "採用した選民フックの切り口に合わせた正当化に" },
  { pattern: /[0-9０-９]+パーセントもいない/, level: "track", reason: "中盤フック「上位◯%」の使い回し", fix: "別の中盤フックの型に" },
  { pattern: /朝からそわそわ/, level: "track", reason: "熱量表現の使い回し", fix: "別の熱量表現に" },
  { pattern: /頭では(もう)?答えが出ているのに/, level: "track", reason: "前回台本の文の流用", fix: "別の言い回しに" },
  { pattern: /執着を手放しなさい/, level: "track", reason: "仮想敵「占い師テンプレ型」の定型", fix: "抽選で指定された仮想敵に従う" },
  { pattern: /カードを([二三四五六七八九十]|[2-9２-９][0-9０-９]*)枚|(?<![0-9０-９])([二三四五六七八九十]|[2-9２-９][0-9０-９]*)枚(のカード|引き|を引)/, label: "カードを5枚引きます／5枚のカード", level: "fail", reason: "枚数の明言（「カードを5枚引きます」等）は禁止", fix: "「カードを順番に引いていきます」のように枚数を言わない" },
  { pattern: /本当に早く言いたかった|早くお伝えしたくて/, level: "track", reason: "導入で中身の前に置く自己満足の一言（使い回し注意）", fix: "導入では中身を先に。強調は「いちばん言いたいところ」の直前に" },
  { pattern: /腑に落ちやすく|奇跡は先に来る/, level: "fail", reason: "効果の捏造（押すとこうなる、と作った効果）", fix: "CTAの意味づけは世界観の中で一言に（守護天使様への合図／欠かせない儀式）" },
  { pattern: /頑張りを数え|頑張りを(一緒に)?数/, level: "fail", reason: "造語「頑張りを数える」は普段の会話で言わない", fix: "「どれだけ頑張ってきたか、ちゃんと分かってくれる人」のように普段の言葉で" },
  { pattern: /おめでとう.{0,4}が届(き|く)/, level: "fail", reason: "遠回しな訴求（おめでとうが届く）。理想の未来を直接の言葉で言い切る", fix: "「頑張りが報われて、奇跡がどんどん流れ込んでくる」のように直接言う" },
  { pattern: /受け取る側/, level: "fail", reason: "目的語のない「受け取る側」は一瞬で意味が取れない", fix: "何を受け取るのかを言う（奇跡を／臨時収入を／連絡を）" },
  { pattern: /守護天使様(は|が|から)[^。]{0,40}(やってほしい|言っています|言ってます|伝えています|おすすめ|(と|って)(伝え|言っ|教え|おっしゃ|告げ|示し)(て|っ)?(くださ|います|てます|ている|てくれ|ていま))/, level: "fail", reason: "本編のアドバイスを守護天使様に帰属させている（無料で守護天使様のメッセージを渡したことになる）", fix: "アドバイスはアリサの言葉か「カードが示している」で言う。守護天使様を主語にするのは固定句と導入の正当化だけ" },
  { pattern: /指に残って|指先が選|指が選|手に吸い付|切り直そうとしたら|手が(ふっと)?止ま(った|り)(んです|ました)?。?[^。]{0,12}(出たのは|この1枚|このカード)/, level: "fail", reason: "鑑定士の手・指の動作を根拠にした引き演出（神秘性が弱い。カード側を主語にする）", fix: "「この1枚、自分から出てきました」「一番上で待っていました」のようにカード・流れを主語に" },
  { pattern: /(この|今日(は|の|引いた)?|引いた|全部で)[2-9２-９二三四五六七]枚(?!目|が並|を並|の並|が揃|の組|を組|で読)/, label: "今日この5枚が／今日の7枚が／今日引いた5枚／全部で5枚", level: "fail", reason: "枚数の明言（「今日この5枚が」「今日の7枚が」「今日引いた5枚」等）は禁止", fix: "「今日のカードが」「引いたカード全部が」のように枚数を言わない" },
  { pattern: /(?<![0-9０-９])[2-9２-９二三四五六七]枚(全部|すべて|全て|とも|を通して|の流れ|に共通)/, label: "7枚全部／7枚とも／7枚を通して", level: "fail", reason: "枚数の明言（「7枚全部が」「7枚を通して」等）は禁止", fix: "「カード全部が」「今日の流れを通して」のように枚数を言わない" },
  { pattern: /(?<=^|[。！？!?\n]\s*)(お|あ)[、…]/m, label: "お、／あ、（登場演出の出だし）", level: "fail", reason: "登場演出の感嘆詞「お、」「あ、」の出だしは禁止（1回でも不合格。口コミの「」内は対象外）", fix: "感嘆詞を取り、光・メッセージ性・場の空気・エネルギー・視界が開ける感覚・温かな気配のどれかで登場させる" },
  { pattern: /そわそわ/, level: "track", reason: "導入の熱量表現「そわそわ」の使い回し", fix: "熱量の一文は毎回別の言い方にする" },
  { pattern: /答えの半分|残りの半分を.{0,6}カードで/, level: "fail", reason: "抽象フック（答えの半分）: 何が得られるか伝わらない冒頭は禁止", fix: "冒頭は視聴者が得るものを具体的に言う（実る時期に入った・奇跡が舞い込む等）" },
  { pattern: /ふっと/, level: "fail", reason: "「ふっと」は普段の会話で使わない（連絡・通知は擬音と物で映像にする）", fix: "連絡なら「ピコンとスマホに連絡が届く」、息なら「深く息をつく」のように、連想しやすい言い方に" },
  { pattern: /(向き合う|向き合い直す|手放す|変わる)覚悟(が|を|は)/, level: "fail", reason: "覚悟の対象が難易度の高いもの（本当の覚悟に聞こえて視聴者が離れる）", fix: "「結ばれる覚悟」「溺愛される覚悟」「奇跡を迎える覚悟」のように、覚悟と言いつつ中身がメリットになる言い方に" },
  { pattern: /最幸の未来へと、?一歩を踏み出し/, level: "track", reason: "決め台詞は2〜3本に1本のローテーション（毎回入れると飽きられる）", fix: "今回は別の結びに（例: 「あなたの恋は、まもなく大逆転の時を迎えます。私には、もう視えていますからね」）" },
  { pattern: /「?あの日」?(というの)?が、?(まさに)?今日/, level: "track", reason: "既成事実の締め「あの日が今日」の使い回し", fix: "「その分岐点が、まさに今日です」等、言い方を変えるか今回は省く" },
  { pattern: /最初にお伝えしたこと、覚えていますか/, level: "track", reason: "冒頭の予言を全文引用で回収する型の使い回し", fix: "今回は回収を省くか、短い一言で（「3日後、楽しみにしていてくださいね」）" },
  { pattern: /それでは、ここから。/, level: "track", reason: "決め台詞前の切り出しの使い回し", fix: "省く" },
  { pattern: /最高の未来へ/, level: "fail", reason: "締めの表記違い（正しくは「最幸の未来」）", fix: "「最幸の未来へ」の表記にする（言い回しは自由）。「一緒に最幸の未来へと、一歩を踏み出していきましょう」" },
  { pattern: /あなたには.{0,25}(クセ|癖)があ/, level: "fail", reason: "欠点の断定（視聴者を責める言い方）", fix: "「〜してしまうこと、ありませんでしたか」の問いかけ形に" },
  { pattern: /見てください[。、]この(カード|絵)/, level: "fail", reason: "倒置（動詞を先に言って目的語を後から足す）", fix: "「このカードの〜を見てください」の語順に" },
  { pattern: /、と。/, level: "fail", reason: "引用の後置（「〜と言っています。〜、と。」の倒置）", fix: "引用を動詞の前に置く（「〜、と伝えているんです」）" },
  { pattern: /ここからが.{0,3}今日.{0,3}(一番|いちばん)大(事|切)/, level: "warn", reason: "3枚目前の離脱防止句「ここからが今日一番大事」（バンクから外した言い回し。読点を挟んでも同じ）", fix: "「次のカードから話が大きく変わります」等、別の言い回しに" },
  { pattern: /カードが.{0,4}決めるんじゃ/, level: "track", reason: "「早めるのも遅らせるのもカードが決めるんじゃない」型の使い回し", fix: "別の締め方に（例: 速さを決めるのは、あなたが顔を上げている時間の長さ）" },
  { pattern: /手のひらに.{0,4}吸い/, level: "track", reason: "引き演出「手のひらに吸い付く／吸い寄せられる」の使い回し", fix: "別の登場演出に" },
  { pattern: /ひとつだけ.{0,3}(心配|気がかり)なこと/, level: "track", reason: "終盤の橋渡し「ひとつだけ心配なことが」の使い回し", fix: "別の切り出しに（例: ひとつだけ、引っかかっていることがあって）" },
  { pattern: /自分を責めないで/, level: "track", reason: "深掘りの締め「当たっていたなら、自分を責めないでくださいね」の使い回し", fix: "別の肯定の締めに（例: 俯いていたのは、あなたが弱いからじゃないので）" },
  { pattern: /一人ひとり(全く|まったく)違/, level: "track", reason: "LINE導線「一人ひとり全く違っていて」の使い回し", fix: "別の言い回しに（例: ここは人によってまるで違うので）" },
  { pattern: /流し見/, level: "track", reason: "離脱防止「流し見しないで」型の使い回し", fix: "別の離脱防止の言い方に" },
  { pattern: /カードじゃな(く|い)/, level: "track", reason: "「決めるのはカードじゃなくてあなた」型の使い回し", fix: "型を外して具体例で言う" },
  { pattern: /すっと(前に)?.{0,4}(出てき|滑り出)/, level: "track", reason: "登場演出「この1枚だけすっと出てきた」の使い回し", fix: "別の登場演出に" },
  { pattern: /(ひとり|一人|お一人|[1１]人).{0,12}視て.{0,20}(限り|順番|順に)/, level: "track", reason: "枠切迫「一人ずつ視ているので限りがある／順番に」型の使い回し", fix: "待機人数型・毎日数十件型など別の型に、具体数を入れて" },
  { pattern: /弱いからじゃない|弱いからで(も|は)/, level: "track", reason: "労い「それはあなたが弱いからじゃない」の使い回し", fix: "労いの型を変える（例: 真剣に想ってきた証拠）" },
  { pattern: /当たっていた(なら|人|方)/, level: "track", reason: "言い当て直後の「当たっていたなら…」型の使い回し", fix: "別の受け方に（例: ここまで聞いて胸がちくっとした人）" },
  { pattern: /個別に.{0,12}視ないと.{0,6}分からない/, level: "track", reason: "LINE導線「個別に視ないと分からない領域」の使い回し", fix: "別の言い回しに（例: あなたの流れを直接視ないと言えません）" },
];

function excerpt(script: string, m: RegExpMatchArray): string {
  const i = m.index ?? 0;
  return script.slice(Math.max(0, i - 25), Math.min(script.length, i + (m[0]?.length || 0) + 25)).replace(/\s+/g, " ");
}
// 該当箇所を「文ごと」返す（修正の find にそのまま使えるように、前後を省略しない）。長すぎる場合だけ末尾を切る
function sentenceAt(script: string, index: number, len: number): string {
  let s = index; while (s > 0 && !/[。！？!?\n]/.test(script[s - 1])) s--;
  let e = index + len;
  // 一致部分が句点で終わっていればそこが文末。そうでなければ次の句点まで延ばす
  if (!/[。！？!?]/.test(script[e - 1] || "")) {
    while (e < script.length && !/[。！？!?\n]/.test(script[e])) e++;
    if (e < script.length && /[。！？!?]/.test(script[e])) e++;
  }
  // 短すぎる文は find として曖昧になるので、直前の文も含める
  if (e - s < 15 && s > 0) { let s2 = s - 1; while (s2 > 0 && !/[。！？!?\n]/.test(script[s2 - 1])) s2--; s = s2; }
  const sent = script.slice(s, e).replace(/\s+/g, " ").trim();
  return sent.length > 140 ? sent.slice(0, 140) + "…" : sent;
}
// パターンの全出現を文ごとに列挙（最大 max 件）。1つだけ直して残りが残る＝同じ不合格が繰り返される、を防ぐ
function allSentences(script: string, pattern: RegExp, max = 5): { count: number; sentences: string[]; dropped: number } {
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  const sentences: string[] = [];
  let count = 0, dropped = 0;
  for (const m of script.matchAll(re)) {
    count++;
    const sent = sentenceAt(script, m.index ?? 0, m[0].length);
    if (sentences.includes(sent)) continue;
    if (sentences.length < max) sentences.push(sent); else dropped++;
  }
  return { count, sentences, dropped };
}
function listSentences(found: { count: number; sentences: string[]; dropped: number }): string {
  return `該当${found.count > 1 ? `（${found.count}箇所。全部直す）` : ""}:\n${found.sentences.map((s) => `「${s}」`).join("\n")}${found.dropped > 0 ? `\n（他${found.dropped}文）` : ""}`;
}

export function scanBlacklist(script: string): QualityCheckItem[] {
  const items: QualityCheckItem[] = [];
  for (const rule of QC_BLACKLIST) {
    if (rule.level === "track") continue; // 繰り返し管理は scanConsecutive で判定
    const m = script.match(rule.pattern);
    if (!m) continue;
    const found = allSentences(script, rule.pattern);
    items.push({
      name: `定型文: 「${m[0]}」${found.count > 1 ? `（${found.count}箇所）` : ""}`,
      status: rule.level,
      comment: `${rule.reason}。${listSentences(found)}`,
      suggestion: rule.fix || "",
    });
  }
  return items;
}

// 繰り返し表現の連続判定: 「合格した台本」だけを使用済みとみなし、直近2本の合格台本の両方で使っていた表現を今回も使う＝3連続 → fail。2連続まではOK
export function scanConsecutive(script: string, approvedScripts: string[]): QualityCheckItem[] {
  const prev = (approvedScripts || []).slice(0, 2);
  if (prev.length < 2) return [];
  const items: QualityCheckItem[] = [];
  for (const rule of QC_BLACKLIST) {
    if (rule.level !== "track") continue;
    const m = script.match(rule.pattern);
    if (!m) continue;
    if (prev.every((t) => rule.pattern.test(t))) {
      const found = allSentences(script, rule.pattern);
      items.push({
        name: `3本連続の表現: 「${m[0]}」${found.count > 1 ? `（${found.count}箇所）` : ""}`,
        status: "fail",
        comment: `直近2本の合格台本で続けて使った表現を、今回も使っています（${rule.reason}）。${listSentences(found)}`,
        suggestion: rule.fix || "別の言い回し・別の型に変える",
      });
    }
  }
  return items;
}

// 絵柄の捏造検出（機械）: 開示カードの本文パートに「視線・表情・向き」の描写があるのに、公式絵柄にその記載が無い場合
const VISUAL_CLAIM_WORDS = ["視線", "目は", "目が", "伏し目", "見つめ", "微笑", "笑って", "笑顔", "涙", "表情", "顔を", "背を向け", "振り返", "俯い", "うつむ", "見上げ", "見下ろ"];
const IMG_COVER_WORDS = ["目", "視線", "表情", "顔", "笑", "涙", "背", "振り返", "俯", "うつむ", "見つめ", "見上げ", "見下ろ"];
export function scanImageryClaims(script: string, cards: { name: string; img?: string }[]): QualityCheckItem[] {
  if (!cards.length) return [];
  const t = script.replace(/\s+/g, "");
  // 各カードの開示位置
  const positions = cards.map((c) => {
    const re = new RegExp(c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ".{0,14}?(正位置|逆位置)");
    const m = t.match(re);
    return { ...c, pos: m && m.index !== undefined ? m.index : -1 };
  }).filter((c) => c.pos >= 0).sort((a, b) => a.pos - b.pos);
  const items: QualityCheckItem[] = [];
  positions.forEach((c, i) => {
    const end = i + 1 < positions.length ? positions[i + 1].pos : Math.min(t.length, c.pos + 1500);
    const passage = t.slice(c.pos, end).replace(/目が覚め/g, "");  // 「朝、目が覚めた瞬間」は視線の描写ではない
    // 「カード／絵／女性／人物／描かれ」が同じ文か直前の文にある視線・表情語だけを対象（視聴者の描写は除外）
    const cardish = /(カード|絵|この(女性|男性|人物|王|農夫|子ども)|描かれ|見てください)/;
    const sentences = passage.split(/(?<=[。！？!?])/);
    for (const w of VISUAL_CLAIM_WORDS) {
      let around = "";
      for (let si = 0; si < sentences.length && !around; si++) {
        // 「◯枚目は／◯枚目が」の「目は」「目が」は視線語ではないので除外
        const stripped = sentences[si].replace(/枚目/g, "枚");
        if (!stripped.includes(w)) continue;
        const scope = (si > 0 ? sentences[si - 1] : "") + sentences[si];
        // 視聴者に向けた文（「あなた」が主語）は対象外
        if (!cardish.test(scope) || (/あなた/.test(sentences[si]) && !cardish.test(sentences[si]))) continue;
        around = scope.slice(-90);
      }
      if (!around) continue;
      const img = c.img || "";
      if (IMG_COVER_WORDS.some((cw) => img.includes(cw))) continue;
      items.push({
        name: `絵柄の捏造の疑い: ${c.name}「${w}」`,
        status: "warn",
        comment: `${c.name}のパートで人物の視線・表情・向きを語っていますが、公式の絵柄記載にその要素がありません。該当: …${around.replace(/\s+/g, " ")}…`,
        suggestion: "絵柄に記載の無い視線・表情・向きは語らない（メタファーに合わせた捏造）。記載の要素だけで語るか、視聴者側の話として言う",
      });
      break;
    }
  });
  return items;
}

// 無料鑑定の案内文で「守護天使様からのメッセージ」を約束していないか（有料領域）
export function scanFreeReadingScope(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  // 中盤にも1文のLINE誘導を置ける運用なので、LINE言及ごとに前後の窓だけを調べる（本編まで巻き込まない）
  const positions = allIndexes(t, /無料の霊視鑑定|無料鑑定|概要欄のLINE|LINEから/g);
  if (positions.length === 0) return [];
  let hit: RegExpMatchArray | null = null;
  for (const m of positions) {
    const win = t.slice(Math.max(0, m - 150), m + 600);
    hit = win.match(/守護天使様(から|の)(の)?メッセージ[^。]{0,30}(お伝え|届け|お届け|伝え)|守護天使様を通(して|じて)[^。]{0,60}メッセージ/);
    if (hit) break;
  }
  if (!hit) return [];
  return [{
    name: "無料鑑定の領域違反: 守護天使様からのメッセージ",
    status: "fail",
    comment: `無料鑑定の案内で「守護天使様からのメッセージ」を伝えると言っています（有料鑑定の領域）。該当: …${hit[0]}…`,
    suggestion: "無料鑑定で伝えるのは「時期（いつ動くか）」と「手段（具体的にどうするか）」。守護天使様からのメッセージは案内文から外す",
  }];
}

// 色の捏造検出: カードのパートで「黄色い／金色の／明るい色のカード」と言っているのに、公式絵柄にその色の記載が無い場合
export function scanColorClaims(script: string, cards: { name: string; img?: string }[]): QualityCheckItem[] {
  if (!cards.length) return [];
  const t = script.replace(/\s+/g, "");
  const positions = cards.map((c) => {
    const re = new RegExp(c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ".{0,14}?(正位置|逆位置)");
    const m = t.match(re);
    return { ...c, pos: m && m.index !== undefined ? m.index : -1 };
  }).filter((c) => c.pos >= 0).sort((a, b) => a.pos - b.pos);
  const items: QualityCheckItem[] = [];
  positions.forEach((c, i) => {
    const end = i + 1 < positions.length ? positions[i + 1].pos : Math.min(t.length, c.pos + 1500);
    const passage = t.slice(c.pos, end).replace(/目が覚め/g, "");  // 「朝、目が覚めた瞬間」は視線の描写ではない
    const m = passage.match(/(黄色|金色|黄金色)(い|の)?(カード|絵)/);
    if (!m) return;
    if (/黄|金色|金の/.test(c.img || "")) return;
    items.push({
      name: `色の捏造の疑い: ${c.name}「${m[0]}」`,
      status: "warn",
      comment: `${c.name}のパートで色を運気の根拠にしていますが、公式の絵柄記載にその色がありません`,
      suggestion: "色の演出は、公式絵柄に黄色・金色の記載があるカードだけで使う（抽選ブロックの「色の演出」欄を参照）",
    });
  });
  return items;
}

// 漢数字（算用数字ルール）。慣用（一人・一方・一瞬・一度・一本 等）は対象外にし、数えの単位だけを見る
// 漢数字→算用数字（修正案の表示用。十・百・千を含む簡易変換）
function toArabic(s: string): string {
  const digits: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  return s.replace(/[一二三四五六七八九十百千]+/, (num) => {
    let total = 0, cur = 0;
    for (const ch of num) {
      if (digits[ch]) cur = digits[ch];
      else if (units[ch]) { total += (cur || 1) * units[ch]; cur = 0; }
    }
    return String(total + cur);
  });
}
// 生成・修正プロンプトに入れる「機械判定で不合格になる表現」の一覧（fail判定のものだけ。正規表現を読める形に崩す）
export function blacklistPromptBlock(custom?: { phrase: string; reason?: string }[]): string {
  const readable = (re: RegExp): string => re.source
    .replace(/\(\?<?[!=:]/g, "(")
    .replace(/\[([^\]]*)\]\?/g, "")
    .replace(/\[\^[^\]]*\]/g, "◯")
    .replace(/\[([^\]]*)\]/g, (_m, cls: string) => cls.replace(/\\./g, "").replace(/.-./g, "")[0] || "")
    .replace(/\.\{\d+,\d+\}\??/g, "…")
    .replace(/\{\d+,?\d*\}/g, "")
    .replace(/\\./g, "")
    .replace(/[()?*+^$]/g, "")
    .replace(/\|/g, "／")
    .replace(/◯+/g, "…");
  const lines = QC_BLACKLIST.filter((r) => r.level === "fail").map((r) => `・「${r.label || readable(r.pattern)}」: ${r.reason}${r.fix ? `（→ ${r.fix}）` : ""}`);
  const customLines = (custom || []).filter((c) => c && c.phrase).slice(0, 60).map((c) => `・「${c.phrase}」: ${c.reason || "添削で消された言い回し"}`);
  return `【禁止表現（機械判定で不合格。言い回しを変えても同じ意味の定型は避ける）】
・漢数字で数を書かない: 「一枚」「一枚目」「三つ」「三週間」→「1枚」「1枚目」「3つ」「3週間」（慣用の「一緒」「一人」「一番」「一瞬」「一度」はそのまま）
${lines.join("\n")}${customLines.length ? `\n【添削で登録された禁止表現】\n${customLines.join("\n")}` : ""}`;
}

export function scanKanjiNumerals(script: string): QualityCheckItem[] {
  const re = /[一二三四五六七八九十百千]+(枚目|枚|週間|ヶ月|か月|カ月|日後|日以内|分後|時間後|パーセント|件|回目|万円|億円)|[三四五六七八九十]つ/g;
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(script)) !== null) { found.add(m[0]); if (found.size >= 10) break; }
  if (found.size === 0) return [];
  const all = allSentences(script, re, 8);
  return [{
    name: `表記: 漢数字（${Array.from(found).join("・")}）`,
    status: "fail",
    comment: `算用数字ルールに反する漢数字: ${Array.from(found).join("、")}。${listSentences(all)}`,
    suggestion: `数は算用数字で書く（${Array.from(found).map((k) => `${k}→${toArabic(k)}`).join("、")}）。文は変えず数字だけ直す`,
  }];
}

// 直近の台本との同一文（25字以上の完全一致）
export function findRepeatedSentences(script: string, others: string[]): QualityCheckItem[] {
  const norm = (t: string) => t.replace(/\s+/g, "");
  const split = (t: string) => norm(t).split(/(?<=[。！？!?])/).map((x) => x.trim()).filter((x) => x.length >= 25);
  // 固定句（毎回同じでよい文）は対象外
  const FIXED = /守護天使様が今、このカードをあなたのために運んでくださいました|一緒に、?最幸の未来へと|またここで、お会いしましょうね|アリサの引き寄せ部屋へようこそ/;
  const mine = split(script).filter((s) => !FIXED.test(s));
  const pool = new Set<string>();
  for (const o of others || []) for (const s of split(o)) pool.add(s);
  if (pool.size === 0) return [];
  const hits: string[] = [];
  for (const s of mine) { if (pool.has(s) && !hits.includes(s)) hits.push(s); if (hits.length >= 8) break; }
  if (hits.length === 0) return [];
  return [{
    name: `合格済み台本と同一の文（${hits.length}件）`,
    status: hits.length >= 3 ? "fail" : "warn",
    comment: hits.map((h) => `「${h.slice(0, 60)}${h.length > 60 ? "…" : ""}」`).join(" ／ "),
    suggestion: "前回の文をそのまま流用せず、言い回し・具体を変える（同じ訴求でも文は毎回書き換える）",
  }];
}

// カード枚数の整合: 本文で開示した枚数 vs 冒頭等で言った「◯枚」
export function scanCardCount(script: string, revealed: { count: number; cards: string[] }): QualityCheckItem[] {
  if (revealed.count === 0) return [];
  const t = script.replace(/\s+/g, "");
  const stated: number[] = [];
  for (const m of t.matchAll(/(?<![0-9０-９])([2-9２-９][0-9０-９]*)枚(?:のカード|を引|引き|を順番|で構成)/g)) stated.push(parseInt(m[1].replace(/[０-９]/g, (d) => String("０１２３４５６７８９".indexOf(d))), 10));
  let maxOrdinal = 0;
  for (const m of t.matchAll(/([0-9０-９]+)枚目/g)) { const n = parseInt(m[1].replace(/[０-９]/g, (d) => String("０１２３４５６７８９".indexOf(d))), 10); if (n > maxOrdinal) maxOrdinal = n; }
  const items: QualityCheckItem[] = [];
  const statedMax = stated.length ? Math.max(...stated) : 0;
  if (statedMax) {
    items.push({ name: `枚数を言っている（「${statedMax}枚」）`, status: statedMax !== revealed.count ? "fail" : "warn",
      comment: `枚数は言わない方針です（実際に開示したカード: ${revealed.cards.join("・")}＝${revealed.count}枚${statedMax !== revealed.count ? "。しかも数が合っていません" : ""}）`,
      suggestion: "「今日は◯枚引きます」等の枚数の言及を削除し、「この動画で何が明らかになるか／最後まで見るとどうなるか」の予告にする" });
  }
  // 最後の1枚を「最後のカード」「最後の1枚」と呼ぶ書き方（番号を付けない）は不整合にしない
  const lastUnnumbered = /最後のカード|最後の1枚|最後の一枚/.test(t) && maxOrdinal === revealed.count - 1;
  if (maxOrdinal && maxOrdinal !== revealed.count && !lastUnnumbered) {
    items.push({ name: `番号の不整合（最大「${maxOrdinal}枚目」、開示は${revealed.count}枚）`, status: "fail",
      comment: `「◯枚目」の最大が${maxOrdinal}なのに、実際に開示したカードは${revealed.count}枚です（番号外の「もう一枚」がある可能性）`,
      suggestion: `全カードに1〜${revealed.count}枚目の連番を振る。カードを削除して数を合わせるのは禁止` });
  }
  return items;
}

// 設計（抽選ブロック）のカード枚数より、本文で開示したカードが少ない＝カードが減っている。減らす修正は禁止（合わないカードは差し替える）
export function scanMissingPlannedCards(script: string, drawSpec: string | undefined, revealed: { count: number; cards: string[] }): QualityCheckItem[] {
  if (!drawSpec || revealed.count === 0) return [];
  const planned = Array.from(drawSpec.matchAll(/(\d)枚目[:：]\s*([^（\n]+?)（(正位置|逆位置)）/g)).map((m) => m[2].trim());
  if (planned.length === 0 || revealed.count >= planned.length) return [];
  const missing = planned.filter((n) => !revealed.cards.includes(n));
  return [{
    name: `カードが減っている（設計${planned.length}枚→開示${revealed.count}枚）`,
    status: "fail",
    comment: `設計では${planned.length}枚（${planned.join("・")}）なのに、本文で開示しているのは${revealed.count}枚（${revealed.cards.join("・")}）です。${missing.length ? `本文に無いカード: ${missing.join("・")}。` : ""}カードを減らす修正は禁止です`,
    suggestion: "枚数は設計どおりに戻す。カードが流れに合わないなら、削除ではなく別のカードへの差し替え（カード名・向き・理由）を提案して枚数を維持する",
  }];
}

// 「◯枚目」を同じ番号で2回宣言（宣言→脱線→再宣言）
export function scanDuplicateAnnouncements(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const seen = new Map<number, number>();
  const dup: number[] = [];
  for (const m of t.matchAll(/(?:最後の)?([0-9０-９]+)枚目(?:です|にいき|、いき|を引|をめく|。)/g)) {
    const n = parseInt(m[1].replace(/[０-９]/g, (d) => String("０１２３４５６７８９".indexOf(d))), 10);
    const pos = m.index ?? 0;
    if (seen.has(n) && pos - (seen.get(n) || 0) >= 150 && !dup.includes(n)) dup.push(n);
    if (!seen.has(n)) seen.set(n, pos);
  }
  if (dup.length === 0) return [];
  return [{ name: `カード宣言の重複（${dup.map((n) => `${n}枚目`).join("・")}）`, status: "fail",
    comment: "同じ番号のカードを2回宣言しています（宣言→脱線→もう一度宣言）。宣言したら脱線せずにそのカードを開示する",
    suggestion: "2回目の宣言を削除し、挟んでいた話はカード開示と意味説明の後に移す" }];
}

// 抽選指定との機械照合（文字列で判定できるものだけ）
export function scanDrawSpecCompliance(script: string, drawSpec?: string): QualityCheckItem[] {
  if (!drawSpec) return [];
  const items: QualityCheckItem[] = [];
  if (/【魂の正当化（今回の指定）】[\s\S]{0,40}今回は使わない/.test(drawSpec) && /受け取る準備ができた|魂が告げ/.test(script)) {
    items.push({ name: "抽選指定違反: 魂の正当化", status: "fail", comment: "今回は「魂の正当化を使わない」指定なのに使っています", suggestion: "採用した選民フックの切り口で正当化に書き換える" });
  }
  if (/【冒頭の選民宣言の型（今回の指定・必達）】/.test(drawSpec) && !/【(選ばれた型|王道・祝福選民型)】/.test(drawSpec.split("【冒頭の選民宣言の型")[1]?.split("【選民・的中の追加演出")[0] || "") && /守護天使様に[、]?(はっきりと)?選ばれた一人/.test(script)) {
    items.push({ name: "抽選指定違反: 冒頭の型", status: "fail", comment: "今回は「王道・祝福選民型」以外の冒頭が指定されているのに、「守護天使様に選ばれた一人です」で始めています", suggestion: "指定された冒頭の型（断言・緊急撮影型／先出し逆説フック型／サイン直撃スタート型／静かな確信型）に書き換える" });
  }
  // 抽選カード（＝骨組みで確定したカード）と本文のカードの食い違い（枚数・カード名・向き）
  const planned = extractDrawnCards(drawSpec);
  const actual = extractCardsFromProse(script);
  if (planned.length >= 3 && actual.length >= 3) {
    const diffs: string[] = [];
    if (planned.length !== actual.length) diffs.push(`枚数: 指定${planned.length}枚／本文${actual.length}枚`);
    const n = Math.max(planned.length, actual.length);
    for (let i = 0; i < n; i++) {
      const p = planned[i]; const a = actual[i];
      if (!p || !a) { diffs.push(`${i + 1}枚目: 指定「${p ? `${p.name}（${p.orientation}）` : "なし"}」／本文「${a ? `${a.name}（${a.orientation}）` : "なし"}」`); continue; }
      if (p.name !== a.name || p.orientation !== a.orientation) diffs.push(`${i + 1}枚目: 指定「${p.name}（${p.orientation}）」／本文「${a.name}（${a.orientation}）」`);
    }
    if (diffs.length > 0) {
      items.push({ name: `抽選指定と違うカード（${diffs.length}件）`, status: "fail",
        comment: `骨組みで確定したカードと本文のカードが食い違っています。\n${diffs.slice(0, 8).join("\n")}`,
        suggestion: "本文のカードを指定どおりの枚数・カード名・向きに直す（骨組みのカードが正。足したカードは外し、向きを取り違えたカードは読みごと直す）" });
    }
  }
  // 冒頭の離脱防止に施術系の型が割り当てられたのに、本文が別の型（テーマ損失型など）に寄っている
  const hookLine = drawSpec.match(/オープニングの離脱阻止[:：]\s*「【([^】]+)】/);
  if (hookLine) {
    const head = script.replace(/\s+/g, "").slice(0, 2200);
    const KEYS: Record<string, RegExp> = {
      "周波数型": /周波数|神氣|波動|エネルギー/, "周波数途切れ型（損失回避）": /周波数|神氣|波動|エネルギー/,
      "エネルギー伝達型": /エネルギー|満ち|込め/, "変化体感型": /軽く|すっと|変化を感じ|確かめ/,
      "視聴中の身体の合図型（施術系）": /あくび|温か|まぶた|合図/,
    };
    const re = KEYS[hookLine[1]];
    if (re && !re.test(head)) {
      items.push({ name: `抽選指定の離脱防止（${hookLine[1]}）が冒頭に見当たらない`, status: "warn",
        comment: "施術系の離脱防止が割り当てられていますが、冒頭にその言い方（周波数・エネルギー・体感・身体の合図）が見当たりません。テーマ損失型に寄せて書き換えた可能性があります",
        suggestion: "割り当てられた型のまま、効果が「入る・現れる・軽くなる」側の言い方で冒頭に1回置く（脅しにはしない）" });
    }
  }
  if (/霊聴（未来の相手のセリフ）/.test(drawSpec) && !/守護天使様を通して/.test(script)) {
    items.push({ name: "霊聴の導入が指定どおりでない", status: "warn", comment: "相手のセリフを「その人からのメッセージが、守護天使様を通して伝わってきました」の導入なしで語っています", suggestion: "指定の導入文を付けてからセリフを置く" });
  }
  return items;
}

// 最後のカードの格上げ: 「守護天使様がこのカードを運んできた」の意味づけは最後のカードだけ。毎回同じ文（固定句）は禁止。最後の一文は「以上、アリサでした」固定
export function scanFixedPhrases(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const items: QualityCheckItem[] = [];
  if (/守護天使様が今、このカードをあなたのために運んでくださいました/.test(t)) {
    items.push({ name: "固定句（毎回同じ文）: 最後のカードの格上げ", status: "warn", comment: "「守護天使様が今、このカードをあなたのために運んでくださいました」の同じ文が使われています。固定句は禁止です",
      suggestion: "意味（守護天使様がこの1枚を運んできた）は残して、言い回しを毎回作る" });
  }
  if (!/以上、?アリサでした[。！!]?$/.test(t)) {
    items.push({ name: "最後の一文: 「以上、アリサでした」で終わっていない", status: "warn", comment: "台本の最後の一文だけは固定です",
      suggestion: "締めの言い回しは自由にして、最後の一文を「以上、アリサでした」にする" });
  }
  const fixedAt = t.search(/守護天使様が.{0,24}(運んで|届けて|持ってきて)/);
  if (fixedAt < 0) {
    items.push({ name: "最後のカードの格上げ: 見当たらない", status: "warn", comment: "最後のカードに「守護天使様がこの1枚を運んできた」の意味づけが見当たりません（言い回しは自由）", suggestion: "最後のカードの直前に固定句を入れる" });
  } else {
    // 固定句は最後のカード専用。固定句の後（まとめより前）にまだ別のカードをめくっていたら、途中のカードで使っている
    let rest = t.slice(fixedAt);
    const sumAt = rest.search(/(カード|今日)のまとめ|振り返(り|っ)/);
    if (sumAt > 0) rest = rest.slice(0, sumAt);
    // 固定句の直後に「最後の1枚は、山の真ん中から…」と最後のカード自身の説明が続くのは正常なので、番号つきのカードだけを見る
    const later = rest.match(/([2-9２-９]枚目)(を|に|です|。|、|は)/);
    let maxOrdinal = 0;
    for (const m of t.matchAll(/([1-9１-９])枚目/g)) { const n = Number(String(m[1]).replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1))); if (n > maxOrdinal) maxOrdinal = n; }
    const laterN = later ? Number(String(later[1]).replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1)).replace("枚目", "")) : 0;
    // 固定句の直後に最後のカード（最大番号）をめくるのは正しい使い方
    if (later && laterN < maxOrdinal) {
      items.push({ name: "最後のカードの格上げ: 最後のカード以外で使用", status: "warn",
        comment: `「守護天使様が運んできた」の格上げの後に、まだ「${later[1]}」をめくっています。この意味づけは最後のカードだけに使う決まりです（途中で使うと最後の重みが消える）`,
        suggestion: "途中のカードの格上げは別の言い方にし、守護天使様が運んできた意味づけは最後のカードに移す" });
    }
  }
  // 決め台詞「一緒に最幸の未来へと」は毎回入れないローテーション運用に変更（欠けていても指摘しない。3本連続は scanConsecutive で止める）
  return items;
}

// 正規表現の全ヒット位置
function allIndexes(t: string, re: RegExp): number[] {
  const out: number[] = [];
  const g = re.global ? re : new RegExp(re.source, re.flags + "g");
  let m: RegExpExecArray | null;
  while ((m = g.exec(t)) !== null) { out.push(m.index); if (m[0].length === 0) g.lastIndex++; }
  return out;
}
// 終盤のLINE誘導の位置（最後の言及）。中盤に1文だけ置いた誘導は終盤扱いにしない
function lastLineMention(t: string): number {
  const idx = allIndexes(t, /概要欄のLINE|LINEから|無料の霊視鑑定|無料鑑定/g);
  return idx.length === 0 ? -1 : idx[idx.length - 1];
}

// 終盤の未知数が本編の予言と被っていないか: 本編で時期（◯日後／◯のつく日）を出した回は、無料鑑定の未知数に「いつ・時期」を使わない
export function scanUnknownsVsTiming(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const lineAt = lastLineMention(t);
  if (lineAt < 0) return [];
  const body = t.slice(0, lineAt);
  const tail = t.slice(Math.max(0, lineAt - 400));
  const timing = body.match(/[0-9０-９]+日後|[0-9０-９]+のつく日|[0-9０-９]+週間(後|以内)/);
  if (!timing) return [];
  const unknown = tail.match(/(いつ(その|連絡|動|来|訪|頃)|という「?時期|「時期」|時期(と|、|」)|タイミング(と|」|、))/);
  if (!unknown) return [];
  return [{
    name: "未知数が本編の予言と重複（時期）",
    status: "fail",
    comment: `本編で「${timing[0]}」と時期を出しているのに、無料鑑定の未知数に「${unknown[0]}」を使っています。本編の予言を自分で否定する形になります`,
    suggestion: "時期を出した回の未知数は「あなたの場合、どんな形で来るのか」と「最短で引き寄せるために何をすべきか」の2つにする",
  }];
}

// 終盤の未知数が本編で出した「どんな形で来るか」と被っていないか（形を3例出した回は未知数に「形」を使わない）
export function scanUnknownsVsForms(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const lineAt = lastLineMention(t);
  if (lineAt < 0) return [];
  const body = t.slice(0, lineAt);
  const tail = t.slice(Math.max(0, lineAt - 500));
  const gaveForms = /どんな形で(来る|届く|訪れる)か[^。]{0,40}(視え|3つ|三つ|ひとつは)/.test(body) || /ひとつは[^。]{0,60}。ひとつは[^。]{0,60}。もうひとつは/.test(body);
  if (!gaveForms) return [];
  const m = tail.match(/どんな形で(来る|届く|訪れる)のか|どんな形で(来る|届く|訪れる)か/);
  if (!m) return [];
  return [{
    name: "未知数が本編の予言と重複（形）",
    status: "fail",
    comment: `本編で「どんな形で来るか」を具体例つきで語っているのに、無料鑑定の未知数に「${m[0]}」を使っています`,
    suggestion: "未知数は「あなたの場合に何をすべきか（手段）」と「放置すると元の流れに戻るリスク」で組む",
  }];
}

// コメントCTAで書かせる言葉が、台本の中で食い違っていないか（例: 冒頭「叶いました」→終盤「残します」）
export function scanCommentWordConsistency(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const words = new Set<string>();
  for (const m of t.matchAll(/コメント欄?に「([^」]{1,20})」/g)) words.add(m[1]);
  for (const m of t.matchAll(/「([^」]{1,20})」と(先に|一言|ひと言|だけ|そっと)?(コメント|書い|残し)/g)) words.add(m[1]);
  for (const m of t.matchAll(/「([^」]{1,20})」(を|の)?(ひと言|一言)?(を)?(残して|書いて|書き込んで)/g)) words.add(m[1]);
  // 絵文字型（絵文字を書かせる型）は、終盤に別の絵文字を置いてよい決まりなので対象外
  const list = Array.from(words).filter((w) => !/絵文字/.test(w));
  if (list.length <= 1 || /絵文字(を|で)[^。]{0,16}(書|残|コメント)/.test(t)) return [];
  return [{
    name: `コメントCTAの文言が食い違い（${list.map((w) => `「${w}」`).join("・")}）`,
    status: "fail",
    comment: "書かせる言葉が台本の中で複数あります。視聴者は冒頭の言葉しか書いていないので、終盤の回収や常連化で別の言葉を出すと幻の文言になります",
    suggestion: "コメントCTAの文言は台本全体で1つに揃える（回収・常連化の一言も同じ言葉で）",
  }];
}

// CTA（高評価・コメント）の意味づけが「内面の変化」になっていないか。意味づけはテーマ・理想の未来に結ぶ（例外なし）
export function scanCtaMeaning(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const items: QualityCheckItem[] = [];
  const re = /高評価|コメント欄|チャンネル登録/g;
  let m: RegExpExecArray | null;
  const seen = new Set<string>();
  while ((m = re.exec(t)) !== null) {
    const win = t.slice(m.index, Math.min(t.length, m.index + 220));
    const hit = win.match(/気持ち(の向き)?が(変わ|切り替わ|前を向|軽く|整)|前向きに(な|切り替)|心が(整|軽く|落ち着)|自分(の中|自身)が変わ/);
    if (hit && !seen.has(hit[0])) {
      seen.add(hit[0]);
      items.push({
        name: `CTAの意味づけが内面の変化（「${hit[0]}」）`,
        status: "fail",
        comment: `${m[0]}の意味づけが「${hit[0]}」と視聴者の内面の話になっています。本質ではなく、動画のテーマから外れます`,
        suggestion: "意味づけは理想の未来に結ぶ（例: 「叶った未来と今の現実との周波数が重なっていきます」「高次元の守護天使様への合図になります」）",
      });
    }
  }
  return items;
}

// 離脱防止の損失が「視聴者の内面の後退」になっていないか（損失はテーマのベネフィットが止まる側で言う）
export function scanRetentionLoss(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const head = t.slice(0, Math.min(t.length, 1800));
  const m = head.match(/(途中で(閉じ|離れ|止め)[^。]{0,40})(気持ち|心)が[^。]{0,20}(戻|冷め|沈|萎)/);
  if (!m) return [];
  return [{
    name: "離脱防止の損失が内面の後退",
    status: "fail",
    comment: `「${m[0].slice(0, 60)}」のように、閉じたときの損失を視聴者の気持ちの後退にしています（この動画のテーマではない）`,
    suggestion: "損失はセンターピン側で言う（例: 「恋の大逆転の流れがパタっと止まってしまうかもしれません」）。擬音で軽く、断定しない",
  }];
}

// 平熱の検出: 温度の目印（擬音・感嘆符・口語の縮約・「ですからね」等）が少なすぎる
export function scanTemperature(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (t.length < 1500) return [];
  // 温度の目印は「種類」で数える（擬音／感嘆符／縮約／口語の語尾／伸ばし音／問いかけ）。特定の決まり文句は目印にしない（入れれば通る、になって毎回同じ句が出るため）
  const markers = t.match(/[ァ-ヶ]{2,4}っ?と|[ァ-ヶ]{2,3}ン|ドキッ|きゅっ|ぐっすり|ずーっと|ずっーと|めちゃくちゃ|ちゃう|ちゃい|ちゃっ|じゃう|！|ですからね|ますからね|ですよね|でしょう？|ませんか|じゃないですか|なんですよ|だなー|なあ/g) || [];
  const per1000 = (markers.length / t.length) * 1000;
  if (per1000 >= 1.5) return [];
  return [{
    name: `平熱の疑い（温度の目印が${markers.length}個／${t.length}字）`,
    status: per1000 < 0.8 ? "fail" : "warn",
    comment: "擬音・感嘆符つきのセリフ・口語の縮約・呼びかけの語尾がほとんど無く、正しいが冷めた文になっています",
    suggestion: "口コミのセリフに「！」を入れる、場面の描写に擬音を入れる、「〜しちゃう」「〜ますからね」「〜ませんか」の口語を混ぜる。決まり文句（「これ、本当なんですよ」等）を足して済ませない。文そのものを話し言葉にする",
  }];
}

// 文章の癖の機械判定（語尾の偏り・接続語の連打・絵柄説明の定型・同語反復）
// 常識破壊パートの定型句（連続する台本で同じ転換の言い回しになっている）
const BREAK_STOCK_PHRASES: { re: RegExp; label: string }[] = [
  { re: /今までの常識を(ひっくり返|くつがえ|覆)し/g, label: "ここで今までの常識をひっくり返しますね" },
  { re: /私には(まったく|全く|真)?逆に視え/g, label: "私には（まったく）逆に視えています" },
  { re: /本当は真逆/g, label: "本当は真逆なんです" },
  { re: /責める必要は(まったく|全く)?(ありません|ないんです|ない)/g, label: "責める必要はまったくありません" },
  { re: /よく言われますよね/g, label: "よく言われますよね（常識の提示の入り）" },
];
export function scanBreakStockPhrases(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const hit = BREAK_STOCK_PHRASES.filter((p) => p.re.test(t)).map((p) => p.label);
  if (hit.length === 0) return [];
  return [{ name: `常識破壊の定型句: ${hit.length}種`, status: "warn",
    comment: `「${hit.join("」「")}」は最近の台本で毎回同じ転換の言い回しになっています`,
    suggestion: "転換の合図は抽選された型の切り口の言葉で作る（内心のセリフの出どころを問う／絵柄の一点から問う／鑑定士の昔の勘違いから入る）。着地も型に従い、「頑張らなくていい」に収束させない" }];
}

// 無料鑑定の案内は「テレビ・パソコンはQRコード／スマホは概要欄」の2通りを必ず言う
// 使わない方針のカード（悪魔: 裸体の絵柄でYouTubeの性的コンテンツ判定を受けた）が本文に出ていないか
// 字幕に出ると性的判定の材料になる語（裸・縛られ・鎖で繋がれ・目隠し）。絵柄の説明は別の言い方にする
export function scanNudityWords(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const hits = ["裸", "縛られ", "縛り", "鎖で繋が", "鎖に繋が", "目隠し", "全裸", "裸体"].filter((w) => t.includes(w));
  if (hits.length === 0) return [];
  return [{ name: `性的判定の材料になる語: ${hits.map((h) => `「${h}」`).join("")}`, status: "warn",
    comment: "自動字幕にこの語が出ると、カードの絵柄のズームと合わせてYouTubeの性的コンテンツ判定を受けやすくなります",
    suggestion: "絵柄の説明を言い換える（目隠し→目を閉じて／縛られた→囲まれた／鎖で繋がれた→輪に繋がれた／裸の→小さな）。映像でも該当部分をズームしない" }];
}

export function scanExcludedCards(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!/悪魔の(正位置|逆位置|カード)|(出たのは|出てきたのは|は)、?悪魔(です|ですね|でした)/.test(t)) return [];
  return [{ name: "使わないカード: 悪魔", status: "fail",
    comment: "悪魔のカードは使わない方針です（裸体の男女が描かれていて、ズーム表示と字幕の『鎖で繋がれた男女』でYouTubeの性的コンテンツの事前警告を受けました）",
    suggestion: "カード設計表で別のカードに差し替えて作り直す（同じ役割なら塔・ソードの8・ペンタクルの4・カップの5 等）。映像でも悪魔の絵柄は映さない" }];
}

export function scanDeviceCta(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!/概要欄|LINE/.test(t)) return [];
  const hasQr = /QRコード|ＱＲコード|二次元コード/.test(t);
  const hasSmart = /スマホ[^。]{0,20}(概要欄|リンク)|概要欄[^。]{0,20}(タップ|リンク)/.test(t);
  if (hasQr && hasSmart) return [];
  const missing = [!hasQr ? "テレビ・パソコン向け（画面のQRコード）" : "", !hasSmart ? "スマホ向け（概要欄のリンクをタップ）" : ""].filter(Boolean);
  return [{ name: "無料鑑定の導線: デバイス別の案内が無い", status: "warn",
    comment: `${missing.join("と")}の案内が見当たりません。無料鑑定の案内は2通りを必ず言う決まりです`,
    suggestion: "「テレビやパソコンで見ている方は画面のQRコードにスマホのカメラをかざす／スマホの方は概要欄のリンクをタップ」の2通りを、毎回違う言い回しで入れる" }];
}

export function scanStyleHabits(script: string): QualityCheckItem[] {
  const items: QualityCheckItem[] = [];
  const t = script.replace(/\s+/g, "");
  const sentences = t.split(/(?<=[。！？!?])/).filter((x) => x.length > 3);
  const total = sentences.length || 1;
  const ndesu = sentences.filter((x) => /んです(よ|ね|よね)?[。！]$/.test(x)).length;
  const ratio = ndesu / total;
  if (ratio >= 0.3) {
    items.push({ name: `語尾の偏り: 「〜んです」止めが${Math.round(ratio * 100)}%`, status: ratio >= 0.4 ? "fail" : "warn",
      comment: `全${total}文のうち${ndesu}文が「んです／んですよ／んですね」で終わっています（目安: 25%以下）`,
      suggestion: "言い切り（〜ます／〜でした）、名詞止め、問いかけ（〜ませんか）、呼びかけ（〜してくださいね）を混ぜ、同じ語尾を3文続けない" });
  }
  const count = (re: RegExp) => (t.match(re) || []).length;
  const demone = count(/でもね/g);
  if (demone >= 4) items.push({ name: `接続語の連打: 「でもね」${demone}回`, status: demone >= 6 ? "fail" : "warn", comment: "逆接の切り出しが毎段落「でもね」になっています", suggestion: "「でもね」は台本全体で3回まで。「実は」「ところが」「本当は」や、接続語なしで文を始める" });
  const dash = count(/——/g);
  if (dash >= 12) items.push({ name: `ダッシュ（——）${dash}回`, status: "warn", comment: "ダッシュで文をつなぐ癖が強く、読み上げでは間が不自然になります", suggestion: "ダッシュは台本全体で5回以内。句点で切るか「、」でつなぐ" });
  const mite = count(/見てください/g);
  const honrai = count(/本来この絵|本来の絵は|本来この(カード|絵柄)は/g);
  if (mite >= 3 || honrai >= 2) items.push({ name: `絵柄説明の定型反復（見てください${mite}回／本来この絵${honrai}回）`, status: "fail", comment: "各カードの絵柄説明が同じ型で始まっています。絵柄は一言で止め、入り方を毎回変える", suggestion: "絵柄の説明は「絵柄の一言→意味→当てはめ」で1カード2文まで。「見てください」「本来この絵は」は1回ずつまで" });
  const gyaku = count(/逆さま[—、。]*逆位置で現れ|逆位置で現れ/g);
  if (gyaku >= 3) items.push({ name: `「逆位置で現れ」${gyaku}回`, status: "warn", comment: "逆位置の告げ方が毎回同じです", suggestion: "「逆さまでした」「上下が反対で出ました」「逆位置です」など言い方を変える" });
  // 「〜側」の口癖（縛られる側・回す側・背負う側・眺める側…）
  const gawa = count(/[^両片右左裏表内外相手]側(に|へ|で|から|の|です|でいい|に立|に回)/g);
  if (gawa >= 6) items.push({ name: `「〜側」${gawa}回`, status: "warn", comment: "「◯◯する側／◯◯される側」の対比が口癖になっています。多いと説教調に聞こえます", suggestion: "対比は1本で2〜3回まで。残りは具体的な場面や動作で言い換える" });
  // 「お、」「あ、」の出だしは QC_BLACKLIST で1回から fail（感嘆詞禁止）。ここでは数えない
  // 副詞の口癖（実は／本当は）。5回以上で注意（「ちゃんと」はオーナーの合格台本で10回使われている持ち味なので対象外）
  for (const [w, re] of [["実は", /実は/g], ["本当は", /本当は/g]] as [string, RegExp][]) {
    const n = count(re);
    if (n >= 5) items.push({ name: `口癖: 「${w}」${n}回`, status: "warn", comment: `「${w}」が${n}回出ています。読み上げると同じ言葉の繰り返しが目立ちます`, suggestion: `「${w}」は1本で3回まで。残りは削るか別の言い方に` });
  }
  const daiji = count(/(一番|いちばん)大事/g);
  if (daiji >= 2) items.push({ name: `「一番大事」${daiji}回`, status: "warn", comment: "最上級が複数あると価値が薄れます（「一番大切なカード」の予告は数えていません）", suggestion: "「一番大事」は台本全体で1回。他は「ここは大事」「ここから」に" });
  // 段落内の同語反復（2〜3字の語が同じ段落に4回以上）
  const paras = script.split(/\n\s*\n/).map((x) => x.replace(/\s+/g, ""));
  const repeated: string[] = [];
  for (const para of paras) {
    const freq = new Map<string, number>();
    for (const m of para.matchAll(/[一-龥]{2,3}/g)) freq.set(m[0], (freq.get(m[0]) || 0) + 1);
    for (const [w, n] of freq) {
      if (n >= 4 && !/^(あなた|自分|守護天使|天使様|カード|連絡|今日|相手|二人|関係|時間|本当|無料|鑑定|未来|気持|枚目|正位置|逆位置|最後)$/.test(w) && !repeated.includes(w)) repeated.push(`${w}×${n}`);
    }
  }
  if (repeated.length > 0) items.push({ name: `同じ語の反復（段落内4回以上）: ${repeated.slice(0, 5).join("、")}`, status: "warn", comment: "比喩の語が段落に居座り、現実の言葉に戻っていない可能性があります", suggestion: "比喩は1〜2回で現実の言葉（連絡・あの人・縁 等）に言い換える" });
  return items;
}

// ===== 全文チェック（台本全体にだけ適用。パート単位の採点では名前が「全文:」で始まる項目を除外する） =====

// 全文かどうかの目安: 3枚以上カードをめくっていて、終盤のLINE誘導がある
function looksLikeFullScript(t: string): boolean {
  const cards = (t.match(/[1-9１-９]枚目|最後の(1枚|カード)/g) || []).length;
  return cards >= 3 && lastLineMention(t) >= 0;
}

// コメントCTAの型の混在: 「宣言」と「予祝」の両方でコメントを意味づけていたら不合格（型と語形の一致ルール）
export function scanCommentCtaTypeMix(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const nearComment = (re: RegExp) => {
    for (const m of t.matchAll(/コメント/g)) {
      const win = t.slice(Math.max(0, m.index! - 160), m.index! + 220);
      if (re.test(win)) return true;
    }
    return false;
  };
  const sengen = nearComment(/宣言/);
  const yoshuku = nearComment(/予祝/) || /予祝/.test(t);
  if (!(sengen && yoshuku)) return [];
  return [{
    name: "コメントCTAの型が混在（宣言＋予祝）",
    status: "fail",
    comment: "コメントの意味づけに「宣言」と「予祝」の両方を使っています。宣言型は未来形（受け取ります）、予祝型は完了形（叶いました）で、別の型です。冒頭と終盤で呼び方を揃えてください",
    suggestion: "書かせる言葉が完了形なら冒頭から「予祝（先に叶った体で書く）」で一貫させる。未来形なら「宣言」で一貫させ、終盤で予祝の説明をしない",
  }];
}

// 終盤の「カードのまとめ」の欠落（必須: 1枚1文で振り返り→時期の再掲→「ただし」）
export function scanSummaryPresence(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  // 「めくる」文脈の最後のカード（「6枚目です」「最後の1枚を」）。まとめの中の「5枚目のペンタクルは」は「の」が続くので数えない
  const idx = allIndexes(t, /(最後の(1枚|カード)|[5-9５-９]枚目)(です|を|、|。|にいき|めくり|引き)/g);
  const lastCard = idx.length > 0 ? idx[idx.length - 1] : -1;
  if (lastCard < 0) return [];
  const tail = t.slice(lastCard);
  // 「今日のカードのまとめです」「ここまでが、今日のカードの流れです」「1枚目は〜」のいずれか
  if (/(カード|今日)のまとめ|まとめ(です|ますね|ると|させて)|今日のカードの流れ|ここまでが、?今日の|おさらい|[1１]枚目(の|は|で|から)/.test(tail)) return [];
  return [{
    name: "全文: 終盤のカードのまとめが無い",
    status: "fail",
    comment: "最後のカードの後に「今日のカードのまとめ」（1枚目はこう、2枚目はこう、と1枚1文で振り返り、時期を再掲）が見当たりません。まとめ→「ただし」の放置リスク、の順が必須です",
    suggestion: "最後のカードの後に「最後に、今日のカードのまとめです。1枚目の◯◯は〜。2枚目の◯◯は〜。（全カード）早い人は◯日後から〜」を入れてから「ただし」に繋ぐ",
  }];
}

// 本編の時期の予言と、無料鑑定を受けた人の口コミの欠落（5枚目の役割）
export function scanBodyEssentials(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const items: QualityCheckItem[] = [];
  const lineAt = lastLineMention(t);
  const body = t.slice(0, lineAt);
  if (!/[0-9０-９]+日後|[0-9０-９]+のつく日|[0-9０-９]+週間(後|以内)|[0-9０-９]+か月(後|以内)|数日(後|で|のうち)|[0-9０-９]+分(後|ほど)|(頃|ころ)(まで|に)|を迎える(頃|ころ)|(年末|お正月|クリスマス|バレンタイン|節分|春|夏|秋|冬)(まで|の頃|に入|にかけて)/.test(body)) {
    items.push({ name: "全文: 本編に時期の予言が無い", status: "warn",
      comment: "本編に「◯日後」「◯週目」「◯の頃」のような時期の予言がありません。時期は満足度と既成事実化の柱です（抽選ブロックの【時期の予言の型】を本編の1箇所で使う）",
      suggestion: "5枚目か最後のカードの1箇所で、割り当てられた型（季節の節目／サイン起点／2幕コントラスト／時間帯）で時期を出す。3段階テンプレは使わない。出した場合、終盤の未知数に「時期」は使わない" });
  }
  if (!/鑑定を受け|鑑定の後|鑑定(した|させていただいた|させてもらった)方|鑑定で視|視させて(もらった|いただいた)方|視た方/.test(body)) {
    items.push({ name: "全文: 本編に無料鑑定を受けた人の口コミが無い", status: "warn",
      comment: "本編（5枚目あたり）に「無料鑑定を受けた方」の口コミが無く、終盤でしか鑑定に触れていません。本編の口コミは時期の予言の根拠にもなります",
      suggestion: "5枚目の毎日の変化の後に「無料鑑定を受けた◯◯さんは、◯日後に〜」の口コミを1つ置き、そこから時期へ繋ぐ" });
  }
  return items;
}

// 口コミ（体験談）の使い回し: 同じエピソードを1本の中で2回使っていないか（文字2-gramの重なりで判定）
export function scanRepeatedEpisode(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  // 「！」で切ると「〜なったんです！と教えてくださいました」の引用が分断されるので、句点だけで切る
  const sentences = t.split(/(?<=。)/).filter((s) => /(教えてくださ|報告|届きました|届いて|言ってくださ|連絡をくださ)/.test(s) && s.length >= 30);
  // 体験談の「中身の語」（カタカナ語・擬音・2字以上の漢字語）を取り出し、一般語を除く。3語以上重なれば同じエピソード扱い
  const GENERIC = /^(鑑定|報告|連絡|教え|以前|方々|最近|本当|自分|相手|関係|毎日|未来|今日|先日|実際|結果|状態|内容|無料|霊視|大切|最高|幸せ|変化|流れ|仕事|生活|気持|言葉|時間|人生|世界|環境|空気|職場|家族|友達|彼女|彼氏|お金|連絡|報告)$/;
  const tokens = (s: string) => new Set(Array.from(s.matchAll(/[ァ-ヶー]{2,}|[一-龥]{2,}/g), (m) => m[0]).filter((w) => !GENERIC.test(w)));
  const items: QualityCheckItem[] = [];
  for (let i = 0; i < sentences.length; i++) {
    for (let j = i + 1; j < sentences.length; j++) {
      const a = tokens(sentences[i]); const b = tokens(sentences[j]);
      const shared = Array.from(a).filter((w) => b.has(w));
      // 擬音・カタカナ語（ピコン・ガラッ 等）が重なっていれば2語で成立
      const hasKana = shared.some((w) => /^[ァ-ヶー]+$/.test(w));
      if (shared.length >= 3 || (hasKana && shared.length >= 2)) {
        items.push({ name: "口コミの使い回し（同じ体験談を2回）", status: "warn",
          comment: `同じエピソードを言い換えて2回使っています（共通の語: ${shared.slice(0, 5).join("・")}）。1本の中で体験談は1回ずつ。\n①${sentences[i].slice(0, 60)}…\n②${sentences[j].slice(0, 60)}…`,
          suggestion: "終盤の口コミは別の人・別の形の報告にする（冒頭が連絡系なら終盤は人間関係の変化系、等）" });
        return items;
      }
    }
  }
  return items;
}

// 既成事実化と「あなた次第」の衝突: 「結果はもう決まっている」と「早めるのも遅らせるのもあなた次第」を同じ台本で言わない
export function scanDestinyConflict(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const fixed = t.match(/(分かれ道|分岐点|結末|未来|結果)は、?(もう|すでに)決まって/);
  const yourCall = t.match(/(あなた|心の状態|選択)次第/);
  if (!fixed || !yourCall) return [];
  return [{
    name: "既成事実と「あなた次第」の衝突",
    status: "warn",
    comment: `「${fixed[0]}」と「${yourCall[0]}」が同じ台本にあります。結果を確定させる言い方と、速さは本人次第という言い方が矛盾します`,
    suggestion: "既成事実化は「流れに入った」「分岐点は今日」までにし、結果そのものを「決まっている」と言わない",
  }];
}

// 格上げの重ね使い: 「気配で分かっていた」「出ると分かっていた」型を1本で2回以上
export function scanAuthorityStack(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const hits = t.match(/気配で分かって|出ると分かって|出ると.{0,8}分かっていた|分かっていたから.{0,10}(撮|録)/g) || [];
  if (hits.length < 2) return [];
  return [{
    name: `格上げの重ね使い（${hits.length}回）`,
    status: "warn",
    comment: `「${hits.join("」「")}」。カードが出ることを先に知っていた型の格上げが複数あります。2回目以降は嘘っぽさが増し、引く前に結果が分かっている理屈になります`,
    suggestion: "格上げは1本に1回。残りは削るか、別の型（シャッフル前に守護天使様から「待っている人がいる」と告げられた、等）に替える",
  }];
}

// ===== 同じ文が毎回出る問題への対策 =====

// 固定でよい文（挨拶・固定句・決め台詞）。丸写し・連続使用の判定から除く
const FIXED_LINES = /守護天使様が今、このカードをあなたのために運んでくださいました|一緒に、?最幸の未来へと|またここで、お会いしましょうね|アリサの引き寄せ部屋へようこそ|お待ちしてました/;
const norm = (s: string) => s.replace(/\s+/g, "");

// 抽選バンク・ルール本文の「例文」をそのまま使っていないか。例文は型の説明であって、台本に貼る文ではない
// - バンクの各項目を文に分け、18字以上の文を例文として採用。ルール本文からは「」内の18字以上を採用
// 近似丸写しの対象外: チャンネルで固定している案内文・予告・登場演出
const NEAR_EXEMPT = /無料の霊視鑑定|概要欄のLINE|一番大切なカード|守護天使様が(今)?、?このカード|最幸の未来|このカード(だけ|が)|この1枚(だけ|が)|お会いしましょう|最初にお伝えした通り|メッセージが降りてきた|ポチッと押して|とはいっても、具体的にどう動けばいいのか|◯/;
export function scanVerbatimExamples(script: string, rules?: string, approvedScripts?: string[]): QualityCheckItem[] {
  const t = norm(script);
  const latest = norm((approvedScripts || [])[0] || "");
  const examples = new Set<string>();
  const addSentences = (text: string) => {
    for (const s of norm(text).split(/(?<=[。！？!?])/)) {
      const x = s.replace(/^[「『（(]+|[」』）)]+$/g, "").replace(/^【[^】]*】/, "").trim();
      if (x.length >= 18 && !FIXED_LINES.test(x)) examples.add(x);
    }
  };
  const addQuotes = (text: string) => {
    for (const m of text.matchAll(/「([^「」]{18,})」/g)) {
      const x = norm(m[1]);
      if (!FIXED_LINES.test(x)) { examples.add(x); addSentences(x); }
    }
  };
  try {
    for (const bank of getScriptBanks()) for (const item of bank.items) { addSentences(item); addQuotes(item); }
  } catch { /* バンクが読めない環境では省略 */ }
  if (rules) addQuotes(rules);
  const hits: string[] = [];
  const near: string[] = [];
  for (const ex of examples) {
    if (t.includes(ex) && !hits.some((h) => h.includes(ex) || ex.includes(h))) hits.push(ex);
    else if (ex.length >= 22 && !near.some((h) => h === ex) && !FIXED_LINES.test(ex) && !NEAR_EXEMPT.test(ex)) {
      // 助詞や語尾だけ変えた「ほぼ丸写し」: 4文字の断片の72%以上が本文にあれば近似とみなす（固定句・案内文・登場演出は対象外）
      const grams: string[] = []; for (let i = 0; i + 4 <= ex.length; i++) grams.push(ex.slice(i, i + 4));
      const hit = grams.filter((g) => t.includes(g)).length;
      if (grams.length >= 10 && hit / grams.length >= 0.72) near.push(ex);
    }
    if (hits.length >= 6) break;
  }
  const items: QualityCheckItem[] = [];
  if (near.length > 0) items.push({
    name: `例文にほぼ同じ文（${near.length}件）`,
    status: "warn",
    comment: `抽選ブロック・ルールの例文を、助詞や語尾だけ変えて使っています。他の台本でも同じ文が出るので類似率が上がります。該当（例文）:\n${near.map((h) => `「${h.slice(0, 60)}${h.length > 60 ? "…" : ""}」`).join("\n")}`,
    suggestion: "例文の狙いだけ残し、場面・語順・言い回しをこの台本のテーマ語で作り直す",
  });
  if (hits.length === 0) return items;
  // 1〜2件は注意、3件以上は不合格。直前の合格台本でも同じ例文を使っていた（＝定着し始めている）場合は件数に関係なく不合格
  const repeated = hits.filter((h) => latest.includes(h));
  const status: "fail" | "warn" = hits.length >= 3 || repeated.length > 0 ? "fail" : "warn";
  items.push({
    name: `例文の丸写し（${hits.length}件${repeated.length > 0 ? `・うち${repeated.length}件は前回も使用` : ""}）`,
    status,
    comment: `抽選ブロック・ルールの例文をそのまま使っています。例文は「型」の説明で、台本に貼る文ではありません。毎回同じ文が出る原因です。\n${hits.map((h) => `「${h.slice(0, 50)}${h.length > 50 ? "…" : ""}」${repeated.includes(h) ? "（前回も）" : ""}`).join("\n")}`,
    suggestion: "例文の意味（何を言う場面か）だけを取り、その台本のテーマ語・場面・比喩で文を作り直す。語順・言い回し・例の中身を変える",
  });
  return items;
}

// 直近2本の合格台本の両方にある文（8字以上）を今回も使っている＝3本連続。定型句の自動検出（手で登録した型に限らない）
export function scanStockSentences(script: string, approvedScripts: string[]): QualityCheckItem[] {
  const prev = (approvedScripts || []).slice(0, 2);
  if (prev.length < 2) return [];
  const split = (x: string) => new Set(norm(x).split(/(?<=[。！？!?])/).map((s) => s.trim()).filter((s) => s.length >= 8 && !FIXED_LINES.test(s)));
  const mine = split(script);
  const a = split(prev[0]); const b = split(prev[1]);
  const hits = Array.from(mine).filter((s) => a.has(s) && b.has(s)).slice(0, 8);
  if (hits.length === 0) return [];
  return [{
    name: `3本連続で同じ文（${hits.length}件）`,
    status: "fail",
    comment: `直近2本の合格台本の両方にある文を、今回もそのまま使っています。\n${hits.map((h) => `「${h.slice(0, 50)}${h.length > 50 ? "…" : ""}」`).join("\n")}`,
    suggestion: "同じ役目の文でも、言い回し・例・語順を変える（固定句・挨拶・決め台詞は対象外）",
  }];
}

// 離脱阻止の重複: 「最後まで一緒にいてください」と「画面を閉じないでください」は同じ意味。両方言うと「その前に」の論理も壊れる
export function scanRetentionDuplicate(script: string): QualityCheckItem[] {
  const head = norm(script).slice(0, 2200);
  const items: QualityCheckItem[] = [];
  const stay = head.match(/最後まで(一緒に|見て|聞いて|受け取って|ご覧|いて)[^。]{0,16}(ください|くださいね|いてね)/);
  const close = head.match(/(画面|動画)を?[^。]{0,8}閉じないで/);
  if (stay && close) {
    items.push({ name: "離脱阻止の重複（最後まで一緒に＋画面を閉じないで）", status: "warn",
      comment: `「${stay[0]}」と「${close[0]}」は同じお願いです。冒頭で2回頼むとしつこく、間に「その前に」が入ると論理が壊れます`,
      suggestion: "離脱阻止は冒頭で1回。最後のカードの予告に「だから最後まで」を添えるか、「画面を閉じないで」の損失型か、どちらか1つ" });
  }
  const sonomae = head.match(/その前に[。、][^。]{0,40}閉じないで/);
  if (sonomae && !(stay && close)) {
    items.push({ name: "「その前に」の後が離脱阻止", status: "warn",
      comment: `「${sonomae[0]}」。「その前に」は本編に入る前の高評価・コメントの案内に使う言葉です。離脱阻止を置くと前の文と同じ内容の繰り返しになります`,
      suggestion: "「その前に」は軽CTAの直前だけに使う" });
  }
  return items;
}

// 占い師の思い（一人称の感情・願い）の有無。説明と予言だけの台本を止める
// 対象の形: 「私は／私も／私が …（嬉しい・痛い・心配・願って・ほしい）」「あなたには…してほしい／なってほしい」
const FEELING_RE = /(私|わたし|アリサ)(は|も|が|自身|にとって|の)[^。！？]{0,40}(嬉し|うれし|痛(かった|い|く)|胸が(いっぱい|熱|痛|きゅ)|泣|ほっと|悔し|心配|願って|祈って|思っている|思っています|本気で|ほしい|ほしくない|見届けたい|手伝(い|え)|嬉しかった|びっくり)|あなたに(は|も)?[^。！？]{0,40}(なってほしい|してほしい|過ごしてほしい|いてほしい|迎えてほしい|してほしくない|ほしくない)/g;
export function scanFeelingPresence(script: string): QualityCheckItem[] {
  const t = norm(script);
  if (!looksLikeFullScript(t)) return [];
  const all = Array.from(t.matchAll(FEELING_RE));
  const lineAt = lastLineMention(t);
  const tailStart = Math.max(0, lineAt - 700);
  const inTail = all.filter((m) => (m.index ?? 0) >= tailStart).length;
  const items: QualityCheckItem[] = [];
  if (all.length === 0) {
    items.push({ name: "全文: 占い師の思いが無い", status: "fail",
      comment: "「私は〜嬉しい」「私も胸が痛かった」「あなたには〜してほしい」のような、占い師自身の感情や願いが1つもありません。説明と予言だけの台本になっています",
      suggestion: "本編に1箇所（言い当て・免責の直後か理想の未来の中）、終盤のLINE誘導の中に1箇所、一人称の思いを入れる（抽選ブロックの【占い師の思い】の種類で）" });
  } else if (all.length === 1) {
    items.push({ name: "全文: 占い師の思いが1箇所だけ", status: "warn",
      comment: `占い師の思いが「${all[0][0].slice(0, 40)}」の1箇所しかありません。本編1＋終盤1が必須です`,
      suggestion: inTail > 0 ? "本編（言い当て・免責の直後か理想の未来の中）に1箇所足す" : "終盤のLINE誘導の中（未知数・枠の前）に「あなたには◯◯になってほしい。だからこの機会を無駄にしてほしくない」の形で1箇所足す" });
  } else if (inTail === 0) {
    items.push({ name: "全文: 終盤のLINE誘導に占い師の思いが無い", status: "warn",
      comment: "思いは本編にありますが、終盤のLINE誘導の中に一人称の思いがありません。理屈（未知数・枠）だけで案内しています",
      suggestion: "未知数の前に「私は、あなたに◯◯になってほしいと本気で思っている。だからこの機会を無駄にしてほしくない」を置き、思いが先・案内が後の順にする" });
  }
  if (all.length >= 5) {
    items.push({ name: `全文: 占い師の思いが${all.length}箇所`, status: "warn",
      comment: "一人称の感情・願いが多すぎます。4箇所以上は押しつけや自分語りに聞こえます", suggestion: "2〜3箇所に絞る（本編1・終盤1・締め1まで）" });
  }
  return items;
}

// 倒置・言いさし: 助詞で終わる文（「想像してみてください。〜毎日を。」「片足は水に、片足は陸に。」）。動詞を先に言って目的語を後から足す形は禁止
export function scanInvertedEndings(script: string): QualityCheckItem[] {
  const t = norm(script);
  // 「〜ますから。」「〜ですからね。」の理由の「から」は対象外
  const hits = t.split(/(?<=[。！？!?])/).filter((s) => s.length > 8 && /(を|へ|まで|(?<!ます|です|ません|せん)から|[^こもの]に)[。！？!?]$/.test(s)).slice(0, 5);
  if (hits.length === 0) return [];
  return [{
    name: `倒置・言いさし（${hits.length}文）`,
    status: "fail",
    comment: `助詞で終わる文があります。動詞の後に目的語を足す倒置か、述語の無い言いさしです。\n${hits.map((h) => `「${h.slice(-50)}」`).join("\n")}`,
    suggestion: "目的語を動詞の前に置いて1文にする（「〜毎日を、想像してみてください」）。言いさしは述語で締める",
  }];
}

// 「◯枚目でお話しした」の多用: 視聴者は細かく覚えていないので、前に戻る言い方は1本で2回まで
export function scanBackrefOveruse(script: string): QualityCheckItem[] {
  const t = norm(script);
  const hits = Array.from(t.matchAll(/([1-9１-９]枚目|冒頭|最初|さっき|先ほど)で[、]?[^。]{0,30}?(言いました|言った|お話しし|お伝えし|触れ|申し上げ)/g)).map((m) => m[0]).slice(0, 8);
  if (hits.length < 3) return [];
  return [{
    name: `前のカードへの言及が${hits.length}回`,
    status: hits.length >= 4 ? "fail" : "warn",
    comment: `「◯枚目でお話しした」型の言い方が多すぎます。視聴者は前のカードの中身を細かく覚えていません。\n${hits.map((h) => `「${h}」`).join("\n")}`,
    suggestion: "戻る言い方は1本で2回まで（冒頭フックの回収と、核心の1回）。それ以外は前を参照せず、その場で言い直す",
  }];
}

// 比喩の連続: 出たカードの絵柄の語（杯・水・道・輪・灯り 等）が1段落に4回以上出ているのに、「つまり」「ということです」で現実の言葉に戻していない
export function scanMetaphorPileup(script: string, imagery?: { name: string; img?: string }[]): QualityCheckItem[] {
  const words = new Set<string>();
  for (const im of imagery || []) {
    for (const m of (im.img || "").matchAll(/[一-龥]{2,3}|[ァ-ヶー]{2,}/g)) words.add(m[0]);
  }
  // 台本側の比喩語（絵柄に無くても台本で比喩として使われやすい語）
  for (const w of ["灯り", "帳簿", "請求書", "水位", "輪", "鎖", "窓の外", "扉", "器", "川", "畑", "種", "鍵", "天秤", "歯車"]) words.add(w);
  const GENERIC = /^(人物|女性|男性|若者|老人|人間|男女|2人|二人|一人|背景|遠く|手前|足元|頭上|背後|両手|片手|左右|上下|正面|全体|部分|場面|様子|状態|意味|中|上|下|前|後|外|内|空|町|山|海|雲|夜|朝|光)$/;
  const metaphors = Array.from(words).filter((w) => !GENERIC.test(w) && w.length >= 1);
  const items: QualityCheckItem[] = [];
  const paras = script.split(/\n\s*\n/).map((x) => x.replace(/\s+/g, ""));
  for (const para of paras) {
    if (para.length < 80) continue;
    // 絵柄そのものの説明段落（「〜の絵です」「描かれています」「〜を表すカード」）は対象外。比喩の連続は、絵を離れて語り続ける段落で見る
    if (/の絵|絵です|絵が|描かれ|描いた|描いて|表すカード|を表し|という意味|正位置|逆位置/.test(para)) continue;
    const hits = metaphors.filter((w) => para.includes(w));
    const count = hits.reduce((n, w) => n + (para.split(w).length - 1), 0);
    const grounded = /つまり|ということです|要するに|現実で言うと|言い換えると|簡単に言うと/.test(para);
    if (hits.length >= 3 && count >= 5 && !grounded) {
      items.push({ name: `比喩の連続（${hits.slice(0, 5).join("・")}）`, status: "warn",
        comment: `1つの段落に比喩の語が${count}回（${hits.length}種類）出ていて、「つまり」で現実の言葉に戻していません。視聴者には何の話か分からなくなります。\n「${para.slice(0, 60)}…」`,
        suggestion: "絵柄や比喩の説明は2文まで。そのあと必ず「つまり、〜ということです」で、あの人・気持ち・毎日・連絡のような現実の言葉に言い換える。1段落に比喩は2種類まで" });
      if (items.length >= 3) break;
    }
  }
  return items;
}

// 目的語のない動詞: 「整えた人」「手放した方」「受け取ったあなた」のように「何を」が無い言い方
export function scanMissingObject(script: string): QualityCheckItem[] {
  const t = norm(script);
  const re = /(整え|整っ|手放し|受け取っ|満たされ|緩め|溜め|戻し)(た|る)(人|方|あなた|もの|分|側|瞬間|とき)/g;
  const hits: string[] = [];
  for (const m of t.matchAll(re)) {
    const before = t.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0);
    if (/[をがも]|まで|から/.test(before)) continue;   // 直前に「気持ちを」「流れが」「最後の1枚まで」があればよい
    hits.push(before.slice(-8) + m[0]);
    if (hits.length >= 6) break;
  }
  if (hits.length === 0) return [];
  return [{
    name: `「何を」が無い動詞（${hits.length}件）`,
    status: hits.length >= 3 ? "fail" : "warn",
    comment: `動詞に目的語が無く、何の話か分かりません。\n${hits.map((h) => `「…${h}」`).join("\n")}`,
    suggestion: "必ず「何を」を付ける（「気持ちを整えた人」「あの人の荷物を手放した方」「連絡を受け取った瞬間」）",
  }];
}

// シャッフルは冒頭の1回だけ。2枚目以降でシャッフルし直す・切り直す描写があれば不合格（冒頭のシャッフルを振り返る言い方は可）
export function scanReshuffle(script: string): QualityCheckItem[] {
  const t = norm(script);
  const second = t.search(/[2２]枚目(?!の)/);
  if (second < 0) return [];
  const tail = t.slice(second);
  const hits: string[] = [];
  for (const m of tail.matchAll(/シャッフル|切り直|混ぜ直|カードを切(っ|り)/g)) {
    const around = tail.slice(Math.max(0, m.index! - 14), m.index! + 20);
    // 冒頭のシャッフルを振り返る言い方（「シャッフルの時から」「シャッフルをする前に」「シャッフルの間」）は対象外
    if (/シャッフル(の時|のとき|をする前|する前|の前|の間|中に|している時|していた)/.test(around)) continue;
    hits.push(around);
    if (hits.length >= 3) break;
  }
  if (hits.length === 0) return [];
  return [{
    name: `2枚目以降でシャッフルしている（${hits.length}件）`,
    status: "fail",
    comment: `シャッフルは1枚目をめくる前の1回だけです。2枚目以降は山から1枚ずつ引く演出にします。\n${hits.map((h) => `「…${h}…」`).join("\n")}`,
    suggestion: "「山の上から1枚」「束からはみ出した1枚」「山を崩したら表を向いた1枚」のように、山から引く演出に書き換える",
  }];
}

// 同じ文が続けて2回出ている（修正パッチで「元の文＋直した文」を重ねて置いたときに起きる）。放置すると同一文の繰り返しとして毎回不合格になる
// 堅い言い回し（AIっぽさの正体の1つ）: 「ではありません」「ではなく」「していません」「ということです」が多いと書き言葉に聞こえる
export function scanStiffness(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const re = /ではありません|ではなく|ていません|ということです|ではないんです|でしょうか。/g;
  const hits: string[] = [];
  let count = 0;
  for (const m of t.matchAll(re)) {
    count++;
    const i = m.index ?? 0;
    let s = i; while (s > 0 && !/[。！？!?]/.test(t[s - 1])) s--;
    let e = i; while (e < t.length && !/[。！？!?]/.test(t[e])) e++;
    const sent = t.slice(s, e + 1);
    if (hits.length < 6 && !hits.includes(sent)) hits.push(sent.length > 80 ? sent.slice(0, 80) + "…" : sent);
  }
  // 文の数に対する割合で見る（オーナーの合格台本は100文あたり約4。それを超えたら注意、7を超えたら不合格）
  const sentences = t.split(/(?<=[。！？!?])/).filter((s) => s.trim()).length || 1;
  const per100 = (count / sentences) * 100;
  if (per100 < 4.5) return [];
  return [{
    name: `堅い言い回しが${count}箇所（100文あたり${per100.toFixed(1)}。目安4以下）`,
    status: per100 >= 7 ? "fail" : "warn",
    comment: `「ではありません」「ではなく」「していません」「ということです」が多く、書き言葉に聞こえます（AIっぽさの正体の1つ）。該当:\n${hits.map((h) => `「${h}」`).join("\n")}`,
    suggestion: "「〜じゃないんです」「〜じゃなくて」「〜してないんです」「〜ってことです」のように、少し砕けた話し言葉に直す（砕けすぎない）",
  }];
}

export function scanAdjacentDuplicates(script: string): QualityCheckItem[] {
  const sents = script.replace(/\s+/g, "").split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);
  const exact: string[] = [];
  const near: string[] = [];
  const prefixLen = (x: string, y: string) => { let n = 0; while (n < x.length && n < y.length && x[n] === y[n]) n++; return n; };
  for (let i = 1; i < sents.length; i++) {
    const a = sents[i - 1], b = sents[i];
    if (b.length >= 12 && a === b) { if (!exact.includes(b)) exact.push(b); continue; }
    // 前半が20字以上同じで、短い方が長い方の7割以上＝「元の文を残したまま直した文を足した」形
    const shorter = Math.min(a.length, b.length);
    if (shorter >= 15 && prefixLen(a, b) >= Math.max(20, Math.floor(shorter * 0.7))) { const pair = `${a}｜${b}`; if (!near.includes(pair)) near.push(pair); }
    if (exact.length + near.length >= 5) break;
  }
  const items: QualityCheckItem[] = [];
  const cut = (h: string) => (h.length > 160 ? h.slice(0, 160) + "…" : h);
  if (exact.length > 0) items.push({
    name: `同じ文が続けて2回（${exact.length}件）`,
    status: "fail",
    comment: `同じ文が連続しています（修正で重ねて置かれた可能性）。該当（片方を消す）:\n${exact.map((h) => `「${cut(h)}」`).join("\n")}`,
    suggestion: "連続している2文のうち片方を削除する（文は変えない）",
  });
  if (near.length > 0) items.push({
    name: `ほぼ同じ文が続いている（${near.length}件）`,
    status: "warn",
    comment: `前半が同じ文が2つ並んでいます（修正で元の文を残したまま直した文を足した形の可能性）。該当:\n${near.map((h) => `「${cut(h)}」`).join("\n")}`,
    suggestion: "2文のうち古い方（直す前の文）を削除し、1文にする",
  });
  return items;
}

// ===== 型ごとの出現上限と位置（第3段） =====
// 同じ要素が何回出たか、本来の場所にあるかを機械で数える。生成が守れなかったときに「どこが余分か」を場所つきで返す
function sentenceOf(t: string, index: number): string {
  let s = index; while (s > 0 && !/[。！？!?]/.test(t[s - 1])) s--;
  let e = index; while (e < t.length && !/[。！？!?]/.test(t[e])) e++;
  const sent = t.slice(s, e + 1);
  return sent.length > 90 ? sent.slice(0, 90) + "…" : sent;
}
export function scanOccurrenceLimits(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const items: QualityCheckItem[] = [];
  const listOf = (re: RegExp, max = 5) => {
    const out: string[] = [];
    for (const m of t.matchAll(re)) { const s = sentenceOf(t, m.index ?? 0); if (!out.includes(s)) out.push(s); if (out.length >= max) break; }
    return out;
  };
  const count = (re: RegExp) => Array.from(t.matchAll(re)).length;
  // 未知数（視え切らない）は終盤に1回
  const unknowns = listOf(/視え切らない|視えきらない|視え切れない|視えきれない|分からない領域|個別に視ないと/g);
  if (unknowns.length >= 2) items.push({ name: `未知数が${unknowns.length}回（上限1）`, status: "fail",
    comment: `「視え切らない」型の未知数が複数回あります。本編で言うと、カードの説得力を自分で下げます。終盤の案内の前に1回だけ。該当（1つ残して消す）:\n${unknowns.map((s) => `「${s}」`).join("\n")}`,
    suggestion: "本編の未知数は削除し、終盤（まとめ→思い→必要性）の1回に集約する" });
  // 口コミ・体験談は2回まで（3枚目の後と終盤）
  const proofs = listOf(/(報告が届|ご報告|報告をくださ|教えてくださ|と連絡をくださ|講座生|鑑定を受け(られた|た)方|視させて(もらった|いただいた)方)/g, 8)
    .filter((s) => !/ご案内|特別な鑑定|本鑑定|覚悟/.test(s)).slice(0, 6); // 本鑑定の匂わせ（「鑑定を受けられた方の中でも〜ご案内」）は体験談ではない
  if (proofs.length >= 3) items.push({ name: `口コミ・体験談が${proofs.length}件（目安2）`, status: proofs.length >= 4 ? "fail" : "warn",
    comment: `体験談が多すぎます。1本で2回まで（3枚目の後と終盤に1つずつ）。該当:\n${proofs.map((s) => `「${s}」`).join("\n")}`,
    suggestion: "もっとも具体的で意味の通る2つを残し、他は削除する" });
  // 言い当ての問いかけは2〜3個まで
  const asks = count(/(ありませんか|ませんでしたか|いませんか|ないですか|なかったですか|あるでしょう|あったでしょう)[。？?]/g);
  if (asks >= 4) items.push({ name: `言い当ての問いかけが${asks}個（上限3）`, status: asks >= 5 ? "fail" : "warn",
    comment: `「〜ありませんか」型の言い当てが多すぎます。並べるほど一つひとつが軽くなります。該当:\n${listOf(/(ありませんか|ませんでしたか|いませんか|ないですか|なかったですか|あるでしょう|あったでしょう)[。？?]/g, 6).map((s) => `「${s}」`).join("\n")}`,
    suggestion: "1枚目に1つ、2枚目に1〜2つまで残し、他は削除する。残した言い当ての後に共通点を一文で言う" });
  // 対比の比喩は終盤に1回
  const contrasts = listOf(/ほどの差/g);
  if (contrasts.length >= 2) items.push({ name: `対比の比喩が${contrasts.length}回（上限1）`, status: "fail",
    comment: `「◯◯ほどの差」が複数回あります。対比は終盤の放置リスクで1回だけ。該当:\n${contrasts.map((s) => `「${s}」`).join("\n")}`,
    suggestion: "本編側の対比を削除し、終盤の1回だけ残す" });
  // 時期は本編で1回＋まとめで1回まで（3回以上は繰り返し）
  const timelines = listOf(/早い人は|多くの人は[^。]{0,8}[0-9０-９]+(日|週)|慎重な人は/g);
  if (timelines.length >= 3) items.push({ name: `時期の予言が${timelines.length}回（上限2）`, status: "fail",
    comment: `「早い人は◯日後」型の時期が3回以上出ています。本編で1回、まとめで1回まで。該当:\n${timelines.map((s) => `「${s}」`).join("\n")}`,
    suggestion: "本編の1回とまとめの1回だけ残し、他は削除する" });
  // 3段階テンプレ（早い人は→多くの人は→慎重な人は／◯日後→◯日後→◯日で）は使わない
  const stage3 = /早い(人|方)(は|で|なら)[^。]{0,40}。[^。]{0,60}(多くの人|普通の人|ほとんどの人|多くの方)(は|なら)[^。]{0,40}。[^。]{0,60}(慎重な人|遅い人|ゆっくりな人|慎重な方)(は|なら)/.test(t)
    || (/早い(人|方)(は|で|なら)[^。]{0,16}[0-9０-９]+分(後|ほど|以内)/.test(t) && /[0-9０-９]のつく日/.test(t))
    || /[0-9０-９]+日後[^。]{0,30}。[^。]{0,40}[0-9０-９]+日後[^。]{0,30}。[^。]{0,40}[0-9０-９]+日(で|後|目)/.test(t);
  if (stage3) items.push({ name: "時期の3段階テンプレ", status: "fail",
    comment: "「早い人は◯日後→多くの人は◯日後→◯日で出揃う」の3段階進行が使われています。この型は廃止し、割り当てられた型（季節の節目／サイン起点／2幕コントラスト／時間帯）で言います",
    suggestion: "段階は2幕まで。抽選ブロックの【時期の予言の型】に従って書き直す" });
  // 結果の確定は言わない（既成事実は「流れに入った」まで）
  const fixed = listOf(/確定した事実|もう確定(して|です|しました)|確定しています/g);
  if (fixed.length > 0) items.push({ name: "結果の確定（既成事実の範囲超え）", status: "fail",
    comment: `当選・成就を「確定した事実」と言い切っています。既成事実は「流れに入った」まで。該当:\n${fixed.map((s) => `「${s}」`).join("\n")}`,
    suggestion: "「あなたは理想の未来が掴める流れに入りました」の形に直す" });
  return items;
}

export function scanPositions(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const items: QualityCheckItem[] = [];
  // 結末のカード名の先出し: 「最後に◯◯をめくります」のように、1枚目をめくる前に最後のカードの名前を言うとオープンループが消える
  {
    const first = t.search(/[1１]枚目/);
    const head = first > 0 ? t.slice(0, first) : "";
    const m = head.match(/(最後|結末)[^。]{0,40}?(運命の輪|世界|太陽|星|月|審判|愚者|魔術師|女教皇|女帝|皇帝|法王|恋人|戦車|力|隠者|正義|吊るされた男|死神|節制|悪魔|塔|[ワカソペ][ンッーン][ドプドタ][のクのル][^。]{0,6}?(?:エース|[2-9]|10|ペイジ|ナイト|クイーン|キング))/);
    if (m) items.push({ name: "結末のカード名の先出し（冒頭）", status: "fail",
      comment: `冒頭の予告で最後のカードの名前を言っています。結末のカードは「最後に一緒に引く」と伏せるからこそ最後まで見る理由になります。該当: 「${sentenceOf(t, m.index ?? 0)}」`,
      suggestion: "カード名を消し、「あなたの未来の結末を示す、一番大切な1枚」のように伏せた言い方にする" });
  }
  const firstIndex = (re: RegExp) => { const m = t.match(re); return m && m.index !== undefined ? m.index : -1; };
  // 常識破壊のカードは「最後から3枚目」（5枚なら3枚目、6枚なら4枚目、7枚なら5枚目）。中盤フックはその直前
  const cardCount = Math.max(5, ...Array.from(t.matchAll(/([1-9１-９])枚目/g)).map((m) => Number(m[1].replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1)))));
  const breakIdx = Math.max(3, Math.min(5, cardCount - 2));
  const pos3 = firstIndex(new RegExp(`[${breakIdx}${"０１２３４５６７８９"[breakIdx]}]枚目`));
  const pos4 = firstIndex(new RegExp(`[${breakIdx + 1}${"０１２３４５６７８９"[breakIdx + 1]}]枚目`));
  // 中盤の離脱防止フックは常識破壊のカードをめくる直前。めくった後に出ていたら場所違い
  const MID = /(ここからが今日(一番|いちばん)大事|この先は[、]?流し見|次のカードから話が大きく変わ|目を離さないでください|流し見だと受け取りきれない|釘を刺して|一つだけ注意|ひとつだけ注意|油断しないで)/g;
  // 3枚目の「めくった後」= 3枚目の宣言より後に正位置／逆位置が出た位置より後
  const reveal3 = (() => { if (pos3 < 0) return -1; const m = t.slice(pos3).match(/正位置|逆位置/); return m && m.index !== undefined ? pos3 + m.index : -1; })();
  for (const m of t.matchAll(MID)) {
    const i = m.index ?? 0;
    if (reveal3 >= 0 && i > reveal3 && (pos4 < 0 || i < pos4)) {
      items.push({ name: `中盤フックの場所違い（${breakIdx}枚目をめくった後）`, status: "fail",
        comment: `離脱防止の一言が、3枚目をめくった後に出ています。本来は3枚目をめくる直前です。該当: 「${sentenceOf(t, i)}」`,
        suggestion: "この文を3枚目の登場（「3枚目、いきます」等）の直前に移し、めくった後には置かない" });
      break;
    }
  }
  // 先食い: 「4枚目でお伝えするワーク」のように、まだ出ていないカードの内容を先に言う
  for (const m of t.matchAll(/([1-9１-９])枚目で(お伝えする|お話しする|引く|出てくる|視る|お渡しする)/g)) {
    const n = Number(String(m[1]).replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1)));
    const before = t.slice(0, m.index ?? 0);
    const seen = Array.from(before.matchAll(/([1-9１-９])枚目/g)).map((x) => Number(String(x[1]).replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1))));
    const maxSeen = seen.length ? Math.max(...seen) : 0;
    if (n > maxSeen) {
      items.push({ name: `先食い: ${n}枚目の内容を先に言っている`, status: "fail",
        comment: `まだめくっていない${n}枚目の内容を先に予告しています。該当: 「${sentenceOf(t, m.index ?? 0)}」`,
        suggestion: "先のカードの内容を言わず、その場の文脈で言い切る（予告は冒頭の「最後のカード」だけ）" });
      break;
    }
  }
  // 対比の比喩は終盤。最後のカードより前に出ていたら場所違い
  const lastCard = (() => { let last = -1; for (const m of t.matchAll(/([1-9１-９])枚目|最後の1枚|最後のカード/g)) last = m.index ?? last; return last; })();
  const contrastAt = firstIndex(/ほどの差/);
  if (contrastAt >= 0 && lastCard >= 0 && contrastAt < lastCard) {
    items.push({ name: "対比の比喩の場所違い（本編に出ている）", status: "fail",
      comment: `「◯◯ほどの差」が最後のカードより前に出ています。対比は終盤の放置リスクで使う型です。該当: 「${sentenceOf(t, contrastAt)}」`,
      suggestion: "本編の対比は削除し、終盤（案内の後の放置リスク）に1回だけ置く" });
  }
  return items;
}

// ===== 第4段: 時期の分散・時系列、口コミの先食い、引き演出のワンパターン、表記・口調 =====

// 「N枚目」の位置からカードごとの区間を切る（まとめ以降は除く）
function cardSegments(t: string): { n: number; start: number; end: number }[] {
  const marks: { n: number; pos: number }[] = [];
  for (const m of t.matchAll(/(?:最後の)?([1-9１-９])枚目(?:です|にいき|、いき|を引|をめく|。|は|、|が)/g)) {
    const n = Number(String(m[1]).replace(/[１-９]/g, (d) => String("１２３４５６７８９".indexOf(d) + 1)));
    const prev = marks.find((x) => x.n === n);
    if (!prev) marks.push({ n, pos: m.index ?? 0 });
  }
  marks.sort((a, b) => a.pos - b.pos);
  // 番号なしの「最後のカードです／最後の1枚を」は、最大番号の次のカードとして扱う
  const lastM = Array.from(t.matchAll(/最後の(?:カード|1枚|一枚)(?:です|を|にいき|、いき|をめく|。)/g)).pop();
  if (lastM && marks.length > 0 && (lastM.index ?? 0) > marks[marks.length - 1].pos) {
    marks.push({ n: Math.max(...marks.map((x) => x.n)) + 1, pos: lastM.index ?? 0 });
  }
  const summaryAt = (() => { const i = t.search(/(カード|今日)のまとめ|まとめ(です|ますね|させて)|今日のカードの流れ|カードの流れを|振り返(り|っ)て|おさらい/); return i < 0 ? t.length : i; })();
  const segs: { n: number; start: number; end: number }[] = [];
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].pos;
    const end = Math.min(i + 1 < marks.length ? marks[i + 1].pos : t.length, Math.max(start, summaryAt));
    if (end > start) segs.push({ n: marks[i].n, start, end });
  }
  return segs;
}
const TIMING_RE = /[0-9０-９]+日後|[0-9０-９]+のつく日|[0-9０-９]+週間(後|以内)|[0-9０-９]+週目|[0-9０-９]+か月(後|以内)|数日(後|のうち)|[0-9０-９]+月(に入|の頃|まで|には|中に)|(の頃|までに)(、|は)?(最初|本番|はっきり|動き|連絡|知らせ)/g;

// 時期の予言が複数のカードに分散していないか（本編の1箇所に集約）
export function scanTimingSpread(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const segs = cardSegments(t);
  if (segs.length < 3) return [];
  const hitCards: { n: number; sample: string }[] = [];
  for (const sg of segs) {
    const seg = t.slice(sg.start, sg.end);
    const m = seg.match(TIMING_RE);
    if (m) hitCards.push({ n: sg.n, sample: sentenceOf(t, sg.start + (seg.indexOf(m[0]) >= 0 ? seg.indexOf(m[0]) : 0)) });
  }
  if (hitCards.length < 2) return [];
  return [{
    name: `時期の予言が${hitCards.length}枚に分散（${hitCards.map((h) => `${h.n}枚目`).join("・")}）`,
    status: "fail",
    comment: `時期の予言は本編の1箇所（5枚目か最後のカード）に集約する決まりです。複数のカードで小出しにすると予言が軽くなり、起点も揺れます。該当:\n${hitCards.map((h) => `「${h.sample}」`).join("\n")}`,
    suggestion: "時期を言うカードを1枚に決め、他のカードの時期の言及は削除する（まとめでの再掲は1文だけ可）",
  }];
}

// 投稿日（制作+約1週間）から見て、行事・月が直近すぎる／過ぎている／順番が入れ違っていないか
export function scanTimingChronology(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const items: QualityCheckItem[] = [];
  const today = jstNow();
  const post = postingDate(today);
  // 行事: 未来の予言として言っている文だけを見る（「去年のクリスマス」「あの時のお正月」のような回想は対象外）
  const evs = findEventsInText(t).filter((e) => {
    const around = t.slice(Math.max(0, e.index - 12), e.index + e.name.length + 24);
    if (/去年|昨年|前の|あの時|あの日|以前|昔|思い出/.test(around)) return false;
    return /までに|の頃|頃に|を迎え|に入|には|から|あたり/.test(around);
  });
  const seenNames = new Set<string>();
  const future: { name: string; index: number; days: number }[] = [];
  for (const e of evs) {
    if (seenNames.has(e.name)) continue;
    seenNames.add(e.name);
    const days = daysBetween(post, nextOccurrence(e, post));
    future.push({ name: e.name, index: e.index, days });
    if (days < 10) {
      items.push({ name: `時期が直近すぎる（${e.name}）`, status: "fail",
        comment: `投稿日は制作から約1週間後（${formatJa(post)}ごろ）の前提です。「${e.name}」は投稿日から${days}日以内で、視聴者が見た時点では過ぎているか直前です。該当: 「${sentenceOf(t, e.index)}」`,
        suggestion: "投稿日から10日以上先の節目に置き換える（抽選ブロックの【時期訴求の基準日】の『使ってよい節目』から選ぶ）か、日数・週で言う" });
    }
  }
  // 入れ違い: 先に言った行事より近い行事を後から言っている（近い方→遠い方の順が正）
  for (let i = 1; i < future.length; i++) {
    if (future[i].days < future[i - 1].days - 3) {
      items.push({ name: `行事の時系列が入れ違い（${future[i - 1].name}→${future[i].name}）`, status: "fail",
        comment: `「${future[i - 1].name}」（投稿日から約${future[i - 1].days}日後）の後に、それより近い「${future[i].name}」（約${future[i].days}日後）を言っています。時期の進行は近い方→遠い方の順でないと予言の筋が壊れます`,
        suggestion: "行事を時系列順に並べ直す。節目は2つまでにして、間の進み方を1文で言う" });
      break;
    }
  }
  // 具体的な日付（◯月◯日）が投稿日より前・直後なら、視聴者が見た時点で過ぎている
  const seenDates = new Set<string>();
  for (const m of t.matchAll(/(?<![0-9０-９])([1-9]|1[0-2])月([1-9]|[12][0-9]|3[01])日/g)) {
    const key = `${m[1]}月${m[2]}日`;
    if (seenDates.has(key)) continue;
    seenDates.add(key);
    const around = t.slice(Math.max(0, (m.index ?? 0) - 12), (m.index ?? 0) + key.length + 12);
    if (/去年|昨年|あの日|以前|昔|思い出|撮影|収録|今日は/.test(around)) continue;
    let d = new Date(Date.UTC(post.getUTCFullYear(), Number(m[1]) - 1, Number(m[2])));
    if (daysBetween(post, d) < -180) d = new Date(Date.UTC(post.getUTCFullYear() + 1, Number(m[1]) - 1, Number(m[2])));
    const days = daysBetween(post, d);
    if (days < 10) {
      items.push({ name: `日付が投稿時には過ぎている・直前（${key}）`, status: "fail",
        comment: `投稿日は制作から約1週間後（${formatJa(post)}ごろ）の前提です。「${key}」は投稿日から${days}日${days < 0 ? "前" : "後"}で、視聴者が見た時点では過ぎているか直前です。該当: 「${sentenceOf(t, m.index ?? 0)}」`,
        suggestion: "具体的な日付は使わず、割り当てられた時期の型（季節の節目／サイン起点／2幕コントラスト／時間帯）で言う。節目を使うなら投稿日から10日以上先のものだけ" });
    }
  }
  // 月: 制作月の下旬に「今月（＝制作月）」を未来として言うと、投稿時には過ぎている
  if (today.getUTCDate() >= 20) {
    const m = today.getUTCMonth() + 1;
    const re = new RegExp(`(?<![0-9０-９])${m}月(に入|の頃|まで|には|中に|の間)`);
    const hit = t.match(re);
    if (hit) items.push({ name: `投稿時には過ぎている月（${m}月）`, status: "fail",
      comment: `制作日は${formatJa(today)}で、投稿は${formatJa(post)}ごろ。「${hit[0]}」は投稿時にはほぼ過ぎています。該当: 「${sentenceOf(t, hit.index ?? 0)}」`,
      suggestion: "投稿日から10日以上先の月・節目に置き換える" });
  }
  return items;
}

// 3枚目の後の口コミで、4枚目のワーク（解決策）の中身を先食いしていないか
const ADVICE_KEYS: [string, RegExp][] = [
  ["紙に書く", /紙に書|書き出し|ノートに書|メモに書/], ["声に出す・唱える", /声に出し|唱え/], ["財布", /財布/], ["白湯", /白湯/], ["お香・浄化", /お香|浄化/],
  ["神社・参拝", /神社|参拝|お寺/], ["相談する", /相談し|話してみ/], ["寝る前の習慣", /寝る前に|眠る前に/], ["コメントを読み返す", /コメント欄を遡|読み返し/], ["送り出しの言霊", /返ってきてね|巡らせ/],
];
export function scanProofSpoiler(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const segs = cardSegments(t);
  const seg3 = segs.find((s) => s.n === 3);
  const seg4 = segs.find((s) => s.n === 4);
  if (!seg3 || !seg4 || seg4.start <= seg3.start) return [];
  const text3 = t.slice(seg3.start, seg3.end);
  const text4 = t.slice(seg4.start, seg4.end);
  // 3枚目区間の口コミ文（「」の引用か、報告・教えてくださった の文）
  const proofSentences = text3.split(/(?<=。)/).filter((s) => /「[^」]{12,}」|教えてくださ|報告|連絡をくださ|言ってくださ/.test(s));
  if (proofSentences.length === 0) return [];
  const used4 = ADVICE_KEYS.filter(([, re]) => re.test(text4));
  if (used4.length === 0) return [];
  for (const sent of proofSentences) {
    const hit = used4.find(([, re]) => re.test(sent));
    if (hit) {
      return [{ name: `3枚目の口コミが解決策を先食い（${hit[0]}）`, status: "fail",
        comment: `3枚目の後の口コミで、4枚目で渡すワーク「${hit[0]}」を先に言っています。4枚目の価値が二度目に聞こえます。該当: 「${sent.slice(0, 90)}」`,
        suggestion: "口コミの「何をしたか」は「鑑定で言われた通りに動いた」程度に留め、具体の行動は4枚目で初めて出す" }];
    }
  }
  return [];
}

// 序盤の口コミと終盤の報告で、結果の種類（オチ）が被っていないか
const OUTCOME_KEYS: [string, RegExp][] = [
  ["連絡が来た", /連絡が(来|届|入)|LINEが(来|届)|メッセージが(来|届)|電話が(来|鳴)|通知が(来|鳴|届)/], ["関係が進んだ", /付き合|結婚|プロポーズ|復縁|告白|デート|会う約束|一緒に住/],
  ["お金が入った", /万円|入金|振り込|当選|当た(った|り)|臨時収入|報酬|売上|契約/], ["評価・指名", /抜擢|指名|昇進|昇給|評価され|お願いしたいと/], ["体感の変化", /眠(れ|り)|心が軽|明るくなったね|体が軽/],
];
export function scanProofOutcomeDup(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const lineAt = lastLineMention(t);
  const segs = cardSegments(t);
  const seg3 = segs.find((s) => s.n === 3);
  if (!seg3 || lineAt < 0) return [];
  const early = t.slice(seg3.start, segs.find((s) => s.n === 4)?.start ?? Math.min(t.length, seg3.end + 600));
  const tail = t.slice(Math.max(0, lineAt - 300));
  const proofOf = (x: string) => x.split(/(?<=。)/).filter((s) => /「[^」]{12,}」|教えてくださ|報告|連絡をくださ|言ってくださ/.test(s)).join("");
  const a = proofOf(early); const b = proofOf(tail);
  if (!a || !b) return [];
  const ka = OUTCOME_KEYS.filter(([, re]) => re.test(a)).map(([k]) => k);
  const kb = OUTCOME_KEYS.filter(([, re]) => re.test(b)).map(([k]) => k);
  if (ka.length === 0 || kb.length === 0) return [];
  const onlyA = ka.filter((k) => !kb.includes(k)); const onlyB = kb.filter((k) => !ka.includes(k));
  if (onlyA.length === 0 && onlyB.length === 0) {
    return [{ name: `口コミのオチが被っている（${ka.join("・")}）`, status: "warn",
      comment: "3枚目の後の口コミと終盤の報告が、同じ種類の結果になっています。終盤の報告は序盤と別の結果（規模か角度を一段上げる）にする決まりです",
      suggestion: "終盤の報告を別の結果の種類にする（序盤が「連絡が来た」なら終盤は「関係が進んだ」「周りの反応が変わった」等）" }];
  }
  return [];
}

// 引き演出のワンパターン: 登場の動詞の連続・同じ系統の繰り返し
export function scanRevealMonotony(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const segs = cardSegments(t);
  if (segs.length < 3) return [];
  const VERBS: [string, RegExp][] = [
    ["出てきました", /出てき(ました|たんです|た)/], ["出ました", /(?<!てき)出ました|出たんです/], ["現れました", /現れ(ました|たんです)/], ["乗っていました", /乗ってい(ました|たんです|た)/],
    ["待っていました", /待ってい(ました|たんです|た)/], ["飛び出してきました", /飛び出し/], ["滑り出てきました", /滑り出/], ["はみ出していました", /はみ出/],
  ];
  const items: QualityCheckItem[] = [];
  const usage = new Map<string, number[]>();
  for (const sg of segs) {
    // 登場演出は「N枚目」宣言から開示（正位置／逆位置）の直後まで
    const seg = t.slice(sg.start, Math.min(sg.end, sg.start + 260));
    for (const [name, re] of VERBS) {
      if (re.test(seg)) { const arr = usage.get(name) || []; arr.push(sg.n); usage.set(name, arr); }
    }
  }
  const dup = Array.from(usage.entries()).filter(([, ns]) => ns.length >= 2);
  if (dup.length > 0) {
    items.push({ name: `引き演出の動詞が重複（${dup.map(([v, ns]) => `「${v}」${ns.map((n) => `${n}枚目`).join("・")}`).join("／")}）`, status: "fail",
      comment: "カードの登場演出で同じ動詞を2枚以上で使っています（引き演出のワンパターン）。2枚目以降は光・メッセージ性・場の空気・エネルギー・視界が開ける感覚・温かな気配の6系統から重複なく使います",
      suggestion: "重複した枚の登場演出を、別の系統（例: 「ここだけエネルギーが集まっているのが分かります」「この1枚、触れた指先がじんわり温かいんです」）に書き換える" });
  }
  return items;
}

// 「1人」「一人」の混在
export function scanPersonCountMix(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const arabic = (t.match(/[1１]人(?!前|称)/g) || []).length;
  const kanji = (t.match(/一人(?!前|称|っ子)/g) || []).length;
  if (arabic === 0 || kanji === 0) return [];
  const ex = allSentences(script, /[1１]人(?!ひとり|前|称)/, 3);
  return [{ name: `表記の混在: 「1人」${arabic}回・「一人」${kanji}回`, status: "fail",
    comment: `「1人」と「一人」が同じ台本に混在しています。どちらかに統一します（数えて言うなら「1人」、「一人で」「一人ひとり」の慣用なら「一人」）。「1人」の該当:\n${ex.sentences.map((s) => `「${s}」`).join("\n")}`,
    suggestion: "慣用の「一人で抱える」「一人ずつ」は「一人」、人数として数える箇所は「1人」に揃え、同じ用法の表記を揃える" }];
}

// 複数・場合分けの呼びかけ（「〜な方なら」「〜の方は」「〜な人なら」）。復縁両取りの指定分岐は対象外
export function scanConditionalAddress(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const ALLOW = /戻ってくる人|離れた人がいる|新しい出会いを待っている人|顔が浮かんだ|当たっていた|当てはまらない|該当しな|星座|座の方|まだの方|まだ書いて|今も連絡|途切れて|連絡先を知ら|しばらく離れて|今も会えて|まだ出会って|形(です|で届|で来)|ご覧の方|テレビ|パソコン|スマホで見/;
  const hits: string[] = [];
  for (const m of t.matchAll(/[^。、「」]{2,18}(?<!あの|その|この|あ|そ|こ)(な方|の方|な人|の人|という方|という人)(なら|は、|には|であれば|だったら)/g)) {
    if (/(あの|その|この)人(は|なら|には)/.test(m[0])) continue;
    const sent = sentenceOf(t, m.index ?? 0);
    if (ALLOW.test(sent)) continue;
    if (!hits.includes(sent)) hits.push(sent);
    if (hits.length >= 5) break;
  }
  if (hits.length < 2) return [];
  return [{ name: `場合分けの呼びかけが${hits.length}箇所（「〜な方なら」型）`, status: "warn",
    comment: `視聴者を「〜な方なら」「〜の人は」と場合分けして呼びかけています。1人に向けた語りが薄まり、当てはまらない人が離脱します。該当:\n${hits.map((h) => `「${h}」`).join("\n")}`,
    suggestion: "「あなた」に向けた1本の語りに戻す。分岐が必要なときは、全員に当てはまる前提（「ほとんどの方がどちらかに当てはまるはず」）で1回だけ" }];
}

// 難解熟語と事務口調
const HARD_WORDS = /齟齬|顕在化|顕現|乖離|享受|寄与|逓減|漸進|鑑み|遂行|看過|瑕疵|甚大|言及|提示|遵守|適宜|所以|琴線|昇華|具現化|顕著|内包|包含|可視化|最適化|言語化|俎上|帰結|帰属|起因|多寡|是非を問わ|如実/g;
const OFFICE_TONE = /において|に関して|に関しまして|につきまして|となります|とさせていただき|させていただきます|いたします(?!よ|ね)|ご確認|ご認識|に基づ|の観点|とされています|することが重要です|が求められます|を行(い|う|って)|を実施|することが可能です|することができます|必要があります|とのことです/g;
export function scanHardWordsAndOfficeTone(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  const items: QualityCheckItem[] = [];
  const hard = Array.from(t.matchAll(HARD_WORDS)).map((m) => m[0]);
  if (hard.length >= 1) {
    const ex = allSentences(script, HARD_WORDS, 4);
    items.push({ name: `難解な熟語（${Array.from(new Set(hard)).slice(0, 6).join("・")}）`, status: hard.length >= 3 ? "fail" : "warn",
      comment: `普段の会話で口にしない熟語が${hard.length}箇所あります。読み上げると説明文に聞こえます。${listSentences(ex)}`,
      suggestion: "普段の言葉に置き換える（齟齬→ズレ、顕在化→表に出る、乖離→離れている、享受→受け取る、寄与→役に立つ）" });
  }
  const office = Array.from(t.matchAll(OFFICE_TONE)).map((m) => m[0]);
  const sentences = t.split(/(?<=[。！？!?])/).filter((s) => s.trim()).length || 1;
  const per100 = (office.length / sentences) * 100;
  if (office.length >= 3 && per100 >= 2) {
    const ex = allSentences(script, OFFICE_TONE, 5);
    items.push({ name: `事務口調が${office.length}箇所（${Array.from(new Set(office)).slice(0, 5).join("・")}）`, status: per100 >= 5 ? "fail" : "warn",
      comment: `「〜において」「〜となります」「〜させていただきます」のような事務・説明の口調が目立ちます。鑑定士が1人に話している言葉にします。${listSentences(ex)}`,
      suggestion: "「〜において」→「〜で」、「〜となります」→「〜になります／〜です」、「〜させていただきます」→「〜します」、「〜を行う」→動詞そのもの（確認を行う→確かめる）に直す" });
  }
  return items;
}

// 終盤の長さ（お守りアートの案内込みで目安1,300字。1,800字までは許容し、1,700字を超えたら注意、2,200字超で不合格）
export function scanClosingLength(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const idx = allIndexes(t, /(最後の(1枚|カード)|[5-9５-９]枚目)(です|を|、|。|にいき|めくり|引き)/g);
  const lastCard = idx.length > 0 ? idx[idx.length - 1] : -1;
  if (lastCard < 0) return [];
  const sumAt = t.slice(lastCard).search(/(カード|今日)のまとめ|まとめ(です|ますね|させて)|今日のカードの流れ|カードの流れを|振り返(り|っ)て|おさらい|さて[、。]/);
  const start = sumAt >= 0 ? lastCard + sumAt : -1;
  if (start < 0) return [];
  const len = t.length - start;
  if (len <= 1700) return [];
  return [{ name: `終盤が${len.toLocaleString()}字（目安1,300字。1,800字までは許容）`, status: len > 2200 ? "fail" : "warn",
    comment: "まとめから締めまでの終盤（お守りアートの案内・無料鑑定・口コミ・枠の切迫を含む）が目安を大きく超えています。質を優先して多少の超過は許容しますが、これ以上は離脱の原因になります",
    suggestion: "同じ主張の繰り返し・説明の重複を削る。未知数・口コミ・枠の切迫はそれぞれ1回ずつに。アートと鑑定の案内はそれぞれ1段落に" }];
}

// 終盤の特典「守護天使様のお守りアート」: 有無（必須）、使い方（スマホに保存して眺める）、2つの働き（良い流れを保つ／外の悪い影響・不安から守る）
export function scanOmamoriArt(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const idx = allIndexes(t, /(最後の(1枚|カード)|[5-9５-９]枚目)(です|を|、|。|にいき|めくり|引き)/g);
  const lastCard = idx.length > 0 ? idx[idx.length - 1] : -1;
  const tail = t.slice(lastCard >= 0 ? lastCard : Math.floor(t.length * 0.7));
  if (!/(無料の?霊視鑑定|無料鑑定|概要欄|LINE)/.test(tail)) return []; // 終盤の案内が無い台本は別の項目で扱う
  const art = /お守りアート|守護天使様のお守り(画像|アート|絵)/;
  if (!art.test(tail)) {
    return [{ name: "終盤の特典「守護天使様のお守りアート」が無い", status: "fail",
      comment: "終盤の重CTAは「守護天使様のお守りアート（特典）→無料の霊視鑑定」の一本線で案内する決まりです。アートの案内が見当たりません",
      suggestion: "占い師の思いの後に、不安に飲み込まれないためのお守りとして「守護天使様のお守りアート」を案内し（スマホに保存して不安なときに眺める習慣／良い流れを保つ・外の悪い影響や不安から守る、の2つの働き）、受け取った方への追加案内として無料の霊視鑑定へ繋ぐ" }];
  }
  const items: QualityCheckItem[] = [];
  const m = tail.search(art);
  const seg = tail.slice(Math.max(0, m - 200), m + 420);
  const usage = /(スマホ|携帯|画面)に(保存|入れ)|(保存|待ち受け)/.test(seg) && /(眺め|見返|見る習慣|見るだけ|目にする)/.test(seg);
  if (!usage) items.push({ name: "お守りアートの使い方が無い（スマホに保存して眺める）", status: "warn",
    comment: "お守りアートは「スマホに保存して、不安になったときに眺める習慣をつける」というシンプルな使い方を必ず添えます（言い回しは自由）",
    suggestion: "「スマホに保存して、不安になった時に眺める習慣をつけるだけで大丈夫」の趣旨を1文入れる" });
  const keep = /(流れ|エネルギー|波動|状態|気持ち)を?[^。]{0,10}(維持|保っ|保ち|保て|守|キープ|固定|つなぎ|続け)/.test(seg);
  const guard = /(ノイズ|悪い影響|悪い気|不安|雑音|邪気|横槍|妨害)(から|に)(あなた|心)?を?(守|飲み込まれ|負けな|流されな)/.test(seg) || /守ってくれ/.test(seg);
  if (!keep || !guard) items.push({ name: `お守りアートの働きが片方だけ（${keep ? "" : "良い流れを保つ"}${!keep && !guard ? "・" : ""}${guard ? "" : "外の悪い影響や不安から守る"} が無い）`, status: "warn",
    comment: "お守りアートの働きは「今日視えた良い流れを保つ」と「外からの悪い影響や不安から守る」の2つを必ず盛り込みます（言い回しは毎回変える）",
    suggestion: "アートの案内に2つの働きを1文ずつ添える" });
  // 順序: アートの案内は無料鑑定の案内より前（アート受取者への追加案内として鑑定を出す）
  const artAt = tail.search(art);
  const kanteiAt = tail.search(/無料の?霊視鑑定|無料鑑定/);
  if (kanteiAt >= 0 && artAt > kanteiAt + 300) items.push({ name: "お守りアートの案内が無料鑑定の後に来ている", status: "warn",
    comment: "特典のお守りアートを先に案内し、「アートを受け取った方への追加案内」として無料の霊視鑑定を出す順序です",
    suggestion: "アートの段落を無料鑑定の案内の前に移す" });
  return items;
}

// 1枚目（お守りのカード）で行動を指示していないか（行動の提案は4枚目の1箇所だけ）
export function scanFirstCardNoAction(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const segs = cardSegments(t);
  const first = segs.find((s) => s.n === 1);
  if (!first || segs.length < 3) return [];
  const body = t.slice(first.start, first.end);
  const ACTION = /(紙に書|書き出|唱え|呟いて|飲んで|淹れて|置いて|持ち歩|手を当て|深呼吸|を飲む|参拝|神社|お風呂|塩|片付け|掃除|散歩|歩いて|送ってみ|連絡してみ|メッセージを送)[^。]{0,20}(ください|みましょう|てみて|おきましょう)/g;
  const hits: string[] = [];
  for (const m of body.matchAll(ACTION)) { const s = sentenceOf(body, m.index ?? 0); if (!hits.includes(s)) hits.push(s); if (hits.length >= 3) break; }
  if (hits.length === 0) return [];
  return [{ name: `1枚目で行動を指示している（${hits.length}箇所）`, status: "warn",
    comment: `1枚目は今の疲れへの共感と安心を渡すお守りのカードで、行動の指示は出しません。行動の提案は4枚目の1箇所だけです。該当: ${hits.map((h) => `「${h}」`).join(" ／ ")}`,
    suggestion: "1枚目の行動の文を削り、「無理に動かなくていい」の安心の言葉に置き換える。行動は4枚目でまとめて渡す" }];
}

// 口コミ2件の属性の分散（年代・悩みの種類が被っていないか）
export function scanProofDemographics(script: string): QualityCheckItem[] {
  const t = script.replace(/\s+/g, "");
  if (!looksLikeFullScript(t)) return [];
  const sentences = t.split(/(?<=[。！？!?])/);
  const proofs = sentences.filter((s) => /([2-6２-６]0代|[2-6２-６]0歳|女性|男性)の?(方|女性|男性|お客様|相談者)?(も|が|は)/.test(s) && /(鑑定|LINE|相談)/.test(s));
  if (proofs.length < 2) return [];
  const ages = proofs.map((s) => (s.match(/[2-6２-６]0(代|歳)/) || [""])[0]).filter(Boolean);
  const items: QualityCheckItem[] = [];
  if (ages.length >= 2 && new Set(ages).size < ages.length) items.push({ name: `口コミの年代が被っている（${ages[0]}）`, status: "warn",
    comment: "中盤と終盤の口コミは、年代・悩みの種類（音信不通・秘密の恋・片思い等）・展開が被らないように分散させます",
    suggestion: "片方の年代を変える（30代／50代 等）" });
  const kinds = [/音信不通|連絡が途絶え|連絡が来な/, /家庭を持つ|秘密の恋|複雑な|不倫|既婚/, /片思い|想いを伝えられ/, /復縁|別れ|元彼|元カレ|元夫/, /遠距離|会えない/];
  const kindHits = proofs.map((s) => kinds.findIndex((k) => k.test(s))).filter((k) => k >= 0);
  if (kindHits.length >= 2 && new Set(kindHits).size < kindHits.length) items.push({ name: "口コミの悩みの種類が被っている", status: "warn",
    comment: "2件の口コミが同じ種類の悩み（例: どちらも音信不通）になっています。年代・悩みの種類・展開を分散させる決まりです",
    suggestion: "片方を別の悩み（秘密の恋・片思い・復縁 等）の方の話にする" });
  return items;
}

// 不合格（fail）にする種類は6つだけ: 日本語が通らない／回りくどくて理解できない／言うべき内容の欠落／矛盾／構成ルールからの深刻な逸脱／カードの読み間違い。
// 回数の上限・文体・前回台本との重複・位置の軽微なズレは「警告（warn）」に落とす（直せるなら直す、の扱い。提出は止めない）
function soften(items: QualityCheckItem[], keepFail?: (it: QualityCheckItem) => boolean): QualityCheckItem[] {
  return items.map((it) => (it.status === "fail" && !(keepFail && keepFail(it)) ? { ...it, status: "warn" as const, comment: `${it.comment || ""}（回数・文体の指摘は警告扱い。直せるなら直す）` } : it));
}

export function runMechanicalChecks(script: string, approvedScripts?: string[], opts?: { revealed?: { count: number; cards: string[] }; drawSpec?: string; imagery?: { name: string; img?: string }[]; rules?: string }): QualityCheckItem[] {
  return [
    // --- 不合格になり得るもの（世界観・禁止表現・固定句・矛盾・欠落・構成の深刻な逸脱・カードの読み間違い） ---
    ...scanTimingSpread(script),
    ...scanTimingChronology(script),
    ...scanProofSpoiler(script),
    ...scanWorldviewItems(script),
    ...scanPositions(script).map((it) => (it.name.startsWith("対比の比喩の場所違い") && it.status === "fail" ? { ...it, status: "warn" as const } : it)),
    ...scanOccurrenceLimits(script).map((it) => (it.name.startsWith("結果の確定") || it.name.startsWith("時期の3段階テンプレ") ? it : it.status === "fail" ? { ...it, status: "warn" as const, comment: `${it.comment || ""}（回数の指摘は警告扱い。直せるなら直す）` } : it)),
    ...scanFeelingPresence(script),
    ...scanReshuffle(script),
    ...scanUnknownsVsTiming(script),
    ...scanUnknownsVsForms(script),
    ...scanCommentWordConsistency(script),
    ...scanBlacklist(script),
    ...scanKanjiNumerals(script),
    ...scanFixedPhrases(script),
    ...scanFreeReadingScope(script),
    ...(opts?.revealed ? scanCardCount(script, opts.revealed) : []),
    ...(opts?.revealed ? scanMissingPlannedCards(script, opts.drawSpec, opts.revealed) : []),
    ...scanDuplicateAnnouncements(script),
    ...scanCommentCtaTypeMix(script),
    ...scanSummaryPresence(script),
    ...scanBodyEssentials(script),
    ...scanDestinyConflict(script),
    ...scanDrawSpecCompliance(script, opts?.drawSpec),
    ...(opts?.imagery ? scanImageryClaims(script, opts.imagery) : []),
    ...(opts?.imagery ? scanColorClaims(script, opts.imagery) : []),
    // --- 警告止まり（回数・文体・前回台本との重複・言い回し） ---
    ...soften(scanStiffness(script)),
    ...soften(scanAdjacentDuplicates(script)),
    ...soften(scanVerbatimExamples(script, opts?.rules, approvedScripts)),
    ...soften(scanStockSentences(script, approvedScripts || [])),
    ...soften(scanRetentionDuplicate(script)),
    ...soften(scanInvertedEndings(script)),
    ...soften(scanBackrefOveruse(script)),
    ...soften(scanMetaphorPileup(script, opts?.imagery)),
    ...soften(scanMissingObject(script)),
    ...soften(scanCtaMeaning(script)),
    ...soften(scanRetentionLoss(script)),
    ...soften(scanTemperature(script)),
    ...soften(scanStyleHabits(script)),
    ...scanBreakStockPhrases(script),
    ...scanDeviceCta(script),
    ...scanExcludedCards(script),
    ...scanNudityWords(script),
    ...soften(scanConsecutive(script, approvedScripts || [])),
    ...soften(findRepeatedSentences(script, approvedScripts || [])),
    ...soften(scanRepeatedEpisode(script)),
    ...soften(scanAuthorityStack(script)),
    ...soften(scanProofOutcomeDup(script)),
    ...soften(scanRevealMonotony(script)),
    ...soften(scanPersonCountMix(script)),
    ...soften(scanConditionalAddress(script)),
    ...soften(scanHardWordsAndOfficeTone(script)),
    ...soften(scanClosingLength(script)),
    ...scanOmamoriArt(script),
    ...soften(scanFirstCardNoAction(script)),
    ...soften(scanProofDemographics(script)),
  ];
}

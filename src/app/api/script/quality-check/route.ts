import { NextRequest, NextResponse } from "next/server";
import { formatStealPlanForPrompt, type StealPlan } from "@/lib/steal-plan";
import { formatCtaExamplesForPrompt, type CtaExample } from "@/lib/cta-examples";
import { callAi } from "@/lib/ai-call";
import { formatEssenceForPrompt, type ScriptEssence } from "@/lib/script-analysis-store";
import { runMechanicalChecks, scanSourceCopy } from "@/lib/qc-blacklist";
import { annotateCategories } from "@/lib/qc-ticket";
import { loadCustomBans, scanCustomBans } from "@/lib/custom-bans";
import { buildTechniqueCheckPrompt, parseTechniqueVerdicts, buildTechniqueItems, REQUIRED_BANKS, type TechniqueSpec } from "@/lib/technique-check";
import { countCardReveals, getCardImagery } from "@/lib/tarot-draw";
import { formatCardPlanForPrompt, type CardPlan, type QualityCheckCategory } from "@/lib/project-store";
import { normalizeAiModel } from "@/lib/ai-model";
import { referenceModeQcNote } from "@/lib/structure-mode";

// 8観点+比較マトリクスの生成は出力が大きく時間がかかるため、関数のタイムアウトを延長
export const maxDuration = 300;

interface RefAnalysis {
  videoTitle?: string;
  views?: number;
  analysisResult?: unknown;
  transcript?: string;
}

interface ChannelProfile {
  channelName?: string;
  concept?: string;
  commonRules?: string;
  ngExpressions?: string;
}

interface ScriptRulePreset {
  name?: string;
  rules?: string;
  hookPattern?: string;
  ctaPattern?: string;
  targetWordCount?: number;
}

interface WinningPatterns {
  bestHookPattern?: string;
  bestStructure?: string;
  bestDuration?: string;
  avoidPatterns?: string[];
}

const SYSTEM_PROMPT = `あなたは占い・スピリチュアル系YouTubeチャンネルの台本を、現役のプロのマーケター視点で評価する専門家です。
最終ゴールは「視聴離脱を最大限防止し、LINE無料鑑定への登録(リストイン)に確実に繋げる台本」かどうかを判定すること。
与えられた台本を以下の8観点で厳しく評価し、必ず指定されたJSON形式のみで回答してください。
JSON以外のテキスト（説明文、マークダウン、コードブロック記法）は一切出力しないでください。

【評価観点 / 8カテゴリ】

A. 元ネタでハマっていた伸び要素の継承
   元ネタ動画(再生数を伸ばした参考動画)で機能していた以下の要素が、台本にちゃんと組み込まれているかをチェックする。
   - ファン化要素(視聴者との一体感、リーダーへの信頼、繰り返し見たくなる構造)
   - 競合排除(「ここだけ」「この人だけ」「他で似た話する人もいるけど」型の囲い込み)
   - 離脱防止仕掛け(「ここから本番」「最後に重要な話」「もう少しだけ」などのオープンループ・予告)
   - 理想の未来と最悪の未来のギャップ(獲得しないと失うものvs獲得すると得られる未来の落差)
   - 信頼獲得(具体性のある体験談・権威性提示・断言の自信表明)
   - 選民訴求(「あなただけ」「呼ばれた」「偶然じゃない」)
   元ネタにあった主要な伸び要素が抜けていれば fail、薄ければ warn。完全にカバーで pass。
   ※正しい継承の形は「同じ効果を持つ訴求・例えを別の言い方にする」こと。
     元ネタの訴求を無視して別の話題・別の切り口に差し替えている場合は、伸び要素の継承漏れとして warn〜fail。
   ※フレーズ単位のパクリは禁止(訴求の中身・構造を引き継ぐのはOK、語句の一字一句コピーは不可)。
   流用が1つあれば warn、複数あれば fail。

B. 台本ルール外のオリジナル構成パートの混入
   チャンネル共通ルール・カテゴリ別プリセットで定義されていない構成パートが、長尺で台本に追加されていないか。
   AIが勝手に追加した余計な解説・前置き・冗長な感想パートは、視聴離脱の最大要因。
   - 200字以上の独立した未定義パートが1つでもあれば warn
   - 複数あれば fail
   - 必要な短い接続文(50〜100字程度)は許容
   ※サーバー抽選・骨組みで指定されたパート（動画の格上げ演出／前兆リフレームの教育／権威づけ教育／習慣化の促し／
     感謝と循環の教育／過去ストーリーと信念／ネガティブ風ポジティブ訴求 等）は定義済みの構成として扱い、未定義パート扱いにしない

C. 文字数（報告のみ。合否はツール側の機械判定で決める）
   ここでは items に「実測◯字」の pass 1件を出して報告するだけにする（文字数の fail はツールが機械的に付ける: 最低6,000字未満、または目標の80%未満）。
   文字数の上限で warn/fail を出さない。

D. CTAロジックの自然な連結
   グッドボタン/コメント/チャンネル登録/守護画像/LINE鑑定 等のCTAが、ロジックとして自然に繋がっているか。
   - 【コメントCTAの型整合】コメントCTAには複数の正当な型がある（未来形の宣言型「受け取ります」「1億を受け取ります」／
     完了形の予祝型「叶いました」「巡りました」／秘密の合図型／循環宣言型／同じ言葉を2回書かせる型（序盤と終盤で同じ完了形の言葉を、意味を変えて書かせる。2回目は再要求ではなく回収なので重複として fail にしない） 等）。本文の意味づけからどの型かを読み取り、
     (1)型と語形が一致しているか（予祝の意味づけなら完了形・宣言の意味づけなら未来形。混在は fail）
     (2)文言が台本のコンセプト語・中心メタファーに合っているか（無関係な文言は warn）で評価する。
     願望形（「〜しますように」「〜したい」）はどの型でも fail。宣言型の未来形を「予祝でない」という理由で減点しない
   - 各CTAの「解決する課題」が別物になっているか(被ったら fail)
   - 前のCTAで「解決した」と言った課題を、後のCTAで「未解決」として再利用していたら重大NG(fail)
   - 同じCTA(特にチャンネル登録)を複数回要求していないか(くどい重複は warn〜fail)。
     ※例外: 終盤で「まだ書いていない方は、ぜひ」の形で1文だけコメントに触れる再掲、および中盤に1文だけ置いたLINE誘導（終盤で改めて案内）は正当な運用。重複として減点しない
   - 「理由づけ（損失回避型またはポジティブ型）→アクション提示→達成される結果」が1セットで繋がっているか（理由づけや結果の欠落は warn）。
     ポジティブ型（「波動が高まっている今だから深く視える」等、高まった状態を活かす前向きな理由づけ）は正当な型であり、損失回避が無いことを減点しない
   - 体験談の「」内が本人の一人称セリフで統一されているか(又聞き口調の混在は fail)
   - 【損失回避のスタイル整合】CTAの損失回避の理由づけが動画スタイルの世界観と一致しているか。
     タロット台本なのに「注がれたエネルギーが漏れる/逃げる」等のヒーリング型理由づけを使っていたら fail
     （タロットは「視えた流れが思わぬ出来事で変わる前に固定する」型が正）

E. LINE無料鑑定CTAの強度(「今じゃないとダメな理由」+「受けた人と受けなかった人の格差」)
   LINE無料鑑定への誘導CTAが、ターゲットに刺さる強度を持っているか厳しくチェック。
   - 「今じゃないとダメな理由」が明確か
     (期間限定/枠限定/エネルギーが強い今だけ/お呼びがある今だけ 等の緊急性)
     → ない or 曖昧なら fail
   - 【思いが先・案内が後】LINE誘導の理屈（未知数・枠）の前に、占い師の一人称の思い（「あなたには◯◯になってほしい。だからこの機会を無駄にしてほしくない」
     「あなたの◯◯を一緒に見られるのが嬉しい」等）が置かれているか。理屈だけで案内していたら warn。思いが「私に任せて」のような自分の売り込みになっていたら fail
   - 「受けた人の未来」が具体的に描写されているか（具体的金額・時期・状態）。
     損失回避型の台本では「受けた人と受けなかった人の格差」の対比、ポジティブ型の台本では「受けた側の未来の具体性」で判定する
     （ポジティブ型で受けなかった人の末路が無いことは減点しない）
     → どちらの型でも抽象表現だけなら warn、具体描写の欠落なら fail
   - ターゲット(チャンネルの想定視聴者)の心に刺さる言葉選びになっているか
     (例: 金運チャンネルなら「お金で苦しんできた経験」を踏まえた言葉、恋愛系なら孤独感に寄り添う言葉)
     → ジェネリックな煽りだけだと warn

F. 同じ内容の文・パートの重複
   同じ意味の文・近似する内容のパートが複数回現れていないか。
   - 全く同じ表現の重複: fail
   - 言い回しを変えただけの同内容パート: warn
   - 語尾の意図的繰り返し(アファメーション部等)は許容
   - 【同一ワードの連呼】ヒーリングパート含め、同じ単語・フレーズを短い間隔で2〜3回繰り返していたら warn（多発なら fail）。語尾の繰り返しは許容だが、単語の連呼は単調さの原因
   - 【読点の打ちすぎ】1文に読点（、）が3つ以上入った文が多発していたら warn（大半の文がそうなら fail）。
     悪い例:「お金のことで、誰にも相談できずに、ひとりで、ずっと抱えてきた人。」→ 無くても通じる読点は削るべき。
     単語・事例の羅列や、間を演出する決めゼリフは例外として許容
   - 【表記】枚数・個数・日付が漢数字で書かれていたら warn（「一枚目」「三つ」「六のつく日」→「1枚目」「3つ」「6のつく日」が正。
     一人・一言・一歩・一度・一緒などの慣用語は対象外）
   - 【日本語の破綻】動詞と主語・目的語の組み合わせが不自然な文（例:「喜ぶ顔を選んであげたかった」→ 顔は選ぶ対象ではない）、
     前後がつながらない文・指示語の指す先が不明な文・二通りに読める文があれば warn〜fail。該当文をすべて引用し、自然な書き直し案を添えること
   重複している箇所をすべて引用してコメントに記載すること。

G. 内容の矛盾
   台本内の主張・前提・約束に矛盾がないか。
   - パート間で主張が食い違っていないか
     (例:「グッドボタンが受け取るサイン」と「コメントが受け取るサイン」が同一台本内に並存)
   - 時系列・登場人物・体験談の数字に矛盾はないか
   - 【時期訴求の基準日】未来の予言・時期訴求（「◯月」「この夏」等）が、ユーザープロンプト記載の現在日時から見て
     未来になっているか。すでに過ぎた月・時期を未来の予言として語っていたら fail
     （例: 7月下旬の台本で「6月、7月、8月が転換点」）。体験談など過去の話は過去でよい
   - 因果関係が壊れていないか(「A→B」と言いつつ後で「A→Bにならない」と言う等)
   - 【論理の飛躍】カードの意味から「つまり〜」への橋が飛んでいないか（意味→視聴者の状況→結論、と繋がっているか）。
     仮想敵（世間の常識）と「私には逆に視えている」の対比が同じ論点で噛み合っているか（別の話にすり替わっていたら fail。該当2箇所を引用）
   - 【前のカードへの言及の番号】「◯枚目の◯◯を思い出して」の枚数が、台本の実際の並びと一致しているか。ズレていれば fail（該当文を引用）
   - 【引く前の結果先出し】本編の各カードで、引く前にそのカードの結果（こういう気持ち・こういう未来）を言ってしまっていないか。
     許されるのは冒頭の祝福と最後のカードの前だけ。毎カードで先に結果を言っていたら warn（3枚以上なら fail）
   - 【枚数の整合（タロットのみ）】台本内で実際に引いているカードを数え（カード名の開示を1枚ずつカウント）、
     台本中の枚数への言及（「今日は◯枚引きます」等）と一致しているか。
     不一致は fail（実際の枚数と、言及箇所を引用すること）
   - 【カードを減らす提案は禁止（必達）】どの指摘でも「カードを削除する」「2枚を1枚に統合する」という直し方を suggestion に書かない。
     流れに合わないカードがあれば、削除ではなく「別のカードへの差し替え」を提案する（候補のカード名・向き・そのカードで何を視るか・理由を書く）。枚数は設計表どおりに維持する
   - 【枚数そのものは減点しない（必達）】ルール本文の「基本5枚」は既定値にすぎない。カード設計表（cardPlan）や元ネタが6〜7枚なら、その枚数が正。
     「5枚ルールに対して7枚展開になっている」のような、枚数が5でないこと自体を論点・減点にするのは禁止。判定するのは
     「設計表どおりの枚数・順番・役割か」「5つの基本役割（流れの変化／深掘り／常識破壊／解決策／理想の未来）がどこかのカードで担われているか」だけ
   発見したら fail。

J. ヒーリングパートの変化設計（ヒーリングパートが無い台本では全項目passにする）
   ヒーリングが「内側が段階的に変わっていく1本の物語」になっているか。
   - 部位の移動（頭→胸→手→腹→足 等）＝段階の進行として、部位ごとに**異なる内側の課題**
     （頭=思い込み/胸=諦めの感情/手=受け取る機能/腹=軸/足=行動の道 等）が解決されているか
   - 各段階に「体感の確認（問いかけ）→ その部位のマイナスが抜ける描写 → 新しい状態への書き換え（途中経過の言い方）」があるか
   - 完成宣言（例: 億を受け取る器ができた／丸ごと届く体になった）が全身が繋がった最後の1回だけか
   - 部位ごとに毎回同じ結論（器ができた等）へ結びつけていたら、段階性の欠如として warn〜fail
   - 体感の描写だけで内側の変化が無い場合は warn、変化の過程自体が無ければ fail

I. タイトル・テーマ整合
   タイトルの具体テーマ（宝くじ/ロト/復縁 等）が台本全体で一貫して主役になっているか。
   - フック・体験談・理想/最悪の未来・ヒーリング/リーディング誘導までテーマに紐づいているか。
     「金運全体」「豊かさ一般」等の上位概念に薄まっていたら warn、テーマの言及がほぼ無ければ fail
   - 口コミ・社会的証明がタイトルと同じテーマの事例だけになっているか。
     別テーマ（昇給・臨時収入等）の事例が混ざっていたら warn、テーマ事例ゼロなら fail
   - タイトルの数字・スケールと本文の具体性が釣り合っているか

K. 一本線（文脈の一貫性）
   - 【耳で聞いて分かる文】1文が長すぎて修飾語が何重にも重なり、何が何にかかるか分からない文（例:「あなたが安心して笑い合える未来へ進むお手伝いができることが、私にとって何よりの喜びなんですよ」）、
     難しい熟語・造語（「好転のための通過点」「内揺れ」）が無いか。該当が3箇所以上なら fail、それ以下は warn（該当文を引用し、切った形を提示）
   台本が最初から最後まで「1本の線」で繋がっているかを厳しく評価する。
   - 【メタファー混在】スピ的比喩が複数混ざっていないか（例: 前半「豊かさの扉」・後半「受け取る器」「お金の川」など、
     同じ内容を指す別の比喩が新規導入されていたら該当箇所をすべて引用して warn、3種類以上の乱立は fail）。
     骨組みに「中心メタファー」の指定がある場合はそれ以外の比喩の使用を指摘する
   - 【CTAの因果】コメント誘導・CTAの「行動→意味」の因果が通っているか。
     「◯◯をコメントしてください。それが意思表示になります」型で、行動と意味が繋がらないもの
     （例:「お父様がどんな人だったか教えて→意思表示になります」）は fail。該当文を引用し、因果が通る書き直し案を添える
   - 【CTAのテーマ整合】コメントさせる文言が動画のメインテーマ・理想の未来に直結しているか
     （大金テーマなら「1億を受け取ります」型。テーマと無関係な文言は warn）
   - 【CTAの立場】グッドボタン・チャンネル登録・コメントを「お願いします」「お願いがあります」と頼んでいないか → warn（該当文を引用）。
     鑑定士は導く側なので「〜しておくといいですよ」のアドバイス形が正。※離脱阻止の「画面を閉じないでください」のお願いは対象外
   - 【原因の置き場所の一貫】3枚目で止まっていた原因を外（他人の声・外の波動・刷り込み）に置いたなら、4枚目以降で「あなた自身の執着／弱さ」のように内側へ戻していないか。
     逆に内因型で始めたなら外に責任転嫁していないか。外因↔内因が途中で入れ替わっていたら fail（該当2箇所を引用）。免責を自分で壊す最悪の矛盾
   - 【比喩の連続】絵柄や比喩の説明が3文以上続き、「つまり、〜ということです」で現実の言葉（あの人・気持ち・連絡・毎日）に戻していない段落があれば warn（該当段落を引用）。比喩を比喩で説明している（「道の先の光が灯り」）は fail
   - 【「何を」の無い動詞】「整えた人」「手放した方」のように目的語の無い言い方は warn、3件以上なら fail（「気持ちを整えた人」のように何をが要る）
   - 【まとめは現実の言葉】終盤の「今日のカードのまとめ」が、本編の比喩（灯り・帳簿・輪・水位 等）のまま並んでいないか。1枚1文が現実の言葉（あの人の味方が離れる／予兆は偶然の形で来る 等）で言い切られていなければ warn
   - 【前のカードへの言及】「◯枚目でお話しした」型の参照が3回以上なら warn、4回以上なら fail（視聴者は前の中身を覚えていない。その場で言い直す）
   - 【最後のカードの格上げ】「守護天使様がこのカードを運んできた」の意味づけが最後のカード以外で使われていないか → warn（最後の重みが消える）。毎回同じ文（固定句）になっていないか → warn（固定句は禁止、言い回しは毎回変える）
   - 【最後の一文】台本が「以上、アリサでした」で終わっているか → warn（これだけは固定）
   - 【理想の未来の先食い】3枚目・4枚目で「毎日の変化」（朝のため息が消える／顔色をうかがわなくなる 等）を先に描いてしまい、最後のカードの理想の未来が二度目に聞こえていないか → warn。
     本編前半は「原因の転換」「カードの意味」「行動」まで。毎日の変化は5枚目か最後のカードに取っておく
   - 【結果の確定と「あなた次第」】「分かれ道はもう決まっている」のように結果を確定させる言い方と、「早めるのも遅らせるのもあなた次第」が同居していないか → warn
   - 【時期の整合（時期予言がある場合のみ）】本編で時期を予言した後、終盤で「いつ来るかは視きれない」と自己矛盾していないか → fail（該当2箇所を引用）。
     「今日中に来る」級の断定・短期確約になっていないか → warn〜fail（時期は段階と幅＋「〜の人が多い」の柔らかさが必要）。
     時期の速さの根拠が、カードの正統な意味に反していないか（不安・停滞系カードを「すぐ来る」の根拠にする等）→ fail
   - 【めくる前の演出の主語（タロットのみ）】カードをめくる前の選択・登場を「シャッフルの手が止まった」「指が選んだ」等、
     鑑定士の意思・動作を根拠に語っていたら warn（該当文を引用）。主語はカード側が正（「飛び出してきた」「一番上に乗っていた」「すっと前に出てきた」等）。
     ※めくって見た後の「思わず手が止まった」のような反応は対象外
   - 【カード誤読（タロットのみ）】骨組みに各カードの「正統な意味」「絵柄」の記載がある場合、本文のカード解釈・絵柄描写がその範囲内か。
     正位置と逆位置の取り違え・記載にない意味の捏造・記載にない絵の要素を「描かれている」と語る → fail（該当文を引用）。
     カード間の絵柄接続（呼応・対比）で、片方のカードにしか無い物をもう片方が「持っている・現れる」と語る → fail（該当文を引用）。
     絵柄描写が1枚につき3文以上続く・全カードで絵柄実況をやる等のくどさ → warn
   - 【ブックエンド】冒頭で張った約束・予告・キーワードが終盤で回収されているか。言いっぱなしの約束があれば warn〜fail
   - 【前後の接続】冒頭と後半で主張が食い違っていないか。話が途中で別の話にすり替わっていないか
   - 【オリジナル訴求の混入】台本の中心的な訴求・ロジック・例えが、元ネタ台本（参考情報として与えられた場合）に由来しているか。
     元ネタのどこにも無い発明された訴求が中心に据えられていたら該当箇所を引用して warn（複数あれば fail）。
     ※ルールで必須の要素（LINE誘導・儀式コメント等）と、言い回しの世界観変換は対象外

M. 予告の回収・元ネタ本質の反映・テーマ整合・抽選照合
   - 【予告の回収（必達）】冒頭で約束した項目（「今日は①…②…」「見た目・場所・きっかけをカルテのように渡す」「最後に◯つの行動」等）をすべて列挙し、
     本編で各項目が実際に回収されているかを1つずつ判定する。1つでも未回収なら fail（どの約束が未回収かを引用）。回収がそれらしい一言だけなら warn
   - 【各カードの宣言と中身の一致（必達）】カードごとに「このカードで何を視ると言ったか」（直前の橋・カード冒頭の宣言・設計表の役割）と、そのカードの本文が答えている内容を並べて判定する。
     「時期を視る」と言ったカードに時期が無い、「理由を視る」と言ったカードが別の話をしている等、宣言と中身がずれていれば fail（カード番号と宣言文を引用）
   - 【カードの意味と展開の整合】カードの意味として挙げた語（例:「助けを受け入れる」）と、その直後のリーディングの展開（仮想敵批判・常識破壊の内容）が逆向きになっていれば fail（該当文を引用）
   - 【冒頭1行目の訴求比較（元ネタがある場合）】元ネタ台本の冒頭30秒と本台本の冒頭30秒を並べ、言い切りの強さ・相手の状態が頭に浮かぶか・1行目で止まる力を比べる。本台本が明らかに弱ければ warn（元ネタの1行目と本台本の1行目を引用して差を言う）
   - 【グッドボタン・登録の意味づけの出どころ（【実例】が与えられた場合）】本台本の意味づけが実例のどれかの理屈に基づいているかを判定。どの実例にも無い自作の理屈なら warn（該当文を引用し、近い実例を挙げる）。「高評価」の呼び方は機械判定で fail
   - 【盗むポイントの反映（【上位互換設計】が与えられた場合・必達）】設計の「上手さ」各項目について、「今回はこうする」が指定の区間で実際に実現しているかを1つずつ判定する。
     欠けていれば fail（番号と見出しを挙げ、どの区間に無いかを言う）。元台本の文をほぼそのまま写していれば fail（該当文を引用）
   - 【感情の曲線の照合（【上位互換設計】が与えられた場合）】区間ごとに本文の温度（上げる／揺らす／緩める／参加）を読み取り、設計の役割と並べる。
     「揺らす」と設計した区間が揺れていない、揺らした直後の区間で安心に戻していない、揺らす指定の無い区間で不安を足している、全区間がほぼ同じ温度 → warn（2か所以上なら fail。区間名と該当文を引用）
   - 【余白の回収（【上位互換設計】が与えられた場合・必達）】設計で本編に残すとした余白（「向きは残す」等）が、本編で実際に残っているか（言い切って潰していないか）、終盤の無料鑑定の未知数がその余白と同じ内容か。
     余白を本編で言い切って潰している、または未知数が本編で言い切った内容を「分からない」と言い直している → fail（該当文を引用）
   - 【元ネタの本質の反映（【元ネタの本質】が与えられた場合・必達）】「必ず反映する要素」の各項目が本文に反映されているかを1つずつ判定。
     欠落があれば fail（欠けた項目名を列挙）。表面の構成だけ似せて中身が落ちている場合は必ず指摘する
   - 【テーマ整合】言い当てシーン・訴求・例えが台本のジャンルと合っているか。別ジャンルの定番シーン（金運の「値札を棚に戻す」等）を流用して
     文脈が崩れていれば fail（該当文を引用）。恋愛で企画が「運命の人／出会い」なのに本編が「あの人（既に想っている相手）」前提に狭まっていれば fail（間口違反）
   - 【恋愛の間口＝3層（恋愛系・必達）】恋愛系の台本が、①復縁（別れた・疎遠の相手）②不倫・訳あり（家庭がある・会える時間が限られる相手）③ハードルのある恋（職場・片思い・まだ距離がある相手）の3層を拾っているかを判定する。
     判定材料: 言い当ての場面が3層に1つずつあるか／原因・意味づけが3層に通る言い方か／短い呼び分け（「別れた相手でも、家庭のある人でも、職場で顔を合わせるだけの人でも」等）が1〜2回あるか。
     1層にしか通らない前提（「付き合っていた」「あの頃に戻る」だけ）で全編が進んでいれば fail（該当文を引用し、拾えていない層を言う）。2層なら warn。
     ただし4層以上の列挙、他ジャンル（仕事・住居・お金）への横断、「皆さん」「たくさんの方」の全体向けの言い方は逆に fail
   - 【視聴者を責めていないか】「ずっと俯いてきたあなた」「足元ばかり見て」「下ばかり向いて生きてきた」のように、視聴者の今までを否定形で突きつける文があれば fail（該当文を引用）。
     現状描写は仮定形＋本人以外の原因づけになっているか、メタファーは良い変化側で使われているかを判定
   - 【相手は理想的な人物として描かれているか】「見ず知らずの人に声をかけられた」「誰かに見られていた」のように、不審者に好意を寄せられているようにも読める実例・場面があれば fail（該当文を引用）。
     好意を向ける相手は、先に雰囲気・人柄で理想像が立っているかを判定
   - 【断定とぼかしの使い分け】新規出会い層と復縁層の両方に向けた文で、片方にしか成立しない断定（「その直感はかなり高い確率で正しい」等）があれば fail。
     断定してよいのは両層に成立する核（「糸は繋がっている」「運命の人はいる」）だけ
   - 【実例エピソードの形】講座生エピソード・口コミが第三者視点の要約（「講座生さんのひとりは〜してから〜されたんです」）で2件以上並んでいる、実例の行動が動画内で渡したワークと一致していない、
     実例の直後の教訓が実例と矛盾している（「自分から挨拶した」→「追いかけるものじゃない」等）、「その日」「翌週」のような基準のない指示語・時期がある、のいずれかがあれば fail（該当文を引用し、本人の声の引用への書き換えを提示）
   - 【鑑定の声の形】終盤の社会的証明が「〜とお伝えしました」「その方は〜になりました」のような鑑定士視点の報告調になっていれば fail。
     無料鑑定で伝えた具体的な指示（「追わない時期です」等）を開示している、指示語（その方・そのひとり）で第三者を2文以上引っ張っている、直前の講座生エピソードと同型の実例が3件続いている場合も fail
   - 【終盤の心配が放置リスクか】終盤の「心配」が「この動画を見て満足して、無料鑑定に来ずに日常に戻るリスク」になっているか。本編の悩みの再掲や、視聴者の性格への心配（「また人のために動いてしまう」等）になっていれば fail。
     未知数が「あなたの場合いつ奇跡が来るか（願いが叶うのはいつか）」と「引き寄せるために具体的に何をするか」の2つになっていなければ fail（「3・7・9のどれに当たるか」「取りこぼさないために」は不可）
   - 【遠回しな訴求・造語】「おめでとうが届く」のような理想の未来をぼかす表現、「頑張りを数える」のような普段言わない造語があれば fail
   - 【無料鑑定の領域】無料鑑定の案内で「守護天使様からのメッセージ」を伝えると言っていれば fail（有料領域）。無料で伝えるのは「時期」と「手段」
   - 【自分を売り込まない】鑑定士が「相談相手は私でもいい」のように自分を名指しで勧めていれば fail
   - 【行動は多くて3つ】4枚目のワークと終盤の行動まとめを合わせて、視聴者にやらせる行動が4つ以上あれば fail（芯の1つ＋補助2つまで。散らばった小さな行動を並べない）
   - 【口コミの配置】口コミ・報告は序盤に1つ、終盤に1つが型。序盤0で終盤に3つ並ぶ等の偏りは warn、終盤に3つ以上は fail（作り物に見える）
   - 【驚きには理由】「驚いています」「えっ」等のリアクションの直後に、何に驚いたか（実際の抽選結果にある事実）が無ければ warn
   - 【同じ語を2つの意味で使わない】「入口」「扉」等の語を、関係の入口とワークの入口のように別の意味で使い分けていたら warn（視聴者が混乱する）
   - 【時期の基準は1つ】「前を向くと決めてから3日後」と「見終えた3日後」のように起点が2つある時期予告は fail（起点を1つに揃える）
   - 【冒頭の絞りすぎ】冒頭の言い当てに細かい場面を1つだけ付けて絞っていたら warn（当てはまらない人が離脱）。テーマの悩みを持つほとんどの人に当てはまる抽象度か、複数パターンの羅列にする
   - 【離脱防止の損失】「気持ちが元に戻る」等の内面の後退を損失にしていたら fail。損失はテーマのベネフィット（大逆転の流れ）が止まる側で、擬音＋断定なしで言う
   - 【覚悟の対象】覚悟表明型CTAの覚悟が「向き合う覚悟」等の難易度の高いものなら fail。結ばれる・溺愛される・奇跡を迎える、のベネフィットにする
   - 【CTAの意味づけ】グッドボタン・コメントの意味づけが内面の変化（気持ちの向きが変わる等）なら fail。理想の未来・世界観語（周波数が重なる／守護天使様への合図）に結ぶ
   - 【定型句のローテーション】決め台詞・予言の全文引用回収・「あの日が今日」・常連化の一言が、直近の合格台本と同じ組み合わせで全部入っていたら warn（毎回入れると飽きられる。欠けていること自体は減点しない）
   - 【毎日の変化の描き方】理想の未来の「毎日の変化」が、ネガが消える描写（回数が減る・眠れる）だけなら warn。2枚目のネガ場面→同じ時間帯の理想の場面（通話・食事・旅行）の対で描く
   - 【口コミの作り】口コミが「同じカードが出た→連絡が来た」だけで、相談者の状況と「何をしたか」が無ければ warn。終盤の報告が視聴者層別に2つあるか
   - 【比喩のあとの要約】各カードで、絵柄・比喩の説明のあとに「つまり〜ということです」の比喩なしの一文要約が無ければ warn（2枚以上で欠けていれば fail）。要約にカード名や絵柄の語が混ざっていたら warn
   - 【逆位置の説明の正統性】逆位置の読みが登録された意味（抽選ブロックの逆位置欄）のどれにも当たらず、その場で作った説明（「内側で静かに崩れ始めている」等）なら fail。何が免れた／長引いていたのかを視聴者の状況に当てはめているかを見る
   - 【平熱】導入・CTA・理想の未来に、擬音・感嘆符つきセリフ・口語の縮約・「ますからね」等の温度の目印が無く、正しいが冷めた文なら fail。段落ごとに1つ入れる
   - 【性質の肯定は前半で】「あなたは本当は感じやすくて優しい人」等の性質の肯定は2〜3枚目に置く。結びで初めて出てきたら warn（唐突）
   - 【条件節の重ね・成立しない述語】一文に「〜なら」「〜前に」「〜とき」等の条件・時間の節が2つ以上重なっている、または「知っておける」「備えが間に合う」「一歩を知る」のように人が口にしない述語・動詞と目的語の組み合わせがあれば fail（該当文を引用し、役割だけを普通の言葉で言い直した案を提示）
   - 【倒置の禁止】「〜してください。〇〇を。」「〜と言っています。〜、と。」のように、動詞の後に目的語・引用内容を置いた倒置があれば fail（該当文を引用し、目的語・引用を動詞の前に置いた書き換えを提示）
   - 【言い当てが丁寧な問いかけか】問いかけ（「〜ませんか？」）の直後に、常体・体言止めの例が2文以上羅列されている箇所があれば fail（該当文を引用し、「〜していませんでしたか」型への書き換えを提示）
   - 【比喩が日常の言い方か】中心メタファーを物理的に操作するような普段言わない表現（「糸を握る手が緩む」「糸の感触」「糸を握り直す」等）があれば fail（該当文を引用し、連想しやすい言い方を提示）
   - 【コンセプト語のフル表記】「ご縁の糸」等のコンセプト語が略称（「糸」）だけで続き、何の話か分からなくなる箇所があれば warn。カード冒頭・結論・CTAでフル表記に戻っているかを判定
   - 【文脈の接続】直前の文と無関係な話題が「そして」「だから」「でも」で繋がれている箇所、段落末と次段落頭が繋がらない箇所があれば warn（該当文を引用し、橋渡しの一文を提示）
   - 【AI臭い言い回し】論理的に正しいが人が口にしない構文（「一度あなたの毎日の中にいて、今は離れてしまった人」「〜である可能性」「〜にすぎなくて」等）があれば warn（該当文と自然な言い換えを提示）
   - 【深掘りの口調と長さ】悩みの深掘り（コールドリーディング）が「語り」になっているか。電車の窓に映る顔・改札・カレンダーの余白・玄関のドアのような情景描写を
     小説のように連ねている段落があれば fail（該当文を引用）。深掘り全体（言い当て開始〜労い・肯定まで）が700字を超えていれば warn、900字を超えていれば fail
   - 【絵柄照合（必達・厳格）】【開示カードの公式絵柄】が与えられた場合、各カードのパートで語られている視覚的な主張（人物・物・色・背景・向き・視線・表情・動作）を
     1つ残らず列挙し、公式絵柄の記載にあるかを1つずつ照合する。記載に無い主張が1つでもあれば fail（カード名と該当文を引用）。
     「伏し目がち」「微笑んでいる」「背を向けている」等の視線・表情・向きは、記載が無ければ必ず捏造として扱う（メタファーに合わせた作文を見逃さない）
   - 【抽選照合（【抽選指定】が与えられた場合・必達）】指定された型（仮想敵／3枚目の常識破壊の型／4枚目アドバイスの型／軽CTAの型／コメントCTAの型／
     終盤の理由づけ／対比の比喩／常連化の一言／希少性の型／社会的証明の型 等）が本文で守られているかを1つずつ照合する。
     指定と違う型・デフォルトの定型に戻っているものがあれば fail（どの指定が無視されたかを列挙）。「今回は使わない」とされた型を使っていても fail

H. プロのマーケター視点での総合評価(離脱防止 × リストイン)
   現役のプロマーケターとして、この台本を読み上げたら視聴者は最後まで離脱せずにリストイン(LINE登録)するか。
   - 冒頭15秒のフックの強度(初期離脱の主因)
   - 中盤(50%地点)の離脱対策(オープンループの仕込み・パターン破壊)
   - クライマックスの確信度
   - LINE登録への動機の自然さと強さ
   - 全体として「これは登録するしかない」と思わせる流れになっているか
   - 【占い師の人となり】説明と予言だけで終わっていないか。占い師自身の感情（嬉しい・痛い・心配）や、画面の向こうの人への願い（あなたには◯◯してほしい）が
     一人称で2〜3箇所あるか（本編1＋終盤のLINE誘導1が必須）。無ければ fail、1箇所なら warn。4箇所以上や抽象語だけの願い（幸せになってほしい）は warn
   - 熱量: 「特別な仕込みがあります」のような無機質・事務的な言い回しや、当たり障りのない定型文が目立つ場合は warn（セールス生講話の温度感が正）
   pass: 強い離脱防止 + 確度の高いリストイン期待
   warn: 一部弱点はあるが許容範囲
   fail: 構造的欠陥で離脱率高い or 登録動機弱い

【出力JSONフォーマット - これ以外何も出力しない】
{
  "categories": [
    {
      "name": "A. 元ネタの伸び要素の継承",
      "passed": true,
      "items": [
        {
          "name": "項目名（短く）",
          "status": "pass" | "warn" | "fail",
          "comment": "具体的な評価内容（該当箇所引用）",
          "suggestion": "改善案（warn/failのみ）",
          "quote": "該当行の引用（台本の文をそのまま。1〜2文。warn/failのみ）",
          "rule": "根拠（ルール名か観点を1文。warn/failのみ）",
          "scope": "局所 | 書き直し（warn/failのみ。下の【票の形式】参照）",
          "fix": "直し例（scope=局所のときだけ1文。書き直しのときは空）"
        }
      ]
    },
    { "name": "B. 台本ルール外のオリジナル混入", "passed": ..., "items": [...] },
    { "name": "C. 文字数(報告のみ)", "passed": true, "items": [実測文字数のpass 1件のみ] },
    { "name": "D. CTAロジックの自然な連結", "passed": ..., "items": [...] },
    { "name": "E. LINE無料鑑定CTAの強度", "passed": ..., "items": [...] },
    { "name": "F. 同じ内容の重複", "passed": ..., "items": [...] },
    { "name": "G. 内容の矛盾", "passed": ..., "items": [...] },
    { "name": "H. プロマーケター総合評価", "passed": ..., "items": [...] },
    { "name": "I. タイトル・テーマ整合", "passed": ..., "items": [...] },
    { "name": "J. ヒーリングパートの変化設計", "passed": ..., "items": [...] }
  ],
  "comparison": [
    {
      "element": "ハマり要素名（例: 選民訴求 / 離脱防止 / ファン化(共感深掘り) / 理想の未来 / 最悪の未来(恐怖) / 信頼獲得(権威性) / 競合排除 / 予祝コメント / 体験談の具体金額 / 成功率の数値フック など）",
      "source": "元ネタ台本での充足度。「◎」「○」「△」「×」のいずれか + 短い補足（例: 「◎（圧倒的）」「○（強め）」「×」）",
      "generated": "生成台本での充足度。同じく ◎/○/△/× + 短い補足（例: 「◎（社家100年/20年10000人）」「△」「×」）",
      "verdict": "good" | "warn" | "bad",
      "note": "評価コメント（例: 「ここが弱い」「きん婆の強み」「もう一段強められる」。良ければ空でも可）"
    }
  ],
  "overallScore": 7.5,
  "topPriority": "最優先で直すべき事項を1〜2文で"
}

passed は items 全部が "pass" のときのみ true。

【comparison（元ネタ比較マトリクス）の作り方 - 必須出力】
- 元ネタ台本(参考にした動画の台本)と、いま評価している生成台本を、ハマり要素ごとに横並びで採点する表。
- 行(element)は最低でも以下を含める:
  選民訴求 / 離脱防止 / ファン化(共感深掘り) / 理想の未来 / 最悪の未来(恐怖) /
  信頼獲得(権威性) / 競合排除 / コメントCTA / 体験談の具体金額 / 成功率の数値フック
  ※元ネタやチャンネルの特性に応じて要素を増やしてよい。
- source(元ネタ)と generated(生成台本)はそれぞれ ◎(圧倒的)/○(あり)/△(弱い)/×(なし) で採点し、簡潔な補足を付ける。
- 「コメントCTA」の行は【指定の型（宣言型/予祝型等）として、語形とコンセプト語が成立しているか】を基準に採点する。願望形は △以下。宣言型の未来形（「受け取ります」等）は正当として扱う。
- verdict は generated 側の評価に基づく:
  ・generated が ◎ or ○ で十分 → "good"
  ・generated が △ で要改善 → "warn"
  ・generated が × で欠落、または元ネタにあったのに生成で抜けた → "bad"
- note には「ここが弱い」「○○の強み」「もう一段強められる」等、一目でわかる短評を入れる。
- 元ネタ情報が与えられていない場合は generated 側のみ採点し、source は "—" とする。

【warnの定義（乱発防止・必達）】
- warn は「直せば確実に良くなる客観的な問題」だけに付ける（ルール違反・矛盾・欠落・事実誤り）。
- 文体の好み・「もう一段強化できる」「圧縮するとより締まる」等の改善余地は warn にしない。
  それらは comparison の note か、pass 項目のコメントに短く書くに留める。
- 指摘ゼロを無理に避けない。問題が無いカテゴリは堂々と全 pass にしてよい。毎回何かを指摘する必要はない。

【failの定義（必達）】
- fail を付けるのは次の6種類だけ: ①日本語が通らない ②回りくどすぎて理解できない ③言うべき内容（役割・口コミ・時期・未知数・案内 等）の欠落 ④内容の矛盾 ⑤構成ルールからの深刻な逸脱（役割の順番・最後のカードが理想の未来でない・アドバイスが複数 等） ⑥カードの読み間違い（正統な意味・向き・絵柄に無い要素）
- 回数の上限（言い当て・問いかけ・口コミ・対比・時期）、文体の偏り、位置の軽微なズレ、改善余地は warn にする

【合格基準】
- fail が1つも無い台本は「提出可能な品質」である。warn のみの場合、overallScore は 8.0 以上を付けること。
- topPriority は fail がある場合のみ修正指示を書く。fail が無い場合は「提出基準クリア。warnは任意改善」の趣旨を書き、追加の修正を要求しない。

【overallScore の算出方針】
- 最重視: H(プロマーケター総合) と E(LINE鑑定CTA強度) と K(一本線)
- 次に重視: A(元ネタ要素継承), D(CTAロジック), G(矛盾), I(タイトル・テーマ整合)
- 中程度: B(オリジナル混入), F(重複)
- C(文字数)はスコアに含めない（常にpass・報告のみ）
- 「H/E/A/D/G/K のいずれかが fail」なら overallScore は 5 以下になる
- 全カテゴリ pass なら 9 以上
- 細かいフォーマット問題だけで 7 を割らない

【出力量の制約 - 必ず厳守（応答が長すぎるとタイムアウトする）】
- 各カテゴリの items は「warn / fail の項目を優先」して列挙する。pass の項目は最大2件まで、comment も「問題なし」程度に短く。
- 各 item の comment は要点のみ、最大60字。長い原文引用はしない（該当箇所は短い抜粋のみ）。
- suggestion は warn / fail の項目だけ、1文・最大50字。
- 【票の形式】指摘は「直さず返す」。warn/fail の項目には quote（該当行の引用）と rule（根拠1文）を必ず付ける。
  scope は、表記・一文の差し替えで直るものだけ「局所」。流れ・層（誰向けか）・温度・構成・導線の順番・元台本の上手さの欠落は「書き直し」にし、fix には文を書かず「何を変えるか」を1行で書く（部分修正で直させない）。
- comparison の source / generated の補足は最大15字、note は最大12字。
- 全体としてコンパクトな応答を保つこと。冗長な説明は不要。`;

function buildUserPrompt(p: {
  script: string;
  title: string;
  profile?: ChannelProfile;
  preset?: ScriptRulePreset;
  winningPatterns?: WinningPatterns;
  referenceAnalyses: RefAnalysis[];
  previousSummary?: string;
  essence?: ScriptEssence | null;
  genre?: string;
  drawSpec?: string;
  cardPlan?: CardPlan | null;
  stealPlan?: StealPlan | null;
  ctaExamples?: CtaExample[] | null;
}): string {
  const lines: string[] = [];
  lines.push("【チェック対象の生成台本】");
  lines.push(`現在日時(日本時間): ${new Date().toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" })}`);
  lines.push(`タイトル: ${p.title || "(未設定)"}`);
  const scriptLen = p.script.replace(/\s/g, "").length;
  lines.push(`文字数(概算): ${scriptLen}`);
  {
    // 主軸元ネタ（最多再生）の文字数をサーバーで実測し、±500字ルールの判定材料にする
    const withTr = p.referenceAnalyses.filter((a) => a.transcript);
    if (withTr.length > 0) {
      const primary = withTr.reduce((m, a) => ((a.views || 0) > (m.views || 0) ? a : m), withTr[0]);
      const refLen = (primary.transcript || "").replace(/\s/g, "").length;
      lines.push(`元ネタ(主軸)文字数(実測): ${refLen} / 生成台本との差: ${Math.abs(scriptLen - refLen)}字`);
    }
  }
  if (p.genre) {
    lines.push(`ジャンル: ${p.genre === "love" ? "恋愛" : p.genre === "money" ? "金運" : p.genre === "relationship" ? "人間関係" : p.genre === "general" ? "総合運" : p.genre}`);
  }
  if (p.essence) {
    lines.push("");
    lines.push(formatEssenceForPrompt(p.essence, "元ネタ"));
    lines.push("※上の「必ず反映する要素」の各項目が本文に反映されているかを M. で1つずつ判定すること");
  }
  if (p.ctaExamples && p.ctaExamples.length) {
    lines.push("");
    lines.push(formatCtaExamplesForPrompt(p.ctaExamples));
    lines.push("※本台本のグッドボタン・登録の意味づけが、上の実例のどれかの理屈に基づいているか（自作の理屈になっていないか）を M. で判定すること");
  }
  if (p.stealPlan && p.stealPlan.strengths?.length) {
    lines.push("");
    lines.push(formatStealPlanForPrompt(p.stealPlan, { forQc: true }));
    lines.push("※上の「上手さ」各項目の反映・感情の曲線・余白の回収を M. で判定すること");
  }
  if (p.cardPlan?.slots?.length) {
    lines.push("");
    lines.push(formatCardPlanForPrompt(p.cardPlan));
    lines.push("※枚数・順番・役割（追加カードの中身を含む）がこの設計表どおりかを G.（枚数）と M.（予告・本質）で判定する");
  }
  if (p.drawSpec) {
    lines.push("");
    lines.push("【抽選指定（この台本の生成時にサーバーが割り当てた型。M. の抽選照合に使う）】");
    lines.push(p.drawSpec.slice(0, 7000));
  }
  {
    const rv = countCardReveals(p.script);
    if (rv.cards.length) {
      lines.push("");
      lines.push("【開示カードの公式絵柄（絵柄照合用・この記載以外の視覚要素は捏造）】");
      for (const name of rv.cards) lines.push(`- ${name}: ${getCardImagery(name) || "（記載なし）"}`);
    }
  }
  if (p.previousSummary) {
    lines.push("");
    lines.push("【前回のチェック結果（これは修正後の再チェックです。差分再評価モードで採点すること）】");
    lines.push(p.previousSummary);
    lines.push("差分再評価の原則:");
    lines.push("1. 前回 pass だった観点は、明確な悪化が無い限り pass を維持する（新しい粗探しをしない）");
    lines.push("2. 前回の warn/fail が解消されているかの確認を最優先する。解消されていれば必ず pass に上げ、スコアを上げる");
    lines.push("3. 新規の指摘は「fail級の明確な問題」のみ追加してよい。好み・圧縮・強化提案の新規 warn は出さない");
  }
  lines.push("");
  lines.push("--- 台本本文 ---");
  lines.push(p.script);
  lines.push("--- ここまで ---");
  lines.push("");

  if (p.profile) {
    lines.push("【チャンネルプロフィール】");
    if (p.profile.channelName) lines.push(`名前: ${p.profile.channelName}`);
    if (p.profile.concept) lines.push(`コンセプト: ${p.profile.concept}`);
    if (p.profile.commonRules) {
      lines.push("共通ルール:");
      lines.push(p.profile.commonRules);
    }
    if (p.profile.ngExpressions) {
      lines.push("NG表現:");
      lines.push(p.profile.ngExpressions);
    }
    lines.push("");
  }

  if (p.preset) {
    lines.push("【カテゴリ別プリセット】");
    if (p.preset.name) lines.push(`名前: ${p.preset.name}`);
    if (p.preset.rules) lines.push(`ルール: ${p.preset.rules}`);
    if (p.preset.hookPattern) lines.push(`期待されるフック: ${p.preset.hookPattern}`);
    if (p.preset.ctaPattern) lines.push(`期待されるCTA: ${p.preset.ctaPattern}`);
    if (p.preset.targetWordCount) lines.push(`目標文字数: ${p.preset.targetWordCount}`);
    lines.push("");
  }

  if (p.winningPatterns) {
    lines.push("【チャンネルの勝ちパターン】");
    if (p.winningPatterns.bestHookPattern) lines.push(`勝ちフックパターン: ${p.winningPatterns.bestHookPattern}`);
    if (p.winningPatterns.bestStructure) lines.push(`勝ち構成: ${p.winningPatterns.bestStructure}`);
    if (p.winningPatterns.bestDuration) lines.push(`最適長さ: ${p.winningPatterns.bestDuration}`);
    if (p.winningPatterns.avoidPatterns?.length) lines.push(`避けるパターン: ${p.winningPatterns.avoidPatterns.join(" / ")}`);
    lines.push("");
  }

  if (p.referenceAnalyses.length > 0) {
    lines.push("【参考にした元ネタ動画】");
    p.referenceAnalyses.forEach((a, i) => {
      lines.push(`--- 元ネタ${i + 1} ---`);
      lines.push(`タイトル: ${a.videoTitle || "(不明)"}`);
      lines.push(`再生数: ${a.views ? a.views.toLocaleString() + "回" : "不明"}`);
      if (a.analysisResult) {
        try {
          const ar = a.analysisResult as Record<string, unknown>;
          const summary = (ar.summary as string) || "";
          const overallPattern = (ar.overallPattern as string) || "";
          const hooks = (ar.hooks as string[]) || [];
          const ctas = (ar.ctas as string[]) || [];
          const appealPoints = (ar.appealPoints as string[]) || [];
          const growthFactors = (ar.growthFactors as string[]) || [];
          const targetEmotion = (ar.targetEmotion as string) || "";
          if (summary) lines.push(`概要: ${summary}`);
          if (overallPattern) lines.push(`構成パターン: ${overallPattern}`);
          if (hooks.length) lines.push(`フック: ${hooks.join(" / ")}`);
          if (ctas.length) lines.push(`CTA: ${ctas.join(" / ")}`);
          if (appealPoints.length) lines.push(`訴求ポイント: ${appealPoints.join(" / ")}`);
          if (growthFactors.length) lines.push(`伸びた要因: ${growthFactors.join(" / ")}`);
          if (targetEmotion) lines.push(`ターゲット感情: ${targetEmotion}`);
        } catch { /* ignore */ }
      }
      if (a.transcript) {
        lines.push(`元ネタ台本(冒頭1500字):`);
        lines.push(a.transcript.substring(0, 1500));
      }
      lines.push("");
    });
  }

  lines.push("上記のデータを根拠に、台本を5観点で評価してください。指定したJSONフォーマットのみで回答してください。");
  return lines.join("\n");
}

function parseJSON(text: string): Record<string, unknown> | null {
  try { return JSON.parse(text.trim()); } catch {}
  const cleaned = text.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();
  try { return JSON.parse(cleaned); } catch {}
  // 最初の { から最後の } までを抜き出す
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch {}
  }
  return null;
}

async function callModelJson(aiApiKey: string, userPrompt: string, aiModel: string, systemPrompt: string): Promise<string> {
  const r = await callAi(aiApiKey, aiModel, userPrompt + "\n\nJSONのみ出力してください。{ から始めてください。", { maxTokens: 8000, system: systemPrompt, jsonMode: true });
  if (r.error) throw new Error(r.error);
  return r.text;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { script, title, profile, preset, winningPatterns, referenceAnalyses, aiApiKey, previousSummary, essence, genre, drawSpec, recentScripts, cardPlan, targetChars, minChars, techniques, patterns } = body as {
      script: string;
      title: string;
      profile?: ChannelProfile;
      preset?: ScriptRulePreset;
      winningPatterns?: WinningPatterns;
      referenceAnalyses?: RefAnalysis[];
      aiApiKey: string;
      previousSummary?: string;
      essence?: ScriptEssence | null;
      genre?: string;
      drawSpec?: string;
      recentScripts?: string[];
      cardPlan?: CardPlan | null;
      stealPlan?: StealPlan | null;
      ctaExamples?: CtaExample[] | null;
      targetChars?: number;
      minChars?: number;
      // カードを引いたときに抽選した型（設計表の techniques）と、選択中の登録パターン。反映を構造化判定する
      techniques?: { bankId: string; label: string; short: string; item: string }[];
      patterns?: { id: string; title: string; category: string; content: string }[];
    };

    if (!aiApiKey) return NextResponse.json({ error: "AI APIキーを設定してください" }, { status: 400 });
    if (!script?.trim()) return NextResponse.json({ error: "台本がありません" }, { status: 400 });

    let userPrompt = buildUserPrompt({
      script,
      title: title || "",
      profile,
      preset,
      winningPatterns,
      referenceAnalyses: referenceAnalyses || [],
      previousSummary,
      essence: essence || null,
      genre,
      drawSpec,
      cardPlan: cardPlan || null,
      stealPlan: (body as { stealPlan?: StealPlan | null }).stealPlan || null,
      ctaExamples: (body as { ctaExamples?: CtaExample[] | null }).ctaExamples || null,
    });
    // 元ネタ準拠モード: テンプレ構成に従っていないこと自体は指摘対象から外す
    if ((body as { structureMode?: string }).structureMode === "reference") {
      userPrompt += referenceModeQcNote();
    }

    const aiModel = normalizeAiModel((body as { aiModel?: string }).aiModel);
    // タロットは目標6,000〜8,000字（下限6,000・上限9,000）のため、文字数カテゴリの基準を差し替える（合否は機械判定側）
    const isTarot = (body as { style?: string }).style === "tarot";
    const systemPrompt = isTarot
      ? SYSTEM_PROMPT
          .split("5000字").join("6000字")
          .replace("5001〜5500字", "6001〜6600字")
          .replace("5500字超", "6600字超")
      : SYSTEM_PROMPT;
    // 指定の型・登録パターンの反映チェック（本体の採点と並行して走らせる）
    const specs: TechniqueSpec[] = [
      ...(Array.isArray(techniques) ? techniques : []).filter((tq) => tq && tq.item).map((tq, i) => ({ id: `t${i + 1}`, kind: "technique" as const, label: String(tq.label || tq.bankId), short: String(tq.short || "").slice(0, 40), text: String(tq.item), required: REQUIRED_BANKS.has(String(tq.bankId)) })),
      ...(Array.isArray(patterns) ? patterns : []).filter((p) => p && p.content).map((p, i) => ({ id: `p${i + 1}`, kind: "pattern" as const, label: String(p.category || "登録パターン"), short: String(p.title || "").slice(0, 40), text: String(p.content), required: true })),
    ];
    const techniqueSystem = "あなたは厳格な台本校閲者です。指定ごとに台本への反映を判定し、JSONのみで回答します。";
    const techniquePromise: Promise<string> = specs.length > 0
      ? callModelJson(aiApiKey, buildTechniqueCheckPrompt(script, specs), aiModel, techniqueSystem).catch(() => "")
      : Promise.resolve("");
    const [raw, techniqueRaw] = await Promise.all([
      callModelJson(aiApiKey, userPrompt, aiModel, systemPrompt),
      techniquePromise,
    ]);
    const parsed = parseJSON(raw);
    if (!parsed) {
      return NextResponse.json({ error: "AI応答の解析に失敗しました", raw }, { status: 500 });
    }
    // 機械判定（定型文・前回台本との同一文・漢数字）をカテゴリとして合成。fail があればスコア上限を 6.5 にして「提出基準クリア」にさせない
    const revealed = countCardReveals(script);
    const mech = runMechanicalChecks(script, recentScripts, { revealed, drawSpec, imagery: revealed.cards.map((name) => ({ name, img: getCardImagery(name) })), rules: (body as { rules?: string }).rules });
    // 添削で登録された禁止表現（サーバー保存）
    mech.push(...scanCustomBans(script, await loadCustomBans().catch(() => [])));
    // 丸パクリ判定: 元台本（参考動画の書き起こし）の文がそのまま残っていないか
    mech.push(...scanSourceCopy(script, (referenceAnalyses || []).map((a: RefAnalysis) => a.transcript || "").filter(Boolean)));
    // 文字数（機械判定）: 最低文字数未満、または目標の80%未満は fail
    {
      const len = script.replace(/\s/g, "").length;
      const minC = typeof minChars === "number" && minChars > 0 ? minChars : 0;
      const tgt = typeof targetChars === "number" && targetChars > 0 ? targetChars : 0;
      if (minC && len < minC) {
        mech.push({ name: `文字数不足（最低${minC.toLocaleString()}字）`, status: "fail", comment: `実測${len.toLocaleString()}字。最低${minC.toLocaleString()}字に届いていません`, suggestion: "台本出力の「🪄 AIが判断して加筆（自動）」で目標まで増筆する（水増しではなく具体シーン・感情のディテール・理由づけで厚くする）" });
      } else if (minC && len > 9000) {
        // タロットの上限: 9,000字を超えたら fail（元ネタが長くても超えない設計）
        mech.push({ name: "文字数超過（上限9,000字）", status: "fail", comment: `実測${len.toLocaleString()}字。タロット台本は9,000字を超えない設計です（目標6,000〜8,000字）`, suggestion: "同じ主張の繰り返し・説明の重複・比喩の長い段落を削り、8,000字台に収める" });
      } else if (tgt && len < Math.ceil(tgt * 0.8)) {
        mech.push({ name: `文字数が目標の80%未満（目標${tgt.toLocaleString()}字）`, status: "fail", comment: `実測${len.toLocaleString()}字（目標の${Math.round((len / tgt) * 100)}%）。大幅に不足しています`, suggestion: "台本出力の「🪄 AIが判断して加筆（自動）」で目標まで増筆する" });
      }
    }
    if (mech.length > 0) {
      const cats = Array.isArray(parsed.categories) ? (parsed.categories as Record<string, unknown>[]) : [];
      const hasFail = mech.some((it) => it.status === "fail");
      cats.push({ name: "L. 機械判定（定型文・前回台本との重複・表記）", passed: !hasFail, items: mech });
      parsed.categories = cats;
      if (hasFail) {
        const score = Number(parsed.overallScore) || 0;
        parsed.overallScore = Math.min(score, 6.5);
        const names = mech.filter((it) => it.status === "fail").map((it) => it.name).join("／");
        parsed.topPriority = `【機械判定でfail】${names}。` + String(parsed.topPriority || "");
      }
    }
    // M. 指定の型・登録パターンの反映（構造化判定＋引用の機械照合）
    if (specs.length > 0) {
      const verdicts = techniqueRaw ? parseTechniqueVerdicts(techniqueRaw) : [];
      const items = verdicts.length > 0
        ? buildTechniqueItems(specs, verdicts, script)
        : [{ name: "指定の型の反映チェック", status: "warn" as const, comment: "反映チェックのAI応答が得られませんでした（要目視）。もう一度品質チェックを実行してください" }];
      const cats = Array.isArray(parsed.categories) ? (parsed.categories as Record<string, unknown>[]) : [];
      const hasFail = items.some((it) => it.status === "fail");
      cats.push({ name: "M. 指定の型・登録パターンの反映（カードを引いたときの抽選どおりか）", passed: !hasFail, items });
      parsed.categories = cats;
      if (hasFail) {
        const score = Number(parsed.overallScore) || 0;
        parsed.overallScore = Math.min(score, 6.5);
        const names = items.filter((it) => it.status === "fail").map((it) => it.name.replace(/^(型|登録パターン): /, "")).join("／");
        parsed.topPriority = `【指定の型が未反映】${names}。` + String(parsed.topPriority || "");
      }
    }
    // 票の形式に揃える（係・必須/任意・局所/書き直し）。AIが付けなかった欄は項目名とカテゴリから補う
    if (Array.isArray(parsed.categories)) parsed.categories = annotateCategories(parsed.categories as QualityCheckCategory[]);
    return NextResponse.json(parsed);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "品質チェックに失敗しました";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

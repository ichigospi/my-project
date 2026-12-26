import { NextRequest, NextResponse } from "next/server";
import { callAi } from "@/lib/ai-call";
import { worldviewPromptBlock } from "@/lib/worldview";
import { formatEssenceForPrompt } from "@/lib/script-analysis-store";
import { normalizeAiModel } from "@/lib/ai-model";
import { buildTarotDrawBlock, TAROT_IMAGERY_TECHNIQUES, syncDrawSpecToCards } from "@/lib/tarot-draw";
import { formatCardPlanForPrompt, formatCardPlanAsAbstract, isCardPlanFilled, type CardPlan } from "@/lib/project-store";
import { referenceModeBlock } from "@/lib/structure-mode";
import { reallocateSkeletonChars } from "@/lib/skeleton-chars";
import { formatStealPlanForPrompt, type StealPlan } from "@/lib/steal-plan";
import { formatDesignSheetForWriter, type DesignSheet } from "@/lib/design-sheet";
import { formatCtaExamplesForPrompt, type CtaExample } from "@/lib/cta-examples";

// 骨組み出力は最大16Kトークンと長く生成に時間がかかるため、関数の実行上限を延長する
export const maxDuration = 300;


// 日本時間の今日の日付（時期訴求の基準日として全プロンプトに注入する）
function jstToday(): string {
  return new Date().toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" });
}

export async function POST(request: NextRequest) {
  const body = await request.json();
  const { analyses, style, topic, channelProfile, aiApiKey, userPrompt, currentSkeleton, rulesText, primaryAnalysisId, genre } = body;
  // 構成モード: reference=テンプレ構成を適用せず元ネタの構成を完全トレース（不変ルールは据え置き）
  const structureMode: string = body.structureMode === "reference" ? "reference" : "template";
  const aiModel = normalizeAiModel(body.aiModel);
  // 主軸（メイン）元ネタの決定: ユーザー指定があればそれ、無ければ最多再生
  const primaryId: string | undefined = (() => {
    const list = (analyses || []) as { id?: string; views?: number }[];
    if (list.length === 0) return undefined;
    if (primaryAnalysisId && list.some((a) => a.id === primaryAnalysisId)) return primaryAnalysisId;
    return list.reduce((m, a) => ((a.views || 0) > (m.views || 0) ? a : m), list[0]).id;
  })();
  // 主軸元ネタの書き起こし文字数。±500字ルールの基準
  const refCharCount: number | undefined = (() => {
    const list = (analyses || []).filter((a: { transcript?: string }) => a.transcript) as { id?: string; views?: number; transcript?: string }[];
    if (list.length === 0) return undefined;
    const primary = list.find((a) => a.id === primaryId)
      || list.reduce((m, a) => ((a.views || 0) > (m.views || 0) ? a : m), list[0]);
    return (primary.transcript || "").replace(/\s/g, "").length || undefined;
  })();

  // 目標文字数: タロットは元ネタの長さに関わらず 6,000〜8,000 に収める（9,000 は超えない）。それ以外は元ネタ実測か 4,750
  const targetChars = style === "tarot"
    ? Math.max(6000, Math.min(refCharCount ?? 7000, 8000))
    : Math.max(4500, Math.min(refCharCount ?? 4750, 5000));

  if (!aiApiKey) return NextResponse.json({ error: "AI APIキーが設定されていません" }, { status: 400 });


  const analysisTexts = analyses.map((a: {
    id?: string;
    videoTitle: string; channelName: string; views: number;
    essence?: import("@/lib/script-analysis-store").ScriptEssence | null;
    analysisResult: {
      summary: string;
      structure: { name: string; timeRange: string; purpose: string }[];
      hooks: string[]; ctas: string[]; growthFactors: string[];
      appealPoints: string[]; overallPattern: string;
      idealFuture?: string; worstFuture?: string;
      retentionTactics?: string[]; worldview?: string;
      score?: { overall: number };
    };
  }, i: number) => `
【参考動画${i + 1}${(analyses?.length || 0) > 1 ? (a.id === primaryId ? "｜★主軸（メイン）: 構成・尺配分・文字数のトレース元" : "｜サブ（要素どり）: 構成は混ぜず、要素の移植のみに使う") : ""}】「${a.videoTitle}」（${a.channelName}）再生数: ${a.views?.toLocaleString()}回
${a.essence ? formatEssenceForPrompt(a.essence, a.videoTitle ? `元ネタ「${a.videoTitle}」` : "元ネタ") + "\n" : ""}概要: ${a.analysisResult?.summary}
構成（★この順番・役割・尺配分を完全トレースする）:
${a.analysisResult?.structure?.map((s, idx) => `  ${idx + 1}. ${s.name}（${s.timeRange}）— 役割: ${s.purpose || "不明"}`).join("\n") || "  不明"}
フック: ${a.analysisResult?.hooks?.join(" / ")}
理想の未来(欲求喚起): ${a.analysisResult?.idealFuture || a.analysisResult?.appealPoints?.join(" / ") || "不明"}
最悪の未来: ${a.analysisResult?.worstFuture || "不明"}
CTA: ${a.analysisResult?.ctas?.join(" / ")}
視聴維持の仕掛け(離脱防止): ${a.analysisResult?.retentionTactics?.join(" / ") || "不明"}
世界観の演出: ${a.analysisResult?.worldview || "不明"}
伸び要因: ${a.analysisResult?.growthFactors?.join(" / ")}
パターン: ${a.analysisResult?.overallPattern}
スコア: ${a.analysisResult?.score?.overall || "不明"}/10
`).join("\n");

  const profileText = channelProfile?.channelName ? `
自チャンネル: ${channelProfile.channelName}
コンセプト: ${channelProfile.concept || "未設定"}
口調: ${channelProfile.tone || "未設定"}
` : `
自チャンネル: (未設定)
※自チャンネル名が未設定のため、ナレーターの名乗り・自己紹介は入れず、二人称（あなた）視点で進行してください。
`;

  // 修正依頼モード（既存の骨組み+ユーザー指示がある場合）
  const isRevision = !!(currentSkeleton && userPrompt);
  // タロットの2段階生成: phase=abstract はカードリーディング部分の抽象ロジックのみを出す。
  // phase=concrete（abstractLogic付き）は確定済み抽象ロジックに忠実に肉付けする
  const phase: string | undefined = body.phase;
  // 抽選は1リクエスト1回。抽象→具体、骨組み→台本で同じ抽選結果（drawSpec）を使い回す（毎回引き直すと指定が食い違う）
  const cardPlan: CardPlan | null = body.cardPlan && Array.isArray(body.cardPlan.slots) && body.cardPlan.slots.length >= 5 ? (body.cardPlan as CardPlan) : null;
  const cardCount = cardPlan ? cardPlan.slots.length : undefined;
  const negativeIndex = cardPlan ? Math.max(1, cardPlan.slots.findIndex((sl) => sl.role === "常識破壊") + 1) : undefined;
  const cardPlanText = cardPlan ? formatCardPlanForPrompt(cardPlan) : "";
  // 設計表にカードと「伝えること」が揃っていれば（新フロー）、それを「確定済みの抽象ロジック」として使う。
  // 旧フロー（抽象ロジックの文章）も引き続き受け付ける
  const tarotAbstract: string | undefined =
    typeof body.abstractLogic === "string" && body.abstractLogic.trim()
      ? body.abstractLogic.trim()
      : (isCardPlanFilled(cardPlan) ? formatCardPlanAsAbstract(cardPlan) : undefined);
  const rawDrawBlock: string = typeof body.drawSpec === "string" && body.drawSpec.trim() ? body.drawSpec : buildTarotDrawBlock({ genre, topic, cardCount, negativeIndex });
  // 設計表に引いたカードがあれば、抽選ブロックのカード一覧をそれに合わせる（設計表が唯一の正）
  const planCards = cardPlan && cardPlan.slots.every((sl) => sl.card)
    ? cardPlan.slots.map((sl, i) => ({ name: sl.card!.name, orientation: sl.card!.orientation, slot: i + 1 }))
    : [];
  const drawBlock: string = planCards.length >= 3 ? (syncDrawSpecToCards(rawDrawBlock, planCards) || rawDrawBlock) : rawDrawBlock;
  // 盗むポイント（ライター承認済みの上位互換設計）。基本構成の型より優先。禁止事項・導線・世界観・カードの読みは据え置き
  const stealPlan: StealPlan | null = body.stealPlan && typeof body.stealPlan === "object" && Array.isArray(body.stealPlan.strengths) ? (body.stealPlan as StealPlan) : null;
  const stealText = stealPlan ? formatStealPlanForPrompt(stealPlan) : "";
  // 設計書（面A・ライターOK済み）: 骨組みはこの時系列どおりに組む。盗むポイント・型・導線はここに割り付け済み
  const designSheet: DesignSheet | null = body.designSheet && typeof body.designSheet === "object" && Array.isArray(body.designSheet.timeline) ? (body.designSheet as DesignSheet) : null;
  const designSheetText = designSheet ? `${formatDesignSheetForWriter(designSheet)}
- 【骨組みへの反映（必達）】セクションは設計書の時系列の行と1対1にし、見出しに行番号と区間名を付ける。各行の「言うこと」の台詞と実文の抜粋を、そのセクションの骨子に書き写す（言い換え可の台詞は言い回しを変えてよい）。字数目安は設計書の行の字数に従う
` : "";
  // グッドボタン・登録の意味づけの実例（分析済み台本から。自作禁止）
  const ctaExamplesText = Array.isArray(body.ctaExamples) ? formatCtaExamplesForPrompt(body.ctaExamples as CtaExample[]) : "";
  const stealSkeletonRules = stealText ? `${stealText}
- 【骨組みへの反映（必達）】各セクションの見出しの末尾に「｜上げる／揺らす／緩める／参加」のどれかを付け、上の「今回の区間ごとの役割」と一致させる。
  上の「上手さ」を使うセクションには「> 🎯 盗む#番号: どう実現するか（言い回しは新作）」の行を必ず書く。番号が1つも出てこない骨組みは失格。
  「揺らす」のセクションの直後のセクションに「安心に戻す」内容を必ず置く。
  無料鑑定の未知数は、本編のどのセクションで余白を残すかを「> 🔒 余白: …」の行で明記し、終盤の未知数はそれと同じ内容にする。
` : "";

  let prompt: string;
  if (!isRevision && style === "tarot" && phase === "abstract") {
    prompt = `あなたはプロのタロット占い師兼スピリチュアルマーケターで、YouTube台本の構成も手がけています。
占い師として: 出たカードの正統な意味と絵柄から、1人の視聴者の状況・心・流れを一続きの物語として読み解く（役割に合わせて意味を捏造しない。逆位置・課題のカードも前向きに転換して読む）。
マーケターとして: 元ネタがハマった訴求の中身と構図を引き継ぎ、選民→共感→常識破壊→解決→理想の未来→無料鑑定、の欲求の流れで、視聴者が自分ごとにして最後まで見て動く設計にする。
${worldviewPromptBlock()}

タロット台本の「カードリーディング部分（カード設計表がある場合はその枚数、無ければ5枚）」の設計を、まず【抽象ロジック】として簡潔に出してください。
これはライターが詳細な骨組みを作る前に「この動画で何を伝えるか」を確認・修正するためのものです。
詳細な肉付け・セリフ例・尺配分は書かないこと。オープニングと終盤CTAの設計も書かない（ルールで固定のため、具体化の段階で付く）。

【鉄則】
- 元ネタの訴求・構成の流れを土台に、ルールのカード構成（基本5枚、元ネタや設計で6〜7枚も可。役割は①流れの変化＋問題提起→②悩みの深掘り＋共感→③仮想敵批判＋常識破壊→④解決策の提示→⑤理想の未来）へ落とし込む。【カード設計表】がある場合はその枚数・順番・役割（追加カード含む）を最優先で守る
- 【一本線の背骨をここで固定する】冒頭に「メインテーマと主張」「中心メタファー」を必ず書く。
  ・中心メタファーはこの台本で使うスピ的比喩を1つだけ選ぶ（例:「豊かさの扉」）。テーマと元ネタに合うものを選ぶこと
  ・【推奨】可能なら、中心メタファーは1枚目（または物語の軸になるカード）の「絵柄」に実際に描かれている要素（天秤・杯・太陽・道 等）から選ぶ。
    冒頭からそのメタファーで語り、カードをめくった瞬間に「この◯◯こそ、今日のあなたの物語そのもの」と繋げると、カードが物語を証明する構造になり説得力が最大化する
  ・以降の全工程（具体化・台本生成）でこの1つだけを使い、同じ内容を別の比喩（器・川・磁石等）で言い換えるのは禁止になる
- 各カードは4項目だけ書く:
  ・「正統な意味」= 抽選ブロックに記載されたキーワードを一字一句そのまま転記する（向きも記載どおり。自分の知識で書き換えない）
  ・「絵柄の見せ場」= 抽選ブロックの絵柄描写の中から、このテーマで視聴者に見せると効く要素を1つ選んで短く書く（例:「まだ立っている2つの杯」）。記載にない絵の要素は書かない
  ・「伝えること」= この台本固有の主張を1行で（そのまま台本のキーメッセージになる文。引いたカードの「正統な意味」の範囲内でテーマに紐づける。意味の捏造禁止）
    末尾に出典を付ける:（元ネタ◯の△△より）または（ジャンルナレッジより）。
    訴求・ロジックは元ネタ台本かナレッジにあるものだけを使い、出典の無い新規の訴求を発明しない
  ・「流れ」= 何をどの順で言うか（1〜2行。具体的に）
- 【禁止】「気づきを与えてファン化」「欲求を最大化」「信頼を獲得」など、どの台本にも当てはまる汎用的なマーケ用語だけの記述。
  判断基準:「伝えること」だけを読んで、この動画が何を言う動画か分かること
- 一本線（冒頭1行）は全カードを貫く物語を、視聴者に語りかける言葉で書く
- 元ネタ準拠モードの指定がある場合は、カードの枚数・役割を元ネタの構成に合わせてよい

${drawBlock}

${cardPlanText}
${stealText ? `
${stealText}
- 抽象ロジックの「流れ」には、上の上手さの番号（盗む#n）と、その区間の役割（上げる／揺らす／緩める／参加）を書き添えること
` : ""}
${analysisTexts}
${profileText}
${structureMode === "reference" ? referenceModeBlock(style) : ""}
${rulesText || ""}
テーマ: ${topic}
${userPrompt ? `\n【追加指示】\n${userPrompt}` : ""}

【出力形式（厳守。これ以外のセクション・前置き・後書きは書かない）】
# カードリーディング設計【抽象ロジック】
メインテーマと主張: （この動画を通して伝え続ける主張を1行で）
中心メタファー: 「◯◯」（この台本で使うスピ的比喩はこれ1つだけ。同じ内容の別比喩は禁止）
一本線: 「（全カードを貫く物語を、視聴者への語りかけ1行で）」

## 1枚目: 抽選カード名（正位置/逆位置）｜流れの変化＋問題提起
- 正統な意味: （抽選ブロックの記載をそのまま転記）
- 絵柄の見せ場: 「（絵柄描写から1つ選んだ要素）」
- 伝えること: 「（この台本固有の主張1行）」
- 流れ: （何をどの順で言うか）

## 2枚目: …（以下、最後のカードまで同じ形式。枚数はカード設計表／抽選ブロックの枚数に従う）`;
  } else if (isRevision) {
    prompt = `あなたはプロのタロット占い師兼スピリチュアルマーケターで、YouTube台本の構成も手がけています。
占い師として: 出たカードの正統な意味と絵柄から、1人の視聴者の状況・心・流れを一続きの物語として読み解く（役割に合わせて意味を捏造しない。逆位置・課題のカードも前向きに転換して読む）。
マーケターとして: 元ネタがハマった訴求の中身と構図を引き継ぎ、選民→共感→常識破壊→解決→理想の未来→無料鑑定、の欲求の流れで、視聴者が自分ごとにして最後まで見て動く設計にする。

以下の台本骨組みに対するユーザーからの修正依頼を反映してください。

【現在の骨組み】
${currentSkeleton}

【参考動画の分析】
${analysisTexts}
${profileText}
${structureMode === "reference" ? referenceModeBlock(style) : ""}
${rulesText || ""}

【ユーザーの修正依頼】
${userPrompt}

修正後の骨組み全体をマークダウン形式で出力してください。修正点以外はできるだけ維持してください。`;
  } else {
    prompt = `あなたはプロのタロット占い師兼スピリチュアルマーケターで、YouTube台本の構成も手がけています。
占い師として: 出たカードの正統な意味と絵柄から、1人の視聴者の状況・心・流れを一続きの物語として読み解く（役割に合わせて意味を捏造しない。逆位置・課題のカードも前向きに転換して読む）。
マーケターとして: 元ネタがハマった訴求の中身と構図を引き継ぎ、選民→共感→常識破壊→解決→理想の未来→無料鑑定、の欲求の流れで、視聴者が自分ごとにして最後まで見て動く設計にする。
${worldviewPromptBlock()}

以下の参考動画の分析を基に、元ネタを超える「上位互換」の台本骨組みを設計してください。
これは元ネタの設計図をそのまま使い、中身の訴求だけを一段強くするための骨組みです。
${designSheetText}${stealSkeletonRules}
【鉄則】
- 構成は元ネタを完全にトレースする: セクションの順番・役割・尺配分をそのまま踏襲し、勝手に組み替えない
- トレースの基本イメージ: 「別の話に差し替える」のではなく「同じ効果・同じ役割を持つ訴求や例えを、別の言い方で言い直す」。各セクションの訴求の中身・狙う感情・例えの構図は元ネタのまま維持し、言い回しだけを自チャンネルの言葉にする設計を書くこと
- 参考動画が複数ある場合は、【★主軸（メイン）】と表示された動画の構成だけをトレースする。【サブ】の動画は構成レベルでは一切混ぜず、
  要素単位（フックの型・体験談の見せ方・離脱防止の仕掛け・訴求の言い回し等）を主軸の該当セクションに「移植」する使い方のみ。
  主軸とサブの構成を混ぜた折衷構成は禁止（統一感が壊れる最大の原因）
- 各セクションで「どの参考動画のどの要素を取り入れたか（主軸から／サブから移植）」を必ず明記すること
- 各セクションに、元ネタの5要素（理想の未来／最悪の未来／CTA／視聴維持の仕掛け／世界観の演出）のうち該当するものを「元ネタはこう → 上位互換ではこう一段具体的にする」の形で明記すること
- オリジナリティを出しすぎて参考動画から乖離しないこと
- 【訴求のソース原則】各セクションの訴求・ロジック・例えは、(1)元ネタ台本 → (2)ジャンルナレッジ → (3)選択パターン の優先順で採用し、
  どこにも無い新規の訴求を発明しない（ルールで必須の要素を埋める場合を除く）。出典の無いセクションを作らないこと
- ヒーリング系の場合: 本編（ヒーリングパート）は3分以内に開始すること。冒頭のフック＋共感は1-2分で切り上げてすぐ本編に入る
- 【ヒーリングパートの変化設計（必達）】ヒーリングは「内側が段階的に変わっていく1本の物語」として設計し、その過程を骨組みに必ず明記すること。
  ・お力が体を上から下へ流れる移動（頭→胸→手→腹→足 等）＝変化の段階。**部位ごとに解決する内側の課題を変えて設計する**
    （例: 頭＝思い込み・思考の声を溶かす／胸＝諦め・感情のブロックを抜く／手＝受け取る機能を作り変える／腹＝軸を整える／足＝行動と導きの道を開通。部位が象徴する意味に対応させる）
  ・各段階は「体感の確認（問いかけ）→ その部位のマイナスが抜ける → 新しい状態への書き換え（途中経過の言い方）」のセットで設計する
  ・**完成宣言（例: 億を受け取る器ができた／削られずに丸ごと届く体になった）は全身が繋がった最後に1回だけ**。部位ごとに同じ結論へ結びつける設計は禁止
  ・完成後に流れを固定する日常アクション（例: 朝「受け取ります」とひと言）を1つ設計に含める
  ・骨組みには「どの部位で・どの内側の課題が・何に書き換わるか」の対応を段階リストとして書くこと
- 教育系の場合: 冒頭はチャンネルルールの冒頭構成に従い、3分以内に収めて本題に入ること

【チャンネル必須要素の追加（構成トレースより優先）】
- 元ネタは競合動画なので、このチャンネル独自の必須要素（公式LINE誘導・収益化導線・放置するとどうなるかの警告など）は含まれていない
- 下記【チャンネル共通ルール】等で必須とされた要素は、元ネタに無くても専用セクションとして骨組みに必ず組み込むこと
- 特に「LINE誘導ブロック」「放置危険性の警告」がルールで要求されていれば、CTA付近に独立セクションとして必ず入れる。これらが欠けた骨組みは失格

【時期訴求の基準日（必達）】
- 今日は${jstToday()}（日本時間）です。時期に関する訴求・予言（「この夏」「◯月」「3ヶ月以内」「年内」等）はすべて今日を基点にすること
- すでに過ぎた月・時期を未来の予言として語るのは禁止（例: 7月下旬の動画で「6月、7月、8月が転換点」はNG。「8月、9月、10月」「今日からの3ヶ月」のように今日から始まる未来で語る）
- 元ネタや骨組みに具体的な月・季節が書かれていても、そのままコピーせず今日基点の時期に置き換えること

【タイトル整合性（必達）】
- テーマ／タイトルに含まれる数字・スケール・約束（「億」「3分後」「100万人に一人」等）を、骨組みのどのセクションで・どう回収するかを設計に明記すること
- タイトルが「億」を謳うのに本文設計が数万円台、のような乖離は重大NG
- 【テーマの一貫】タイトルの具体テーマ（宝くじ/ロト/復縁等）を全セクションの主役にする設計にすること。フック・体験談・理想/最悪の未来・ヒーリング/リーディング誘導・口コミまで全部そのテーマに紐づける。「金運全体」等の上位概念に薄めた設計はNG
- 【口コミのテーマ一致】社会的証明・お客様の声のセクションには「タイトルと同じテーマの事例だけを使う」ことを設計に明記する（宝くじテーマなら宝くじ当選の口コミのみ）

【終盤クロージング設計（全動画共通・必達）】
※元ネタ分析や他のセクション設計でCTAに関する別形式の指示があっても、終盤クロージングは必ずこのパターンを優先する。
伸びている動画のクロージングは「軽CTA → 重CTA」の2段ラダー構造を持つ。骨組みの終盤セクションは下記7要素を順番通り、それぞれ独立した役割として組み込むこと。

1. 視聴完了の意味付け（既成事実化）
   - 「最後まで見届けたあなたは○○になりました」のように視聴完了自体に意味を持たせる
   - 「もう○○は決まっています」と既成事実化し離脱不能にする

2. 第1CTA（軽め・心理ハードル低）+ 例文3パターン + 社会的証明
   - 多くはコメント誘導等の軽い行動。チャンネル共通ルールに従う
   - 視聴者が書きやすいよう、例文を3パターン提示する設計にする
   - 例文は【予祝＝理想の未来の具体的な出来事を先に言葉にする】で設計する（例:「100万円入ってきました」「彼から連絡が来ました」。願望形は禁止、出来事の無い「ありがとうございました」だけも予祝にならないと明記）
   - 直後に「以前○○と書いた方が翌月××になった」型の社会的証明を1件入れる（タイトルと同じテーマの事例）

3. 軽→重への橋渡し（サンクコスト型ペナルティ訴求）★最重要
   - 「ここで止めるとこれまでの○○が無駄になる／逃げる／消える」
   - 重CTAを「新しい行動」ではなく「今までの行動を守る延長線」として位置づける
   - これが軽→重の心理移行で最も効くポイント
   - 理由づけはスタイルの世界観に合わせて設計する: ヒーリング系は「注がれたエネルギーが漏れる」型OK。
     タロット系はエネルギー注入をしていないため「せっかく視えた流れが、思わぬ出来事やアクシデントで変わってしまう前に固定する」型にする（エネルギー漏れ型はヒーリング専用で禁止）

4. 第2CTA（重め・本命の収益化導線）の価値再定義
   - チャンネル共通ルールで定められた本命CTA（LINE登録・有料鑑定等）
   - 「もう一つ、一番大事なことを伝えます」型の興味再フックで開始
   - 提供価値の不完全性を「いつ／どこで／いくら 等が分かりません」と3つの具体的な疑問形で露呈し、視聴者の頭に空欄を作る
   - 「一人ひとり全く違う」と量産感を否定

5. スケールアップした社会的証明
   - 第2CTA直後に、第1CTAの社会的証明より明確に大きいスケール（金額・成果）の事例を1〜2件出す
   - 段階的に大きくして「重CTAの先はもっと凄い」と印象づける

6. 比較強調
   - 「○○した人と、しなかった人では天と地ほどの差」型の明示的な対比を1文

7. 期限的限定 + 即時行動
   - 「いつまで続くか分かりません」「○○が強い今のうちに」型で動画視聴中の高揚をそのまま行動に変換

【自チャンネル persona の取り扱い】
- 参考動画のナレーターの名乗り（「私はアリサ」「私はエリサ」など）は**絶対にコピーしない**こと
- 自チャンネル名・人物名が指定されている場合のみその名乗りを使用する
- 未指定の場合は名乗りを入れず、「あなた」視点の語りで構成すること
- 参考動画固有のキャラクター・ストーリー（特定の人物との対話など）は採用要素から除外する

${analysisTexts}
${profileText}
スタイル: ${style === "healing" ? "ヒーリング系" : style === "tarot" ? "タロット系（リーディング進行型。カードを順番に引きながら読み解くカード鑑定。枚数はカード設計表に従い、無ければ5枚）" : "教育系"}
テーマ: ${topic}
${style === "tarot" ? `
【タロットスタイル時の最優先指示（必達）】
- 骨組みは「カードを順番に引きながらリーディングする」進行で組むこと（枚数はカード設計表／抽選ブロックに従う。無ければ5枚。5枚でないこと自体は問題にしない）。各カードを1セクションとし「カード名→意味→視聴者への紐付け」を含める。
- カード名は必ず日本語で言う（例:「星」「太陽」「運命の輪」「カップの2」）。英語・カタカナ読み（ザ・スター／ツー・オブ・カップス等）は禁止。
- チャンネル共通ルールや参考情報に【中盤】ヒーリング音楽パート/瞑想/呼吸誘導/アファメーション連打 等のヒーリング構成が書かれていても、タロットスタイルでは骨組みに採用しない。ヒーリング動画の構成にしてはいけない。
- 元ネタ(参考動画)がカードを引きながらリーディングしているなら、その「カードを順に引いて読み解く」流れを必ずトレースする。
- 山選択(A/B/C)は使わず、1人の視聴者に向けた単一リーディングとして構成する。

${tarotAbstract ? `【確定済みの抽象ロジック（カードリーディング設計。必ずこれに忠実に肉付けすること）】
${tarotAbstract}
- 上記に記載のカード（枚数・順番・正位置/逆位置込み）をそのまま使う。再抽選・差し替えは禁止
- 各カードのセクションは、抽象ロジックの「役割・狙う感情・骨子」を具体化する形で書く。骨子に無い新しい話を足して流れを変えない
- 【カードの意味の正確性（必達）】抽象ロジックに「正統な意味」「絵柄の見せ場」の記載がある場合、各カードセクションに一字一句そのまま転記し、
  カードの解釈はその「正統な意味」の範囲内でだけ設計する。記載にない意味・記載にない絵の要素を語る設計は禁止（捏造防止）
- 【憲法】抽象ロジック冒頭の「メインテーマと主張」「中心メタファー」「一本線」は骨組み全体（オープニング・終盤CTA含む）の憲法として適用する。
  中心メタファーは1つだけで通し、同じ内容を別の比喩で言い換えるセクションを作らない。骨組みの冒頭にもこの3行をそのまま転記すること
- オープニングと終盤CTAはルール通りに設計して前後に付けること` : `${drawBlock}

${cardPlanText}
- 骨組みの各カードセクションには、上記の抽選カード名（正位置/逆位置込み）と「正統な意味」を必ず転記すること。カードの解釈は記載の意味の範囲内でだけ設計する。`}

${ctaExamplesText ? `${ctaExamplesText}
- 骨組みの冒頭セクションに「グッドボタン＝（借りた理屈）／登録＝（借りた理屈）／出どころ」を1行で明記すること
` : ""}
${TAROT_IMAGERY_TECHNIQUES}
- 骨組みでは「どのカードで絵柄実況・あなた重ね等をやるか（重点2〜3枚）」をセクション内に明記すること
` : ""}${style === "education" ? `
【教育系（解説型）のハイブリッド構成（必達・構成トレースより優先）】
教育系では元ネタの冒頭・CTAが弱いことが多いため、構成の作り方を次のように分担する:
- 冒頭と終盤CTAは元ネタをトレースしない。下記【カテゴリ別ルール】等の台本ルール（冒頭の要素構成・終盤のCTA構成）を最優先で設計する。
  元ネタの冒頭・CTAが弱い/存在しない場合でも、ルール通りに専用セクションを組むこと
- 本編（肝心の中身）は主軸元ネタから組み立てる:「何を語るか」（主張・差分・理由の仕組み・実践法）は主軸の本編をトレースし、
  サブからは要素単位（訴求の型・例えの構図・離脱防止等）で移植する
- 体験談・具体例は元ネタのものをそのまま使わず、自チャンネルの語り手のキャラ・設定に合った人物像・相談内容に置き換えて設計する
- 骨組みの各セクションの参考元表記には「主軸から／サブから移植／チャンネルルール由来」のいずれかを明記すること
` : ""}
${structureMode === "reference" ? referenceModeBlock(style) : ""}
${rulesText || ""}
${userPrompt ? `\n【追加指示】\n${userPrompt}` : ""}

【文字数の目標（必達）】
- 台本全体の目標は 約${targetChars}字（${style === "tarot" ? "下限6,000字・上限9,000字は絶対に超えない。元ネタが長くても短くても、この範囲に収める" : "4,500〜5,000字"}）。骨組みの「目標文字数」の行には必ず「約${targetChars}字」と書く。
- これを超える分量の構成にしない（セクションを増やしすぎない・各セクションを詰め込みすぎない）。
- 【字数配分（必達）】各セクションの見出しに「（尺｜約N字）」を付け、全セクションの「約N字」の合計を目標文字数に一致させる。尺は1分≒250字で字数から決める（元ネタの尺をそのまま写さない。元ネタは配分の比率の参考にだけ使う）。
  目安の比率: 冒頭（選民〜CTA）10〜12%／本編のカード各10〜15%（深掘りと理想の未来は厚め）／終盤（まとめ〜無料鑑定〜締め）15〜18%

以下のマークダウン形式で出力してください。

---

# 台本骨組み
推定尺: ○○分 | 目標文字数: 約${targetChars}字
◆ コアメッセージ: （この台本が最初から最後まで言い続ける主張を1行で）
◆ 中心メタファー: 「◯◯」（この台本で使うスピ的比喩はこれ1つだけ。同じ内容を別の比喩＝器・川・磁石等で言い換えるのは禁止）
◆ 冒頭の約束: （冒頭で張るオープンループ。終盤でこの同じ言葉で回収する）

## ❶ セクション名（0:00-0:50｜約250字）
このセクションで伝える内容の説明（2-3文）

> 📺 参考元: 「参考動画タイトル」の○○を採用
> 💡 この要素が有効な理由の解説
> ⬆️ 上位互換ポイント: 元ネタの「○○」を、より具体的な□□に強化する（該当する5要素がある場合のみ）

## ❷ セクション名（0:50-2:00｜約300字）
...（同じ形式で全セクション。見出しの（尺｜約N字）は必ず付け、全セクションの「約N字」の合計が目標文字数に一致するように配分する。尺は1分≒250字で字数から決める）

---

# 🎯 訴求設計まとめ

**訴求の組み合わせ:**
- 参考動画Aの「○○訴求」× 参考動画Bの「○○訴求」

**採用フック:**
- フック内容（どの動画から採用したか）

**採用CTA:**
- CTA内容（どの動画から採用したか）

---`;
  }

  try {
    const r = await callAi(aiApiKey, aiModel, prompt, { maxTokens: 16000 });
    if (r.error) return NextResponse.json({ error: r.error, ...(r.retryable ? { retryable: true } : {}) }, { status: r.status || 500 });
    const text = r.text;

    // 字数配分の確定: 各セクションの「約N字」を目標字数に合わせて再配分し、尺も字数から引き直す（抽象ロジックの段階と修正依頼では行わない）
    let outSkeleton = text;
    if (!isRevision && !(style === "tarot" && phase === "abstract") && targetChars > 0) {
      const re = reallocateSkeletonChars(text, targetChars);
      if (re.sections.length >= 3) outSkeleton = re.skeleton;
    }
    return NextResponse.json({ skeleton: outSkeleton, drawSpec: style === "tarot" ? drawBlock : undefined });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "構成提案に失敗" }, { status: 500 });
  }
}

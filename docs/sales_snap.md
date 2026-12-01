# 売上スナップ（SNS用の売上カード）

今日の売上・その月の総売上・累計売上を入力して、SNSにスクショで上げるための
白地・黒文字のカードを表示する単体ツール。他ツールのサイドバーは出さず、`/snap` だけで完結する。

## 画面

| URL | 内容 |
|---|---|
| `/snap` | 設定。表示名・日付・今日の売上・○月の総売上・累計売上を入力して保存。記録一覧とプレビュー、投稿用テキストのコピー |
| `/snap/app` | アプリ用（縦 4:5）のカード。スマホのスクリーンショット用 |
| `/snap/pc` | PC用（横 16:9）のカード。PCの画面キャプチャ用 |

`/snap/app` と `/snap/pc` は `?date=YYYY-MM-DD` でその日の記録を表示する。指定がなければ最新の記録。

## 使い方

1. `/snap` を開き、表示名と日付、3つの金額を入れて「保存」
2. 「今日の売上を『○月の総売上』と『累計売上』に足す」で、今日の分を2つの合計に一括で加算できる（押したあと「保存」）
3. 新しい日付を選ぶと、直前の記録から累計売上を引き継ぐ。同じ月なら総売上も引き継ぎ、今日の売上は 0 になる
4. 上部タブの「アプリ用」「PC用」でカードを表示し、端末のスクリーンショットで保存する

## カードの表示

- 文字は黒のみ、背景は白。目標値や進捗バーは置かない
- 金額はカード幅に対する割合（`cqw`）で大きさを決め、桁が増えるほど自動で小さくなる。
  描画後に実測して、まだ枠からはみ出す場合はさらに縮める（`SnapCard.tsx` の `FitText`）

## データ構造

`SalesSnap`（`prisma/schema.prisma`）。1日1行で、日付が同じなら上書き。

| カラム | 内容 |
|---|---|
| `date` | YYYY-MM-DD（ユニーク） |
| `today` | 今日の売上（BigInt） |
| `month` | その月の総売上（BigInt） |
| `total` | 累計売上（BigInt） |

表示名は `AppSetting` の `snap_display_name` に保存する。

## API

`/api/snap`

- `GET` … `{ name, days: [{ date, today, month, total }] }`（日付の降順、全期間）
- `POST` … `{ date, today, month, total }`（同じ日付があれば上書き。金額は全角数字・カンマ付きでも可）
- `PUT` … `{ name }`（表示名）
- `DELETE` … `{ date }`

## セットアップ

本番（Turso）にテーブルを作る場合:

```bash
TURSO_DATABASE_URL=xxx TURSO_AUTH_TOKEN=xxx npm run migrate:turso
```

ローカルは `prisma/dev.db`（初回は `DATABASE_URL=file:prisma/dev.db npx prisma db push`）。

## メモ

- 本番ドメインではログインが必要（`/sales` のように未ログインで開けるようにしたい場合は、`src/middleware.ts` と `src/components/AuthGuard.tsx` の `PUBLIC_PATHS` に `/snap` と `/api/snap` を追加する）
- 日付・金額のフォーマットと自動縮小の計算は `src/lib/snap.ts` に集約

# 📐 Companion Cockpit (Daily Companion v2) — システム全体設計仕様書

> **最終更新**: 2026-12-23 00:50 JST

本仕様書は、[GRAND_DESIGN.md](GRAND_DESIGN.md) の思想に基づき構築する **マイコックピット（Companion Cockpit v2 / 旧称: 生活伴走システム）** の全体像・アーキテクチャ・画面仕様・データモデル・API・AI稼働設計・外部連携・運用仕様を定義する。PWA アプリ名（`manifest.json`）・`<title>`・プロンプト内の自称は **「マイコックピット」**（コックピット計器モチーフのベクターアイコン）に統一する。

---

## 1. システム概要と設計思想

### 1.1 基本コンセプト（役割分離ハイブリッド）
本システムは、単一のチャット画面に全機能を詰め込むのではなく、ユーザーの認知負荷と着手摩擦を極小化するため、用途を以下の3タブに明確に分離する。

| タブ | 役割（思想との対応） | コア体験 |
| :--- | :--- | :--- |
| **Home** | **状況の鏡 × 行動の触媒** | ゼロ入力・1タップで次の行動へ移れるコックピット。現在時刻表示は省き、天気・経過時間（$\Delta t$）・次境界カウントダウンで時間の輪郭を示し、状況に適応した最大3枚の行動カードを提示。タイマー進行〜任意の感想・写真（スキップ可）〜次候補の自動繰り上げを循環させる。 |
| **Chat** | **傾聴・整理・日報の温床** | 気持ちや出来事・DB操作を受け付ける場。写真添付に対応し、DB操作・リスケ／相談・調べ物は必ず返信、それ以外のつぶやき・感想はスタンプ反応をベース（AI判断で適宜短文）として `logs` へ記録する。 |
| **Lists** | **一覧・即実行・編集起点** | `Tasks` / `Shopping` / `Stock` / `Habits` の4リストを確認する場。`Shopping` のみその場で `✓` チェックし、他は `▶` で直接タイマー開始（`docUrl` 連携済みのタスクには資料を開くボタンも併設）。追加・見込み時間変更・リスケ・直接完了修正は下部共通入力バーへのインラインピル挿入＋Chat 送信で行う。 |

- **リクエスト内シート読込キャッシュ（第1段階実装済み）**: `Spreadsheet.js` / `MemoryStore.js` において、1リクエスト内で `getSpreadsheet()` / `getMemory()` / `getTasks()` / `getShoppingList()` / `getInputStockList()` をメモリキャッシュ（`_reqSheetCache`）し、書き込み時（`setMemoryValue` / `apply*Actions`）に該当タブのみ即座に破棄する。
  - **今後の検討事項（第2段階）**: 書き込み後の再読込による遅延がなお気になる場合は、`tasks` タブ等を正規化 JSON ストア（リポジトリパターン）化し、書き込み時にメモリとシートを1か所で同時更新して再読込を完全に省く構成を検討する。

### 1.2 v1（`resilient-noether`）からの継承と v2 設計スタンス

本システムのアーキテクチャは **v1 の延長ではなく、[GRAND_DESIGN.md](GRAND_DESIGN.md) を出発点とした v2 最適設計** とし、v1（`resilient-noether`）からは独立した機能部品（API・データ基盤モジュール）のみを流用する。

- **部品として流用・継承する基盤**（`src/` 配下の既存基盤モジュール）
  - Google スプレッドシート6タブ（`logs`, `tasks`, `routines`, `shopping`, `input_stock`, `memory`）互換スキーマと安全追記・30日ローリング整理
  - Google カレンダー（メイン＋第1家族共用 `♪` ＋第2家族共用＋日本の祝日）読み取りとメインカレンダー操作、`getNextBoundaryInfo` の時間境界算出
  - Open-Meteo API による天気・気温・降水確率・6時間5hPa気圧急降下検知（`Weather.js`）
  - Google Drive 画像保存・共有リンク生成（`lh3.googleusercontent.com/d/<fileId>`）および **Google Docs/Drive プロジェクト連携**
  - Chat の **Web 検索グラウンディング（事実質問前取得）** および `custom_system_prompt`（さっぱりした等身大の敬体）
  - 深夜 `03:00` バッチによる Notion 日報・月報生成、`rolling_memory`/`profile`/`cycle_stamps`/`weekly_summary`/`dictionary` の更新、`routines` 定期タスク自動投入
  - PWA の GitHub Pages 配信（`docs/`）・Service Worker オフラインシェル・CORS 回避通信・縦長スクショ対応クライアント画像圧縮
- **v2 での構造刷新・廃止**
  - **LINE Bot / Webhook の完全廃止**: `LINE_CHANNEL_ACCESS_TOKEN` / `OWNER_USER_ID` / Reply API / LINE 画像バッファリングを廃止し、PWA 専用コックピット＋オーナー認証キー方式へ一本化。
  - **Home / Chat 分離による 0ms 起動・待ち時間ゼロ体験**: 毎回チャットで重い2段階 AI 思考を待つ構成を廃し、事前キャッシュ＋行動開始時/定時再編成により、Home 表示と行動完了遷移の待ち時間をゼロ化。

---

## 2. システム全体アーキテクチャ・通信・認証

### 2.1 コンポーネント構成（現行本番: Cloudflare Workers + D1）

> [!IMPORTANT]
> **現在のリアルタイム API・DB 正本は `workers/`（Cloudflare Workers + D1）** です。GAS（`src/`）は深夜 `03:00` バッチ（Notion 日報・月報・長期記憶代謝）および緊急フォールバック用として稼働しています。

```mermaid
flowchart LR
  PWA["PWA Frontend (GitHub Pages: docs/)<br/>localStorage キャッシュ + Service Worker + SSE受信"]
  CFW["Cloudflare Workers (workers/src/)<br/>API Gateway + /chat/stream (SSE) + KV Cache"]
  D1["Cloudflare D1 (SQLite 正本)<br/>fast_state / tasks / shopping / input_stock / routines / logs / memory"]
  SS["Google スプレッドシート (確認用ミラー)<br/>ctx.waitUntil() で非同期反映 (D1_LAST_MIRRORED_AT)"]
  GAS["GAS (src/)<br/>深夜03:00 Notionバッチ & フォールバック"]
  Drive["Google Drive API v3<br/>写真保存 (DRIVE_FOLDER_ID)"]
  Cal["Google カレンダー API v3<br/>4カレンダー並列取得 (メイン+共用+祝日)"]
  Weather["Open-Meteo API<br/>天気 + 気圧急降下"]
  Gemini["Gemini API<br/>gemini-3.8-flash (SSE) / gemini-3.5-flash-lite"]
  Notion["Notion API<br/>日報DB / 月報DB"]

  PWA <-->|"HTTPS JSON / SSE"| CFW
  CFW <--> D1
  CFW -.->|"非同期ミラー"| SS
  CFW --> Drive
  CFW <-->|"Promise.all 並列"| Cal
  CFW --> Weather
  CFW <--> Gemini
  GAS <--> SS
  GAS <--> Notion
```

### 2.2 通信方式
- **Cloudflare Workers 接続時（本番標準）**: CORS ヘッダ付き `POST /`（JSON `{ apiAction, args }`）および `POST /chat/stream`（`text/event-stream` SSE リアルタイム配信）でリダイレクトなしに直接通信する。
- **GAS フォールバック接続時**: GAS Web App はプリフライトリクエスト（`OPTIONS`）に応答できないため、`Content-Type: text/plain;charset=utf-8`・`method: 'POST'`・`redirect: 'follow'` の Simple Request を使用する。
- レスポンスは `{ ok: true, data: ... }` または `{ ok: false, error: string }` の JSON（SSE 時は `status` / `delta` / `done` / `error` イベント）とする。

### 2.3 認証と初期セットアップ
- **バックエンド検証**: スクリプトプロパティ `DASHBOARD_ACCESS_KEY`（未設定時は `OWNER_AUTH_SECRET` 等からの SHA-256 先頭16文字、または環境固有ソルト生成キー）とリクエストの `authKey` を照合。不一致時は `{ authorized: false, error: '...' }` を返却して全データ操作を遮断する。
- **クライアント保持**: PWA の `localStorage`（`companion_api_url`, `companion_auth_key`）に保存。初回アクセス時、または認証エラー・URL未設定時は設定モーダル（GAS Web App URL とアクセスキーの入力 UI）を表示する。URL クエリ `?api=...&key=...` からの自動取り込みもサポートする。

### 2.4 リポジトリ・デプロイ・移行構成
- **リポジトリ構成**: 本リポジトリ（`resilient-noether`、`main` ブランチ）に設計ドキュメント・GAS バックエンド（`src/`）・PWA フロントエンド（`web/`, `docs/`）を統合管理する。
- **移行・テスト手順**: 開発・検証中はスクリプトプロパティ `TEST_SPREADSHEET_ID` と `USE_TEST_SPREADSHEET='TRUE'` により検証用コピーシートへ切り替えてテストする。

---

## 3. ストレージ設計とデータモデル

### 3.1 四層のデータ責務

| 保存先 | 保存するデータ | 役割 |
| :--- | :--- | :--- |
| **ブラウザ `localStorage`** | `cc_v2_snapshot`（前回取得した Bootstrap データおよび進行中 `fastState.activeSession` を含むスナップショット一式）、`companion_theme`、`companion_api_url`、`companion_auth_key` | 起動 0ms 仮描画、リロード時の進行中タイマー即復元、楽観的 UI の即時反映 |
| **GAS `PropertiesService`** (`V2_FAST_STATE`) | 進行中セッション、当日非表示、朝ブリーフィング、AI 生成候補デッキ、リスト軽量キャッシュ、状態フラグ | スプレッドシート全走査を避け最速応答する高速ステート |
| **Google スプレッドシート** | `tasks`, `shopping`, `input_stock`, `routines`, `logs`, `memory`（`V2_FAST_STATE` ミラー含む） | 人間が確認・直接編集できる正本（Source of Truth）。`PropertiesService` 消失時の復旧元 |
| **Google Drive** | Chat・Reflection 時に添付された画像ファイル（JPEG/PNG/WebP/GIF） | 公開閲覧リンク（`ANYONE_WITH_LINK` / `VIEW`）を付与し、`https://lh3.googleusercontent.com/d/<fileId>` を `logs` に保存 |

### 3.2 `V2_FAST_STATE` JSON スキーマ

```json
{
  "dayKey": "2026-11-19",
  "activeSession": {
    "id": "T_20261119_001",
    "title": "早希ちゃんにAmazonの件を連絡",
    "icon": "message",
    "mins": 15,
    "startedAt": "2026-11-19T21:10:00+09:00",
    "isSleepCard": false,
    "isWorkBlock": false,
    "isTriage": false,
    "triageTaskIds": [],
    "linkedType": "task",
    "linkedId": "T_20261119_001"
  },
  "completedToday": {
    "c_breakfast": "2026-11-19T07:35:00+09:00"
  },
  "dismissedToday": {
    "T_room": true
  },
  "triagedToday": false,
  "lastAction": {
    "title": "夕食",
    "completedAt": "2026-11-19T20:10:00+09:00",
    "isSleep": false
  },
  "dailyBriefing": {
    "dateKey": "2026-11-19",
    "kicker": "今朝のブリーフィング",
    "lines": [
      "気圧は安定 · 予定: 10:00〜19:00 出社",
      "期限: 早希ちゃんにAmazonアカウントの件を相談"
    ],
    "dismissed": false
  },
  "weatherFetchedAt": "2026-11-19T05:00:05+09:00",
  "aiDeck": {
    "generatedAt": "2026-11-19T17:00:00+09:00",
    "cards": []
  },
  "listCache": {
    "updatedAt": "2026-11-19T20:15:00+09:00",
    "tasks": [],
    "shopping": [],
    "stock": [],
    "habits": []
  }
}
```

- **日次境界（03:00 JST）のルール**:
  - `dayKey` は「03:00〜翌02:59」を同一論理日として扱う（例：11/20 01:30 の `dayKey` は `"2026-11-19"`）。
  - 論理日が変わった際（`03:00` 以降）：`completedToday`, `dismissedToday`, `triagedToday` はクリアする。
  - **日跨ぎ「就寝」セッションの保護**: `activeSession && activeSession.isSleepCard === true` の場合、00:00 および 03:00 境界を跨いでも `activeSession` は**絶対にクリアしない**（前日日報は就寝開始時刻までを集計し、翌朝の「起きた」押下で睡眠時間計算・起床ログ記録・セッションクリア・朝ブリーフィング表示へ移行する）。

### 3.3 スプレッドシート互換スキーマ（v1 互換 ＋ v2 後方互換拡張）

1. **`logs`（16列）**
   `[時刻, 発言者, メッセージ, 画像URL, AI返答, Lite入力, Lite出力, Liteキャッシュ, Flash入力, Flash出力, Flashキャッシュ, 新総トークン, 判定タグ/フェーズ, 旧AI返答（比較用）, 旧Flash総トークン, トークン削減差分]`
   - ※Chat で複数/単一画像を添付時は URL を改行区切りで `画像URL` 列へ格納。
   - ※スタンプ反応のみの時は `AI返答` 列に `[スタンプ: 👍]` 等の形式で保存（またはバッジ情報と併せて復元可能にする）。
   - ※v2 で不要な旧比較列等は空欄可。30日超の古いログは深夜バッチで自動削除（Notion 日報成功時のみ）。
2. **`tasks`（10列 ※1〜9列は v1 完全互換、10列目に見込み時間拡張）**
   `[タスクID, タスク名, 期限, ステータス(未完了/完了/破棄), 登録日, 完了日, メモ, リマインド目安, docUrl, 見込み時間(分)]`
   - 完了日時は `yyyy-MM-dd HH:mm:ss` 形式で統一（深夜バッチの 03:00 境界判定に必須）。
   - 見込み時間（10列目）が空欄の既存タスクはデフォルト値（`30` 分）として扱う。Chat 経由の編集時は 10 列目を更新する。
3. **`routines`（7列）**
   `[ルール名, タイプ(day_of_week/day_of_month/interval_days), 設定値, 最終生成日, メモ, ステータス(有効/完了/期間満了), 完了日]`
   - ※深夜バッチで `tasks` へ定期タスクを自動投入する専用シート。日々の生活ルーティン（朝食等）には使わない。
4. **`shopping`（4列）**
   `[品名, カテゴリ, ステータス(未買/購入済/破棄), 登録日]`
5. **`input_stock`（6列 ※1〜5列は v1 完全互換、6列目に見込み時間拡張）**
   `[種別, タイトル, メモ, ステータス(未/完/破棄), 消化日, 見込み時間(分)]`
   - 消化日は `yyyy-MM-dd HH:mm:ss` 形式で記録。見込み時間空欄時は種別ごとのデフォルト値（本: 20分、音楽: 30分、映画: 120分、その他: 30分）を適用。
6. **`memory`（2列）**
   `[キー, 値]`
   - 継承キー: `profile`, `rolling_memory`, `weekly_summary`, `dictionary`, `cycle_stamps`, `weather_info`, `pressure_alert`, `briefing_delivered_date`, `monthly_report_ready`, `ideal_self`, `lifestyle_habits`, `skill_options`, `project_folders`, `backend_model`, `thinking_level` 等
   - v2 追加キー: `V2_FAST_STATE`（`PropertiesService` 状態のシートミラーバックアップ）

---

## 4. 全画面 UI/UX 仕様（PWA フロントエンド）

Sheer Frosted Glass・リアルタイム `<canvas>` Fluid Mist 背景・ライト/ダークモード・フローティングボトムドックを採用したデザインシステムを `web/` 配下に実装する。

### 4.1 共通シェル・ビジュアル仕様
- **PWA 設定**: `manifest.json`（`display: standalone`）、`sw.js`（アプリシェル Precache + Network-First HTML / Stale-While-Revalidate アセット）、iOS 用 `viewport-fit=cover` + `apple-mobile-web-app-status-bar-style: black-translucent`、上端セーフエリア余白 `env(safe-area-inset-top)`。
- **環境同期背景（Fluid Mist）**: 時刻帯（朝 `< 10:30` / 昼 / 夜 `>= 18:30`）および集中状態（`activeSession` 中は速度 0.55 倍・やや落ち着いた表現）に応じて流体ミストのパレットと動きを変化させる。
- **ライト/ダーク切替**: ヘッダまたは設定内に切替トグルを備え、`localStorage` に記憶する。
- **楽観的 UI（Optimistic UI）**: カード開始・完了・スワイプ非表示・Shopping チェック等は UI を即座に更新（トースト表示）して `localStorage` に反映し、バックグラウンドで GAS API と同期する。失敗時はロールバックまたはエラー通知を行う。

### 4.2 Tab 1: Home（状況の鏡 × 行動の触媒）
1. **ヘッダ（状況の鏡）**:
   - メタ行: **アプリ内の現在時刻は省き**、天気・場所サマリー（例：`磯子 晴れ 18℃ · 渋谷 晴れ 19℃` または `気圧急降下注意`）のみ表示。
   - 境界カウントダウン（Hero）: 次の予定・目安（例：`次の予定 · 08:20 出発` / `次の目安 · 23:00 就寝`）と `HH:MM:SS` のリアルタイムカウントダウン（23:00 以降は `そろそろ就寝の時間`）。
   - 直前行動経過行（$\Delta t$）: 前回行動完了からの経過時間（例：`直前: 夕食（25分前）`、`直前: 朝食（完了直後）`、`おはようございます · 起床直後`）。未完了や初回アクセス時は非表示。
2. **朝のブリーフィングカード**:
   - `dailyBriefing` が当日未破棄かつ非進行中の場合に表示。`×` で閉じるか、何か行動を開始した時点で非表示にする。
3. **通常状態（カードデッキ・最大3枚/ページ＋双方向ページネーション）**:
   - 生活ルーティンテンプレート＋事前キャッシュされた `aiDeck` の有効カード末尾に「別の候補を生成する」カード（1枠）を結合した配列を1ページ3枚で分割表示し、2ページ以上の場合はカード直下にページャー（前へ・ページドット＋`1 / N`・次へ）を表示して前後を自由に行き来できるようにする（引き算カード該当時は先頭に Opal Prism スタイルで強調表示）。
   - **タップ**: 行動開始（Focus 画面へ遷移）。引き算カードタップ時は対象タスクを一括リスケ＋Chat ログへ記録＋トースト通知。末尾の「別の候補を生成する」タップ時は既存カードを保持したまま `apiRefreshDeck(..., { mode: 'append' })` で新規候補を末尾へ追記し、現在ページ位置を維持して新しいカードを表示する。
   - **左スワイプ（または「今日は提案しない」ボタン）**: `dismissedToday` に登録し、次候補を繰り上げる（※「別の候補を生成する」カードはスワイプ対象外）。
   - **下部サブアクション**:
     - `自分で始める`: タイトル入力＋**1本の非線形スライダー（`5分 / 10分 / 15分 / 30分 / 45分 / 1時間 / 1.5時間 / 2時間 / 2.5時間 / 3時間 / 4時間 / 6時間`、初期値 `30分`、数値ラベルのみのシンプル表示）**を展開して自由行動でタイマー開始。
4. **進行中状態（Focus）**:
   - クリスタルダイヤル内に経過時間（`MM:SS`、1時間超時は `HH:MM:SS` 相当）を表示。
   - **60分経過の優しい通知**: `elapsed >= 60分` かつ業務ブロック・就寝カードでない場合のみ、`そろそろ一息入れませんか` のソフトバッジを表示。
   - **アクション**: `キャンセル`（中断して Home へ戻る。`activeSession` クリア・完了扱いしない） / `終わった`（就寝カード時は `起きた` ラベル、Reflection 画面へ）。
5. **完了・振り返り状態（Reflection）**:
   - 見出し（`お疲れさまでした` / 就寝時は `おはようございます`）＋カード名・実施分数表示（※計測時間の微調整 UI は設けない）。
   - **すべて任意・スキップ可**:
     - 気分チップ（`✨ すっきり`, `😌 ほっとした`, `👍 まあまあ`, `😮‍💨 つかれた`）
     - 写真添付ボタン（カメラ/ライブラリ選択・リサイズ圧縮・サムネイルプレビュー＋`×`削除）
     - ひとこと感想入力欄（※表示時やチップ選択時に**自動フォーカスは絶対に行わない**）
   - **記録・完了の選択**:
     - `linkedType === 'task'` または `'stock'` のカードでは、複数回に分けて取り組む作業・複数話メディア向けに **「今日はここまで（未完のまま記録）」**（`keepOpen: true`: `【進行】` ログと感想・写真を残し、シート上のタスク/ストックは未完了のまま維持）と **「完了にする（やり切った）」**（`keepOpen: false`: シート上も `完了` / `完` へ更新）の2択を表示する。
     - 生活習慣アンカーや単発リラックスカードは従来どおり `つぎへ` で記録し、即座に次の3枚デッキへ戻る。気分・感想・写真の有無にかかわらず Chat 履歴にも `【完了】` / `【進行】` ユーザー発言＋スタンプ反応として残す。

### 4.3 Tab 2: Chat（傾聴・整理・日報の温床）
- **タイムライン**: 当日（03:00境界）の会話・写真（タップでライトボックス拡大）・インライン変数ピル・ユーザー吹き出し下のスタンプ反応チップ（`.reaction-chip`）・AI吹き出し内の実行結果バッジ（`.quiet-badge`）・Google Docs/Drive リンクチップを表示。
- **下部共有入力バー**（Chat タブおよび Lists タブで共通表示）:
  - 左：写真添付ボタン（カメラ/フォトライブラリ選択、プレビューサムネイル＋`×`削除、ペースト・D&D対応可）
  - 中央：`contenteditable` テキスト入力（`inline-var-pill` のインライン挿入・`×`／Backspace 削除対応）
  - 右：送信ボタン（テキスト・ピル・写真のいずれかがあれば送信可）
- **送信中＆エラー処理**: 送信中は思考インジケータを表示し、通信・AIエラー時はインラインエラーカード（「再試行」「入力に戻す（スナップショット復元）」）を提示。

### 4.4 Tab 3: Lists（一覧・即実行・編集起点）
- 4つのセグメント切替：`Tasks` / `Shopping` / `Stock` / `Habits`
  - **Tasks**: **7大生活プリフィックス**によるカテゴリフィルタ（`すべて`, `仕事`, `制作・創作`, `家事・環境`, `実務・手続`, `趣味・文化`, `身体・ケア`, `お出かけ`）。期限・見込み所要時間・資料リンクを表示。`▶` で即タイマー開始、カード本体タップで共有入力バーへピル挿入。
  - **Shopping**: カテゴリ・登録日表示。`✓` ボタンのみその場で即時「購入済／未買」トグル（`apiMutateListItem`）、カード本体タップでピル挿入。
  - **Stock**: 種別・タイトル・見込み時間表示。`▶` で即タイマー開始、タップでピル挿入。
  - **Habits**: `cycle_stamps` 全項目（爪切り、外歩き・散歩、読書、ピアノ演奏、ギター練習、DTM、音楽を聴く、ビジネスインプット、室内運動・フィットネス、アニメ・映画、Splatoon3、ぽこあポケモン等）から算出した経過日数（`今日` / `4日前` / `未着手` 等）と目安時間を表示。`▶` で即タイマー開始、タップでピル挿入。

---

## 5. ロジック責務境界・生活リズム・カレンダー・天気/気圧

### 5.1 勤務モード自動判定（`Calendar.js` ベース）
- `memory.profile` の基本リズム（**勤務時間 `10:00〜19:00`・昼休憩 `12:00〜13:00`、火水出社／月木金リモート**、通勤片道約1.5時間）と当日の全対象カレンダー予定（メイン＋家族共用 `♪` ＋第2家族共用＋日本祝日）から自動判定する：
  - 予定タイトルに `出社` を含む（または出社予定のない火・水で休暇でない） → **`commute`（出社日）**
  - 土日、日本の祝日、または `休暇` / `休み` / `有給` 等の終日休暇予定 → **`holiday`（休日）**
  - 上記以外の平日（`リモート` / `在宅` 予定を含む） → **`remote`（リモート日）**
- **周期スタンプ自動連動**: 出社（最寄り上大岡駅までの片道徒歩15分強・往復30分超を伴う移動）や外出関連カードの完了時は、`cycle_stamps` の「外歩き・散歩」を自動更新する。

### 5.2 コード側 vs AI側（スプレッドシートプロンプト＋データ）の明確な役割分離
原則と可変データの分離（[AGENTS.md](AGENTS.md)）に基づき、生活カードを一律ハードコードせず以下のように二分する。

- **コード側（決定的ロジック）が持つもの**:
  1. **朝の身支度（細分化維持）**: 起床後の着手摩擦をゼロにするため、`朝食` / `着替え` / `メイク` / `ヘアセット` ＋ 平日 `出社（移動）`（または `リモート業務`）の細分化ステップはコード側で確実に即時供給する（休日・在宅時の有無は設定/モードに従う）。
  2. **勤務ブロック・生活アンカー ＆ 日跨ぎ `就寝` カード**: `10:00〜19:00` の業務ブロック、`11:30` 以降の `昼食`（平日・休日問わず）、`17:00` 以降の `夕食`・`入浴`、および日跨ぎ睡眠セッション管理を持つ `就寝` カード（`21:30〜翌04:00` 前、起床時は当日の就寝完了フラグを立てない）は特殊状態・生成保証のためコード側で定義する。配置順は例外なく AI に委ね、AI 未配置時のみ後方へ補完する。
  3. **状態計算・フィルタ・フォールバック**: 境界カウントダウン、$\Delta t$、`completedToday`/`dismissedToday` 除外、3枚繰り上げ、および AI キャッシュ欠損時の最小フォールバック。
- **AI側（コード正本 `prompt_deck` × `memory.lifestyle_habits` 等）が作るもの**:
  1. **日中〜夜の生活カードと柔軟な状況調整**: `お湯張り` と `入浴`（浴槽ブラシ→お湯張り→入浴〜ドライヤー・ケア一式で約1時間）の分離、休日の `17:00〜18:00 お風呂 → 18:00〜19:00 夕食` の傾向（**ただしイベント・外出予定がある日は柔軟に変化**）、長時間の音作業・ディレクション後の「無音で耳を休める時間」等を、`lifestyle_habits` と当日カレンダーを参照して生成する（なお洗濯は家族担当のため原則本人カードに出さない）。
  2. **5領域の余白提案（`aiDeck.cards` 6〜9件）**: `tasks` / `input_stock` / `cycle_stamps` / `skill_options` / `ideal_self` からその時の状況に適した候補を生成。
  3. **引き算カード（`isTriage: true`）**: 残余時間超過・低気圧・疲労サイン時に生成。
  - ※なお、未予定の思いつき外出については Chat での特別検知を作らず、ユーザー自身が Home の「自分で始める」から開始する。

### 5.3 次の境界カウントダウン算出
- v1 の `getNextBoundaryInfo` をベースに、メイン＋対象家族共用カレンダーの時間指定予定から現在進行中の予定（またはアンブレラ枠含む次の予定）を特定し、終了／開始時刻をターゲットとする（出社日は `08:30` 前後の出発目安も考慮）。
- 当日これ以降の固定予定がない場合は `23:00` 就寝目安（`lifestyle_habits` 参照）までのカウントダウンとし、`23:00` 以降は「そろそろ就寝の時間」表示へ切り替える。

### 5.4 天気・気圧急降下（Open-Meteo API）と更新タイミング
- `自宅(磯子: 35.3970, 139.6179)` は常に取得し、当日 `commute` 判定時のみ `職場(渋谷: 35.6580, 139.7016)` も取得して結合する。
- 当日 `06:00〜24:00` に **6時間以内で 5hPa 以上の気圧低下** がある場合、`pressure_alert = 'TRUE'` とする。
- **更新タイミング**:
  1. **朝 `05:00` 定期トリガー**: 起床前後の最新予報を反映（朝ブリーフィングの天気表示も最新化）。
  2. **日中 3時間後初回起動時**: `weatherFetchedAt` から **3時間（180分）以上経過した後の初回起動時（`apiGetHomeBootstrap`）** に再取得（＋当日「出社」予定追加で渋谷未取得時のフォールバック）。

---

## 6. AI（Gemini）稼働設計 ＆ デッキ・チャット処理仕様

### 6.1 AI 呼び出しタイミング（定時2回 ＋ 動的3場面）

| # | タイミング | 想定モデル | 実行箇所・狙い |
| :--- | :--- | :--- | :--- |
| **1** | **深夜バッチ（`03:00`）**<br>＋朝初回起動時未生成フォールバック | `gemini-3.8-flash` | 日報/月報生成、中長期記憶代謝、**朝のブリーフィング＋午前用 `aiDeck`（`cards` 6〜9件）**の事前生成。 |
| **2** | **夕方パッチ（`17:00`）** | `gemini-3.5-flash-lite` | 午後の勤務中（13:00〜19:00）や休日にアプリ未操作でも、夕方〜退勤後に備えて夜の生活・余白・引き算に向けた `aiDeck`（`cards`）を最新化。 |
| **3** | **行動開始時（`apiStartAction`）**<br>※業務ブロック・`isSleepCard` 除く | `gemini-3.5-flash-lite` | タイマー画面遷移の裏で実行。今始めた行動と終了見込み時刻・状況から**次の `aiDeck`（`cards` ＋必要時の引き算）**を再編成し、完了時の待ち時間 0ms と画面書き換わり防止を両立。 |
| **4** | **末尾「別の候補を生成する」タップ時（`apiRefreshDeck`）** | `gemini-3.5-flash-lite` | 既存候補を保持したまま、既出タイトルを除外した別角度の候補を末尾へ追記生成。 |
| **5** | **Chat 送信時（`apiSendChat`）** | `gemini-3.5-flash-lite`<br>（原則1段。Web検索/広域予定参照時のみオンデマンド2段。`memory.backend_model` 指定可） | マルチモーダル画像解析・意図理解・DB/カレンダー/Docs操作・スタンプ/返信生成・必要時 `aiDeck` 再編成を基本1パスで実行。 |

### 6.2 状況適応型デッキ編成ルール（固定スロット廃止）
- 機械的な枠割り当て（「1枚目＝タスク、2枚目＝趣味」等）は行わず、コード正本（[workers/src/prompts.ts](workers/src/prompts.ts) / 深夜バッチ用 `src/DeckEngine.js`）の **`getDefaultPromptDeck()`** を基に生成する。
- **入力コンテキスト**: 現在日時、勤務モード、次の境界までの可処分時間、直前行動と経過時間 $\Delta t$、直近ログ、`weather_info` / `pressure_alert`、未完了 `tasks`、未消化 `input_stock`、`cycle_stamps`（経過日数）、`ideal_self`、`lifestyle_habits`、`skill_options`、`rolling_memory`、`completedToday` / `dismissedToday`。
- **選定原則（[GRAND_DESIGN.md](GRAND_DESIGN.md) 準拠）**:
  - 心身・時間・場所フィルタを最優先とし、余力がある時に `ideal_self`（ありたい姿）と全5領域のバランス・疎遠度合いを考慮して、今この瞬間に適した候補を優先度順に **`cards` 6〜9件** を生成する。
  - 非タスク領域（身体ケア・創作/スキル・文化インプット等）は **`cycle_stamps`（Habits、`HABIT_<項目名>`）を優先候補** とし、`input_stock` は Habits の下位・具体例プールとして扱う（対応する習慣領域が当日〜前日等の直近実施済みなら見送り、該当する習慣カードを提示する場合は `sub` に作品名等の具体例を添えるか Habit 候補の後の補足にとどめる）。
  - 本業勤務中・就寝移行時は私生活タスクや余暇の無理な提案を混ぜない。
- **引き算カード（Triage）の生成と実行**:
  - 残余時間に対して当日タスクが超過している、または `pressure_alert === 'TRUE'` や直近ログに疲労・低調サインがある場合、AI がデッキ先頭候補として `isTriage: true` カード（例：「今夜は1件だけに絞る」、残すタスクと明日に回す `triageTaskIds` を内包）を組み込む。
  - ユーザーが引き算カードをタップした場合（または確認実行時）、`triageTaskIds` の期限を翌日へ一括更新し、Chat ログに静かな実行記録を残す。
- **Home 表示時の合成**:
  - `triageCards`（引き算）を最上位に置き、続いて `aiDeck.cards` の順序をそのまま採用する。コード側のアンカー（朝・勤務・昼食・夕食・入浴・就寝）は AI へ候補として渡しており、AI が未配置のもののみ後方へ補完し、末尾に「別の候補を生成する」カード（1枠）を結合して3枚ずつページネーション表示する。

### 6.3 Chat 処理・返信ポリシー
1. **口調とパーソナリティ**: `memory.custom_system_prompt`（**さっぱりとした等身大の敬体、情緒的な慰めや定型の労い・前置きは最小限にとどめ、要点へ端的に入る**）を最優先順守する。
2. **画像入力対応**: 複数枚の添付画像（最大5枚、`images` 配列・単一 `imageBase64` 後方互換）に対応。端末側で並列JPEG圧縮し、サーバー側で Gemini（1/2パスとも）へ全画像を `inlineData` として渡すとともに、Google Drive へ並列アップロード（一時エラー `429` / `5xx` / 通信断は最大2回自動リトライ、権限付与は最大1回リトライ）して成功分を改行区切りで `image_url` 保存・`imageUrls` 返却する。全リトライ後も失敗した画像がある場合は `⚠️` バッジで保存件数を通知する。
3. **1段構成 ＋ オンデマンド2段目**:
   - 原則として `CHAT_RESPONSE_SCHEMA` を用いた Structured Output 1パスで、状態変化・DB/予定/Docs操作・スタンプ/返信・`aiDeck` 更新要否を完結させる。
   - 外部情報が必要な場合のみ `need_web_search_query`（Gemini `google_search` グラウンディング）または `need_calendar_range`（前後2週間外のカレンダー範囲取得）を出力し、取得結果を末尾へ注入してオンデマンドで2段目を実行する。
4. **返信ルール（3分類）**:
   - **DB操作・リスケ**（タスク追加・**見込み時間変更**・期限変更・完了修正・買物追加・ストック追加/更新/完了/破棄・カレンダー予定操作・周期スタンプ更新・メモリー更新・**Google Docs/Drive プロジェクト連携**等）: 対象データを更新し、**短い確認返信＋静かなバッジ（`badges`）・Docsリンクを必ず返す**。操作に伴いデッキ再編成が必要な場合は `aiDeck` も更新する。対象未一致・曖昧一致・変更点なし・例外発生時はサイレント無視せず `⚠️` バッジで通知し、各プールの実行要約と適用/スキップ件数を `logs.meta_json` の `actionsDebug` へ記録する。
   - **相談・調べ物**: 外部検索が必要な場合はオンデマンド `google_search` の結果を踏まえ、共感的／実務的な**返信を必ず返す**（行動の押し付け提案はしない）。
   - **日常のつぶやき・感想**: **スタンプ反応（`reactionEmoji`: `👍`, `☕`, `✨`, `🌙`, `🫶`, `🍲` 等）をベースとし、返信文は AI 判断で適宜（基本は `mode: 'reaction'`, `replyText: ''`）**とする。ただし、文脈から「夕食を済ませた」等の生活アンカー完了が読み取れる場合は、該当する生活ステップ完了を反映し、`badges` で静かに通知する。

### 6.4 プロンプトモジュール分離 ＆ 責務境界
プロンプトは [.agent/rules/prompt-architecture.md](.agent/rules/prompt-architecture.md) に従い、直交する **コード正本 4モジュール（[workers/src/prompts.ts](workers/src/prompts.ts)）＋ ユーザー上書き（`memory.custom_system_prompt`）** に統一し、システム原則とユーザー固有データ（`memory`）を厳格に分離する（旧 `prompt_lite` / `prompt_phase_a..d` / `prompt_relief` および `memory` 上のシステムプロンプト複製は廃止）：
- **`prompt_core`**: 伴走者としての憲章・安全配慮・応答/スタンプ原則・オンデマンド検索/予定参照リクエスト規則（Chat 全般）。
- **`prompt_schedule`**: 予定提案・調整・引き算の計画原則（Chat 全般）。
- **`prompt_db`**: 4プール・7プレフィックス・見込み時間差分更新・Docs/カレンダー連携のデータ契約（Chat 全般）。
- **`prompt_deck`**: Home デッキ編成（`cards`）・引き算トリアージ・システム管理済みアンカーとの重複回避原則（Home / Batch）。
- **`custom_system_prompt`**（任意）: ユーザー固有の振る舞い・対話スタイル上書き。生活習慣・好み・固有名詞はすべて `memory`（`profile`, `lifestyle_habits`, `ideal_self`, `dictionary`, `skill_options`）へ配置する。

---

## 7. 定期バッチ（`03:00` / `05:00` / `17:00`）＆ 中長期記憶・Notion 連携

GAS は深夜 **`03:00`** トリガー専用とし、朝 `05:00`・夕方 `17:00` は Cloudflare Workers Cron へ一本化している。論理日境界は従来通り **`03:00〜翌02:59`** を維持する。

### 7.1 `03:00` 深夜統合バッチ（前日集計・記憶代謝・朝初期化）
1. **前日ウィンドウ集計（`03:00〜翌02:59`）**: 前日分の `logs`・完了 `tasks`（`completedTimestampStr` 基準）・消化 `input_stock`・対象日カレンダー予定を抽出。
2. **Notion 日報投稿**: 記録がある場合、`gemini-3.8-flash` で Markdown 日報＋メタデータ JSON（`summary`, `work_style`, `areas`, `tone`）を生成し、`NOTION_DAILY_DB_ID` へ作成（ログ中のドライブ画像 URL も `lh3.googleusercontent.com` 正規化で埋め込み）。
3. **中長期記憶の更新**: `analyzeMemoryUpdates` により `rolling_memory`（直近7〜10日保持）、`profile`（破壊的縮小ガード付き）、`cycle_stamps`（3点クロスチェック）、`weekly_summary`、`dictionary` を安全にマージ更新。
4. **定期タスク自動投入**: `routines` シートの有効ルール（`day_of_week` / `day_of_month` / `interval_days`）を判定し、期限切れ自動満了ガード・重複ガードを通ったもののみ `tasks` へ新規投入。
5. **毎月1日限定 Notion 月報**: 前月日報を集約し、過剰な美談化を抑えた月間ハイライトを `NOTION_MONTHLY_DB_ID` へ投稿、`monthly_report_ready = 'TRUE'` を設定。
6. **Drive プロジェクト台帳同期 ＆ 30日ローリング整理**: 日報投稿成功を確認した上で、30日超の古い `logs`・完了/破棄 `tasks`・完了/期間満了 `routines` を安全パージ。
7. **v2 朝の初期化（`03:00` 境界リセット＋初期デッキ生成）**:
   - `V2_FAST_STATE` の日次フラグ（`completedToday`, `dismissedToday`, `triagedToday`）をリセット（**就寝中の `activeSession` は維持**）。
   - 当日の予定・未完了タスク・`rolling_memory` 等を元に `dailyBriefing` と午前用 `aiDeck`（`cards` 6〜9件）を生成して `PropertiesService`（および `memory.V2_FAST_STATE` ミラー）へ保存。
   - ※何らかの理由で朝時点で未生成の場合は、初回 `apiGetHomeBootstrap` 時にフォールバック生成する。

### 7.2 `05:00` 朝天気取得バッチ（軽量）
- Open-Meteo から当日の最新天気・気圧を取得し、`memory.weather_info` / `pressure_alert`・`V2_FAST_STATE.weatherFetchedAt`・`dailyBriefing` の天気サマリー行を最新化する。

### 7.3 `17:00` 夕方デッキ更新バッチ（軽量）
- 午後の仕事中（13:00〜19:00）や休日にアプリ操作がなかった日でも、夕方〜夜・退勤後に適した最新手札が 0ms で並ぶよう `aiDeck`（`cards`）を再生成してキャッシュする。

---

## 8. バックエンド API 詳細仕様（最小7エンドポイント）

すべてのエンドポイントは第1引数に `authKey` を受け取り、`verifyAuthKey(authKey)` 失敗時は `{ authorized: false, error: '...' }` を返却する。

| # | エンドポイント | 引数（`args`） | 主な処理 | 返却データ（`data`） |
| :--- | :--- | :--- | :--- | :--- |
| **1** | `apiGetHomeBootstrap` | `(authKey)` | `PropertiesService` 読込（消失時はシートから復旧、当日未生成時のみフォールバック生成）、**前回取得から3時間以上経過していれば天気再取得**、当日カレンダー境界・勤務モード判定、$\Delta t$ 算出、`listCache` 返却 | `{ authorized, state, boundary, workMode, weatherLine, pressureAlert, deltaText, lists, chatMessages }` |
| **2** | `apiStartAction` | `(authKey, cardPayload)` | `activeSession` を `V2_FAST_STATE` に保存しブリーフィングを閉じる。`isSleepCard: true` 時は `logs` に就寝開始追記して終了。業務ブロック・就寝以外は**開始行動と終了見込み時刻を踏まえ AI で次の `aiDeck`（`cards`）を再編成**して保存 | `{ authorized, activeSession, aiDeck, boundary }` |
| **3** | `apiCompleteAction` | `(authKey, completePayload)` | `{ card, note, feeling, photoBase64?, mimeType?, clientOpId? }` を受け取り、`clientOpId` によるべき等性チェック（二重記録防止）の上、画像があれば Drive 保存。`isSleepCard` 時は睡眠時間算出・起床ログ追記、`isTriage` 時は `triageTaskIds` を翌日へ一括リスケ。対象リスト（`tasks`/`input_stock`/`cycle_stamps`）更新、`activeSession` クリア、`completedToday`・`lastAction` 更新、感想/写真がある場合は Chat 履歴用メッセージ返却 | `{ authorized, state, lists, addedChatMessage, boundary, deltaText }` |
| **4** | `apiDismissCardToday` | `(authKey, cardId)` | `dismissedToday[cardId] = true` を `V2_FAST_STATE` へ保存（`03:00` 境界リセット対象） | `{ authorized, dismissedToday }` |
| **5** | `apiSendChat` | `(authKey, messagePayload)` | `{ text, plainText, referencedPills, images?, imageBase64?, imageMimeType? }` を処理。複数画像（最大5枚・単一互換）があれば自動リトライ付き並列 Drive 保存＋Gemini マルチモーダル解析（一部保存失敗時は `⚠️` バッジ通知）。DB操作（見込み時間編集含む）・状態更新・必要時 `aiDeck` 再編成・`logs` 追記 | `{ authorized, mode: 'reaction'|'reply', reactionEmoji, replyText, badges, docLinks, imageUrls, imageUrl, lists, state }` |
| **6** | `apiMutateListItem` | `(authKey, mutation)` | Lists タブからの即時変更（現状 `Shopping` の購入済/未買トグル `{ kind: 'shopping', rowIndex, done }`）を実行し `listCache` 更新 | `{ authorized, lists }` |
| **7** | `apiRefreshDeck` | `(authKey, excludeIds, options?)` | `options.mode === 'append'` 時は既存 `aiDeck` を保持したまま新規候補を末尾へ追記。通常時は新規候補を生成して再編成 | `{ authorized, aiDeck, deck }` |
| **8** | `apiDeleteChatLog` | `(authKey, { logId, timestampStr, userText? })` | Workers + D1 専用。`sender !== 'system'` の対象会話ログ1往復を D1 `logs` から削除し、`fast_state.revision` を更新した上でスプレッドシート `logs` の該当行も非同期削除（DB変更の巻き戻しは行わない） | `{ authorized, deleted, deletedId, state }` |

---

## 9. スクリプトプロパティ ＆ 運用設定

### 9.1 GAS スクリプトプロパティ一覧
- `GEMINI_API_KEY`: Gemini API キー（必須）
- `SPREADSHEET_ID`: 本番スプレッドシート ID（必須）
- `DRIVE_FOLDER_ID`: 画像保存先 Google Drive フォルダ ID（必須）
- `NOTION_API_KEY` / `NOTION_DAILY_DB_ID` / `NOTION_MONTHLY_DB_ID`: Notion 日報・月報連携用（必須）
- `DASHBOARD_ACCESS_KEY`: PWA からの API 認証キー（任意。未設定時はスクリプトID/ソルトから自動生成）
- `TEST_SPREADSHEET_ID` / `USE_TEST_SPREADSHEET`: 検証用コピーシート ID と切替フラグ（`'TRUE'` 設定時のみ切替）
- `HOME_LATITUDE` / `HOME_LONGITUDE` / `WORK_LATITUDE` / `WORK_LONGITUDE`: 自宅・職場の天気座標（省略時はデフォルトの磯子・渋谷座標を使用）
- `FAMILY_CALENDAR_ID` / `HOUSEHOLD_CALENDAR_ID`: 家族共用カレンダー ID（任意）
- `OWNER_USER_ID`: 既存の認証キー互換維持用（任意）

---

## 10. 改修履歴（直近のみ / 過去履歴は [CHANGELOG.md](CHANGELOG.md)）

> 2026-11-22 〜 2026-12-05 の全履歴は [CHANGELOG.md](CHANGELOG.md) を参照してください。

- **2026-12-08 21:11**: `2026-12-08 19:44:16`（`logs.id=2424`）・`19:44:55`（`logs.id=2425`）の Habits（`cycle_stamps`）更新空振りおよび応答文ループ崩壊を修正。①`CHAT_RESPONSE_SCHEMA`（`workers/src/prompts.ts`, `src/Prompts.js`）の `memory_updates` および全子プロパティに `description` と `propertyOrdering` を追加し、`prompt_db` へ Habits 更新契約・見出し表記統一を反映（`prompt_core` も D1/Workers/GAS 間で統一）。②`workers/src/db.ts` の `updateCycleStampsSafely` へキー括弧・経過日数注記除去の名寄せおよび日付正規化を追加。③`workers/src/utils.ts` へ `buildCondensedLogsFromArray` を共通抽出し、直近4件の `aiReply` も 200 文字上限で切り詰めて異常長文の次ターン連鎖を遮断（D1・スプレッドシートのプロンプト同期含む）。
- **2026-12-08 23:18**: チャット取り消し機能（1往復ログ削除）を実装（`dc-pwa-v55`）。①Workers/D1 側に `appendLog` の `last_row_id` 返却・`deleteLogByIdOrTimestamp`（`workers/src/db.ts`）、`apiDeleteChatLog`（`workers/src/api-core.ts`, `workers/src/index.ts`）、`logId`/`timestampStr` の返却（`workers/src/chat.ts`, `workers/src/api-core.ts`）、スプレッドシート行削除ミラー `delete_log`（`workers/src/sheets-mirror.ts`）を追加。②PWA 側（`web/js/state-api.js`, `web/js/chat-lists-view.js`, `web/styles.css`）に吹き出しタップ開閉式「このやり取りを取り消す」UI、DB変更あり/なしに応じたインライン2段階確認カード、楽観的削除・失敗時復元を実装（DB変更の自動巻き戻しは行わない設計）。
- **2026-12-08 23:47**: プロジェクト構造と開発運用フローのスリム化（`MAINTENANCE_PLAN.md` 実装）。①システム用プロンプト4種（`prompt_core` / `prompt_schedule` / `prompt_db` / `prompt_deck`）をコード正本（`workers/src/prompts.ts`）管理へ一本化し、D1・シートの `memory` から旧 v1 キー含む廃止11キーを除去（`sheets-import.ts` の取り込み除外・スキル/ルール更新含む）。②GAS（`src/`）を深夜 `03:00` バッチ専用へ縮退し、不要となったリアルタイムAPI・配信・同期・旧モック関連ファイル（`Api.js`, `CompanionChat.js`, `Dashboard.js`, `DashboardHtml.html`, `Media.js`, `Prompts.js`, `Tests.js`, `sync-prompts-to-sheet.js`, `mock-server.js`, `verify-prompts-live.js`）を削除。③`scratch/` を `.gitignore` へ追加して Git 追跡対象から除外し、`SPEC.md` 改修履歴を [CHANGELOG.md](CHANGELOG.md) へ分離。
- **2026-12-09 10:22**: `.gitignore`（Git 除外）と機密ファイル保護の責務を分離。[AGENTS.md](AGENTS.md) 第9条および [hook-pre-tool.js](scripts/hook-pre-tool.js) を「`.gitignore` 全項目」から「明示的な機密ファイル・ディレクトリパターン」の保護へ改め、`scratch/` 等の非機密一時ディレクトリを誤って遮断しない構造へ整理。
- **2026-12-20 14:28**: `2026-12-09 10:29:08`（`logs.id=2435`）の未来日・曜日誤認（`2026-12-19(土)` を金曜と回答）への構造的対策（案D）を実装。①[workers/src/utils.ts](workers/src/utils.ts) へ `formatYmdWithDow` / `buildCompactCalendarGuide`（月曜始まり週1行・約8週間） / `extractUnscheduledDateSummary`（最大62日クランプ）を追加。②[workers/src/deck-engine.ts](workers/src/deck-engine.ts) の `formatUncompletedTasksForContext` でタスク期限へ `(曜)` を付与し、Chat・Home デッキ双方へ横展開。③[workers/src/chat.ts](workers/src/chat.ts) の `【現在日時】` 直後に8週間カレンダー早見表を常時注入し、2段目 `need_calendar_range` ではAPI取得成否（`extendedCalendarMeta.failed`）を区別した上で未登録日サマリー（`※予定行が確認されなかった日: ...`）を付記。
- **2026-12-20 14:57**: `MAINTENANCE_PLAN.md` 項目3・4・6 の実装および項目5（深夜 `03:00` バッチの Workers Cron 完全統合・第1段階）を実施。①重複ヘルパー（`sortTasksByUrgency`, `getDefaultHabitEstimatedMins`）を [workers/src/utils.ts](workers/src/utils.ts) へ集約し、習慣ラベル内の明示分数表記を優先解釈。②未使用設定 `memory.backend_model` を廃止（`db.ts` 既定キー削除、`sheets-import.ts` 除外、`.agent/skills/memory-validator/SKILL.md` 更新）。③[workers/src/sheets-mirror.ts](workers/src/sheets-mirror.ts) の `deleteLogFromSheet` を `sheetId` / `lastRow` の KV キャッシュ＋末尾ウィンドウ逆順検索（全行フォールバック＆1回リトライ付き）へ最適化。④深夜 `03:00` JST（`"0 18 * * *"`）バッチを Workers（`notion.ts` / `report-generator.ts` / `midnight-batch.ts` / `drive-project.ts#syncProjectFoldersIndex`）へ移植し、手動検証用 `POST /internal/run-midnight-batch`（`X-Internal-Secret` 認証・`dryRun` / `targetDate` 対応）と Notion 重複投稿防止ガード・未設定時30日整理保護を実装。
- **2026-12-20 16:22**: Home デッキの Habits/Tasks 優先順位是正およびチャット複数画像送信・Drive自動リトライを実装（`dc-pwa-v56`）。①`prompt_deck`（[workers/src/prompts.ts](workers/src/prompts.ts), [src/DeckEngine.js](src/DeckEngine.js)）およびコンテキスト見出し（[workers/src/deck-engine.ts](workers/src/deck-engine.ts), [src/DeckEngine.js](src/DeckEngine.js)）の `Habits優先・Stock従属` / `・優先候補` による誤解釈を修正し、タスクと他領域は対等に状況評価・Habits上位は非タスク内の Stock 比較に限定。②[workers/src/media.ts](workers/src/media.ts) の `uploadBase64ImageToDrive` へファイル名UUIDランダム化と一時エラー（通信断 / `429` / `5xx`）自動リトライ（本体最大2回、権限付与最大1回）を追加。③チャット入力〜送信〜Workers〜Gemini を最大5枚の複数画像対応（[web/index.html](web/index.html), [web/js/state-api.js](web/js/state-api.js), [web/js/chat-lists-view.js](web/js/chat-lists-view.js), [web/styles.css](web/styles.css), [workers/src/chat.ts](workers/src/chat.ts), [workers/src/api-core.ts](workers/src/api-core.ts)）へ拡張し、個別削除・グリッド表示・再試行/復元・単一 `imageBase64` 後方互換・一部保存失敗時の `⚠️` バッジ通知を実装。
- **2026-12-21 23:00**: 低調モード（`isLowMode` / `lowCards` / 「少しだるい」ボタン / `mark_low_mode`）を全層で廃止（`dc-pwa-v57`）。①Workers（`prompts.ts`, `types.ts`, `db.ts`, `deck-engine.ts`, `api-core.ts`, `chat.ts`, `midnight-batch.ts`）から予備カード生成・モード状態・自動切替トリガーを削除し、既存 `fast_state` JSON に残存する旧キーは正規化時に自然除去（旧クライアントからの `options.isLowMode` 送信も無視して互換維持）。②PWA（`web/js/home-view.js`, `web/js/state-api.js`, `web/js/chat-lists-view.js`）から切替ボタン・`toggleLowMode()`・`preferServerLowMode` を削除し `docs/` を再生成。③GAS（`src/DeckEngine.js`, `src/FastState.js`, `src/Batch.js`）および `README.md` / `SPEC.md` / `.agent/rules/prompt-architecture.md` / `.agent/skills/mobile-ui-mock/SKILL.md` を同期（引き算カード `isTriage`、健康セーフティ・相談時ペース配慮、日報トーン `🌧️ 低調・省エネ` は維持）。
- **2026-12-23 00:50**: `2026-12-23 00:34:15`（`logs.id=2577`）・`00:34:28`（`logs.id=2578`）のストック更新未反映（および同根の `logs.id=2558`, `2568`）に対し、Workers 側のスキーマ契約・更新ロジック・監査可視化を整備。①`workers/src/prompts.ts` の `CHAT_RESPONSE_SCHEMA`（`shopping_actions` / `input_stock_actions`）へ `description` / `propertyOrdering` と `input_stock_actions` の `id` / `new_title` を追加し、`prompt_db` へ汎用的なアクション必須出力契約と `input_stock_actions` 規則を追記。②`workers/src/db.ts` の `applyInputStockActions` を `id` / `target_title` / `[種別]` 除去・正規化・曖昧一致ガード・`title`/`type` 更新対応へ拡張し、`applyTaskActions` / `applyShoppingActions` / `applyInputStockActions` / `applyRoutineActions` を `ActionApplyResult`（`appliedCount`/`skippedCount`/`warnings`）へ統一して未一致・変更なし時のサイレント失敗を廃止。③`workers/src/chat.ts` で【インプットストック(未消化)】へ `INPUT_<id>` を付与し、プール別の独立 `try/catch` と `⚠️` バッジ通知、`dbMutated`/`chatCompletedIds` の `appliedCount`/`completedIds` 基準化、`logs.meta_json` の `actionsDebug` 記録を追加（モデル変更・D1実データ補正は対象外）。

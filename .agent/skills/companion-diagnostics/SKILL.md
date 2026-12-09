---
name: companion-diagnostics
description: エラー報告・不具合・改善要望への対応時に、現在の実状況（スプレッドシートのログ・プロンプト・高速ステート、Notionの日報・月報）を正確に把握するために使用する診断スキル。
---

# Companion Diagnostics（実状況把握・診断スキル）

エラーや不具合の報告、改善要望、動作確認を受けた際は、推測でコードを読んだり手当たり次第にファイルを検索したりせず、**最初に本スキルに従って正本データから実状況を把握**する。

---

## 1. 正本データの所在とアクセス手段

### A. Cloudflare D1 データベース ＆ Workers ログ（現在のリアルタイム正本）
現在のリアルタイム API・データ正本は **Cloudflare Workers + D1 (`workers/`)** です。不具合調査時はまず `workers/src/` と D1 の実データ・Workers ログを確認してください。

```bash
# 1. D1 の主要テーブル件数・状態を確認
cd workers && npx wrangler d1 execute companion-db --remote --json --command="SELECT (SELECT COUNT(*) FROM tasks) as tasks, (SELECT COUNT(*) FROM shopping) as shopping, (SELECT COUNT(*) FROM logs) as logs, (SELECT COUNT(*) FROM mirror_queue) as mirror_err;"

# 2. D1 の fast_state や直近ログ（長文肥大化防止のため --json と substr を使用）を確認
cd workers && npx wrangler d1 execute companion-db --remote --json --command="SELECT day_key, revision, updated_at FROM fast_state WHERE id=1;"
cd workers && npx wrangler d1 execute companion-db --remote --json --command="SELECT id, timestamp_str, message, substr(ai_reply, 1, 200) as reply_head, meta_json FROM logs ORDER BY id DESC LIMIT 10;"

# 3. D1 へ SQL ファイルを流す場合（対話確認 (Y/n) で停止しないよう -y / --yes 等または --command を検討）
cd workers && npx wrangler d1 execute companion-db --remote --yes --file=/path/to/query.sql

# 4. Workers のリアルタイム実行ログ・エラーを監視
cd workers && npx wrangler tail
```

### B. 会話ログ・プロンプト・高速ステート・タスク（Google スプレッドシート：確認用ミラー ＆ 03:00バッチ用）
スプレッドシート（`logs`, `memory`, `tasks` 等）は D1 からの非同期ミラー先および深夜 `03:00` バッチ（`src/Batch.js`）の参照元です。
- **参照・一括確認**: `scripts/sheet-cli.js` または `gsheets readonly` を使用し、`.env` / `service-account.json` 等の機密ファイルを直接参照・読み込みしない（`AGENTS.md` 第9条）。
- **単発編集・行削除等**: `service-account.json` を使う独自ワンライナーを書かず、**必ず `gsheets` CLI**（`gsheets readonly read` / `gsheets mutate delete-rows` 等）を使用する。
- **システムプロンプト確認**: システム原則プロンプト（`prompt_core` / `prompt_schedule` / `prompt_db` / `prompt_deck`）はコード正本（[workers/src/prompts.ts](file:///Users/yasudayuki/Documents/antigravity/resilient-noether/workers/src/prompts.ts)）を直接確認する（D1・シート同期は廃止済み）。

```bash
# 1. 直近の会話ログ・AI応答・実行フェーズ・トークン消費を確認
node scripts/sheet-cli.js get-logs 10
node scripts/sheet-cli.js get-logs 20 "キーワード"

# 2. 高速ステート・memory キーを確認
node scripts/sheet-cli.js get-memory V2_FAST_STATE
node scripts/sheet-cli.js get-memory custom_system_prompt

# 3. タスク一覧を確認
node scripts/sheet-cli.js get-tasks

# 4. シートの単発参照・行削除（gsheets CLI）
gsheets readonly read <SPREADSHEET_ID> 'logs!A:C' --json
gsheets mutate delete-rows <SPREADSHEET_ID> --range 'logs!10:11'
```

### C. 日報・月報・長期記憶（Notion）
正本は Notion データベース（日報 DB / 月報 DB）。
日報・月報の生成結果（`summary`、トーン、出来事の記録状況等）や長期記憶を確認する場合は、**Notion MCP ツール（`notion_notion` または `notion-mcp-server`）** を使用して検索・取得する。

- まず `notion-search`（または `API-post-search`）で対象の日付・タイトル（例: `2026-11-23` や月報タイトル）を検索する。
- 該当ページを `notion-fetch`（または `API-retrieve-a-page` / `API-get-block-children`）で取得し、プロパティと本文を確認する。

---

## 2. 診断フロー（Root-Cause First）

1. **一次データの取得**:
   - 上記 A（D1）・B（スプレッドシート）および必要に応じて C（Notion）から、事象発生前後の生データを取得する。
2. **コード・プロンプトとの照合**:
   - 取得した生データ（`V2_FAST_STATE` の状態、ログのフェーズ、D1/スプレッドシート上の実データ・プロンプト）と、リポジトリ内の実装（`workers/`・`web/`・`src/`）を照合する。
3. **3点診断の整理とプラン提示**:
   - `.agent/rules/root-cause-first.md` に従い、**構造的根本原因・横展開テスト・逆方向遷移/副作用の検証**を整理した上で、ユーザーへ修正プランを提示して承認を得る。

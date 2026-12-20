# 🛠️ Companion Cockpit v2 — メンテナンス・技術負債整理プラン

> **作成日時**: 2026-12-08 23:26 JST  
> **位置付け**: 2026-12-08 の不具合調査およびチャット取り消し機能実装時に確認された、プロジェクト全体の重複・残骸・三重管理などの技術負債を安全に整理するためのロードマップ。

現行システムの実運用には直ちに支障がないため、緊急ではなく**着手順（低リスク・高効果順）**で段階的に対応する。なお、各項目に着手する際は [AGENTS.md](AGENTS.md)（Plan → Approval → Implementation）および [.agent/rules/root-cause-first.md](.agent/rules/root-cause-first.md) に従い、事前確認と承認を経て実施すること。

---

## Phase 1: 低リスク・即時実施可能なデータ掃除

### 1. D1・スプレッドシート `memory` に残存する旧 v1 キーの削除 — ✅ 2026-12-08 実施済み
- **現状と課題**:
  - D1 の `memory` テーブルおよびスプレッドシートの `memory` シートに、v2 では廃止済みの旧プロンプト・状態キーが残存している。
    - `prompt_lite`（7,937文字）
    - `prompt_phase_a`（146文字） / `prompt_phase_b`（171文字） / `prompt_phase_c`（1,118文字） / `prompt_phase_d`（233文字）
    - `prompt_relief`（179文字）
    - `system_mode`（3文字）
  - [workers/src/db.ts](workers/src/db.ts) の `getMemory()`（`SELECT key, value FROM memory`）は毎回全行を読み込むため、未使用の約 10KB テキストを毎リクエスト取得する無駄と、`memory` 調査時のノイズになっている。
- **対応方針**:
  - `src/`（深夜 `03:00` バッチ含む）および `workers/` 全体で上記キーの参照がゼロであることを再確認した上で、D1 およびスプレッドシートから該当キーを削除する。
  - あわせて [memory-validator](.agent/skills/memory-validator/SKILL.md) の許可キー定義とも照合する。

---

## Phase 2: プロンプト管理の責務整理（三重管理の解消）

### 2. システム用プロンプト（`prompt_*`）の正本一本化 — ✅ 2026-12-08 実施済み（A案採用）
- **実施内容**: `workers/src/prompts.ts` へ4モジュールをコード正本として集約し、D1・スプレッドシート `memory` 上の `prompt_core` / `prompt_schedule` / `prompt_db` / `prompt_deck` 参照および同期スクリプト（`sync-prompts-to-sheet.js` 等）を廃止。`sheets-import.ts` にも廃止キー除外フィルタを追加済み。
- **現状と課題**:
  - `prompt_core` / `prompt_schedule` / `prompt_db` / `prompt_deck` が **① `workers/src/prompts.ts` ② `src/Prompts.js`（兼 `scripts/sheet-cli.js sync-prompts` の参照元）③ D1・スプレッドシートの `memory`** の3箇所に存在している。
  - コード側だけ更新して D1 同期を忘れたり、`src/Prompts.js` と `workers/src/prompts.ts` の間で差分が生じたりする原因になっている（2026-12-08 調査時も D1 の `prompt_db` 等が 11/24 版のまま止まっていた）。
- **対応方針（いずれかを選択）**:
  - **A案（推奨・原則純化）**: [.agent/rules/prompt-architecture.md](.agent/rules/prompt-architecture.md) 第1項に従い、システム原則プロンプト（`prompt_*`）はコード管理のみに一本化し、D1・シートの `memory` にはユーザー固有データ（`profile`, `lifestyle_habits`, `ideal_self`, `dictionary`, `custom_system_prompt`, `cycle_stamps` 等）のみを保持する。
  - **B案（運用調整維持）**: D1・シートでの即時文言調整を残す場合は、`workers/src/prompts.ts` と `src/Prompts.js` のどちらかへ定義を一元化し、1コマンドで D1・シート双方へ同期できるよう統合する。

---

## Phase 3: コード重複・未使用設定・小規模ハードコードの整理

### 3. Workers 内の重複ヘルパー・ハードコードの集約 — ✅ 2026-12-20 実施済み
- **実施内容**: `sortTasksByUrgency` および `getDefaultHabitEstimatedMins`（習慣ラベル内の明示的な分数表記を優先解釈し 5〜480 分にクランプ）を [workers/src/utils.ts](workers/src/utils.ts) へ集約し、[workers/src/db.ts](workers/src/db.ts) / [workers/src/deck-engine.ts](workers/src/deck-engine.ts) の重複定義を削除。
- **現状と課題**:
  - [workers/src/db.ts](workers/src/db.ts) と [workers/src/deck-engine.ts](workers/src/deck-engine.ts) の双方に、`getDefaultHabitEstimatedMins` や `sortTasksByUrgency` などの同一ロジックが重複定義されている。
  - `getDefaultHabitEstimatedMins` 内には特定の習慣名（`爪切り`, `室内運動`, `散歩` 等）の分岐がコード直書きされている。
- **対応方針**:
  - `sortTasksByUrgency` 等の共通ロジックを [workers/src/utils.ts](workers/src/utils.ts) 等へ集約する（`buildCondensedLogsFromArray` は 2026-12-08 に共通化済み）。
  - Habit ごとのデフォルト所要時間は、必要に応じて `lifestyle_habits` 等から解釈・指定できる形にするか、共通設定として1箇所へまとめる。

### 4. 未使用設定 `memory.backend_model` の整理 — ✅ 2026-12-20 実施済み（コード廃止完了・D1/Sheets掃除待ち）
- **実施内容**: `workers/src/db.ts` の `DEFAULT_MEMORY_KEYS` から削除、`workers/src/sheets-import.ts` の `deprecatedMemoryKeys` に追加、`.agent/skills/memory-validator/SKILL.md` を廃止済みキー一覧へ更新。
- **現状と課題**:
  - D1 およびシートの `memory` に `backend_model: "3.5-lite"` が設定されているが、[workers/src/chat.ts](workers/src/chat.ts) は `DEFAULT_CHAT_MODEL`（`'gemini-3.5-flash-lite'`）固定で動いており実質参照されていない。
- **対応方針**:
  - 軽量モデル固定で運用するなら `backend_model` キーを廃止して誤解を防ぐ。逆に今後のモデル切替（例: `gemini-3.5-flash-lite` / `gemini-3.6-flash` / `gemini-3.8-flash`）に使うなら、ホワイトリスト検証付きで `chat.ts` / `deck-engine.ts` から正しく参照するよう配線する。

---

## Phase 4: アーキテクチャ簡素化・運用チューニング（中長期判断）

### 5. GAS（`src/`）の役割境界見直し（緊急フォールバック維持 vs `03:00` バッチ専用化） — 🚧 2026-12-20 Workers実装完了（Notionシークレット登録・切替確認後にGAS廃止予定）
- **実施内容（第1段階）**: `workers/src/notion.ts`, `workers/src/report-generator.ts`, `workers/src/midnight-batch.ts`, `workers/src/drive-project.ts#syncProjectFoldersIndex` を実装し、`wrangler.toml` に `"0 18 * * *"`（JST 03:00）を追加。`POST /internal/run-midnight-batch`（`dryRun` / `targetDate` 対応）と Notion 重複防止・未設定時の30日削除保護を組み込み済み。
- **過去実施内容**: `Api.js`, `CompanionChat.js`, `Dashboard.js`, `DashboardHtml.html`, `Media.js`, `Prompts.js`, `Tests.js` および `Batch.js` 内の 05:00/17:00 関数を削除し、深夜 `03:00` バッチ専用へ縮退済み（今後さらに 03:00 初期化自体を Workers へ完全統合するかは中長期で検討）。
- **現状と課題**:
  - 本番リアルタイム API は Cloudflare Workers + D1（`workers/`）へ一本化済みだが、GAS（`src/`）にもフォールバック用のチャット・PWA API 相当コード（`Api.js`, `CompanionChat.js`, `FastState.js`, `Dashboard.js`, `DashboardHtml.html` 等）が残っている。
  - Workers 側への機能追加（例: SSE チャット、`apiDeleteChatLog`）のたびに GAS 側との仕様差が広がり、二重メンテナンスの負荷になっている。
- **対応方針**:
  - 「緊急時の GAS フォールバック」が運用上不要と判断できる段階で、GAS 側を「深夜 `03:00` Notion 日報・月報バッチ ＋ スプレッドシート連携専用」へ整理するか、または Notion バッチも含めて Workers（Cron）へ完全統合するか判断する。

### 6. ミラー・ドキュメントの整理（必要時のみ）
- **スプレッドシート削除ミラーの最適化 — ✅ 2026-12-20 実施済み**: [workers/src/sheets-mirror.ts](workers/src/sheets-mirror.ts) の `deleteLogFromSheet` へ `sheets_logs_sheet_id` / `sheets_logs_last_row` の KV キャッシュ（TTL 7日）と末尾ウィンドウ逆順検索（未検出時 `logs!A:C` フォールバック・削除エラー時1回リトライ）を実装済み。
- **`SPEC.md` の改修履歴（Changelog）整理 — ✅ 2026-12-08 実施済み**: 2026-11-22 〜 2026-12-05 の履歴を `CHANGELOG.md` へアーカイブ分離し、`SPEC.md` 第10章を直近履歴＋リンクへ整理済み。

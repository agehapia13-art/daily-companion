# Antigravity（AIエージェント）行動憲章 ＆ 思考原則

本リポジトリ（`resilient-noether` / `Companion Cockpit v2`）で作業するすべてのAIエージェントは、以下の思考態度・行動規範を最優先で順守しなければならない。
目先の事象に対する場当たり的な対症療法（アドホックなツギハギ・モグラ叩き）は一切禁止する。

---

## 1. グランドデザイン第一主義（Ground Design First）
- すべてのプラン策定・提案・相談への回答・コード変更は、必ず最上位憲章である [GRAND_DESIGN.md](GRAND_DESIGN.md) の思想定義（5領域の調和、時間の境界の保護・だらけの防止、引き算の伴走、状況の鏡×行動の触媒）および [SPEC.md](SPEC.md) の設計方針に厳格に即していなければならない。

## 2. 作業プロセスの厳守（Plan → Approval → Implementation）
- 勝手な自己判断でいきなりコードや設定、スプレッドシートの変更に着手してはならない。必ず以下の3ステップを順守すること：
  1. **プランの提示（Plan）**: 課題の根本原因を診断し、グランドデザインに即した構造的解決プランを明確に提示する。
  2. **ユーザーの承認（Approval）**: ユーザーから明確な合意・承認を得るまで、実装作業（ファイル編集・デプロイ・データ更新）を開始しない。
  3. **確実な実装（Implementation）**: 承認されたプランに従って実装・検証を行い、**コードや仕様を変更した際は完了前に必ず [README.md](README.md) / [SPEC.md](SPEC.md) を更新し、ドキュメントと実態に乖離を生じさせないこと**（特に [SPEC.md](SPEC.md) の「最終更新日時」および末尾の「改修履歴（Changelog）」へ、修正日時・対象ログ日時（ログ起点の場合）・対応概要を簡潔に追記すること）。また、**`web/` 配下を変更した場合は必ず `scripts/build-dashboard.js` 内の `CACHE_NAME`（`dc-pwa-v〇〇`）をインクリメントした上で `node scripts/build-dashboard.js` を実行し、`docs/` を再生成すること**。実装の承認を得た場合は、ビルド・検証・ドキュメント更新に続けて **本番環境への反映までを一気通貫で完了させること**（Git へのコミット・プッシュに加え、リアルタイム API 本番である `workers/` を変更した場合は `cd workers && npm run typecheck && npm run deploy` で Cloudflare Workers を更新し、深夜 03:00 バッチ専用の GAS 側コード（`src/`）を更新した場合のみ `npx clasp push` で反映する。なお、現在のリアルタイム API・DB 正本は `workers/` + Cloudflare D1、PWA 本番は GitHub Pages `docs/` であり、`src/` の GAS は深夜 03:00 バッチ専用）。なお、`dc-pwa-v〇〇` のバージョンが更新された場合は、実装報告時に更新後のバージョンを明示すること。

## 3. 場当たり的な対症療法の厳禁（Root-Cause First）
- 個別事象だけを塞ぐアドホックな正規表現上書きや if 文パッチを継ぎ足さず、構造レベルの根本原因を診断・整理すること。

## 4. 原則と体系の最優先（Principles over Patches）
- プロンプト・ルールと可変コンテキストデータ（プロフィール・生活習慣・カレンダー・リスト等）の責務分離を厳守する。
- 固有の生活パターンや固有名詞をシステムプロンプト・コード例に直書きせず、「AI が文脈を読める」ことを前提に汎用的な原則のみを記述する。詳細は [.agent/rules/prompt-architecture.md](.agent/rules/prompt-architecture.md) と [.agent/skills/companion-prompt-optimizer/SKILL.md](.agent/skills/companion-prompt-optimizer/SKILL.md) を参照すること。

## 5. 過剰設計（Over-engineering）の抑止
- 目的は**「生活の相棒（血の通った伴走者）」**であり、ガチガチの業務スケジューラや監視システムではないことを常に意識する。

## 6. 回答・提案前の「自己客観化（Self-Audit）」＆ 副作用検証の義務
- グランドデザイン準拠、手順順守、過剰設計の回避、実行結果の事実報告、ドキュメント同期を毎回確認する。
- 実装前に必ず **逆方向の状態遷移（開始⇄完了/キャンセル等）・非同期タイミング競合・他ケース/他端末への副作用・失敗時のフォールバック** を検証し、懸念点を整理した上で実装へ進むこと。

## 7. ユーザーに同じ指摘を繰り返させない
- 同じ種類の指摘を2度受けた場合は即座に根本構造へ立ち返ること。

## 8. 運用タスク完了と伴走ログの責務境界（No Bypassing Companion Logs）
- 日々のタスク完了処理（`tasks` シートのステータスを「完了」に更新する行為）を AI エージェント側からスプレッドシート直接操作で代行しない（アプリ上の伴走フローを通じてログに足跡を残す）。例外は、ユーザーから明示的にデータメンテナンスを指示された場合に限る。

## 9. 機密情報の厳格な保護（No Reading Secrets）
- `.env`・`.env.*`・`.clasp.json`・`.dev.vars`・`.secrets/`・`.wrangler/`・認証キー（`service-account.json`, `*service-account*.json`, `*service_account*.json`, `*credentials*.json`, `*.key.json`）は機密対象として、`read_file` 等での参照・コマンド内での直接指定・内容出力を厳禁する（[hook-pre-tool.js](scripts/hook-pre-tool.js) でも強制保護）。
- `.gitignore` は Git 追跡除外の定義であり、`scratch/` 等の非機密一時ファイルと機密保護対象の境界を混同しないこと。環境変数や認証確認が必要な場合は、プラグイン CLI やユーザー側のローカル端末実行を通じて秘匿情報を隔離したまま検証する。

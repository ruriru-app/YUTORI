# 採点一覧・クラス設定・年度整理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 承認済みの3分野をそれぞれ検証して統合し、既存の採点・答案・集計を守った次版を準備する。

**Architecture:** 独立して検証可能な採点終了、クラス設定、年度を3つの分野別計画に分ける。同じ巨大なindexを変更するため、実装は下記順序で行い、並列に書き換えない。最後にこの親計画の統合タスクを行う。

**Tech Stack:** 現行のHTML/CSS/JavaScript、同梱PDF.js、localStorage/IndexedDB、Service Worker、Node testとPlaywright。追加依存なし。

**Spec:** `docs/superpowers/specs/2026-12-01-grading-organization-design.md`（2026-12-01承認）

## Global Constraints

- 移動・復帰で採点結果、答案、未受験者情報を変更しない。
- 個票の机・本棚と採点の終了状態を結合しない。終了はデータ削除ではない。
- 複数年度・学校・学年を横断して氏名や出席番号だけで行を結合しない。
- 設定の変更だけで過去の所属や年度を推測して書き換えない。
- 外部送信・Google接続・CDN依存を追加しない。端末内処理・オフライン・全データバックアップを維持する。
- 本文の承認は実装計画へ進むための承認であり、GitHub公開は検証後に別途確認する。次版は現状v0.3.55を候補とし、実装前に最新状態を確認する。

## Review Focus

1. 別タブの古い自動保存で明示的な完了・復帰が戻らないこと → 採点終了計画Task1の2ページテスト。
2. 同じ年度の別表記と、不正・未来形式を区別し、他年度の修正候補を混ぜないこと → 年度計画Task1/2の境界テスト。
3. 保存待機中に別クラスの画面へ変わっても対象や入力が入れ替わらないこと → クラス計画Task1のqueued-formテスト。
4. 過去の年度修正・旧バックアップ復元で次回の既定年度が意図せず変わらないこと → 年度計画Task2の実復元テスト。
5. 数字の部分一致、未知の組、同じ番号の複数クラスで別人へ割り当てないこと → クラス計画Task1の実照合テスト。

---

## 実行順・作業場所

1. `2026-12-01-grading-lifecycle.md` — 作業終了と復帰、短い未受験者表示。
2. `2026-12-01-class-settings-simplification.md` — 同一学年内の重複判定、通常フォームと安全な番号導出。
3. `2026-12-01-flexible-academic-years.md` — 自由年度・旧形式互換・年度記憶・集計境界。
4. この親計画Task1 — 3分野をまとめた回帰・版・文書・引き継ぎ。

設計/計画ブランチは`codex/grading-organization-design`。基準アプリは3912f010f18cf47e865d58a64e4f9b6d34261e93/v0.3.54。実行時にclean HEAD・最新main・AGENTSを確認し、隔離作業場所を既存の手順で確保する。他のworktreesを触らず、mainで直接実装しない。開始時のBASEを各タスクで記録し、別計画の進捗ファイルを流用しない。

## ファイル責務と共有契約

- `assets/yutori-grading-lifecycle.js`: 手動作業状態の純粋な読取・変更。
- `assets/yutori-class-identity.js`: クラスの重複識別・厳密な組番号解釈・編集判断。
- `assets/yutori-academic-years.js`: 年度識別、表示、登録済み候補と既定値の純粋な更新。
- `assets/yutori-assessment-context.js`: 新旧reportingの検証とクラス別年度・所属スナップショット。
- `assets/yutori-results-export.js`: 正規化した年度による既存の安全な候補分類・CSV。点数計算は変えない。
- `index.html`: DOMと既存の保存排他の接続。既存の編集/採点/個票を広く分割・再構成しない。
- 新しい3つの純粋モジュールは、それぞれを導入するタスクでscriptとAPP_SHELLに接続。最終統合まで版を仮変更しない。
- 保存の所有権:`reporting`は明示的な年度・所属編集、`gradingLifecycle`は明示的な終了/復帰が所有。通常採点保存は既存レコードの最新の各プロパティ（欠如を含む）を維持し、成功後だけアクティブコピーを同期する。新規読込はその新規スナップショットを保存する。

### Task 1: 統合回帰、版、利用案内（3計画の完了後）

**Files:** Modify `index.html`, `sw.js`, `assets/yutori-backup.js`, `README.md`, `tests/backup-pwa.test.mjs`, `tests/backup-save-ui.test.mjs`; create `tests/grading-organization-integration.test.mjs`。

**Interfaces:** 各分野別計画で定義した`setGradingLifecycle`, `saveClassFromModal`, `commitGradingAcademicYear`, `openResultsExport`, `persistAssessmentContextUpdates`を消費。既存の実バックアップ/復元ハーネスを使い、CSVを`tests/helpers/csv-parser.mjs`で独立に読む。

- [ ] **Step 1: 統合と版のREDを書く。** 合成2クラスでクラス名修正→R8で読込→欠席を残して完了→復帰→個別答案追加→既存2026の別採点と同年度CSV→バックアップ→全置換復元を操作し、実際の点数・答案Blob・未受験・終了状態・既定年度が期待どおり残ることをassertする。年度名やクラス名のHTML風文字が実行されないことも含める。版は現在版だけをv0.3.55へ期待変更し、過去版の履歴テストを変更しない。
- [ ] **Step 2: REDを実行する。** `node --test --test-concurrency=2 --test-reporter=spec tests/grading-organization-integration.test.mjs tests/backup-pwa.test.mjs tests/backup-save-ui.test.mjs`。統合対象がない失敗または旧版の失敗を記録し、インフラエラーをREDと呼ばない。
- [ ] **Step 3: 版と文書をそろえる。** 他の更新がなければv0.3.55をtitle/brand/cache/backup metadata/current-version tests/READMEに使用。READMEに終了は採点確定でないこと、復帰操作、数字クラスと1～8の制約、年度別名と既定値の扱い、過去修正が既定値を変えないことを記す。追加された結果出力の順序/コンパクト表示と、学校名_年度_学年_（クラス_）学期_テスト結果.csvの例も記す。統合で見つけた接続の欠落だけ修正し、得点・PDFレイアウトを変更しない。
- [ ] **Step 4: 最終GREENと目視確認。** 全focused testsに加えて`node --test --test-concurrency=2 --test-reporter=spec tests/*.test.mjs`を実行し、fail/cancel/skip/todo=0、exit0の実測件数を報告する。320px/1200pxで折りたたみ・カード・ダイアログ・年度候補を確認。公開用には合成データだけの見本を残す。
- [ ] **Step 5: コミットと独立確認へ渡す。** `feat: finalize grading organization update`。3計画の基準から全差分を独立確認し、未解決事項と最終テスト証拠を報告。公開やmain統合は自動実行せずユーザーへ確認する。

## 共通の実行環境

PowerShell、cwd`F:/YUTORI/YUTORI-publish`。F:アクセスは必要に応じて`require_escalated`、必ず明示`Set-Location`。NodeとNODE_PATHは当該端末のbundled runtimeを確認して利用する。現状のNodeは`C:/Users/withc/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe`、NODE_PATHは同`dependencies/node/node_modules`。Gitは`git -c safe.directory=F:/YUTORI/YUTORI-publish`、子GitテストはGIT_CONFIG_COUNT=1/GIT_CONFIG_KEY_0=safe.directory/GIT_CONFIG_VALUE_0=F:/YUTORI/YUTORI-publish。新たな依存をインストールしない。承認済み仕様の基準389件を弱めず、全体テストは上の並列数2のコマンドを使う。

## 計画の自己確認

仕様§4は採点終了、§5はクラス、§6は年度、追加された左4項目と候補圧縮は年度Task2 Step4/8、CSV名は同Step1/6/9、§7～8は各計画と統合Task1へ対応。内部キー/終了状態/Yearの責務を分離し、後続タスクはここに列挙した契約を使う。計画の承認前にアプリコードを実装しない。以前のサブエージェント方式の希望を引き継ぎ、計画確認後に各分野を順番に実行する。

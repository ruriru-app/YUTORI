# Grading Form Rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 採点の入力・絞り込みをラベル左にそろえ、前回の学期設定を引き継ぐ。
**Architecture:** 専用CSSと既存DOMの局所変更、独立した学期設定を既存保存キューへ接続。新モジュール／依存なし。
**Tech Stack:** 既存HTML/CSS/JS、Node test、Playwright。
**Spec:** docs/superpowers/specs/2026-12-02-grading-form-rows-design.md

## Global Constraints

- 項目名は該当欄の左。「年度設定」「学期設定」は新規読込のみ。PDF読込ボタンはファイル選択欄の右、同じ行。
- 入力ID・File・対象テスト／クラス・dirty採点を維持。過去の学期、年度、PDF、採点・印刷・CSV算法を変えない。
- 有効な最後の明示選択を記憶。新キー `yutori_grading_term_preference_v1` はTERMSの文字列値、既存の保存キュー／復元／全バックアップを利用。
- 新依存／外部通信／スキーマ変更なし。全体実行は `node --test --test-concurrency=2 --test-reporter=spec tests/*.test.mjs`。
- ユーザーは操作確認後そのままGitHub Pages公開を承認済み。v0.3.57へ更新する。

## Review Focus

1. 小さい欄でラベル・ボタンが重なる／タッチ不能：320/960/1280pxの実座標・画像・横overflow検証。
2. 学期設定の待機書込が復元先へ漏れる：実restore gateと安全バックアップ／新旧候補を検証。
3. 通常の設定保存失敗が入力や過去の学期を変える：quota失敗、最新選択の保持と既存記録不変を検証。
4. フォーム組替でFile／非既定テスト・クラスが消える：実ヘッダーと3入口往復、同一ノード／Fileを検証。
5. PWAだけ旧表示を残す：版番号・cache・metadata一致と実SWのオフライン起動で検証。

### Task 1: 横並びフォームと学期記憶を一体で実装

**Files:** Modify `index.html`, `assets/yutori-grading-entry.css`, `sw.js`, `assets/yutori-backup.js`, `README.md`; create `tests/grading-form-settings.test.mjs`; update current-version expectations and changed accessible names in existing tests only as required. Backup storage/academic-year module changes are not needed.
**Interfaces:** `readGradingTermPreference():string` returns valid TERMS value or empty; `gradingTermChanged():Promise<void>` captures selected term before `runPersistenceOperation`, uses operation label `grading-term`; startup reads after `recoverBeforeAppStart`/TERMS options. Reuse existing DOMIDs and handlers, leave processPdf's clicked term snapshot unchanged.

- [ ] **Step1 RED:** New UI tests use real label text/controls. Verify each visible filter/import label lies left of its associated control (not above), including class picker; verify PDF input and processPdfButton same row with button to right, no overlap/no horizontal overflow at320/960/1280. Validate accessible labels and usable file selector. Test real header/three modes preserve nondefault test/class/emptyclass/File and independent filter/result scroll.
- [ ] **Step2 RED:** New setting missing/invalid raw value remains untouched and field blank. Select term2 without importing, drain actual writer, reload→term2; change→secondHalf→reload; blank selection does not erase last valid. Existing session/reporting/rawgrades/Blobs stay unchanged. Block writer then change term1→term3; writes execute captured values in order. Quota failure keeps previous stored value and visible requested value with contained feedback/no pageerror. Older queued failure cannot overwrite a later field choice.
- [ ] **Step3 RED:** Actual backup/restore gate: initial term1, pending term3, candidate secondHalf → old queued write AbortError/no stale write; safety archive contains term1, replacement after startup shows secondHalf. Old archive lacking key removes remembered setting→blank. Failed/canceled restore returns correct old display/no obsolete queued write. Real PDF import uses visible chosen term in its new reporting while old sessions are byte-identical; changing remembered setting does not rewrite reporting.
- [ ] **Step4 Run RED:** Focus new file with capped concurrency, record expected failures before product code. Use existing helpers and synthetic data only, no app-handler stubs. Named risks may reuse real restore fixture from assessment-context-ui.
- [ ] **Step5 Implement:** Wrap label text for horizontal layout and grouped class/PDF rows without cloning or replacing runtime inputs. Preserve accessible association. Keep filename selector and read button clickable at narrow widths via responsive sizing/wrapping. Add only local term helper section near academic-year code. On change validate TERMS, ignore blank/invalid, enqueue captured string; failure warns but keeps selection; on Abort restore stored value only if latest unchanged attempt. No term storage listener and no preference writes from view/render/import/resume. New yutori_ key automatically backs up/restores; startup read only.
- [ ] **Step6 GREEN:** Run new file plus existing `grading-entry-navigation`, `academic-years-ui`, `assessment-context-ui`, `grading-organization-integration`, `backup-save-ui`, `backup-restore`, `backup-restore-counts`, `backup-pwa`, adding existing files only when changed or needed for concrete risk. Capture all three widths for import+catalog. Align title/brand, SWcache, backupmetadata, README/current-version tests to v0.3.57 (historical fixtures unchanged). Verify real SW offline loads new CSS/labels/settings after reload.
- [ ] **Step7 Full and commit:** exact capped full once on final stable tree; self-review and report RED/GREEN/output/images/concerns to task-1-report.md. Commit `feat: align grading form fields and remember term`.

## Runtime and release

Repo F:/YUTORI/YUTORI-publish. Explicit Set-Location/workdir and require_escalated asneeded. Node C:/Users/withc/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe; NODE_PATH adjacent node_modules. ChildGit env GIT_CONFIG_COUNT=1/GIT_CONFIG_KEY_0=safe.directory/GIT_CONFIG_VALUE_0=F:/YUTORI/YUTORI-publish. No bash/install. Avoid giant inline SVG/base64 lines4200–5280 in index reads/diffs. Baseline488.

After task/final review and controller fresh full: main integration/retest, normalpush, Pages success, deployedbytes/v0.3.57 and online/offline/browser screenshots. No forcepush, no deleting user data or other worktrees. All public actions authorized; stop only for real authority/security blockers.

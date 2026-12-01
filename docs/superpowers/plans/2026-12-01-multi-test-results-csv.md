# 複数テストの成績資料用CSV Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 答案取り込み時の年度・学期を保存し、同じ学校・学年・年度の複数テストから、選択した生徒別合計点をCSVへまとめて出力する。

**Architecture:** 既存の保存済み採点データにクラス別の年度・学期・所属スナップショットを加える。純粋なメタデータ処理と表の集約・CSV生成を小さなブラウザ内モジュールに分け、既存の得点計算・保存排他を再利用する。新しい結果出力画面だけを追加し、現在の返却用PDF作成は「個票出力」として保つ。

**Tech Stack:** 既存の単体HTML/CSS/JavaScript、localStorage、IndexedDBバックアップ、Service Worker、Node標準テスト、既存のPlaywrightテスト環境。新しい外部依存は追加しない。

**Spec:** `docs/superpowers/specs/2026-12-01-multi-test-results-csv-design.md`（2026-12-01ユーザー承認）

## Global Constraints

- ヘッダー順: 「テスト一覧」「採点」「個票出力」「結果出力」。テーマカラー `#FCCC8E` を維持する。
- 学校・学年・年度ごとに１CSV。先頭列は「クラス」「出席番号」「氏名」。その後、選択した採点データごとの合計点を１列ずつ並べる。
- 実施日を登録する方法と、実施期間による検索は採用しない。
- 学期候補は「１学期・２学期・３学期・前期・後期」。新規読み込みでは年度と学期を必須とする。学期を日付から推定しない。
- 「その他」も同じ学校・学年・年度の中に限定する。年度未設定は見つけて補完できるようにする。
- 同一採点データ内の複数クラスは１テスト列。別々に取り込んだ採点データは同じ原本・タイトルでも別列にする。
- 未受験・未採点・採点途中を０点にしない。総合点・平均・順位・設問別結果は新CSVに含めない。
- 元のテスト、名簿、各設問の採点値、PDF、答案割り当て、個票レイアウトを変更しない。
- CSV作成のためにPDFを再読み込みしない。バックアップ・全置換復元・オフライン利用を維持する。
- すべてブラウザ内で処理する。Googleへの認証・直接書き込み、外部送信、CDN依存を追加しない。
- UTF-8 BOM付き、CRLF、適切なCSV引用を使う。利用者由来の文字列の式注入を防ぐ。
- 次版はv0.3.54を想定する。実装時の最新版を確認して衝突がなければ採用し、タイトル・表示・キャッシュ・バックアップ版を揃える。
- 全タスクはこの計画の承認後に実行する。Task 0はテスト専用修正であり、読み取り処理を修正しない。公開は実装・検証後に別途確認する。

## Review Focus

1. アクティブな採点の自動保存と年度・学期の編集、バックアップの排他が重なるとき、新メタデータを失わず完了前に成功表示しない（Task 1/3）。
2. クラス設定の改変・削除後の旧データ、未設定の年度、別学校の同じクラス名を、推定で混ぜず補完・検索できる（Task 1/2/3）。
3. 同じ生徒番号の氏名不一致、`1` と `"01"` の重複、重複した採点データID、不正な採点値を、自動結合や最新採用ではなく出力停止にする（Task 2）。
4. 同じ採点データの複数クラスが別学期、別取り込みが同名、条件変更で選択が隠れる場合でも、列の意味と選択済み対象が一致する（Task 2/3）。
5. 先頭空白・制御文字・数式風の氏名やタイトル、引用符・改行を含むCSV、悪意のある復元データが、表計算式やHTMLとして動作しない（Task 2/3）。

## 着手条件・作業場所

ユーザーは設計と先行原因調査を承認した。実装方法の既存希望はサブエージェント方式。本計画を提示し、内容の確認を受けてから実装する。

現ブランチ `codex/multi-test-csv` は設計文書のみを追加している。main/origin-mainはc19a85dの公開版。ネイティブの作業場所作成はFドライブのcheckout検証で失敗したため、現在のcheckoutを文書用ブランチで使っている。実装時には `using-git-worktrees` に従い、改めて利用可能な隔離手段を確認する。既存のa5/full-data-backup作業場所を流用・削除しない。

基準の全体テストは332件中331成功・１失敗。失敗の直接原因は合成検証側の小数境界の丸めであり、詳細は `docs/superpowers/diagnostics/2026-12-01-calibration-baseline.md`。現時点で正式なテストは修正しておらず、全件成功とは報告しない。

## ファイルの責務

| ファイル | 責務 |
|---|---|
| `tests/helpers/ink-coverage.mjs`（新規） | テストだけで使う画素と矩形の重なり面積 |
| `tests/ink-coverage.test.mjs`（新規）・`tests/sheet-calibration.test.mjs` | 基準検証の小数境界・実欠落の対照 |
| `assets/yutori-assessment-context.js`（新規） | 年度・学期・所属の検証、読み取り、更新、クラス名変更への追従。DOM・保存処理なし |
| `assets/yutori-results-export.js`（新規） | 候補分類、選択範囲の検証、生徒行とテスト列の集約、安全なCSV・保存名。DOM・保存処理なし |
| `index.html` | 既存の読み込み・保存・再開への接続、画面・メニュー・編集・ダウンロード |
| `tests/assessment-context.test.mjs`・`tests/assessment-context-ui.test.mjs`（新規） | 純粋なメタデータと、読み込み・保存・編集の接続 |
| `tests/results-export.test.mjs`・`tests/results-export-ui.test.mjs`（新規） | 純粋な表・CSVと、検索・選択・実ダウンロード |
| `tests/helpers/csv-parser.mjs`（新規） | テスト専用の独立したCSV読み取り。生成側を再利用しない |
| `sw.js`・`assets/yutori-backup.js`・`README.md`・既存PWA/版テスト | 新部品のオフライン利用、版整合、利用案内。Task 3へ含める |

### Task 0: 基準テストの小数画素の数え方を正す（アプリは変更しない）

**Files:** Create `tests/helpers/ink-coverage.mjs`, `tests/ink-coverage.test.mjs`; modify `tests/sheet-calibration.test.mjs` の `synthetic()` と文字保持率の検査。

**Interfaces:** `pixelCoverage(x, y, crop) -> number` をテスト用ES moduleでexportする。`crop={x,y,width,height}` は元画像座標。単位画素 `[x,x+1]×[y,y+1]` とcropの交差面積を0〜1で返し、空・非有限の矩形は0。アプリには読み込ませない。

- [ ] **Step 1: 小数境界と実欠落の失敗テストを書く。** １画素の手計算例を固定する。

  ```js
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: 1, height: .9998 }), .9998);
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: 1, height: .75 }), .75);
  assert.equal(pixelCoverage(0, 0, { x: .25, y: .25, width: .5, height: .5 }), .25);
  assert.equal(pixelCoverage(0, 0, { x: 1, y: 0, width: 1, height: 1 }), 0);
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: NaN, height: 1 }), 0);
  ```

  元の横向き６問目は旧ループで1404/1872となることを再確認する。縦横×第３線/４線/なし、全10問の所有者と保持率、１px実験上狭める負例を残す。
- [ ] **Step 2: REDを記録する。** `node --test --test-reporter=spec tests/ink-coverage.test.mjs tests/sheet-calibration.test.mjs`。新しい計測が未実装であり、元の横向きケースも失敗することを確認する。
- [ ] **Step 3: テスト専用の計測を実装する。** 交差幅×交差高さを使う。`synthetic()` ではテストhelperをブラウザのテストページにのみ注入し、画像内に切ったfloor〜ceil範囲を走査して、その行の色の画素の重なり面積を合計する。所有者検査も正の面積がある画素だけで行う。分母は元画像の同色の全画素数、保持率は引き続き`.99`。整数画素を丸ごと除外する旧カウントだけを置き換える。
- [ ] **Step 4: GREENと全体基準を確認する。** 上記２ファイルに続き `node --test --test-concurrency=2 --test-reporter=spec tests/*.test.mjs`。全件成功が必要。99%条件・質問所有者・縦横比を維持し、１px欠落の対照は失敗を検出することを確かめる。別の失敗やアプリ修正の必要が出たら止める。
- [ ] **Step 5: 対象テストだけを保存・確認する。** `git diff --check` とアプリファイルの差分なしを確認し、`test: measure fractional crop coverage accurately` としてコミット。独立した確認担当が、基準を緩めていないことを確認する。

### Task 1: 年度・学期・所属を採点データのライフサイクルに保持する

**Files:** Create `assets/yutori-assessment-context.js`, `tests/assessment-context.test.mjs`, `tests/assessment-context-ui.test.mjs`; modify `index.html` の読み込みメニュー・`gradingState`・`processPdfUnlocked()`・`serializeSession()`・`resumeGradingSession()`・クラス名変更処理。script追加と同時に`sw.js`へ新部品を登録する。

**Interfaces:** 共通の `Problem={code:string,message:string,sessionId?:string,classKey?:string,personNo?:number}` を問題の表現とする。`AssessmentContextError` は通常のErrorに `problems:Problem[]` を持たせたもの。グローバル `YutoriAssessmentContext` に以下を公開する。

- `TERMS`: `{value,label}` の配列。値は `term1/term2/term3/firstHalf/secondHalf`、表示は「１学期/２学期/３学期/前期/後期」。未設定は`null`。
- `defaultAcademicYear(now = new Date()) -> number`: 端末の日付の１〜３月は前年、４〜12月は当年。
- `createReporting(classKeys, profiles, {academicYear,term}) -> Reporting`: `Reporting={version:1,classes:{[classKey]:AssessmentContext}}`。`AssessmentContext={academicYear:number|null,term:string|null,schoolName:string,grade:string,className:string}`。新規作成は西暦４桁の整数1000〜9999と有効なtermを要求。学校・学年が元設定で空なら空のまま保存し、後で補完する。
- `readContext(session,classKey,profiles={}) -> ContextRead`: `{context:AssessmentContext|null,suggestion:{schoolName,grade,className}|null,state:"stored"|"legacy"|"invalid",problems:Problem[]}`。未登録と不正な型・未来のversionを区別する。旧データのprofile由来の候補はsuggestionであり、確認済みcontextにしない。
- `withContextUpdates(session, updates) -> newSession`: `updates`はクラスキー→完全なAssessmentContextのmap。明示されたクラスのreportingだけを不変更新する。対象外クラスや非対応versionを黙って捨てず、AssessmentContextErrorをthrowする。編集では学期`null`を許すが、年度は有効値を要求する。
- `renameReportingClass(reporting,oldKey,newKey,newDisplayName) -> Reporting|undefined`: キーと表示名だけを移す。元がなければ新規作成しない。
- index側の `persistAssessmentContextUpdates(updatesBySessionId) -> Promise<void>`: 上記の更新を既存の`runPersistenceOperation(callback,"assessment-context")`で保存し、完了/失敗が呼び元へ伝わる。Task 3の編集UIが利用する。

- [ ] **Step 1: 純粋処理の失敗テストを書く。** 独立したfixtureとリテラルで検証する。

  ```js
  assert.equal(api.defaultAcademicYear(new Date(2027, 0, 15)), 2026);
  assert.equal(api.defaultAcademicYear(new Date(2027, 3, 1)), 2027);
  assert.equal(api.readContext(oldSession, "6-1", profiles).state, "legacy");
  assert.equal(api.readContext(oldSession, "6-1", profiles).context, null);
  assert.equal(updated.reporting.classes["6-1"].term, "term2");
  assert.deepEqual(updated.grades, original.grades);
  ```

  同じ原本の別学期、複数学校・クラス、欠けた学校・学年、未知のterm/version、クラス設定が後で変わるケース、危険なプロパティ名・不正な型を含める。入力を変更しないことも確認する。
- [ ] **Step 2: UI接続の失敗テストを書く。** `gradingAcademicYear` / `gradingTerm` は初回読込で必要、未選択では保存や以前の採点データ破棄を始めない。合成PDFで読込→保存→再開→追加答案の年度・学期保持を確認する。既存データの再開だけではreportingを生成しない。クラス名変更は保存済みとアクティブなreporting双方に追従し、学校・学年・年度・学期を変えない。
- [ ] **Step 3: REDを確認する。** `node --test --test-concurrency=2 --test-reporter=spec tests/assessment-context.test.mjs tests/assessment-context-ui.test.mjs`。既存のPDFテストで新必須項目が必要な箇所は、意味を変えず合成年度・学期を明示する。
- [ ] **Step 4: モジュールと接続を実装する。** 最初の読込でクラス別reportingを作り、`gradingState.reporting`から保存する。原本や現在の編集フォームから過去の区分を取り直さない。再開は保存値を復元し、追加読込では上書きしない。`persistAssessmentContextUpdates()`は自動保存を排他内で適切に確定し、最新の採点配列を読み直して検証後、localStorageの同一キーへ１回で保存する。保存成功後にだけアクティブ状態を反映し、キャンセル・エラー・バックアップ待機中を成功と表示しない。メタデータ編集で採点値・PDF・原本・既存日時を変えない。
- [ ] **Step 5: 保存競合のテストを追加してGREENを確認する。** バックアップ排他中の編集、保存容量不足、遅い自動保存、復元直後、旧バックアップを検証する。保存失敗時はメモリと保存済みreportingが一致した旧状態を保ち、後の自動保存でも消えないことを確認する。上記２ファイルと`tests/backup-save-ui.test.mjs`を実行する。
- [ ] **Step 6: 全体テストと保存。** 全体コマンドを成功させ、対象だけを `feat: keep assessment year and term with grading data` としてコミットし、独立したタスク確認を受ける。

### Task 2: 候補分類・生徒別合計点表・安全なCSVを作る

**Files:** Create `assets/yutori-results-export.js`, `tests/results-export.test.mjs`, `tests/helpers/csv-parser.mjs`; modify `index.html` に得点アダプターを追加しscriptを登録、`sw.js`に部品を登録する。

**Interfaces:** `YutoriAssessmentContext`を消費し、グローバル `YutoriResultsExport` に公開する。

- `collectCandidates(sessions,profiles={}) -> Candidate[]`: `Candidate={key,sessionId,classKey,session,contextRead,problems}`。keyは`JSON.stringify([sessionId,classKey])`。重複IDを検出して問題として残し、Mapで勝手に１件へまとめない。
- `filterCandidates(candidates,filters) -> {matches,others,unassigned}`。filtersの必須境界は`schoolName,grade,academicYear`、補助は`term|null,classKey|null,subject|null,query:string`。確定した別学校・学年・年度はothersへ入れない。既存の所属候補だけが合う未設定年度と、候補すらない旧データはunassignedから補完できるようにし、確定結果に混ぜない。
- `buildResultsTable({candidates,selectedKeys,scope,columnOrder,adapters}) -> {headers,rows,columns,errors}`。scopeは`{schoolName,grade,academicYear}`、columnOrderは採点データID配列。headersは文字列、rowsは数値/文字列の配列。errorsがあれば出力不可。列はsessionId単位、行は同一scopeのclassKey＋正規化した正の整数の出席番号。氏名も照合し、不一致・重複・不正はerrorsとする。
- `encodeResultsCsv(table) -> string`: BOM＋CRLF付きCSV。errorsがあれば生成を拒否。文字列セルの式注入対策と引用、数値の有限性を検証する。
- `resultsCsvFilename(scope,gradeLabelFn) -> string`: 第２引数は既存の学年表示関数 `(grade:string)->string`。`学校名_2026年度_6年_テスト結果.csv`の形で安全な名前を作る。
- index側の `resultsExportAdapters` は `title(session)`, `maximum(session)`, `result(session,classKey,person)`, `points(session,q,mark)`, `formatScore(number)` を持つ。既存の `testTileTitle`, `returnMaximumScore`, `calculateStudentResult`, `studentQuestionScore`, `formatReturnScore`を利用し、別の得点規則を作らない。純粋モジュール側でも生のmark/配点の型と有限性を検証し、既存計算が不正値を０へ丸めていても新CSVでは黙認しない。

- [ ] **Step 1: 候補境界の失敗テストを書く。** ２学校・２学年・２年度、同名クラス、１session内に複数学校、profile変更/削除、旧データの未設定と不正versionを含め、matches/others/unassignedのキーをリテラル配列で比較する。term・class・subject・queryはothersへの分類だけに影響し、学校・学年・年度は境界を越えられない。
- [ ] **Step 2: 集約の失敗テストを書く。** ２クラス×２採点データ、完了０点・9.5点・欠席・未採点・途中・答案なし・対象外を含む手計算表を固定する。

  ```js
  assert.deepEqual(table.rows[0], ["6-1", 1, "合成児童A", 9.5, "欠席"]);
  assert.deepEqual(table.rows[1], ["6-1", 2, "合成児童B", 0, "未採点"]);
  assert.equal(table.columns.length, 2);
  assert.deepEqual(table.errors, []);
  ```

  同一sessionの別クラスは列を増やさず、別session同名原本は列を分ける。同一sessionで学期が異なるクラスを選んだ場合、見出しに両方の学期を表示する。完了得点はPDF実体がなくても出せる。選択したクラスに関係しない別学校を含めない。
- [ ] **Step 3: 不正入力とCSVの失敗テストを書く。** 番号`1/"01"`重複・氏名不一致・重複sessionId・不正mark・非有限/負の配点・欠席と採点の矛盾をエラーにする。選択外の壊れたデータは候補には問題表示するが、無関係な正常出力を妨げない。引用符・カンマ・改行・日本語・空白/制御文字＋`=+-@`を含む氏名/タイトルを、独立したCSV parserで読み戻す。BOM、CRLF、文字列化した式、数値の得点、列数、空選択の拒否、保存名を検証する。
- [ ] **Step 4: REDを確認する。** `node --test --test-reporter=spec tests/results-export.test.mjs`。
- [ ] **Step 5: 純粋モジュールとアダプターを実装する。** 既存配点に基づき完了得点だけを数値へする。状態の優先順位は、不正・矛盾→error、欠席、完了得点、１問以上有効な採点がある途中、答案なし、答案はあるが未採点。テストの名簿にない行は対象外。得点は`Number(adapters.formatScore(result.score))`として画面と同じ丸めに揃える。正常な行は自然順クラス＋数値順番号。見出しはタイトル・学期・満点、なお重複するときはクラスと列順に基づく識別番号で区別する。課題の選択や現在の原本から対象や配点を取らない。
- [ ] **Step 6: GREEN・アプリ計算との一致・保存。** 純粋テストに加え、ブラウザで実際の`resultsExportAdapters`を用い、問題別配点・△・小数の結果が既存画面の値と同じことを検証する。全体テストを成功させ、対象だけを `feat: build scoped multi-test result CSVs` としてコミットし、独立したタスク確認を受ける。

### Task 3: 新しい結果出力画面を接続し、個票出力と分離する

**Files:** Modify `index.html`, `sw.js`, `assets/yutori-backup.js`, `README.md`, `tests/backup-pwa.test.mjs`, `tests/backup-save-ui.test.mjs`; create `tests/results-export-ui.test.mjs`。Task 1/2のテストも必要なUI検証を加える。

**Interfaces:** Task 1の保存関数とTask 2の候補・表・CSV APIを消費する。既存の`outputScreen`と`openExportPage()`は個票用として維持し、新画面は`resultsExportScreen`、入口は`openResultsExport()`。

- indexの`resultsExportState={scope,filters,selectedKeys:Set,columnOrder:string[],otherOpen:boolean,candidates:Candidate[]}`で選択を管理する。最初のチェックでsessionIdをcolumnOrderへ加え、そのsessionの選択クラスが０になるまで順番を保つ。検索や折りたたみで順番を変えない。
- `renderResultsExport()`, `setResultsExportSelected(key,checked)`, `openResultsContextEditor(keys)`, `saveResultsContextEditor() -> Promise<void>`, `downloadResultsExportCsv() -> Promise<void>`を画面の入口にする。Task 1の保存失敗を伝播し、成功前にダイアログを閉じない。
- `openResultsExport()`とダウンロードの前に必要な自動保存を完了し、最新の保存データから読み取り専用snapshotを作る。書き出し時に対象が削除・区分変更されていたら黙って除外せず、更新したプレビューと理由を表示して再選択を求める。

- [ ] **Step 1: ナビゲーションと検索の失敗テストを書く。** ヘッダー４項目の順序、個票の机/本棚・返却PDFが従来どおり、新しい画面の学校・学年・年度必須、学期/クラス/教科/検索の絞り込みを実際に操作する。matches/othersの重複なし、初期チェックなし、表示中の全選択/解除が隠れた選択を変えないことを確認する。
- [ ] **Step 2: 選択と編集の失敗テストを書く。** 同じscope内で検索・その他開閉・画面移動後も保持し、学校/学年/年度変更時は選択解除を確認できる。隠れたチェックが選択済み一覧と列数に出る。同じsessionの別クラス追加で列順を変えない。未設定年度・所属未確定・クラス削除後も見つけて一括設定できる。編集で別scopeへ移った選択は通知して外し、再ダウンロードで混ぜない。保存中・失敗・キャンセル・排他待機を検証する。
- [ ] **Step 3: 実CSVダウンロードと安全性の失敗テストを書く。** 合成データを保存して実際のdownloadイベントからCSVを読み戻し、手計算の行・列、ファイル名、式注入対策を確認する。CSV生成の前後でreporting編集分以外の採点・原本・PDF・本棚の状態が同じことを確認する。不正な復元データのHTMLが候補・プレビュー・警告で実行されず、選択なしやエラーではダウンロードが起きないことを検証する。
- [ ] **Step 4: REDを確認する。** `node --test --test-concurrency=2 --test-reporter=spec tests/results-export-ui.test.mjs tests/assessment-context-ui.test.mjs`。
- [ ] **Step 5: 画面と編集・出力を実装する。** 既存の左メニュー/右作業面・テーマ・角丸ヘッダーを利用する。新しい画面の左には必須境界と補助条件、右には候補・その他・未設定の入口・選択済み一覧・プレビュー・「CSVを書き出す」を置く。年度・学期編集は学校/学年/クラス表示名も明示確認できるようにし、現行設定からの候補を確定値と誤表示しない。表記変更はヘッダー・サイドバー・画面メタ情報を対象に、既存の「採点結果の確認」や個票内の採点結果CSVまで一律置換しない。
- [ ] **Step 6: オフライン・復元・版の検証を追加する。** PWAテストで新規２モジュールのprecacheを検査し、オフラインで絞り込みとCSV生成が動くことを確認する。年度・学期と学校別snapshotのバックアップ→全置換復元で同じCSVを再現し、旧バックアップは未設定のまま開けることを確認する。版をv0.3.54へ揃え、現在版を検証するテストだけを更新し、過去版を対象にする履歴テストは維持する。READMEに個票と結果の違い、区分の設定、その他、状態文字、CSVの保管注意を記す。
- [ ] **Step 7: GREENと視覚確認。** 上記UI/メタデータ/集約/PWA/バックアップテストに加え、全体 `node --test --test-concurrency=2 --test-reporter=spec tests/*.test.mjs` を成功させる。合成データだけで320px/1024px以上の画面を確認し、チェックが大きすぎずラベルが１行に並ぶこと、候補と選択が指で操作できること、４項目のヘッダーと表がページ全体の横スクロールを発生させないことを確認する。
- [ ] **Step 8: 保存と全体確認へ渡す。** 対象だけを `feat: add multi-test result export workspace` としてコミットし、独立したタスク確認を受ける。最後に基準c19a85dから全差分を独立確認し、正式な全体テストの件数・失敗０・文書/合成見本を報告する。GitHub公開は別途ユーザー確認まで行わない。

## 実行コマンドと既知の環境

WindowsではFドライブを明示した作業場所と、必要なsandbox承認を使う。Nodeは現環境の設定を確認し、既存のテストコマンドを使う。現在の実行例は次の環境に基づく（依存をネットから追加インストールしない）。

- Node: `C:/Users/withc/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe`
- NODE_PATH: `C:/Users/withc/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules`
- Git safe.directory: `F:/YUTORI/YUTORI-publish`。Gitを子プロセスから呼ぶテストにはGIT_CONFIG_COUNT/KEY_0/VALUE_0で同じsafe.directoryを渡す。
- 長いテストは進捗ログを残し、60秒以上連絡を空けない。失敗を隠す・閾値を下げる・無関係な実データを編集することは禁止。

## Self-review / 実装前の確認

- [x] Spec coverage: §5をTask 1、§6〜7をTask 2/3、§8のCSVをTask 2・保存/復元をTask 1/3・オフラインをTask 1/2/3に対応付けた。§9の全受け入れ条件は上記のテスト手順に含めた。
- [x] Step scan: 各タスクに失敗テスト、RED、具体的な責務とインターフェース、GREEN、全体テストと保存の手順を置いた。基準問題を別タスクにし、読み取り処理の修正は計画していない。
- [x] Type consistency: Task 1のContextRead、Task 2のCandidate・scope・adapters、Task 3の状態と保存関数の名前・値を揃えた。
- [x] Review Focus: ５項目をTask 1 Step 5、Task 2 Steps 1〜3、Task 3 Steps 1〜3/6で検証する。
- [x] Proportion: 実装本体は書かず、固定すべき値・契約と手計算の期待値だけを記した。スタイルの細部と関数内部は担当に委ねる。
- [ ] ユーザーがこの計画を確認し、Task 0の検証専用修正を含む実行を承認したら、既存希望のサブエージェント方式で開始する。

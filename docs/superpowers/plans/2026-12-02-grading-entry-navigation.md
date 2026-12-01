# Grading Entry Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 承認された3入口・右側フォーム・左右等分の検索／一覧を安全に実装し、検証後公開する。
**Architecture:** 検索・分類・並べ替えは読み取り専用の小モジュール、DOM配置と既存処理への接続はindex.htmlへ局所追加。専用CSSで他画面を変えず、保存の所有権は既存処理に残す。
**Tech Stack:** 既存ブラウザーJS/CSS、Node test、Playwright。依存追加なし。
**Spec:** docs/superpowers/specs/2026-12-02-grading-entry-navigation-design.md

## Global Constraints

- 最も左の採点メニューに、上から「新しく採点を始める」「採点を再開する」「終了した採点を確認する」の3ボタン。説明は各ボタンの下に置く。
- 説明文は順に「新しい答案PDFを読み込み、採点を開始します」「採点途中のデータを選んで、続きから採点します」「終了した採点を確認し、必要に応じて再開できます」。
- 再開／終了済みは、右作業領域を左半分の絞り込みと右半分の一覧に等分。一覧は独立して上下スクロールでき、タッチ・ホイール・キーボードで操作できる。
- 新しい保存キー、スキーマ変更、推測による年度付与、外部送信、依存追加は行わない。採点・マーク照合・PDF配置・CSV／返却資料は変更しない。
- 基準458件、全体コマンドは`node --test --test-concurrency=2 --test-reporter=spec tests/*.test.mjs`。合成データだけを使用。
- ユーザーはこの見本のまま実装し、操作確認後のmain統合・GitHub公開まで承認済み。追加の計画確認待ちは不要。

## Review Focus

1. 複数クラスの学校と学年を別々に満たしてしまう偽一致、旧所属を現在設定で推測する誤り（Task1の同一facetとlegacyテスト）。
2. 画面切替でFileや入力ノードが交換される／dirtyな採点が消える（Task2のノード同一性・保存失敗・実PDFテスト）。
3. PDF待機中の遷移と、完了／復帰の待機中に別モードへ移る競合（Task2の実writer待機・復元中止・最新モードテスト）。
4. 多数カード・長い名前・小さい画面で独立スクロールや操作が不能（Task2の1280/960/320px実測、touch/keyboard）。
5. 不正な状態／不完全な旧記録がフィルターやモードの背後で消える（Task1の分類、Task2の診断と解除到達テスト）。

### Task 1: 読み取り専用の採点カタログ

**Files:** Create `assets/yutori-grading-catalog.js`, `tests/grading-catalog.test.mjs`; modify `index.html`（script1行のみ）, `sw.js`（precache）, `tests/backup-pwa.test.mjs`（asset確認のみ）。

**Interfaces:** global `YutoriGradingCatalog`。既存YutoriAssessmentContext.readContext / YutoriGradingLifecycle.readLifecycleを使用、ストレージやDOMへ触れない。

```text
Facet={classKey:string,state:'stored'|'legacy'|'invalid',schoolName:string,grade:string,className:string,academicYear:YearRef|null,term:TermCode|null}
Filters={academicYearKey?:string,schoolName?:string,grade?:string,term?:string,classKey?:string,subject?:string,query?:string}
sessionFacets(session)->Facet[]
classifySessions(sessions)->{active:session[],finished:session[],diagnostics:Array<{session,problems:Array<{code,message}>}>}
filterSessions(sessions,filters={},titleFor?)->session[]
sortSessions(sessions,{mode:'resume'|'finished',sort:'newest'|'oldest'|'name',titleFor?})->session[]
```

- [ ] **Step1 RED:** 手計算fixtureでschoolA/grade5とschoolB/grade6を含むs1はschoolA+grade6に一致しない。s2(v1整数2026)とs3(v2R8)はkeygregorian:2026に一致、R9は除外。legacyは条件なし／タイトル検索で表示、年度条件には推測一致しない。blank/null/invalid/future所属は未知のfacetで保持。学校・学年などは保存された生の文字列で一致、空欄はワイルドカード。検索だけNFKC+trim+ja小文字、titleFor既定はdisplayTitle/testName、subject/unitも検索対象。readContextへ現在プロフィールを渡さない。
- [ ] **Step2 RED:** 旧lifecycle欠如active、明示finished、invalid/futureは診断。空ID／重複IDも安全な診断にし先頭を採用しない。finishedはchangedAt300/lastSavedAt1がchangedAt200/lastSavedAt999より新しい。resumeはlastSavedAt。欠落／不正日時は新旧順とも最後、同値は元の順を保持、名前は日本語自然順。入力・ネスト配列を凍結して不変を確認。
- [ ] **Step3 RED実行:** `node --test --test-concurrency=2 --test-reporter=spec tests/grading-catalog.test.mjs`。API未存在の失敗を記録。
- [ ] **Step4 実装:** 上記API、既存モジュール後／backup前へscript、SW登録。非stored facetはclassKey以外の所属・年度等を空／nullにし、無条件到達を残す。フィルターは非空の所属条件すべてを同じfacetで評価。subject/queryはセッション単位。オブジェクトをMap/Set等で安全に扱い、IDsやHTML風文字を評価しない。
- [ ] **Step5 GREEN:** unit＋`tests/academic-years.test.mjs tests/assessment-context.test.mjs tests/grading-lifecycle.test.mjs tests/backup-pwa.test.mjs`、その後全体を1回。一般版番号はまだ変更しない。
- [ ] **Step6 コミット:** `feat: add read-only grading catalog filters`。自査し報告、独立確認へ渡す。

### Task 2: 3入口・実フォーム移動・検索一覧と公開候補

**Files:** Modify `index.html`, `sw.js`, `assets/yutori-backup.js`, `README.md`; create `assets/yutori-grading-entry.css`, `tests/grading-entry-navigation.test.mjs`; update既存UIテストの旧入口操作（`grading-lifecycle-ui`, `grading-organization-integration`, `assessment-context-ui`, `backup-restore-counts`）とcurrent-version testsのみ。

**Interfaces:** Task1全APIを使用。indexは`setGradingEntryMode(mode:'new'|'resume'|'finished')->void`と`renderGradingCatalog()->void`を提供。既存`openGrading`, `showGradingEntry`, `showNewGradingLoad`, `renderResumeList`, `resumeGradingSession`, `processPdf`, `setGradingLifecycle`を維持し内部から新表示を接続。filter UI stateはモード別・ページ内だけ。newは既存loadView、catalogはgradingEntryViewを利用できる。

- [ ] **Step1 RED:** 3ボタンと説明が左、初期new。既存`gradingControlsHost`を右loadViewに1個だけ置き、各入力IDも1個。ファイル・年度・クラス選択後3モード往復で同じノード／Fileを保持し、session/roster/profile/prefs/grades/Blobが同一。初期editor保存を済ませてから比較し、無関係なdraftタイマーを測定に混ぜない。
- [ ] **Step2 RED:** 実UIから任意7絞り込み＋3並び順、条件解除、モード別条件を確認。保存時所属と現在設定を食い違わせ、同一facet判定とR8/2026別名をUIで確認。候補は既存データにある値だけ。年度の選好表記はreadBook+listYearsを読み取りに使ってよいが、未使用の既定年度を候補へ増やさない。空値を選択候補に出さない。クラスはstablekeyで選択、保存時の学校・学年・クラスを表示して同名を区別。未設定はID等の明示的なfallback、現在プロフィールから検索用所属を補完しない。未知選択値は勝手に解除せず0件として解除可能にする。
- [ ] **Step3 RED:** activeのみ／finishedのみ、フィルターに関係なく診断へ到達。完了・復帰は既存操作で変更し、現在の一覧から消え、対応モードで見つかる。別タブ変更や移動待機中のモード変更は最新の選択表示を保つ。dirty採点・保存quota失敗は消さず、既存再開／新規読込の保存境界を維持する。
- [ ] **Step4 RED:** 実PDF読込をwriter待機させ3入口を操作不可にし、復元で取消／失敗／成功後は復帰。読込後の確認・採点・再開・追加PDFが右フォームから成立する。既存完了／復帰・バックアップの全データ比較を残し、旧終了済み折りたたみの操作だけ新modeに変更。テストのhiddenDOMだけで合格しないよう表示をassertする。
- [ ] **Step5 RED:** 1280/960pxでfilter/result幅差<=2px、50件で結果だけscrollTop増、フィルター位置不変。touch gestureとkeyboard End等でもスクロール。320pxは横overflowなし、縦積みで全操作へ到達。長い名前／ID・HTML風値を安全に表示。実際のヘッダータップを維持。
- [ ] **Step6 RED実行:** 新UIファイル＋`tests/grading-catalog.test.mjs tests/grading-lifecycle-ui.test.mjs tests/grading-organization-integration.test.mjs`を並列2で実行。版のREDはcurrent期待をv0.3.56へ（履歴fixtureはそのまま）。
- [ ] **Step7 実装:** scopedCSS、3入口のARIAと説明、既存フォームDOM移動（複製不可）、共有catalog controlsとモード別状態、カードは既存ボタン／uiEventを再利用。表示切替だけで採点stateやdefault年度を書かない。入力を消すinnerHTML再生成をせず、processPdfのpending期間だけ3入口busyに連動し、finallyで解除する。catalog visible中のsessions/年度prefstorage通知で読み直し、active gradingは触らない。①～④や戻るの経路も右フォームへつながるようにする。既存年ラベル衝突対処を踏襲する。
- [ ] **Step8 GREENと版:** 変更した全UIテスト＋`tests/class-settings-ui.test.mjs tests/academic-years-ui.test.mjs tests/results-export-ui.test.mjs tests/backup-save-ui.test.mjs tests/backup-restore.test.mjs tests/backup-pwa.test.mjs`、その後全体を1回。index title/brand、SWcache、backupmetadata、README/current testsをv0.3.56へ揃える。新CSSもprecacheし、offlineで3入口・filterを確認。実PDF→採点→完了→復帰→追加PDFとbackup/CSVの比較、各viewport画像を保存。
- [ ] **Step9 コミット:** `feat: reorganize grading entry navigation`。自査し報告、独立確認へ渡す。無関係なPDF/採点/補助mirror障害改修は混ぜない。

## 実行・公開

PowerShellで必ず明示Set-Location+workdir F:/YUTORI/YUTORI-publish。F操作は必要に応じrequire_escalated。Nodeはbundled runtime、NODE_PATHは同node_modules、子GitはGIT_CONFIG_COUNT=1/GIT_CONFIG_KEY_0=safe.directory/GIT_CONFIG_VALUE_0=F:/YUTORI/YUTORI-publish。依存インストールなし。

全Task reviewと全体review後、主担当が最終全件確認。承認済みのmain統合→統合後再検証→通常push→GitHub Pages成功と配信ファイル一致・v0.3.56表示・offlineを検証。競合や公開拒否では強制更新しない。見本は製品へ含めない。

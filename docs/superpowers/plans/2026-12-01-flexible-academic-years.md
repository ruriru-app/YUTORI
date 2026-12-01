# 自由な年度名と継続設定 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** R8などの自由な年度名を次の読込へ引き継ぎ、旧2026データと同じ範囲で安全に検索・CSV出力できるようにする。

**Architecture:** 年度は安定したkeyと入力したlabelで表す。旧整数を読み替えるだけで読み続け、新規/明示編集だけreporting v2を保存する。登録済み候補と現在の既定値は1つの設定キーで管理する。

**Tech Stack:** 同梱JavaScript、localStorageと既存FIFO/バックアップ、Node test/Playwright。

**Spec:** `docs/superpowers/specs/2026-12-01-grading-organization-design.md` §6と追加の結果出力レイアウト、§7～8。順序/環境は親計画`2026-12-01-grading-organization.md`。

## Global Constraints

- 既存の「2026」と新しい「R8」は同じ年度として検索・CSV出力できるようにする。
- 一度設定した年度は、変更するまで次のテストでも引き継ぐ。登録済みから選べるようにして表記揺れを減らす。
- 過去の採点データの個別修正・一括設定は、次の読込の既定値やその選好表記を変えない。
- 学期は今回記憶対象を広げず、従来の選択肢・必須条件を維持する。
- 欠席者の追加PDFは追加先の年度・学期を引き継ぎ、画面の既定年度で上書きしない。
- 設定の変更だけで過去の所属や年度を推測して書き換えない。
- 結果出力の左側は「年度 → 学校 → 学年 → 学期」の順とし、それぞれラベルと選択欄を横並びの1行にする。右側の候補は行間と余白を詰め、1件の高さを現在の約2/3にする。
- 結果CSVのファイル名を「学校名_年度_学年_（クラス_）学期_テスト結果.csv」の構成にする。

## Review Focus

1. R8/令和8年度/旧整数2026が同じkeyになっても、R9/2027や任意名称を混ぜない。
2. 不正/未来reportingや不整合なkey-labelを「未設定」として隠さず、別学校・年度の修正候補を除外する。
3. 過去の年度訂正、同じ年度の別表記、選択中の年度の変更が既定値や隠れたチェックを意図せず変えず、CSV名も隠れた選択を含む実内容に合わせる。
4. queued年度設定とrestore/Storage失敗/キャンセルにより古い既定値が復活しない。
5. 80文字・HTML風年度・取込ID・長い候補の圧縮表示で、文字や操作を切らず、CSV安全性とタッチ操作を保つ。

---

## 型と保存形式（両タスクの契約）

```text
YearRef = {key:string,label:string}
TermCode = 'term1'|'term2'|'term3'|'firstHalf'|'secondHalf'
Problem = {code:string,message:string,sessionId?:string,classKey?:string}
YearBook = {version:1,current:YearRef|null,entries:Array<{key:string,preferredLabel:string,aliases:string[]}>}
index storage key = 'yutori_academic_year_preferences_v1'
reporting v2 = {version:2,classes:{[classKey]:{academicYear:YearRef|number|null,term,schoolName,grade,className}}}
```

新しく書くクラスのacademicYearはYearRef、他のクラスの未編集の整数/nullはv2内でも互換用に許す。v1内では旧規則どおり整数/nullだけで、文字列や新objectを黙って有効化しない。`readContext()`が返す正常context.academicYearは両versionともYearRef|nullへ正規化する。読み取りではraw保存内容を変更しない。

### Task 1: 年度の純粋な識別・候補・既定値モジュール

**Files:** Create `assets/yutori-academic-years.js`, `tests/academic-years.test.mjs`; modify `index.html`（assessment-contextより前にscript登録）, `sw.js`（precacheのみ）。

**Interfaces:**

```text
global YutoriAcademicYears
AcademicYearError extends Error {problems:Problem[]}
parseInput(label:string) -> YearRef
readYear(raw:YearRef|number|null,{allowUnknown?:boolean}={}) -> YearRef|null
sameYear(a:YearRef|number,b:YearRef|number) -> boolean
formatYear(raw:YearRef|number) -> string
fiscalYearNumber(now:Date) -> number; defaultYear(now?:Date) -> YearRef
emptyBook() -> YearBook
readBook(raw:unknown) -> {state:'missing'|'stored'|'invalid',book:YearBook|null,problems:Problem[]}
rememberYear(book:YearBook,year:YearRef,{makeCurrent:boolean}) -> YearBook
listYears(book:YearBook,history:YearRef[]) -> YearRef[]
```

parseInputはtrimした表示名を保持し、最大80Unicode文字、空欄/内部の制御文字Cc・Cfは拒否。NFKCを識別に使い、全体一致の西暦4桁（年度/年の接尾も可）、R/r数字、令和数字/元（年度/年の接尾も可）だけを換算する。西暦1000～9999、令和は1以上かつ2018+値<=9999。R0など認識形式の範囲違反はエラーにし、末尾文字のあるR8第2期は任意名称として扱う。自由名称のkeyは`custom:`+encodeURIComponent(NFKC(trim(label)))、既知年度は`gregorian:2026`。自由名称の英字大小文字を勝手に同一視しない。

readYearは整数をlabel=String(value)へ読み替える。objectのkeyとlabelを再検証し、食い違いを受け入れない。nullはallowUnknown時だけ可。formatYearはlabelに「年度」があればそのまま、なければ年度を1回だけ付ける。defaultYearは4月始まりで、2019以降はR表記、それ以前は西暦を候補にする。

readBookのmissingはraw=undefinedのみ。null/不正version/重複key/別keyのalias/current不整合はinvalidで保持。rememberYearは入力不変、makeCurrent=trueだけcurrentと既存preferredLabelを変更。falseは既存current/選好を維持し候補追加だけ可能。listYearsは履歴と設定をcanonical keyで1件にまとめ、設定の選好labelを優先、既知年度は新しい順、任意名称はja自然順で安定させる。

- [ ] **Step 1: 純粋なREDを書く。** 手計算のkey/表示名、未来/不正book、入力不変、過去追加がcurrentを変えないことを固定する。最大80文字は許可、81文字は拒否。HTML風名はtextとして扱えるYearRefになるが制御文字は拒否する。

```js
for(const label of ['2026','2026年度','R8','Ｒ８','r8','令和8年度']) assert.equal(api.parseInput(label).key,'gregorian:2026');
assert.equal(api.parseInput('令和元年度').key,'gregorian:2019');
assert.notEqual(api.parseInput('R8第2期').key,'gregorian:2026');
assert.equal(api.readYear(2026).label,'2026');
assert.equal(api.formatYear(api.parseInput('令和8年度')),'令和8年度');
assert.throws(()=>api.readYear({key:'gregorian:2026',label:'R9'}));
const book=api.rememberYear(api.emptyBook(),api.parseInput('R8'),{makeCurrent:true});
assert.equal(api.rememberYear(book,api.parseInput('R7'),{makeCurrent:false}).current.label,'R8');
```

- [ ] **Step 2: REDを実行。** `node --test --test-reporter=spec tests/academic-years.test.mjs`。未存在APIによる失敗を確認する。
- [ ] **Step 3: APIを実装。** 上記の厳密な変換と検証を実装し、既存ライブラリやCDNを追加しない。設定をこのmoduleから直接読み書きしない。script/SWへ登録し、旧年度のapp動作はまだ変えない。
- [ ] **Step 4: GREEN。** 上記unitと`tests/assessment-context.test.mjs tests/results-export.test.mjs tests/backup-pwa.test.mjs`を並列数2で実行。旧整数の現在動作が変わっていないことも確認する。
- [ ] **Step 5: コミット。** `feat: model academic year identities and preferences`。独立確認後、Task2へ進む。

### Task 2: 新旧reporting・記憶・集計・結果出力レイアウトを接続する

**Files:** Modify `assets/yutori-assessment-context.js`, `assets/yutori-results-export.js`, `index.html`, `tests/assessment-context.test.mjs`, `tests/assessment-context-ui.test.mjs`, `tests/results-export.test.mjs`, `tests/results-export-ui.test.mjs`, `tests/backup-pwa.test.mjs`; create `tests/academic-years-ui.test.mjs`。

**Interfaces:** Task1の全APIとYearRef/YearBookを消費する。次を定義/更新する。

```text
YutoriAssessmentContext.createReporting(classKeys,profiles,{academicYear:YearRef|number,term}) -> reportingV2
YutoriAssessmentContext.readContext(...) -> 既存の{context,suggestion,state,problems}; 正常contextは上記正規化型
YutoriAssessmentContext.withContextUpdates(session,updates) -> session // 更新クラスだけYearRefへ、v1を明示編集時v2へ
YutoriAssessmentContext.readScopeEvidence(session,classKey) -> {schoolName?:string,grade?:string,academicYear?:YearRef}
index: readAcademicYearPreferences() -> readBookと同型
index: commitGradingAcademicYear(label:string,operation?:existingOwner) -> Promise<YearRef>
index: gradingAcademicYearChanged() -> Promise<void>
buildResultsTable(...) -> 既存の表+selection:{scope:{schoolName:string,grade:string,academicYearKey:string},terms:Array<TermCode|null>,classes:Array<{key:string,name:string}>}
resultsCsvFilename(scope,gradeLabelFn,table) -> string // 妥当な実表selectionから学期/クラスを決める
```

既存のrenameReportingClassはv1/v2のraw年度を維持して明示キー移行のみ追従。readScopeEvidenceは既知version1/2の独立して有効な境界だけを返す。classKeyが予約語でも文字列ならexact own entryを安全に読み、除外証拠にはできるが有効な編集/出力候補へ昇格させない。future version3以上は不透明に扱う。未知学期・不正なclassNameで有効な年度・学校を捨てない。

results-exportの公開関数はCSV名APIを除いて名前/引数形を維持し、scope.academicYearはYearRef（旧API互換で数値も許可）。候補境界とscope比較には正規化keyを使い、labelやobject identityを使わない。点数・行照合・同名再テスト識別・CSV文字列防御は変えない。

例外はCSV名APIだけで、実際のtableを第3引数に要求する。table.selectionはbuild時の範囲と選択から作る:学期はTERMS順の重複なし一覧でnullは末尾の学期未設定、classesは内部キー単位の重複なし一覧でnameは既存CSVのクラス表示と一致させる。1クラス時だけ名前を入れる。年度部分はYearRef.labelを安全に使い、formatYearの「年度」追加はファイル名には使わない。scope/表の不正・selection欠落・渡された範囲との不一致なら名前生成もエラーとし、検索欄の見かけの選択から推測しない。

- [ ] **Step 1: 互換と境界のREDを書く。** v1整数2026とv2のR8/令和8年度の2セッションを同scopeで集約し、R9/2027/任意名を除外する。v1の不正文字列、v2 key-label矛盾、future3、未編集兄弟クラスのraw保持、constructor classの境界除外を検証。既存のfuture-versionテストは未来versionを3へ上げ、v2不正payload検査は別途残す。期待スコアはリテラルのまま、変換helperをテストの正解生成に使わない。実表を使いファイル名が`合成小_R8_6年_1組_１学期_テスト結果.csv`となること、Otherの２学期追加で学期部分が１学期・２学期となること、隠れた別クラス追加で`合成小_R8_6年_１学期・２学期_テスト結果.csv`となることをassertする。学期未設定・年度名の接尾・キャンセルで選択が戻る場合も確認する。
- [ ] **Step 2: 入力と保存のREDを書く。** R8入力→学校切替→ページ再読込→次の実PDF読込で同じ既定値/YearRefを使用。R9選択後も過去R8の保存内容は同一、過去修正R7でも新規既定R8は同一。追加PDFは親の年度。未変更の初期候補は表示だけで保存せず、初回の有効な新規読込の確定で記憶する。
- [ ] **Step 3: 異常系と復元のREDを書く。** backup待機中のR8→R9変更は入力snapshot順で保存し、restoreは待機書込を取消。設定書込quota失敗は記憶成功とせず、dirty採点失敗は新規読込を進めない。不正YearBookを自動上書きせず、既知v1の壊れた設定を明示的に設定し直す場合だけ確認する。future設定は上書きしない。実バックアップ→全置換でbook/既定値/終了状態/v1+v2混在CSVを再現し、設定のない旧バックアップでは復元前bookが消えることを確認する。
- [ ] **Step 4: 追加レイアウトのREDを書く。** DOM上の先頭順が年度/学校/学年/学期で、各ラベルとselectが同一行にあることを320/1200pxでboundingBox比較。学期「すべて」で他学期候補と隠れたチェックが残ることを確認。標準1200px合成カードの基準83pxから、約2/3の50～61pxを目安にassertし、18pxチェックと設定ボタンが操作可能なことを確認する。長い取込ID/名称は固定高で切らず、mobileの高さ制約は緩めて必要な折返しを許す。
- [ ] **Step 5: REDを実行。** `node --test --test-concurrency=2 --test-reporter=spec tests/academic-years-ui.test.mjs tests/assessment-context.test.mjs tests/results-export.test.mjs tests/results-export-ui.test.mjs`。自由年度拒否・新旧境界・未記憶・旧レイアウトの失敗を記録する。
- [ ] **Step 6: reportingと集計を実装。** 正規化readとv2作成/明示編集を接続し、未編集rawを維持。`storedV1Classes`だけで判断する現行の除外ロジックをreadScopeEvidenceに置き換える。scope判定、選択更新、retake collision判定、年度選択肢、修正ダイアログ、candidate label、CSV名のすべてをYearRefへ対応させる。同key別表記で選択を解除せず、別key切替だけ従来確認。CSV名は実表selectionと選好YearRef.labelを使って指定構成にする。80文字の年度と長い学校/学年/クラス名でもUTF-8 255byte上限を保ち、拡張子とテスト結果suffixを残して構成要素を安全に詰める（保存した名称自体は変えない）。最新stored reportingとgradingLifecycleを通常保存で保持する親計画の所有権を守る。
- [ ] **Step 7: 記憶とフォームを実装。** 新規年度をtext+datalist（`gradingAcademicYearChoices`）にし、`change`で入力文字列をcaptureしてcommitをFIFOへ送る。processPdfUnlockedは既存ownerを渡して有効な年度の確定をawaitし、nested queue deadlockを避ける。最後に選んだ入力が古いPromise完了で戻らないようrevisionを確認。過去編集欄は`resultsContextYear`をtext+datalistにするが新規commitを呼ばず、候補はbook+保存履歴から読み取る。設定書込は1キー、成功後だけ選好メモリを反映し、初期化/検索だけで保存しない。
- [ ] **Step 8: 結果出力の表示を実装。** 左の4項目は指定順の2列グリッド（ラベル/選択）で1行ずつ。年度/学校/学年だけ必須、学期すべては有効な初期値を維持。右の標準候補は2段の情報と右の設定操作を同じコンパクトなグリッドに収めて余白/行間を削る。情報削除・scale変形・固定高の隠し・チェック縮小で高さを稼がない。長いIDは折返し、タッチ設定ボタンの有効領域を残す。
- [ ] **Step 9: GREENと実ファイル確認。** 上記RED対象＋`tests/academic-years.test.mjs tests/assessment-context-ui.test.mjs tests/backup-pwa.test.mjs tests/backup-save-ui.test.mjs tests/backup-restore.test.mjs`を並列数2で実行。実CSVを独立parserで読み、BOM/CRLF/点数/状態/年度名/実選択に合うファイル名を手計算期待値と比較。長い年度名でもファイル名<=255 UTF-8bytes、CSV拡張子保持をassertする。offlineで候補選択/CSVも確認。320/1200pxのbefore/after画像と実測高を残す。旧UIハーネスで年度optionの値が2026固定だった箇所は、実際のラベル/新keyを選択するよう更新し、点数や保存内容の期待値は弱めない。
- [ ] **Step 10: コミット。** `feat: support remembered academic year labels across results`。独立確認後、親計画の統合Task1へ進む。版と公開はまだ変更しない。

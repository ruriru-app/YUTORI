# クラス設定の整理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 学校・学年・クラス名で安全に登録/改名できるフォームにし、組番号の通常入力をなくしても答案照合を保つ。

**Architecture:** 重複識別と組番号の編集判断を純粋モジュールに分離する。既存の内部キーを保持し、名前だけの変更では名簿を書かない。フォーム保存を既存FIFOへ参加させる。

**Tech Stack:** 現行JavaScript/localStorage/保存排他、Node test/Playwrightと既存のPDF合成fixture。

**Spec:** `docs/superpowers/specs/2026-12-01-grading-organization-design.md` §5、§7～8。実行順/環境は親計画`2026-12-01-grading-organization.md`。

## Global Constraints

- クラス登録の基本情報を「学校名 → 学年 → クラス名」の順にし、「組（マーク照合用）」の独立入力欄を通常画面から外す。人数・名簿登録など既存機能は残す。
- 重複は「学校・学年・クラス名」の組み合わせで判定する。
- クラス表示名の編集では内部キー・名簿・出席番号・答案割当・設問採点を変更しない。
- マーク欄の対応範囲は現行の1～8を維持する。
- 設定の変更だけで過去の所属や年度を推測して書き換えない。

## Review Focus

1. 全角/半角の同学年重複だけを拒否し、別学校/別学年の同名は許す。
2. 保存待機中のDOM/編集対象の変更が別クラスの書込にならない。
3. 2つ目の書込失敗で、改名だけの操作が名簿を置換したり変更済みメモリを残したりしない。
4. 11組や未知の組、複数クラスの同じ番号でページ順に割り当てない。
5. 古い名前・明示番号は表示だけで再計算せず、既存の名前のみ変更や履歴スナップショットを保つ。

---

### Task 1: クラスの識別・番号導出とフォーム保存を接続する

**Files:** Create `assets/yutori-class-identity.js`, `tests/class-identity.test.mjs`, `tests/class-settings-ui.test.mjs`; modify `index.html`, `sw.js`, `tests/assessment-context-ui.test.mjs`（既存の直接save呼出をawait）、`tests/backup-pwa.test.mjs`（asset検査）。

**Interfaces:**

```text
global YutoriClassIdentity
ClassIdentityError extends Error {problems:Array<{code:string,message:string}>}
normalizedIdentity(value:string) -> string // 現行同等NFKC、空白除去、ja小文字化
profileIdentity(profile, classKey:string) -> string // JSON配列で学校/生の学年/表示名を構成
parseClassGroupLabel(label:string) -> {kind:'supported'|'unsupported-number'|'named',group:number|null}
effectiveClassGroup(profile,classKey:string) -> number|null
prepareClassEdit(profiles, editingKey:string|null, draftProfile) -> {profile,requiresConfirmation:boolean,previousGroup:number|null,nextGroup:number|null}
index: persistClassEdit({editingKey,profile,rosterChanged:boolean,roster:Array}) -> Promise<void>
index: saveClassFromModal() -> Promise<boolean> // 画面側でエラー表示、成功以外は閉じない
```

`profileIdentity`は学年を勝手に別ラベルへ統合しない。数字文字列も部分一致ではなく厳密に読む。parseはNFKC+trim後、数字だけ/数字+組/数字学年とハイフンと数字組の全体一致だけ。1～8はsupported、11組や6-11はunsupported-number、設定だけの名前はnamed。新規のnamed/unsupportedはgroup:nullで要確認へ進める。`group` own:nullは明示的な未対応であり、内部キーへのfallbackを禁止する。有効な旧明示groupはそのまま使う。group欠如時は明示された表示名を厳密に読み、表示名も欠如/空欄の旧データだけ、厳密な旧キー6-1等を互換用に読める。表示名11組なのに内部キー6-1から1を拾わない。新規内部キーには__proto__/constructor/prototypeを使わず、旧不正キーは診断して明示編集を拒否し、他のプロフィールやobject prototypeを変えない。

改名判断:名前が同じなら既存の有効番号を保持。既存のnamedへ表示名を変える場合も有効な旧明示番号を保持し、従来の履歴テストを壊さない。新しいsupported名ならその番号、unsupported-numberへ明示変更ならnullとする。有効な旧番号と違う場合は保存前に確認し、拒否なら何も変更しない。新規名の判断に内部キーの数字を使わない。

- [ ] **Step 1: 純粋なREDを書く。** 5年1組が存在しても6年6-1→１組を許す。同じ学校/学年の全角同名だけを拒否する。次の期待値と、入力不変・明示nullのfallback禁止を固定する。

```js
for(const label of ['1','１','1組','１組','6-1']) assert.deepEqual(api.parseClassGroupLabel(label),{kind:'supported',group:1});
assert.deepEqual(api.parseClassGroupLabel('11組'),{kind:'unsupported-number',group:null});
assert.equal(api.effectiveClassGroup({className:'11組',group:null},'6-1'),null);
assert.equal(api.effectiveClassGroup({className:'11組'},'6-1'),null);
assert.equal(api.effectiveClassGroup({className:'11組',group:1},'6-1'),1); // 未編集の旧明示設定
```

- [ ] **Step 2: 実フォームのREDを書く。** ラベルのDOM順が学校名/学年/クラス名で、`classGroupInput`がなく、人数/名簿/色/削除が残ることを確認。実ボタンで6-1→1組を保存し、キー・名簿・採点・reporting・PDF Blobが同一であることを比較する。名前変更だけではrosterキーへのsetItemが0回であることを確認する。
- [ ] **Step 3: 保存と実照合のREDを書く。** backup保持中にsaveを連打し、待機中に別モーダルを開こうとしても元のsnapshotだけを扱う。restoreはqueued saveを取消。1回目/2回目のStorage失敗、確認拒否、未知/敵対的な旧プロフィールで成功表示が出ないことを検証する。合成PDFの1/2組、全角名、同番号の複数候補、11組への改名後を実際の`resolvePageClass`/割当フローで確認し、既存の割当を変えず新規分だけ要確認とする。
- [ ] **Step 4: REDを実行。** `node --test --test-concurrency=2 --test-reporter=spec tests/class-identity.test.mjs tests/class-settings-ui.test.mjs`。現在の別学年拒否/番号欄/失敗時のメモリ変更を再現する。
- [ ] **Step 5: 純粋APIとフォームを実装。** script/SWへ接続し、通常の`migrateClassName`は呼ばない。カードの余分な「組（照合用）」表示も外す。新規の表示名に応じるgroupはJSで計算し、隠しDOM欄を保存元にしない。旧プロフィールはロードだけでは更新しない。選択された複数クラスに明示的に不明/未対応の番号がある場合は、古い番号で自動割当しない。単独クラスの現行の出席番号照合と不一致警告は維持する。
- [ ] **Step 6: 保存を実装。** submit時に対象キー・全入力・最初の名簿テキストとの変更有無をlocal snapshotにし、`runPersistenceOperation`へ渡す。待機callbackでDOMや可変`editingClassName`を読み直さない。保存中の閉じる/再送信を制御し、拒否Promiseを未処理にしない。最新rawプロフィール/名簿へ対象キーだけをmergeする。名前のみならプロフィール1キーだけを書く。名簿を明示編集した場合だけ従来のparseを使い、2キーの古いraw値を保持して書込失敗時に復旧する。メモリ更新/close/refreshは全書込成功後。復旧も失敗したらその旨を表示し成功扱いにしない。一般のクラッシュ原子的トランザクションや別タブ同時名簿編集の統合は追加しない。queued Promiseを事前trackPersistenceせず既存FIFOの登録に任せる。
- [ ] **Step 7: GREENと互換確認。** 上記2ファイル＋`tests/assessment-context-ui.test.mjs tests/backup-save-ui.test.mjs tests/backup-restore.test.mjs tests/backup-restore-counts.test.mjs tests/backup-pwa.test.mjs`を並列数2で実行。`ordinary settings changes keep historic affiliation...`の直接saveはawaitする。未知の旧ラベル・保存済みgroupを保ち、320/1200pxのタップ/スクロール/エラー表示を確認。一般のクラス削除処理を無関係に作り直さない。
- [ ] **Step 8: コミット。** `feat: simplify class settings and preserve mark matching`。独立確認後、年度計画へ進む。親計画の統合タスクまで公開・版変更をしない。

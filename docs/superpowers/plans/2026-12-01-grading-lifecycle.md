# 採点の完了・復帰 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 先生の手動操作で進行中と終了済みを行き来し、答案なしが残っていても採点トップを整理できるようにする。

**Architecture:** 採点値とは別の任意プロパティ`gradingLifecycle`をセッションに持たせる。純粋な検証・変更と、既存FIFO内での保存・DOM反映を分離する。

**Tech Stack:** 同梱JavaScript、localStorage、既存保存排他、Node test/Playwright。

**Spec:** `docs/superpowers/specs/2026-12-01-grading-organization-design.md` §4、§7～8。全体の順序/環境は`docs/superpowers/plans/2026-12-01-grading-organization.md`。

## Global Constraints

- 「採点を完了」で進行中の一覧から外し、終了済みとして残す。未受験者が残っていても操作可能。
- 終了済み一覧に「採点を再開するに戻す」を用意し、誤操作を取り消せるようにする。
- 移動・復帰で採点結果、答案、未受験者情報を変更しない。
- 個票の机・本棚と採点の終了状態を結合しない。終了はデータ削除ではない。
- 一般的な同時採点の競合統合は追加しない。

## Review Focus

1. 古い別タブが終了・復帰後に採点保存する場合、最新の作業状態を維持する。
2. dirtyな採点の保存失敗では、終了操作を成功扱いにせず再試行できる。
3. 旧/未来/不正な状態を自動完了や正常な未設定に隠さない。
4. バックアップ待機中の連打・復元による待機取消で、別セッションを移動しない。
5. 完了→復帰→個別PDF追加と個票/CSV出力で、欠席・途中・0点を変換しない。

---

### Task 1: 作業状態とトップ画面を接続する

**Files:** Create `assets/yutori-grading-lifecycle.js`, `tests/grading-lifecycle.test.mjs`, `tests/grading-lifecycle-ui.test.mjs`; modify `index.html`, `sw.js`, `tests/backup-pwa.test.mjs`（追加assetの検査のみ）。

**Interfaces:**

```text
global YutoriGradingLifecycle
Problem = {code:string,message:string,sessionId?:string}
Lifecycle = {version:1,state:'active'|'finished',changedAt:nonnegative finite integer}
readLifecycle(session) -> {state:'active'|'finished'|'invalid',problems:Problem[]}
withLifecycle(session, state:'active'|'finished', now:number) -> newSession
index: setGradingLifecycle(sessionId:string, state:'active'|'finished') -> Promise<void>
index: resumeClassLabel(classKey:string) -> string // profile.classNameまたはkey、学校/学年なし
```

欠如は旧データのactive。存在する不正値・未対応versionはinvalid。`withLifecycle`は入力を変更せず、対象状態がすでに同じなら日時も変えず返す。一般の採点status/完了率と連動しない。

- [ ] **Step 1: 純粋なREDを書く。** 次のリテラル期待値を固定し、withLifecycle前後で採点・名簿・reporting・lastSavedAtが同一であることを比較する。不正/未来stateはproblemsを持ち移動を拒否する。

```js
const source={id:'s',lastSavedAt:7,grades:{'k::1::0':{mark:'ng'}},answers:{k:[{no:1,name:'合成児童',pageId:'p'}]}};
const before=structuredClone(source);
assert.equal(api.readLifecycle({}).state, 'active');
assert.equal(api.readLifecycle(api.withLifecycle(source,'finished',12)).state,'finished');
assert.equal(api.withLifecycle(api.withLifecycle(source,'finished',12),'finished',13).gradingLifecycle.changedAt,12);
assert.deepEqual(source,before);
```

- [ ] **Step 2: ブラウザのREDを書く。** `新しく採点を始める`と進行中カード、閉じた`終了済み（件数）`を操作。欠席/答案なし/全員採点済みの3セッションを明示的に完了・復帰し、結果・Blob・未受験と本棚IDを比較。`1組 02 合成児童`に学校/学年が混ざらないこと、0件表示、不正名がtextのままであることをassertする。
- [ ] **Step 3: 保存境界のREDを追加する。** 2つの同一originの実ページで両方向の状態変更→もう一方の通常自動保存を再現。dirty timerのない失敗再試行、backup保持中の連打、restoreでqueued操作AbortError、欠如/future状態の通常保存保持も検証。状態変更自体ではlastSavedAtが変わらず、保留採点のflush分だけは更新を許す。
- [ ] **Step 4: REDを実行。** `node --test --test-concurrency=2 --test-reporter=spec tests/grading-lifecycle.test.mjs tests/grading-lifecycle-ui.test.mjs`。欠落API/未分離一覧による失敗を確認する。
- [ ] **Step 5: 純粋APIと保存処理を実装。** 上記moduleをscript/SWへ登録。`setGradingLifecycle`は`runPersistenceOperation`内でpending gradeをflushし、最新raw sessionsから一致するIDがちょうど1件あることを確認してそのレコードだけを更新、成功後にactive copyを同期する。欠落/重複IDを「先頭を採用」で処理しない。Promise拒否はUIに表示し連打をまとめる。通常採点保存では最新stored gradingLifecycleのownプロパティ（欠如も）をreportingと同様に維持。新規読込時の前セッションの状態は引き継がず、再開は保存済みの任意状態を保持。queued操作を先にtrackPersistenceへ登録してbackup待機を自己deadlockさせない。
- [ ] **Step 6: トップを実装。** `renderResumeList`を進行中と終了済みに分ける。終了確認は未受験人数を示し、拒否なら無変更。復帰自体は移動だけ。旧データはactive、不正stateは理由付きで安全に確認可能な診断として残し、黙って消さない。finished側の個別PDF追加は復帰後の既存導線を使う。閲覧/結果表示は終了状態を戻さない。
- [ ] **Step 7: GREENと視覚確認。** 上記2ファイル＋`tests/assessment-context-ui.test.mjs tests/results-export-ui.test.mjs tests/backup-save-ui.test.mjs tests/backup-restore.test.mjs tests/backup-pwa.test.mjs`を並列数2で実行。実バックアップ復元前後の状態と、旧バックアップactiveを検証。320/1200pxで長い未受験名・ボタン・折りたたみのタップを確認する。
- [ ] **Step 8: コミット。** `feat: organize active and finished grading sessions`。独立確認へ渡し、次はクラス設定計画。一般のversion更新は親計画の統合タスクに任せる。

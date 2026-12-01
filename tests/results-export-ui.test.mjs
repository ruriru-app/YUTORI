import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { before, beforeEach, afterEach, after } from "node:test";
import { createYutoriBrowser } from "./helpers/yutori-browser.mjs";

let harness, page, pageErrors, downloads, dialogs, acceptConfirmation;
before(async () => { harness = await createYutoriBrowser(); });
beforeEach(async () => {
  page = await harness.freshPage({ pathname: "/", timezoneId: "Asia/Tokyo", acceptDownloads: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  pageErrors = []; downloads = []; dialogs = []; acceptConfirmation = true;
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("download", download => downloads.push(download));
  page.on("dialog", dialog => {
    dialogs.push(dialog.message());
    return acceptConfirmation || dialog.type() !== "confirm" ? dialog.accept() : dialog.dismiss();
  });
});
afterEach(async () => { await page?.context().close(); assert.deepEqual(pageErrors, []); });
after(async () => { await harness?.close(); });

const east = { schoolName: "東小", grade: "6", academicYear: 2026, term: "term1", className: "１組" };
const west = { ...east, schoolName: "西小" };
const second = { ...east, className: "２組" };
const hostile = '<img src=x onerror="window.fixtureExecuted=true">';
const student = { no: 1, name: "=架空 太郎", pageId: "synthetic-page" };
const testSession = (id, title, contexts, extra = {}) => ({
  id, selectedTestId: "synthetic-original", assignmentMode: "attendance-mark",
  testName: title, displayTitle: title, subject: "算数", unit: "合成",
  titleVisibility: { grade: false, subject: false, unit: false, testName: true },
  classes: Object.keys(contexts), questions: ["問1", "問2"], modelAnswers: ["答1", "答2"],
  answers: Object.fromEntries(Object.keys(contexts).map(key => [key, [student]])),
  grades: Object.fromEntries(Object.keys(contexts).flatMap(key => [[`${key}::1::0`, { mark: "ok", score: 999 }],
    [`${key}::1::1`, { mark: "partial", score: 999 }]])),
  fullScore: 4, partialScore: 2, questionScores: [null, { ok: 6, partial: 3 }],
  files: [], pdfPages: [], lastSavedAt: 1100, reporting: { version: 1, classes: contexts }, ...extra,
});
const a = testSession("a", "計算 A", { one: east, two: second });
const b = testSession("b", "読解 B", { one: { ...east, term: "term2" } }, { subject: "国語" });
const otherSchool = testSession("west", "西小だけ", { one: west });
const previousYear = testSession("old", "前年だけ", { one: { ...east, academicYear: 2025 } });
const otherGrade = testSession("grade", "他学年だけ", { one: { ...east, grade: "5" } });

async function seed(...sessions) {
  await page.evaluate(sessions => localStorage.setItem(sessionsKey(), JSON.stringify(sessions)), sessions);
}
const nav = () => page.getByRole("navigation", { name: "主要メニュー" });
const screen = () => page.locator("#resultsExportScreen");
const filters = () => page.locator("#resultsExportControls");
const matches = () => page.locator("#resultsExportMatches");
const others = () => page.locator("#resultsExportOthers");
const repair = () => page.locator("#resultsExportRepair");
const selected = () => page.locator("#resultsExportSelected");
const preview = () => page.locator("#resultsExportPreview");
const notices = () => page.locator("#resultsExportNotice");
const editor = () => page.getByRole("dialog", { name: "出力区分の設定" });
const choose = (parent, name) => parent.getByRole("checkbox", { name });
const search = () => page.getByRole("searchbox", { name: "検索" });
const csvButton = () => screen().getByRole("button", { name: "CSVを書き出す", exact: true });
const otherToggle = () => others().locator("summary");
const repairToggle = () => repair().locator("summary");

async function openResults() {
  const entry = nav().getByRole("button", { name: "結果出力", exact: true });
  assert.equal(await entry.count(), 1, "results export needs its own navigation entry");
  await entry.click();
  assert.equal(await screen().count(), 1, "results export needs its own screen");
  await screen().waitFor({ state: "visible" });
}
async function setScope(school = "東小", grade = "6", year = "2026") {
  await filters().getByLabel("学校", { exact: true }).selectOption(school);
  await filters().getByLabel("学年", { exact: true }).selectOption(grade);
  await filters().getByLabel("年度", { exact: true }).selectOption(year);
}
async function openScope(...scope) {
  await openResults();
  await setScope(...scope);
}
async function csv() {
  const pending = page.waitForEvent("download");
  await csvButton().click();
  const download = await pending;
  return { filename: download.suggestedFilename(), text: await readFile(await download.path(), "utf8") };
}
async function fillEditor(year = "2026", term = "term1") {
  await editor().getByLabel("年度", { exact: true }).fill(year);
  await editor().getByLabel("学期", { exact: true }).selectOption(term);
}
const save = () => editor().getByRole("button", { name: "保存", exact: true });
const cancel = () => editor().getByRole("button", { name: "キャンセル", exact: true });

async function createBackup(appVersion) {
  return page.evaluate(async appVersion => {
    const root = await navigator.storage.getDirectory();
    const primary = await root.getFileHandle("export-fixture.yutori", { create: true });
    YutoriBackup.configure({ ...(appVersion ? { appVersion } : {}), pickSaveFile: () => Promise.resolve(primary) });
    const result = await YutoriBackup.savePrimaryBackup();
    if (!result.ok) throw new Error("Fixture backup did not complete");
    globalThis.fixtureArchive = await primary.getFile();
    return (await YutoriBackupArchive.readArchiveStream(fixtureArchive)).manifest.appVersion;
  }, appVersion);
}
async function restoreBackup() {
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const safetyHandle = await root.getFileHandle("export-fixture-safety.yutori", { create: true });
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(safetyHandle), reload: () => {} });
    const candidate = await YutoriBackup.inspectRestoreFile(fixtureArchive);
    const safetyBackup = await YutoriBackup.saveSafetyBackup(candidate);
    YutoriBackup.setRestoreConfirmation(true);
    await YutoriBackup.replaceWithCandidate(candidate, safetyBackup);
  });
  await page.reload();
  await page.evaluate(() => yutoriAppInitialization);
}

test("four navigation items keep the existing desk, bookshelf and return-PDF preview under individual export", async () => {
  await seed(a);
  const order = ["テスト一覧", "採点", "個票出力", "結果出力"];
  assert.deepEqual(await nav().getByRole("button").allTextContents(), order);
  assert.deepEqual(await page.locator("#mainNavPanel .sidebar-nav-label").allTextContents(), order);
  await nav().getByRole("button", { name: "個票出力" }).click();
  assert.match(await page.locator("#sidebarCurrentLabel").innerText(), /個票出力/);
  const desk = page.locator("#outputSessionCards"), shelf = page.locator("#outputSessionCatalog");
  await desk.getByRole("button", { name: "本棚へ収納" }).click();
  assert.equal(await desk.getByText("計算 A").count(), 0);
  await shelf.getByRole("button", { name: "机に戻す" }).click();
  await desk.getByRole("button", { name: "返却資料を作る" }).click();
  assert.equal(await page.getByText("返却用PDFプレビュー", { exact: true }).isVisible(), true);
  assert.equal(await page.getByRole("button", { name: "PDFに保存", exact: true }).isVisible(), true);
});

test("school, grade and year are required; optional filters partition matches and other in-scope classes", async () => {
  await seed(a, b, otherSchool, previousYear, otherGrade);
  await openResults();
  const count = () => matches().getByRole("checkbox").count();
  assert.equal(await count(), 0);
  assert.equal(await csvButton().isDisabled(), true);
  await filters().getByLabel("学校", { exact: true }).selectOption("東小");
  assert.equal(await count(), 0);
  await filters().getByLabel("学年", { exact: true }).selectOption("6");
  assert.equal(await count(), 0);
  await filters().getByLabel("年度", { exact: true }).selectOption("2026");
  assert.equal(await count(), 3);
  assert.equal(await matches().locator('input:checked').count(), 0);
  await filters().getByLabel("学期", { exact: true }).selectOption("term1");
  assert.equal(await count(), 2);
  await filters().getByLabel("クラス", { exact: true }).selectOption("two");
  assert.equal(await count(), 1);
  assert.equal(await choose(matches(), /計算 A.*２組/).count(), 1);
  await filters().getByLabel("教科", { exact: true }).selectOption("国語");
  assert.equal(await count(), 0);
  await filters().getByLabel("教科", { exact: true }).selectOption("算数");
  await search().fill("読解");
  assert.equal(await count(), 0);
  await search().fill("計算 ａ");
  assert.equal(await count(), 1);
  await otherToggle().click();
  assert.equal(await others().getByRole("checkbox").count(), 2);
  assert.equal(await choose(others(), /計算 A.*２組/).count(), 0);
  assert.doesNotMatch(await others().innerText(), /西小だけ|前年だけ|他学年だけ/);
  assert.equal(downloads.length, 0);
});

test("visible bulk actions leave hidden selections intact and first-selection column order survives moving between screens", async () => {
  await seed(a, b, otherSchool, otherGrade, previousYear);
  await openScope();
  await choose(matches(), /計算 A.*１組/).check();
  await choose(matches(), /読解 B/).check();
  await search().fill("計算");
  await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 3);
  assert.match(await selected().innerText(), /2列/);
  assert.deepEqual(await preview().getByRole("columnheader").allTextContents(),
    ["クラス", "出席番号", "氏名", "計算 A（１学期・10点満点）", "読解 B（２学期・10点満点）"]);
  await otherToggle().click();
  assert.equal(await choose(others(), /読解 B/).isChecked(), true);
  await otherToggle().click();
  await nav().getByRole("button", { name: "テスト一覧" }).click();
  await openResults();
  assert.equal(await search().inputValue(), "計算");
  assert.equal(await choose(matches(), /計算 A.*２組/).isChecked(), true);
  await screen().getByRole("button", { name: "表示中の選択を解除" }).click();
  assert.doesNotMatch(await selected().innerText(), /計算 A/);
  assert.match(await selected().innerText(), /読解 B/);
  assert.match(await selected().innerText(), /1列/);
  await choose(matches(), /計算 A.*２組/).check();
  assert.deepEqual((await preview().getByRole("columnheader").allTextContents()).slice(3),
    ["読解 B（２学期・10点満点）", "計算 A（１学期・10点満点）"]);
  acceptConfirmation = false;
  await filters().getByLabel("年度", { exact: true }).selectOption("2025");
  assert.equal(await filters().getByLabel("年度", { exact: true }).inputValue(), "2026");
  assert.match(dialogs.at(-1), /選択/);
  acceptConfirmation = true;
  await filters().getByLabel("学年", { exact: true }).selectOption("5");
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 0);
  await setScope();
  await choose(matches(), /計算 A.*１組/).check();
  await filters().getByLabel("年度", { exact: true }).selectOption("2025");
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 0);
  await setScope();
  await choose(matches(), /計算 A.*１組/).check();
  await filters().getByLabel("学校", { exact: true }).selectOption("西小");
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 0);
});

test("year and affiliation recovery works before any scope exists and preserves each orphan’s data", async () => {
  const unset = testSession("unset", "年度未設定の記録", { one: { ...east, academicYear: null, term: null } });
  const incomplete = testSession("unknown", "所属未確定の記録", { missing: { ...east, schoolName: "", className: "" } });
  const orphan = testSession("deleted", "設定削除済みの記録", { gone: east });
  delete orphan.reporting;
  await seed(unset, incomplete, orphan);
  await openResults();
  await repairToggle().click();
  await choose(repair(), /年度未設定の記録/).check();
  await choose(repair(), /所属未確定の記録/).check();
  await choose(repair(), /設定削除済みの記録/).check();
  await repair().getByRole("button", { name: "選択した区分を設定" }).click();
  await editor().waitFor();
  await fillEditor();
  const groups = editor().getByRole("group").filter({ has: page.getByLabel("学校名", { exact: true }) });
  assert.equal(await groups.count(), 3);
  const missing = groups.filter({ hasText: "所属未確定の記録" });
  const deleted = groups.filter({ hasText: "設定削除済みの記録" });
  assert.equal(await deleted.getByLabel("学校名", { exact: true }).inputValue(), "");
  for (const group of [missing, deleted]) {
    await group.getByLabel("学校名", { exact: true }).fill("東小");
    await group.getByLabel("学年", { exact: true }).fill("6");
    await group.getByLabel("クラス表示名", { exact: true }).fill(group === missing ? "３組" : "４組");
  }
  await save().click();
  await editor().waitFor({ state: "hidden" });
  await setScope();
  assert.equal(await matches().getByRole("checkbox").count(), 3);
  assert.equal(await matches().locator("input:checked").count(), 0);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey())));
  assert.deepEqual(saved, [ { ...unset, reporting: { version: 1, classes: { one: east } } },
    { ...incomplete, reporting: { version: 1, classes: { missing: { ...east, className: "３組" } } } },
    { ...orphan, reporting: { version: 1, classes: { gone: { ...east, className: "４組" } } } } ]);
});

test("repair remains global before scope, then excludes known foreign boundaries and clears hidden checks", async () => {
  const wrongSchool = testSession("repair-west", "別の学校", { one: { ...west, academicYear: null } });
  const wrongGrade = testSession("repair-grade", "別の学年", { one: { ...east, grade: "5", academicYear: null } });
  const wrongYear = testSession("repair-year", "別の年度", { one: { ...east, academicYear: 2025, className: "" } });
  const wrongRaw = testSession("repair-raw", "別の学校・無効な学期", { one: { ...west, term: "invalid" } });
  const incomplete = testSession("repair-label", "表示名未設定", { one: { ...east, className: "" } });
  const orphan = testSession("repair-orphan", "所属の手掛かりなし", { one: east });
  delete orphan.reporting;
  await seed(a, wrongSchool, wrongGrade, wrongYear, wrongRaw, incomplete, orphan);
  await openResults();
  await repairToggle().click();
  assert.equal(await repair().getByRole("checkbox").count(), 6);
  await choose(repair(), /別の学校 —/).check();
  await choose(repair(), /別の学年/).check();
  await choose(repair(), /別の年度/).check();
  await choose(repair(), /所属の手掛かりなし/).check();

  await setScope();
  assert.equal(await repair().getByRole("checkbox").count(), 2);
  assert.equal(await choose(repair(), /表示名未設定/).count(), 1);
  assert.equal(await choose(repair(), /所属の手掛かりなし/).isChecked(), true);
  assert.equal(await choose(matches(), /表示名未設定/).count(), 0);
  await repair().getByRole("button", { name: "選択した区分を設定" }).click();
  assert.equal(await editor().getByLabel("学校名", { exact: true }).count(), 1);
  assert.match(await editor().innerText(), /所属の手掛かりなし/);
  await cancel().click();
  for (const session of [wrongSchool, wrongGrade, wrongYear, wrongRaw]) {
    await page.evaluate(id => openResultsContextEditor([JSON.stringify([id, "one"])]), session.id);
    assert.equal(await editor().isVisible(), false, `${session.id} must not open an editor outside the selected scope`);
  }
  await page.evaluate(ids => openResultsContextEditor(ids.map(id => JSON.stringify([id, "one"]))), [orphan.id, wrongSchool.id]);
  assert.equal(await editor().isVisible(), false, "an out-of-scope batch must not silently edit a subset");

  await filters().getByLabel("学校", { exact: true }).selectOption("西小");
  assert.equal(await choose(repair(), /別の学校 —/).isChecked(), false);
  assert.equal(await choose(repair(), /表示名未設定/).count(), 0);
  await filters().getByLabel("学校", { exact: true }).selectOption("東小");
  await filters().getByLabel("学年", { exact: true }).selectOption("5");
  assert.equal(await choose(repair(), /別の学年/).isChecked(), false);
  await filters().getByLabel("学年", { exact: true }).selectOption("6");
  await filters().getByLabel("年度", { exact: true }).selectOption("2025");
  assert.equal(await choose(repair(), /別の年度/).isChecked(), false);
});

test("confirmed selections with unset terms can be edited in one batch without changing an unchecked sibling", async () => {
  const unsetEast = { ...east, term: null }, unsetSecond = { ...second, term: null };
  const x = testSession("bulk-a", "区分一括 A", { one: unsetEast, two: unsetSecond });
  const y = testSession("bulk-b", "区分一括 B", { one: unsetEast });
  await seed(x, y);
  await openScope();
  const bulk = selected().getByRole("button", { name: "選択した区分を一括設定", exact: true });
  assert.equal(await bulk.count(), 1, "confirmed selections need their own bulk editor");
  assert.equal(await bulk.isDisabled(), true);
  await choose(matches(), /区分一括 A.*１組.*学期未設定/).check();
  await choose(matches(), /区分一括 B.*学期未設定/).check();
  await bulk.click();
  assert.equal(await editor().getByLabel("クラス表示名", { exact: true }).count(), 2);
  assert.equal(await editor().getByLabel("年度", { exact: true }).inputValue(), "2026");
  assert.equal(await editor().getByLabel("学期", { exact: true }).inputValue(), "unknown");
  await editor().getByLabel("学期", { exact: true }).selectOption("term2");
  await save().click();
  await editor().waitFor({ state: "hidden" });
  assert.deepEqual((await preview().getByRole("columnheader").allTextContents()).slice(3),
    ["区分一括 A（２学期・10点満点）", "区分一括 B（２学期・10点満点）"]);
  assert.equal(await choose(matches(), /区分一括 A.*２組.*学期未設定/).isChecked(), false);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey()))), [
    { ...x, reporting: { version: 1, classes: { one: { ...east, term: "term2" }, two: unsetSecond } } },
    { ...y, reporting: { version: 1, classes: { one: { ...east, term: "term2" } } } },
  ]);
});

test("editing selected context respects cancellation, quota failure and backup exclusion, then removes moved selections", async () => {
  await seed(a, b, previousYear);
  await openScope();
  await choose(matches(), /計算 A.*１組/).check();
  await choose(matches(), /読解 B/).check();
  const openEditor = () => selected().getByRole("button", { name: /計算 A.*区分を設定/ }).click();
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey())));
  await openEditor();
  await fillEditor("2025");
  await cancel().click();
  assert.deepEqual(await read(), [a, b, previousYear]);
  await openEditor();
  await fillEditor("2025");
  await page.evaluate(() => {
    globalThis.fixtureSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === sessionsKey()) throw new DOMException("Fixture quota", "QuotaExceededError");
      return fixtureSetItem.call(this, key, value);
    };
  });
  await save().click();
  await editor().getByRole("alert").filter({ hasText: /保存できません/ }).waitFor();
  assert.deepEqual(await read(), [a, b, previousYear]);
  await page.evaluate(() => {
    Storage.prototype.setItem = fixtureSetItem;
    globalThis.fixtureBackup = runExclusiveOperation("backup", () => new Promise(resolve => { globalThis.releaseFixtureBackup = resolve; }));
  });
  await save().click();
  assert.equal(await save().isDisabled(), true);
  assert.equal(await cancel().isDisabled(), true);
  await page.keyboard.press("Escape");
  assert.equal(await editor().isVisible(), true);
  assert.deepEqual(await read(), [a, b, previousYear]);
  await page.evaluate(async () => { releaseFixtureBackup(); await fixtureBackup; });
  await editor().waitFor({ state: "hidden" });
  assert.match(await notices().innerText(), /区分.*変|範囲.*外/);
  assert.doesNotMatch(await selected().innerText(), /計算 A/);
  assert.match(await selected().innerText(), /読解 B/);
  assert.deepEqual(await read(), [{ ...a, reporting: { version: 1, classes: { one: { ...east, academicYear: 2025 }, two: second } } }, b, previousYear]);
  assert.doesNotMatch((await csv()).text, /計算 A/);
});

test("real download contains a hand-checked scoped BOM CSV and does not touch originals, scores, PDFs or shelf state", async () => {
  const x = testSession("x", "=集計", { one: east, two: second }, {
    answers: { one: [student, { no: 2, name: "欠席者", absent: true }, { no: 3, name: "未採点者", pageId: "synthetic-page" },
      { no: 4, name: "途中者", pageId: "synthetic-page" }, { no: 5, name: "答案なしの児童" }],
      two: [{ ...student, name: "別クラスの児童" }] },
    grades: { ...a.grades, "one::4::0": { mark: "ng", score: 99 } },
    files: [{ name: "synthetic.pdf" }], pdfPages: [{ id: "synthetic-page", name: "synthetic.pdf", width: 10, height: 10 }],
  });
  await seed(x, b, otherSchool);
  await page.evaluate(async () => {
    localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([{ id: "synthetic-original", questions: ["original"] }]));
    localStorage.setItem("yutori_rosters", JSON.stringify({ one: [{ no: 1, name: "current roster, not a snapshot" }] }));
    outputLibraryState.shelvedIds.add("b"); saveOutputShelvedSessionIds();
    await savePdfFilesToIndexedDB("x", [new File(["synthetic bytes"], "synthetic.pdf")]);
    await savePdfPageToIndexedDB("x", { id: "synthetic-page", name: "synthetic.pdf" }, new Blob(["synthetic image"]));
    await runPersistenceOperation(flushYutoriAutoSaves, "fixture-baseline");
  });
  const snapshot = () => page.evaluate(async () => {
    const db = await openYutoriDb();
    try {
      const stores = await Promise.all(["pdfPages", "pdfFiles"].map(store => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      })));
      return { storage: YutoriBackupStorage.collectLocalStorageEntries(), activeGrades: gradingState.grades,
        shelf: [...outputLibraryState.shelvedIds], pdf: await Promise.all(stores.flat().map(async item => ({ ...item, blob: await item.blob.text() }))) };
    } finally { db.close(); }
  });
  const before = await snapshot();
  await openScope();
  const firstClassCard = choose(matches(), /=集計.*１組/).locator("xpath=../..");
  assert.match(await firstClassCard.innerText(), /算数.*合成.*2026年度/);
  assert.match(await firstClassCard.innerText(), /採点完了 1人.*未完了 3人.*欠席 1人/);
  await firstClassCard.getByRole("button", { name: /年度・学期を設定/ }).click();
  assert.equal(await editor().getByLabel("年度", { exact: true }).inputValue(), "2026");
  await cancel().click();
  await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
  assert.equal(await preview().getByRole("row").count(), 7);
  assert.match(await screen().innerText(), /東小・6年・2026年度.*6行.*2テスト列/);
  assert.doesNotMatch(await page.locator("#workspaceHint").innerText(), /先に/);
  assert.deepEqual(await csv(), { filename: "東小_2026年度_6年_テスト結果.csv", text:
    "\uFEFF\"クラス\",\"出席番号\",\"氏名\",\"'=集計（１学期・10点満点）\",\"読解 B（２学期・10点満点）\"\r\n" +
    "\"１組\",1,\"'=架空 太郎\",7,7\r\n\"１組\",2,\"欠席者\",\"欠席\",\"対象外\"\r\n" +
    "\"１組\",3,\"未採点者\",\"未採点\",\"対象外\"\r\n\"１組\",4,\"途中者\",\"採点途中\",\"対象外\"\r\n" +
    "\"１組\",5,\"答案なしの児童\",\"答案なし\",\"対象外\"\r\n\"２組\",1,\"別クラスの児童\",7,\"対象外\"\r\n" });
  assert.deepEqual(await snapshot(), before);
});

test("restored markup remains literal in candidates, preview and errors; an invalid or removed selection never downloads", async () => {
  const bad = testSession("bad", hostile, { one: east }, { grades: { "one::1::0": { mark: "broken" } } });
  const html = testSession("html", `素の文字 ${hostile}`, { htmlClass: { ...east, className: "検証組" } },
    { answers: { htmlClass: [{ ...student, name: hostile }] } });
  // Restore these verbatim, including the malformed grading evidence.
  const duplicate = testSession("same-id", "識別子が重複", { one: east });
  await seed(html, bad, { id: "sentinel", classes: [null], grades: {} }, duplicate, duplicate, a);
  await createBackup();
  await seed(a);
  await restoreBackup();
  await openScope();
  assert.equal(await csvButton().isDisabled(), true);
  assert.equal(await choose(matches(), /識別子が重複|sentinel/).count(), 0);
  assert.match(await notices().innerText(), /重複/);
  await choose(matches(), /素の文字/).check();
  assert.match(await preview().innerText(), /<img src=x/);
  await choose(matches(), /^<img src=x/).check();
  assert.match(await notices().innerText(), /採点値/);
  assert.match(await notices().innerText(), /<img src=x/);
  assert.equal(await csvButton().isDisabled(), true);
  assert.equal(await page.locator('img[src="x"]').count(), 0);
  assert.equal(await page.evaluate(() => Boolean(window.fixtureExecuted)), false);
  await choose(matches(), /^<img src=x/).uncheck();
  await choose(matches(), /計算 A.*１組/).check();
  await seed(b, a); // Simulate a saved deletion from another app view/tab.
  await csvButton().click();
  await notices().getByText(/削除|見つかりません/).first().waitFor();
  assert.equal(downloads.length, 0);
  assert.doesNotMatch(await preview().innerText(), /素の文字/);
  assert.match(await preview().innerText(), /計算 A/);
  await seed(b, { ...a, reporting: { version: 1, classes: { one: west, two: second } } });
  await csvButton().click();
  await notices().getByText(/範囲.*外|区分.*変/).first().waitFor();
  assert.equal(downloads.length, 0);
});

test("a failed pending grade blocks result export until it is durable, both at entry and download", async () => {
  await seed(a);
  await page.evaluate(async () => {
    await resumeGradingSession("a");
    globalThis.fixtureSetItem = Storage.prototype.setItem;
    globalThis.fixtureRejectWrites = true;
    Storage.prototype.setItem = function(key, value) {
      if (fixtureRejectWrites && key === sessionsKey()) throw new DOMException("Fixture quota", "QuotaExceededError");
      return fixtureSetItem.call(this, key, value);
    };
    gradingState.grades["one::1::1"] = { mark: "ng", score: 0 };
    scheduleAutoSave();
    try { savePendingGradingSession(); } catch {}
  });
  await openResults();
  assert.match(await notices().innerText(), /保存できません/);
  assert.equal(await matches().getByRole("checkbox").count(), 0);
  await page.evaluate(() => { globalThis.fixtureRejectWrites = false; });
  await openResults();
  await setScope();
  await choose(matches(), /計算 A.*１組/).check();
  assert.match(await preview().innerText(), /\b4\b/);
  await page.evaluate(() => {
    fixtureRejectWrites = true;
    gradingState.grades["one::1::1"] = { mark: "ok", score: 6 };
    scheduleAutoSave();
  });
  await csvButton().click();
  await notices().getByText(/保存できません/).first().waitFor();
  assert.equal(downloads.length, 0);
  await page.evaluate(() => { fixtureRejectWrites = false; });
  assert.match((await csv()).text, /,10\r\n/);
});

test("a full backup and replacement restore reproduce the same scoped CSV even when current class settings disagree", async () => {
  await seed(a, b, otherSchool);
  await page.evaluate(() => {
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify({
      one: { schoolName: "現在の学校", grade: "2", className: "現在の組" }
    }));
  });
  await openScope();
  const exportEast = async () => {
    await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
    return csv();
  };
  const before = await exportEast();
  assert.equal(before.filename, "東小_2026年度_6年_テスト結果.csv");
  assert.match(before.text, /計算 A（１学期・10点満点）.*読解 B（２学期・10点満点）/);
  assert.doesNotMatch(before.text, /現在の学校|現在の組|西小だけ/);
  assert.equal(await createBackup(), "v0.3.54");
  await seed(otherSchool, previousYear);
  await restoreBackup();
  await openScope();
  assert.deepEqual(await exportEast(), before);
  await setScope("西小");
  await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
  assert.match((await csv()).text, /西小だけ（１学期・10点満点）/);
});

test("an older backup remains unassigned after full replacement until an affiliation is deliberately saved", async () => {
  const old = { ...a, id: "old-format-only", testName: "旧形式の記録" };
  delete old.reporting;
  await seed(old);
  await page.evaluate(() => localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify({
    one: { schoolName: "現在の学校", grade: "6", className: "現在の組" }
  })));
  assert.equal(await createBackup("v0.3.40"), "v0.3.40");
  await seed(a, b);
  await restoreBackup();
  await openResults();
  assert.equal(await csvButton().isDisabled(), true);
  assert.equal(await matches().getByRole("checkbox").count(), 0);
  await repairToggle().click();
  await choose(repair(), /旧形式の記録.*one/).check();
  await repair().getByRole("button", { name: "選択した区分を設定" }).click();
  assert.match(await editor().innerText(), /候補（未確定）/);
  assert.equal(await editor().getByLabel("学校名", { exact: true }).inputValue(), "現在の学校");
  assert.equal(await editor().getByLabel("年度", { exact: true }).inputValue(), "");
  assert.equal(await editor().getByLabel("学期", { exact: true }).inputValue(), "unknown");
  await cancel().click();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey()))), [old]);
});

for (const width of [320, 1200]) test(`results workspace fits ${width}px with independently scrollable preview and usable checkboxes`, async () => {
  await page.setViewportSize({ width, height: 850 });
  await seed(...Array.from({ length: 5 }, (_, i) => testSession(`sample-${i}`, `合成サンプル ${i + 1}`, { one: east, two: second })));
  await openScope();
  const checkbox = choose(matches(), /合成サンプル 1.*１組/);
  await checkbox.locator("..").tap();
  assert.equal(await checkbox.isChecked(), true);
  const bounds = await checkbox.boundingBox();
  assert.ok(bounds.width >= 15 && bounds.width <= 24 && bounds.height <= 24, JSON.stringify(bounds));
  assert.equal(await checkbox.locator("..").evaluate(label => {
    const text = label.querySelector("span");
    return label.getBoundingClientRect().height >= 38 && getComputedStyle(text).whiteSpace === "nowrap";
  }), true);
  await selected().getByRole("button", { name: /合成サンプル 1.*１組.*選択を解除/ }).tap();
  assert.equal(await checkbox.isChecked(), false);
  await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
  assert.equal(await nav().getByRole("button").count(), 4);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  assert.equal(await screen().evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await preview().evaluate(el => el.scrollWidth > el.clientWidth), true);
  const screenshotRoot = process.env.YUTORI_RESULTS_SCREENSHOTS;
  if (screenshotRoot) {
    await page.screenshot({ path: path.join(screenshotRoot, `results-export-${width}.png`), fullPage: true });
    await selected().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotRoot, `results-export-selected-${width}.png`) });
    await preview().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotRoot, `results-export-preview-${width}.png`) });
  }
});

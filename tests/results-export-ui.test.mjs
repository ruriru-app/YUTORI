import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseResultsCsv } from "./helpers/csv-parser.mjs";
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
const writtenEast = { ...east, academicYear:{key:"gregorian:2026",label:"2026"} };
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
  await filters().getByLabel("年度", { exact: true }).selectOption({label: year+"年度"});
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
  await filters().getByLabel("年度", { exact: true }).selectOption("gregorian:2026");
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
  await filters().getByLabel("年度", { exact: true }).selectOption("gregorian:2025");
  assert.equal(await filters().getByLabel("年度", { exact: true }).inputValue(), "gregorian:2026");
  assert.match(dialogs.at(-1), /選択/);
  acceptConfirmation = true;
  await filters().getByLabel("学年", { exact: true }).selectOption("5");
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 0);
  await setScope();
  await choose(matches(), /計算 A.*１組/).check();
  await filters().getByLabel("年度", { exact: true }).selectOption("gregorian:2025");
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 0);
  await setScope();
  await choose(matches(), /計算 A.*１組/).check();
  await filters().getByLabel("学校", { exact: true }).selectOption("西小");
  assert.equal(await selected().getByRole("button", { name: /選択を解除/ }).count(), 0);
});

test("CSV name follows real hidden selections, preferred year aliases and canceled scope changes", async () => {
  const first={...east,schoolName:"合成小",className:"1組"};
  const r8={key:"gregorian:2026",label:"R8"};
  const two={...first,academicYear:{...r8,label:"令和8年度"},term:"term2"};
  await seed(testSession("one","同名",{one:first, two:{...first,className:"2組"}}),
    testSession("other","同名",{one:two},{reporting:{version:2,classes:{one:two}}}),previousYear);
  await page.evaluate(()=>commitGradingAcademicYear("R8"));
  await openScope("合成小","6","R8");
  await filters().getByLabel("学期",{exact:true}).selectOption("term1");
  await choose(matches(),/1組.*取込ID：one/).check();
  assert.equal((await csv()).filename,"合成小_R8_6年_1組_１学期_テスト結果.csv");
  await otherToggle().click();
  await choose(others(),/1組.*取込ID：other/).check();
  await otherToggle().click();
  assert.equal((await csv()).filename,"合成小_R8_6年_1組_１学期・２学期_テスト結果.csv");
  await choose(matches(),/2組/).check();
  await filters().getByLabel("クラス",{exact:true}).selectOption("one");
  acceptConfirmation=false;
  await filters().getByLabel("年度",{exact:true}).selectOption("gregorian:2025");
  assert.equal((await csv()).filename,"合成小_R8_6年_１学期・２学期_テスト結果.csv");
  await page.evaluate(()=>commitGradingAcademicYear("令和8年度"));
  await openResults();
  const file=await csv();
  assert.equal(file.filename,"合成小_令和8年度_6年_１学期・２学期_テスト結果.csv");
  assert.deepEqual(parseResultsCsv(file.text).slice(1).map(row=>row.map(cell=>cell.value)),
    [["1組","1","'=架空 太郎","7","7"],["2組","1","'=架空 太郎","7","対象外"]]);
});

test("an external change to only the filename needs a fresh click and keeps selected scores",async()=>{
  await seed(a);await page.evaluate(()=>commitGradingAcademicYear("R8"));await openScope("東小","6","R8");
  await choose(matches(),/１組/).check();
  assert.match(await page.locator("#resultsExportPreviewSummary").innerText(),/R8年度/);
  const other=await page.context().newPage();await other.goto(page.url());await other.evaluate(()=>yutoriAppInitialization);
  await other.evaluate(()=>commitGradingAcademicYear("令和8年度"));
  await csvButton().click();await page.evaluate(()=>runPersistenceOperation(()=>{}));
  assert.match(await notices().innerText(),/もう一度/);assert.equal(downloads.length,0);
  assert.match(await notices().innerText(),/東小_令和8年度_6年_１組_１学期_テスト結果\.csv/);
  assert.ok(await choose(matches(),/１組/).isChecked());
  assert.equal((await csv()).filename,"東小_令和8年度_6年_１組_１学期_テスト結果.csv");
});

test("distinct custom years with colliding formatted labels are individually selectable by name",async()=>{
  const sessions=["特別","特別年度"].map((label,i)=>{
    const context={...east,academicYear:{key:"custom:"+encodeURIComponent(label),label}};
    return testSession("custom"+i,"特別テスト"+i,{one:context},{reporting:{version:2,classes:{one:context}}});
  });
  await seed(...sessions);await openResults();
  await filters().getByLabel("学校",{exact:true}).selectOption("東小");await filters().getByLabel("学年",{exact:true}).selectOption("6");
  const select=filters().getByLabel("年度",{exact:true}),options=await select.locator('option:not([value=""])').allTextContents();
  assert.equal(new Set(options).size,2);
  for(const [i,label] of ["特別","特別年度"].entries()){
    await select.selectOption({label});assert.equal(await matches().getByRole("checkbox").count(),1);
    assert.match(await matches().innerText(),new RegExp("特別テスト"+i));
  }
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
  assert.deepEqual(saved, [ { ...unset, reporting: { version: 2, classes: { one: writtenEast } } },
    { ...incomplete, reporting: { version: 2, classes: { missing: { ...writtenEast, className: "３組" } } } },
    { ...orphan, reporting: { version: 2, classes: { gone: { ...writtenEast, className: "４組" } } } } ]);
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
  await filters().getByLabel("年度", { exact: true }).selectOption("gregorian:2025");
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
    { ...x, reporting: { version: 2, classes: { one: { ...writtenEast, term: "term2" }, two: unsetSecond } } },
    { ...y, reporting: { version: 2, classes: { one: { ...writtenEast, term: "term2" } } } },
  ]);
});

test("editing selected context respects cancellation, quota failure and backup exclusion, then removes moved selections", async () => {
  await seed(a, b, previousYear);
  await page.evaluate(()=>commitGradingAcademicYear("R8"));
  await openResults(); await setScope("東小","6","R8");
  await choose(matches(), /計算 A.*１組/).check();
  await choose(matches(), /読解 B/).check();
  const openEditor = () => selected().getByRole("button", { name: /計算 A.*区分を設定/ }).click();
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey())));
  await openEditor();
  await fillEditor("R7");
  await cancel().click();
  assert.deepEqual(await read(), [a, b, previousYear]);
  await openEditor();
  await fillEditor("R7");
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
  assert.deepEqual(await read(), [{ ...a, reporting: { version: 2, classes: { one: { ...east, academicYear: {key:"gregorian:2025",label:"R7"} }, two: second } } }, b, previousYear]);
  assert.doesNotMatch((await csv()).text, /計算 A/);
  assert.equal(await page.evaluate(()=>readAcademicYearPreferences().book.current.label),"R8");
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
  assert.deepEqual(await csv(), { filename: "東小_2026_6年_１学期・２学期_テスト結果.csv", text:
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

test("step-four resume keeps empty historical title fields and subject filter independent of an unrelated editor", async () => {
  const base = { grade: "", subject: "", unit: "", titleVisibility: {}, currentWorkflowStep: 4 };
  const original = testSession("history", "元のテスト", { one: east }, base);
  const blank = testSession("blank", "", { one: east }, base);
  await seed(original, blank);
  await page.evaluate(() => {
    writeSavedTests([{ id: "unrelated", testName: "別原本", grade: "5", subject: "別教科", unit: "別単元", questions: ["別問"] }]);
    openSavedTest("unrelated");
  });
  const labels = async () => {
    await openScope();
    await choose(matches(), /元のテスト/).check();
    const result = {
      header: await preview().getByRole("columnheader").last().innerText(),
      candidates: await matches().locator("label").allTextContents(),
      subjects: await filters().getByLabel("教科", { exact: true }).locator("option").allTextContents(),
    };
    await choose(matches(), /元のテスト/).uncheck();
    return result;
  };
  const before = await labels();
  assert.match(before.candidates.join(" "), /元のテスト/);
  assert.doesNotMatch(before.subjects.join(" "), /別教科/);
  for (const session of [original, blank]) {
    assert.equal(await page.evaluate(id => resumeGradingSession(id), session.id), true);
    assert.equal(await page.locator("#resultsScreen").isVisible(), true);
  }
  const after = await labels();
  assert.equal(after.header, before.header);
  assert.deepEqual(after.subjects, before.subjects);
  assert.deepEqual(after.candidates.sort(), before.candidates.sort());
  for (const session of await page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey())))) {
    const expected = [original, blank].find(row => row.id === session.id);
    for (const field of ["grade", "subject", "unit", "testName", "displayTitle"]) assert.equal(session[field], expected[field]);
  }
});

test("an unseen pupil refreshes the selected preview; unrelated records and save time do not interrupt confirmation", async () => {
  await seed(a, b);
  await openScope();
  await choose(matches(), /計算 A.*１組/).check();
  assert.equal(await preview().getByRole("row").count(), 2);
  const added = { ...a, answers: { ...a.answers, one: [...a.answers.one, { no: 2, name: "追加した児童", absent: true }] } };
  await seed(added, b);
  await csvButton().click();
  await page.waitForFunction(() => !resultsExportDownloading);
  assert.match(await notices().innerText(), /プレビュー/);
  assert.equal(downloads.length, 0);
  assert.equal(await preview().getByRole("row").count(), 3);
  assert.match(await preview().innerText(), /追加した児童/);
  await seed({ ...added, lastSavedAt: 2200 }, { ...b, testName: "未選択を変更" });
  assert.match((await csv()).text, /"１組",2,"追加した児童","欠席"/);
});

test("changing only a selected CSV heading requires confirmation of the new heading", async () => {
  await seed(a);
  await openScope();
  await choose(matches(), /計算 A.*１組/).check();
  await seed({ ...a, testName: "修正した題名" });
  await csvButton().click();
  await page.waitForFunction(() => !resultsExportDownloading);
  assert.match(await notices().innerText(), /プレビュー/);
  assert.equal(downloads.length, 0);
  assert.match(await preview().getByRole("columnheader").last().innerText(), /修正した題名/);
  assert.match((await csv()).text, /修正した題名/);
});

test("same-title retakes retain distinct visible import IDs and map to the selected preview columns", async () => {
  const ids = ["session-1796125123456", "session-1796125123457-<img src=x>"];
  const original = testSession(ids[0], "再テスト", { one: east });
  const retake = testSession(ids[1], "再テスト", { one: east },
    { grades: { ...original.grades, "one::1::1": { mark: "ok", score: 6 } } });
  await seed(original, retake);
  await openScope();
  const cards = matches().locator("li");
  const labels = await cards.locator("label").allTextContents();
  assert.notEqual(labels[0], labels[1]);
  for (const id of ids) assert.ok(labels.some(label => label.includes(id)));
  for (const id of [...ids].reverse()) await choose(matches(), new RegExp(id)).check();
  const selectedRows = await selected().locator("li span").allTextContents();
  assert.equal(await screen().locator('img[src="x"]').count(), 0, "restored import IDs stay literal");
  assert.ok(selectedRows[0].includes(ids[1]) && selectedRows[0].includes("テスト列1"));
  assert.ok(selectedRows[1].includes(ids[0]) && selectedRows[1].includes("テスト列2"));
  assert.deepEqual((await preview().getByRole("cell").allTextContents()).slice(3), ["10", "7"]);
  // The identifier belongs to the import, not its selection or storage order.
  await seed(retake, original);
  await openResults();
  assert.deepEqual((await cards.locator("label").allTextContents()).sort(), labels.sort());
});

test("grade repair offers existing raw values, preserves custom entry and distinguishes colliding scope labels", async () => {
  const duplicateLabel = testSession("historic", "表記違い", { one: { ...east, grade: "6年" } });
  const orphan = testSession("orphan", "所属なし", { one: east });
  delete orphan.reporting;
  await seed(a, duplicateLabel, orphan);
  await openResults();
  const grades = filters().getByLabel("学年", { exact: true });
  const options = await grades.locator("option").evaluateAll(nodes => nodes.filter(n => n.value).map(n => [n.value, n.label]));
  assert.equal(new Set(options.map(([, label]) => label)).size, 2, "two distinct historical grade scopes need distinct labels");
  await setScope("東小", "6年");
  assert.equal(await matches().getByRole("checkbox").count(), 1);
  assert.match(await matches().innerText(), /表記違い/);
  await repairToggle().click();
  await choose(repair(), /所属なし/).check();
  await repair().getByRole("button", { name: "選択した区分を設定" }).click();
  const grade = editor().getByLabel("学年", { exact: true });
  assert.deepEqual((await grade.evaluate(field => Array.from(field.list?.options || [], o => o.value))).filter(v => ["6", "6年"].includes(v)).sort(), ["6", "6年"]);
  await grade.fill("専攻科");
  await editor().getByLabel("学校名", { exact: true }).fill("東小");
  await editor().getByLabel("クラス表示名", { exact: true }).fill("１組");
  await fillEditor();
  await save().click();
  await editor().waitFor({ state: "hidden" });
  await setScope("東小", "専攻科");
  assert.equal(await matches().getByRole("checkbox").count(), 1);
  assert.match(await matches().innerText(), /所属なし/);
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
  await csvButton().click();
  await page.waitForFunction(() => !resultsExportDownloading);
  assert.match(await notices().innerText(), /プレビュー/);
  assert.equal(downloads.length, 0);
  assert.match(await preview().innerText(), /\b10\b/);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey()))[0].grades["one::1::1"].mark), "ok");
  assert.match((await csv()).text, /,10\r\n/);
});

test("a full backup and replacement restore reproduce the same scoped CSV even when current class settings disagree", async () => {
  const mixed = {...b, gradingLifecycle:{version:1,state:"finished",changedAt:7}, reporting:{version:2,classes:{one:{...east,academicYear:{key:"gregorian:2026",label:"令和8年度"},term:"term2"}}}};
  await seed(a, mixed, otherSchool);
  await page.evaluate(async () => {
    await commitGradingAcademicYear("R8");
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify({
      one: { schoolName: "現在の学校", grade: "2", className: "現在の組" }
    }));
  });
  await openScope("東小","6","R8");
  const exportEast = async () => {
    await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
    return csv();
  };
  const before = await exportEast();
  assert.equal(before.filename, "東小_R8_6年_１学期・２学期_テスト結果.csv");
  assert.match(before.text, /計算 A（１学期・10点満点）.*読解 B（２学期・10点満点）/);
  assert.doesNotMatch(before.text, /現在の学校|現在の組|西小だけ/);
  assert.equal(await createBackup(), "v0.3.56");
  await seed(otherSchool, previousYear);
  await page.evaluate(()=>commitGradingAcademicYear("R9"));
  await restoreBackup();
  assert.equal(await page.locator("#gradingAcademicYear").inputValue(),"R8");
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem(sessionsKey())).find(x=>x.id==="b").gradingLifecycle),mixed.gradingLifecycle);
  await openScope("東小","6","R8");
  assert.deepEqual(await exportEast(), before);
  assert.deepEqual(parseResultsCsv(before.text)[1].map(c=>c.value),["１組","1","\'=架空 太郎","7","7"]);
  await setScope("西小","6","R8");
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
  await page.evaluate(()=>commitGradingAcademicYear("R9"));
  await restoreBackup();
  assert.equal(await page.evaluate(()=>localStorage.getItem("yutori_academic_year_preferences_v1")),null);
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
  const samples = Array.from({ length: 5 }, (_, i) => testSession(`sample-${i}`, `合成サンプル ${i + 1}`, { one: east, two: second }));
  const retakeIds = ["session-1796125123456", "session-1796125123457"];
  await seed(...samples, ...retakeIds.map(id => testSession(id, "同名の再テスト", { one: east })));
  await openScope();
  const checkbox = choose(matches(), /合成サンプル 1.*１組/);
  await checkbox.locator("..").tap();
  assert.equal(await checkbox.isChecked(), true);
  const bounds = await checkbox.boundingBox();
  const card = checkbox.locator("xpath=../..");
  const height = (await card.boundingBox()).height;
  if (process.env.YUTORI_YEAR_CAPTURE) {
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(process.env.YUTORI_YEAR_CAPTURE+"-"+width+".png")});
    console.log(`card width=${width} height=${height}px`);
  }
  assert.deepEqual(await filters().locator("label").allTextContents().then(xs => xs.slice(0,4).map(x=>x.slice(0,2))), ["年度","学校","学年","学期"]);
  for (const label of (await filters().locator("label").all()).slice(0,4)) {
    const aligned=await label.evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el.firstChild);
      const text=range.getBoundingClientRect(), select=el.querySelector("select").getBoundingClientRect();
      return select.left>=text.right && text.top<select.bottom && text.bottom>select.top;
    });
    assert.ok(aligned);
  }
  assert.deepEqual([bounds.width,bounds.height],[18,18]);
  if(width===1200) assert.ok(height>=50 && height<=61, String(height));
  assert.ok((await card.getByRole("button").boundingBox()).height>=36);
  await selected().getByRole("button", { name: /合成サンプル 1.*１組.*選択を解除/ }).tap();
  assert.equal(await checkbox.isChecked(), false);
  await screen().getByRole("button", { name: "表示中をすべて選択" }).click();
  assert.equal(await nav().getByRole("button").count(), 4);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  assert.equal(await screen().evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await preview().evaluate(el => el.scrollWidth > el.clientWidth), true);
  const retake = choose(matches(), new RegExp(retakeIds[1]));
  assert.equal(await retake.locator("..").locator("span").evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), true, "the distinguishing ID is not clipped");
  const finalFixScreenshots = process.env.YUTORI_FINAL_FIX_SCREENSHOTS;
  if (finalFixScreenshots) {
    for (const [section, target] of [["retakes", retake], ["selected", selected().locator("li").last()], ["preview", preview()]]) {
      await target.evaluate(el => el.scrollIntoView({ block: "center" }));
      if (section === "preview") await target.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      await page.screenshot({ path: path.join(finalFixScreenshots, `final-fix-${section}-${width}.png`) });
    }
    await retake.locator("xpath=../..").getByRole("button").click();
    await page.screenshot({ path: path.join(finalFixScreenshots, `final-fix-grade-${width}.png`) });
    await cancel().click();
  }
  const screenshotRoot = process.env.YUTORI_RESULTS_SCREENSHOTS;
  if (screenshotRoot) {
    await page.screenshot({ path: path.join(screenshotRoot, `results-export-${width}.png`), fullPage: true });
    await selected().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotRoot, `results-export-selected-${width}.png`) });
    await preview().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotRoot, `results-export-preview-${width}.png`) });
  }
});

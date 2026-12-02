import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parseResultsCsv } from "./helpers/csv-parser.mjs";
import { createYutoriBrowser } from "./helpers/yutori-browser.mjs";

const school = "合成小";
const title = "合成・新規採点";
const historicalTitle = "合成・旧年度表記";
const markup = '<img src=x onerror="f1X=1">';
const yearRef = { key: "gregorian:2026", label: "R8" };
const affiliation = { schoolName: school, grade: "6", className: "１組" };
const historical = {
  id: "synthetic-v1", testName: historicalTitle, classes: ["6-1"], questions: ["合成問題"],
  answers: { "6-1": [{ no: 1, name: "合成児童01", pageId: "legacy-page" },
    { no: 2, name: "合成欠席者", pageId: "", absent: false }] },
  grades: { "6-1::1::0": { mark: "ok", score: 4 } }, fullScore: 4, partialScore: 2,
  files: [], pdfPages: [], lastSavedAt: 7,
  reporting: { version: 1, classes: { "6-1": { ...affiliation, academicYear: 2026, term: "term2" } } },
};

async function makePdf(page, origin, marks) {
  const printer = await page.context().newPage();
  try {
    // Physical template scale, with distinct actual class marks on the two pages.
    const sheets = marks.map(group => [
      '<section><div class="mark"><img src="' + origin + '/assets/test-mark-name-header.svg">',
      '<svg viewBox="0 0 4000 371"><ellipse cx="' + (group === 1 ? 183 : 278) + '" cy="97" rx="28" ry="44"/>',
      '<ellipse cx="912" cy="272" rx="28" ry="44"/></svg></div></section>',
    ].join("")).join("");
    await printer.setContent("<style>@page{size:A4;margin:0}body{margin:0}section{height:296mm;break-after:page}.mark{position:relative;top:10mm;left:10mm;width:139mm;height:12.89225mm}img,svg{position:absolute;inset:0;width:100%;height:100%}</style>"
      + (sheets || "<section>Late synthetic answer</section>"));
    await printer.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
    return await printer.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally { await printer.close(); }
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const db = await openYutoriDb();
    try {
      const assets = await Promise.all(["pdfFiles", "pdfPages"].map(store => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      })));
      return {
        sessions: JSON.parse(localStorage.getItem(sessionsKey())),
        profiles: JSON.parse(localStorage.getItem(CLASS_PROFILES_KEY)),
        rosters: JSON.parse(localStorage.getItem("yutori_rosters")),
        years: JSON.parse(localStorage.getItem(ACADEMIC_YEAR_PREFS_KEY)),
        assets: await Promise.all(assets.flat().map(async ({ blob, ...entry }) => ({
          ...entry, blobType: blob.type, blobSize: blob.size,
          sha256: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
            byte => byte.toString(16).padStart(2, "0")).join(""),
        }))),
      };
    } finally { db.close(); }
  });
}

test("real class edit, R8 import, completion, late answer, CSV and replacement restore agree", { timeout: 35000 }, async t => {
  const harness = await createYutoriBrowser();
  t.after(() => harness.close());
  const width = Number(process.env.YUTORI_INTEGRATION_WIDTH || "320");
  const page = await harness.freshPage({ pathname: "/", viewport: { width, height: 850 }, hasTouch: true, acceptDownloads: true });
  page.setDefaultTimeout(4000);
  const pageErrors = [], confirmations = [], alerts = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("dialog", dialog => {
    (dialog.type() === "confirm" ? confirmations : alerts).push(dialog.message());
    return dialog.accept();
  });
  const capture = async name => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
    if (process.env.YUTORI_INTEGRATION_CAPTURE) await page.screenshot({
      path: join(process.env.YUTORI_INTEGRATION_CAPTURE, "task-1-" + width + "-" + name + ".png"),
      fullPage: true, animations: "disabled",
    });
  };
  const active = page.locator("#resumeList"), finished = page.locator("#finishedGradingList");
  const card = list => list.locator(".resume-item").filter({ has: page.locator(".resume-title").getByText(title, { exact: true }) });
  const year = page.locator("#gradingAcademicYear");
  const chooseYear = async label => { await year.fill(label); await year.press("Tab"); };
  async function editClass(currentName, nextName, screenshot) {
    await page.getByRole("button", { name: "各種設定", exact: true }).click();
    await page.locator("#classSettingsList article").filter({ hasText: currentName }).getByRole("button", { name: "編集" }).click();
    await page.locator("#classNameInput").fill(nextName);
    if (screenshot) await capture(screenshot);
    await page.locator("#classModalSaveButton").click();
    await page.locator("#classModal").waitFor({ state: "hidden" });
  }
  const openGradingEntry = () => page.locator('header [data-screen="gradingScreen"]').tap();
  const resumeMenu = () => page.getByRole("button",{name:"採点を再開する",exact:true}).tap();
  const finishedMenu = () => page.getByRole("button",{name:"終了した採点を確認する",exact:true}).tap();
  const reviewStudent = (key, no) => page.locator('.pdf-student-card[data-class="' + key + '"][data-no="' + no + '"]');
  const finish = async () => {
    await card(active).getByRole("button", { name: "採点を完了", exact: true }).click();
    await card(active).waitFor({state:"detached"});
  };
  const matches = page.locator("#resultsExportMatches");
  const csv = async () => {
    const pending = page.waitForEvent("download");
    await page.locator("#resultsExportDownload").click();
    const download = await pending;
    return { name: download.suggestedFilename(), text: await readFile(await download.path(), "utf8") };
  };
  const selectResults = async (captureFilters = false) => {
    await page.locator('header [data-screen="resultsExportScreen"]').click();
    await page.locator("#resultsExportYear").selectOption("gregorian:2026");
    await page.locator("#resultsExportSchool").selectOption(school);
    await page.locator("#resultsExportGrade").selectOption("6");
    assert.equal(await page.locator('#resultsExportYear option[value="gregorian:2026"]').textContent(), "R8年度");
    assert.equal(await page.locator('#resultsExportYear option[value="gregorian:2026"]').count(), 1);
    const yearNames = await page.locator("#resultsExportYear option").allTextContents();
    assert.ok(yearNames.includes(markup + "年度"));
    assert.equal(await page.locator("#resultsExportYear img").count(), 0);
    if (captureFilters && process.env.YUTORI_INTEGRATION_CAPTURE) {
      await page.locator("#resultsExportControls").evaluate(el => el.scrollIntoView({ block: "start" }));
      await capture("results-filters");
    }
    assert.equal(await matches.getByRole("checkbox").count(), 3);
    for (const name of [/新規採点.*１組/, /新規採点.*２組/, /旧年度表記.*１組/]) await matches.getByRole("checkbox", { name }).check();
  };

  await page.evaluate(({ affiliation, historical, title }) => {
    window.f1X = 0;
    const profiles = { "6-1": { ...affiliation, className: "6-1", group: "1", studentCount: 2 },
      "6-2": { ...affiliation, className: "２組", studentCount: 2 } };
    const sameNumberAndName = { no: 1, name: "合成児童01" };
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify(profiles));
    localStorage.setItem("yutori_rosters", JSON.stringify({
      "6-1": [sameNumberAndName, { no: 2, name: "合成欠席者" }],
      "6-2": [sameNumberAndName, { no: 2, name: "合成後日受験者" }],
    }));
    localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([{ id: "synthetic-original", testName: title, questions: ["合成問題"], answers: ["合成解答"] }]));
    localStorage.setItem(sessionsKey(), JSON.stringify([historical]));
    ensureRosters();
  }, { affiliation, historical, title });
  const seeded = await snapshot(page);
  await editClass("6-1", "１組", "class-dialog");
  const renamed = await snapshot(page);
  assert.deepEqual(renamed.sessions, [historical]);
  assert.deepEqual(renamed.rosters, seeded.rosters);
  assert.deepEqual(Object.keys(renamed.profiles).sort(), ["6-1", "6-2"]);
  assert.equal(renamed.profiles["6-1"].className, "１組");

  const initialPdf = await makePdf(page, harness.origin, [1, 2]);
  const latePdf = await makePdf(page, harness.origin, []);
  await openGradingEntry();
  await page.getByRole("button", { name: "新しく採点を始める", exact: true }).click();
  await page.locator("#gradingTestSet").selectOption("synthetic-original");
  for (const key of ["6-1", "6-2"]) await page.locator('#classChecks input[value="' + key + '"]').check();
  await chooseYear(markup);
  await page.locator("#gradingAcademicYearChoices option").filter({ hasText: markup }).waitFor({ state: "attached" });
  await chooseYear("R8");
  await page.locator('#gradingAcademicYearChoices option[value="R8"]').waitFor({ state: "attached" });
  assert.deepEqual((await snapshot(page)).years.current, yearRef);
  assert.equal(await page.locator("#gradingAcademicYearChoices img").count(), 0);
  await page.locator("#gradingTerm").selectOption("term1");
  await capture("year-input");
  await page.locator("#pdfInput").setInputFiles({ name: "synthetic-two-classes.pdf", mimeType: "application/pdf", buffer: initialPdf });
  await page.locator("#processPdfButton").click();
  await page.locator("#openReviewButton").click();
  for (const key of ["6-1", "6-2"]) {
    assert.match(await reviewStudent(key, 1).innerText(), /割当済/);
    await reviewStudent(key, 2).getByRole("checkbox", { name: "欠席" }).check();
  }
  await page.getByRole("button", { name: "確認完了", exact: true }).click();
  await page.locator("#openGradeButton").click();
  const answer = key => page.locator("#gradeAnswers section").filter({ hasText: key })
    .locator('article[aria-label="合成児童01を採点"]');
  await answer("１組").click();
  await page.evaluate(() => selectPen("ng"));
  await answer("２組").click();
  if (process.env.YUTORI_INTEGRATION_CAPTURE) await capture("grading-palette");
  await openGradingEntry();
  await resumeMenu();
  await page.evaluate(() => flushYutoriAutoSaves());
  const beforeMove = await snapshot(page);
  const currentId = beforeMove.sessions.find(session => session.testName === title).id;
  const current = state => state.sessions.find(({ id }) => id === currentId);
  const original = current(beforeMove);
  assert.deepEqual(original.reporting, { version: 2, classes: {
    "6-1": { ...affiliation, academicYear: yearRef, term: "term1" },
    "6-2": { ...affiliation, className: "２組", academicYear: yearRef, term: "term1" },
  } });
  assert.deepEqual(original.grades, { "6-1::1::0": { mark: "ok", score: 1 }, "6-2::1::0": { mark: "ng", score: 0 } });
  assert.deepEqual(original.pdfPages.map(item => [item.detectedGroup, item.assignmentClass]), [[1, "6-1"], [2, "6-2"]]);
  await finish();
  assert.match(confirmations.at(-1), /未受験・答案なし 2名/);
  assert.equal(await finished.isVisible(), false);
  assert.equal(await card(active).count(), 0);
  const ended = await snapshot(page);
  const { gradingLifecycle: lifecycle, ...unchanged } = current(ended);
  assert.equal(lifecycle.state, "finished");
  assert.deepEqual(unchanged, original);
  assert.deepEqual(ended.assets, beforeMove.assets);
  await finishedMenu();
  await finished.waitFor({state:"visible"});
  assert.equal(await card(finished).getByRole("button", { name: "個別のPDF読込" }).count(), 0);
  await capture("finished-cards");
  await card(finished).getByRole("button", { name: "採点を再開するに戻す", exact: true }).tap();
  await resumeMenu();
  await card(active).getByRole("button", { name: "個別のPDF読込" }).click();
  await capture("late-dialog");
  const resumed = await snapshot(page);
  assert.equal(current(resumed).gradingLifecycle.state, "active");
  assert.deepEqual(resumed.assets, ended.assets);
  assert.deepEqual(current(resumed).answers, original.answers);
  await page.locator("#latePdfInput").setInputFiles({ name: "synthetic-late.pdf", mimeType: "application/pdf", buffer: latePdf });
  await page.locator("#latePdfSubmitButton").click();
  await page.locator(".pdf-unassigned-card").click();
  await reviewStudent("6-2", 2).locator(".pdf-student-head").click();
  assert.match(await reviewStudent("6-2", 2).innerText(), /個別追加・割当済/);
  await page.getByRole("button", { name: "確認完了", exact: true }).click();
  await page.locator("#openGradeButton").click();
  await page.evaluate(() => selectPen("partial"));
  await page.locator('[aria-label="合成後日受験者の問題1を採点"]').click();
  await openGradingEntry();
  await resumeMenu();
  await finish();
  assert.match(confirmations.at(-1), /未受験・答案なし 1名/);

  await editClass("２組", markup);
  await openGradingEntry();
  await finishedMenu();
  await finished.waitFor({state:"visible"});
  assert.ok((await card(finished).innerText()).includes("２組"),"keep the saved class label");
  assert.ok(!(await card(finished).innerText()).includes(markup),"do not substitute the current profile");
  assert.equal(await card(finished).locator("img").count(), 0);
  assert.equal(await page.evaluate(() => window.f1X), 0);
  await selectResults(true);
  await capture("results-cards");
  const beforeCsv = await csv();
  assert.equal(beforeCsv.name, "合成小_R8_6年_１学期・２学期_テスト結果.csv");
  const rows = parseResultsCsv(beforeCsv.text);
  assert.deepEqual(rows.map(row => row.map(cell => cell.value)), [
    ["クラス", "出席番号", "氏名", "合成・新規採点（１学期・1点満点）", "合成・旧年度表記（２学期・4点満点）"],
    ["１組", "1", "合成児童01", "1", "4"],
    ["１組", "2", "合成欠席者", "欠席", "答案なし"],
    ["２組", "1", "合成児童01", "0", "対象外"],
    ["２組", "2", "合成後日受験者", "0.5", "対象外"],
  ]);
  assert.equal(rows[3][3].quoted, false, "Zero is an actual number, not an absence");
  assert.deepEqual((await snapshot(page)).sessions.find(s => s.id === historical.id), historical);
  await page.locator("#resultsExportSelected").getByRole("button", { name: /旧年度表記.*区分を設定/ }).click();
  const context = page.getByRole("dialog", { name: "出力区分の設定" });
  await context.getByLabel("年度", { exact: true }).fill("令和8年度");
  await capture("results-dialog");
  await context.getByRole("button", { name: "保存", exact: true }).click();
  await context.waitFor({ state: "hidden" });
  assert.deepEqual(await csv(), beforeCsv);

  const expected = await snapshot(page), final = current(expected);
  assert.equal(expected.profiles["6-2"].className, markup);
  assert.deepEqual(expected.years.current, yearRef);
  assert.deepEqual(expected.sessions.find(s => s.id === historical.id), { ...historical,
    reporting: { version: 2, classes: { "6-1": { ...affiliation, academicYear: { ...yearRef, label: "令和8年度" }, term: "term2" } } } });
  assert.deepEqual(final.reporting, original.reporting);
  assert.equal(final.gradingLifecycle.state, "finished");
  assert.deepEqual(final.grades, { ...original.grades, "6-2::2::0": { mark: "partial", score: 0.5 } });
  assert.deepEqual(final.answers["6-1"], original.answers["6-1"]);
  assert.equal(final.answers["6-1"][1].absent, true);
  assert.equal(final.answers["6-1"][1].pageId, "");
  assert.equal(final.answers["6-2"][1].absent, false);
  assert.equal(final.answers["6-2"][1].pageId, final.pdfPages[2].id);
  const files = expected.assets.filter(entry => entry.blobType === "application/pdf");
  assert.deepEqual(files.map(file => [file.name, file.sha256]), [
    ["synthetic-two-classes.pdf", createHash("sha256").update(initialPdf).digest("hex")],
    ["synthetic-late.pdf", createHash("sha256").update(latePdf).digest("hex")],
  ]);
  const images = expected.assets.filter(entry => entry.blobType.startsWith("image/"));
  assert.deepEqual(images.map(image => image.pageId).sort(), final.pdfPages.map(item => item.id).sort());
  assert.ok(images.every(image => image.blobSize > 100));

  const restored = await page.evaluate(async () => {
    // Same real archive/OPFS harness as the backup tests, substituting only pickers/reload.
    const root = await navigator.storage.getDirectory();
    const primary = await root.getFileHandle("organization.yutori", { create: true });
    const safety = await root.getFileHandle("organization-safety.yutori", { create: true });
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(primary) });
    const backup = await YutoriBackup.savePrimaryBackup();
    if (!backup.ok) throw new Error("Primary backup did not complete");
    const archive = await primary.getFile();
    const { manifest } = await YutoriBackupArchive.readArchiveStream(archive);
    localStorage.setItem(sessionsKey(), "[]");
    localStorage.removeItem(CLASS_PROFILES_KEY);
    await deleteSessionAssetsFromIndexedDB(gradingState.sessionId);
    await commitGradingAcademicYear("R9");
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(safety), reload: () => {} });
    const candidate = await YutoriBackup.inspectRestoreFile(archive);
    const proof = await YutoriBackup.saveSafetyBackup(candidate);
    YutoriBackup.setRestoreConfirmation(true);
    await YutoriBackup.replaceWithCandidate(candidate, proof);
    return { version: manifest.appVersion, phase: YutoriBackup.getRestoreUiState().phase };
  });
  assert.equal(restored.phase, "reload-pending");
  await page.reload();
  await page.evaluate(() => yutoriAppInitialization);
  assert.deepEqual(await snapshot(page), expected);
  await openGradingEntry();
  assert.equal(await finished.isVisible(), false);
  await finishedMenu();
  await finished.waitFor({state:"visible"});
  assert.match(await card(finished).innerText(), /未受験・答案なし 1名.*合成欠席者/s);
  assert.ok((await card(finished).innerText()).includes("２組"),"keep the saved class label");
  assert.ok(!(await card(finished).innerText()).includes(markup),"do not substitute the current profile");
  assert.equal(await card(finished).locator("img").count(), 0);
  await page.getByRole("button", { name: "新しく採点を始める", exact: true }).click();
  assert.equal(await year.inputValue(), "R8");
  await selectResults();
  assert.deepEqual(await csv(), beforeCsv);
  assert.equal(await page.evaluate(() => window.f1X), undefined);
  assert.deepEqual(alerts, []);
  assert.deepEqual(pageErrors, []);
  assert.equal(restored.version, "v0.3.57");
});

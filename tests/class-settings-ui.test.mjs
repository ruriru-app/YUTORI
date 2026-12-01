import assert from "node:assert/strict";
import test, { before, beforeEach, afterEach, after } from "node:test";
import { createYutoriBrowser } from "./helpers/yutori-browser.mjs";

let harness, page, pageErrors, dialogs, confirmEdit;
before(async () => { harness = await createYutoriBrowser(); });
beforeEach(async () => {
  page = await harness.freshPage({ pathname: "/" });
  page.setDefaultTimeout(3500);
  pageErrors = []; dialogs = []; confirmEdit = true;
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("dialog", dialog => {
    dialogs.push([dialog.type(), dialog.message()]);
    return confirmEdit || dialog.type() !== "confirm" ? dialog.accept() : dialog.dismiss();
  });
});
afterEach(async () => { await page?.context().close(); assert.deepEqual(pageErrors, []); });
after(async () => { await harness?.close(); });

const first = { schoolName: "合成小学校", grade: "6", className: "6-1", group: "1", color: "grade6", studentCount: 4, extra: { kept: true } };
const second = { ...first, className: "２組", group: undefined };
const fifth = { ...first, grade: "5", className: "1組" };
const pupil = { no: 1, name: "合成児童", note: "名簿の追加情報" };
const profiles = { "6-1": first, "6-2": second };
const initial = { id: "stored", assignmentMode: "attendance-mark", selectedTestId: "original", testName: "合成テスト",
  questions: ["q"], modelAnswers: ["a"], classes: ["6-1"], answers: { "6-1": [{ ...pupil, pageId: "p1", absent: false }] },
  grades: { "6-1::1::0": { mark: "ok", score: 1 } }, files: [], pdfPages: [{ id: "p1", assignmentClass: "6-1" }],
  reporting: { version: 1, classes: { "6-1": { schoolName: first.schoolName, grade: "6", className: "6-1", academicYear: 2026, term: "term1" } } }, lastSavedAt: 3 };

async function seed(values = profiles, rosters = Object.fromEntries(Object.keys(values).map(key => [key, [pupil]]))) {
  await page.evaluate(({ values, rosters }) => {
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify(values, null, 2));
    localStorage.setItem("yutori_rosters", JSON.stringify(rosters, null, 2));
    localStorage.setItem(GRADE_SETTINGS_KEY, JSON.stringify(["5", "6"]));
    localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([{ id: "original", testName: "合成テスト", questions: ["q"], answers: ["a"] }]));
    ensureRosters();
    showSettingsPanel("class");
  }, { values, rosters });
}

const modal = () => page.locator("#classModal");
const save = () => page.locator("#classModalSaveButton");
const error = () => page.locator("#classModalError");
const nameInput = () => page.locator("#classNameInput");
async function open(key = "6-1") {
  await page.evaluate(key => { showSettingsPanel("class"); openClassModal(key); }, key);
}
async function read() {
  return page.evaluate(() => ({ profiles: localStorage.getItem(CLASS_PROFILES_KEY), rosters: localStorage.getItem("yutori_rosters"),
    loadedProfiles: gradingState.classProfiles, loadedRosters: gradingState.rosters }));
}

test("the simplified real form saves a cross-grade display rename with one profile write and no changes to historical work", async () => {
  await seed({ ...profiles, "5-1": fifth });
  await page.evaluate(async initial => {
    localStorage.setItem(sessionsKey(), JSON.stringify([initial]));
    await savePdfFilesToIndexedDB(initial.id, [new File(["original synthetic PDF bytes"], "original.pdf", { type: "application/pdf" })]);
    await savePdfPageToIndexedDB(initial.id, { id: "p1" }, new Blob(["synthetic rendered page"], { type: "image/jpeg" }));
    await resumeGradingSession(initial.id);
    showSettingsPanel("class");
    // Drain setup's unrelated editor autosave before the storage write audit.
    flushYutoriAutoSaves();
  }, initial);
  await page.locator("#classSettingsList article").filter({ hasText: "6-1" }).getByRole("button", { name: "編集" }).click();
  const fields = await modal().locator(".class-modal-grid label").evaluateAll(labels => labels.map(label => label.querySelector("input,select")?.id));
  assert.deepEqual(fields.slice(0, 3), ["classSchoolInput", "classGradeInput", "classNameInput"]);
  assert.equal(await page.locator("#classGroupInput").count(), 0);
  assert.doesNotMatch(await page.locator("#classSettingsList article").first().innerText(), /組 1組/);
  for (const selector of ["#classColorInput", "#classStudentCountInput", "#classRosterInput", "#deleteClassButton"]) {
    assert.equal(await page.locator(selector).isVisible(), true, selector);
  }
  const snapshot = () => page.evaluate(async () => {
    const db = await openYutoriDb();
    try {
      const blobs = await Promise.all(["pdfFiles", "pdfPages"].map(store => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      })));
      return { roster: localStorage.getItem("yutori_rosters"), sessions: localStorage.getItem(sessionsKey()),
        classes: gradingState.classes, answers: gradingState.answers, grades: gradingState.grades, reporting: gradingState.reporting,
        pdfPages: gradingState.pdfPages, blobs: await Promise.all(blobs.flat().map(async entry => ({ id: entry.id, type: entry.blob.type,
          bytes: Array.from(new Uint8Array(await entry.blob.arrayBuffer())) }))) };
    } finally { db.close(); }
  });
  const before = await snapshot();
  assert.equal(before.blobs.length, 2);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    window.fixtureWrites = [];
    Storage.prototype.setItem = function (key, value) { fixtureWrites.push(key); return write.call(this, key, value); };
  });
  await nameInput().fill("1組");
  await save().click();
  assert.equal(await modal().isVisible(), false);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await page.evaluate(() => fixtureWrites), ["yutori_class_profiles_v1"]);
  assert.deepEqual(JSON.parse((await read()).profiles)["6-1"], { ...first, className: "1組" });
  assert.deepEqual(dialogs, []);
});

test("a save queued behind backup uses the original submit snapshot once and merges unrelated latest keys", async () => {
  await seed();
  await open();
  await nameInput().fill("1組");
  const waiting = await page.evaluate(async () => {
    const write = Storage.prototype.setItem;
    window.fixtureWrites = [];
    Storage.prototype.setItem = function (key, value) { fixtureWrites.push(key); return write.call(this, key, value); };
    window.fixtureBackup = runExclusiveOperation("backup", () => new Promise(resolve => { window.releaseBackup = resolve; }));
    const form = document.querySelector("#classModal form"), button = document.getElementById("classModalSaveButton");
    form.requestSubmit(button); form.requestSubmit(button);
    closeClassModal(); openClassModal("6-2");
    const held = { key: editingClassName, name: document.getElementById("classNameInput").value,
      writes: [...fixtureWrites], visible: document.getElementById("classModal").classList.contains("show"), disabled: button.disabled };
    document.getElementById("classNameInput").value = "保存後の入力ではない";
    document.getElementById("classRosterInput").value = "9\t保存しない";
    const unrelated = { schoolName: "別の学校", grade: "6", className: "3組" }, data = JSON.parse(localStorage.getItem(CLASS_PROFILES_KEY));
    write.call(localStorage, CLASS_PROFILES_KEY, JSON.stringify({ ...data, newest: unrelated }));
    const rosters = JSON.parse(localStorage.getItem("yutori_rosters"));
    write.call(localStorage, "yutori_rosters", JSON.stringify({ ...rosters, newest: [{ no: 3, name: "別の合成児童" }] }));
    await waitForPersistenceIdle(); // A queued request must not enter the backup idle drain.
    return held;
  });
  assert.deepEqual(waiting, { key: "6-1", name: "1組", writes: [], visible: true, disabled: true });
  await page.evaluate(() => releaseBackup());
  await modal().waitFor({ state: "hidden" });
  const result = await read();
  assert.equal(JSON.parse(result.profiles)["6-1"].className, "1組");
  assert.equal(JSON.parse(result.profiles)["6-2"].className, "２組");
  assert.equal(result.loadedProfiles.newest.className, "3組");
  assert.deepEqual(result.loadedRosters.newest, [{ no: 3, name: "別の合成児童" }]);
  assert.deepEqual(result.loadedRosters["6-1"], [pupil]);
  assert.deepEqual(await page.evaluate(() => fixtureWrites.filter(key => [CLASS_PROFILES_KEY, "yutori_rosters"].includes(key))), ["yutori_class_profiles_v1"]);
});

test("a real restore discards a queued save instead of writing it into the replacement", async () => {
  await seed();
  await open();
  await nameInput().fill("1組");
  const result = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const archive = await root.getFileHandle("classes-original.yutori", { create: true });
    const safetyHandle = await root.getFileHandle("classes-safety.yutori", { create: true });
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(archive) });
    const backup = await YutoriBackup.savePrimaryBackup();
    let reloads = 0;
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(safetyHandle), reload: () => { reloads++; } });
    const candidate = await YutoriBackup.inspectRestoreFile(await archive.getFile());
    const safety = await YutoriBackup.saveSafetyBackup(candidate);
    const pending = saveClassFromModal();
    YutoriBackup.setRestoreConfirmation(true);
    await YutoriBackup.replaceWithCandidate(candidate, safety);
    return { saved: await pending, backedUp: backup.ok, reloads, profile: JSON.parse(localStorage.getItem(CLASS_PROFILES_KEY))["6-1"].className };
  });
  assert.deepEqual(result, { saved: false, backedUp: true, reloads: 1, profile: "6-1" });
  assert.equal(await error().evaluate(box => box.hidden), false);
  await page.reload();
  await page.evaluate(() => yutoriAppInitialization);
  assert.equal(JSON.parse((await read()).profiles)["6-1"].className, "6-1");
});

for (const failAt of [1, 2]) test(`failure at storage write ${failAt} keeps exact raw strings and memory until a successful retry`, async () => {
  await seed();
  await open();
  await nameInput().fill("1組");
  await page.locator("#classRosterInput").fill("３\t別の合成児童\n１,合成児童");
  const before = await read();
  const result = await page.evaluate(async failAt => {
    const write = Storage.prototype.setItem;
    let writes = 0;
    Storage.prototype.setItem = function (key, value) {
      if ([CLASS_PROFILES_KEY, "yutori_rosters"].includes(key) && ++writes === failAt) throw new DOMException("Fixture quota", "QuotaExceededError");
      return write.call(this, key, value);
    };
    try { return { saved: await saveClassFromModal(), writes }; }
    finally { Storage.prototype.setItem = write; }
  }, failAt).catch(error => ({ thrown: error.message }));
  assert.equal(result.saved, false, JSON.stringify(result));
  assert.ok(result.writes >= failAt);
  assert.deepEqual(await read(), before);
  assert.equal(await modal().isVisible(), true);
  assert.match(await error().innerText(), /保存できません/);
  await save().click();
  await modal().waitFor({ state: "hidden" });
  assert.deepEqual(JSON.parse((await read()).rosters)["6-1"], [{ no: 1, name: "合成児童" }, { no: 3, name: "別の合成児童" }]);
});

test("a rollback failure is shown separately and never updates loaded data", async () => {
  await seed();
  await open();
  const before = await read();
  await nameInput().fill("1組");
  await page.locator("#classRosterInput").fill("2\t合成児童");
  assert.equal(await page.evaluate(async () => {
    const write = Storage.prototype.setItem;
    let calls = 0;
    Storage.prototype.setItem = function (key, value) {
      if ([CLASS_PROFILES_KEY, "yutori_rosters"].includes(key) && ++calls >= 2) throw new Error("Fixture failure");
      return write.call(this, key, value);
    };
    try { return await saveClassFromModal(); }
    catch { return "threw"; }
    finally { Storage.prototype.setItem = write; }
  }), false);
  assert.match(await error().innerText(), /復旧/);
  assert.equal(await modal().isVisible(), true);
  const after = await read();
  assert.deepEqual(after.loadedProfiles, before.loadedProfiles);
  assert.deepEqual(after.loadedRosters, before.loadedRosters);
});

test("declining a renumber writes nothing; unknown and hostile legacy targets cannot be saved", async () => {
  const legacy = JSON.parse('{"__proto__":{"schoolName":"合成小学校","grade":"6","className":"敵対設定","group":1,"polluted":true},"bad":[1]}');
  await seed({ ...profiles, ...legacy }, { "6-1": [pupil], ["__proto__"]: [pupil], bad: [pupil] });
  const before = await read();
  // A record with unknown but otherwise valid string labels is not a malformed target.
  await open();
  confirmEdit = false;
  await nameInput().fill("11組");
  await save().click();
  assert.equal(dialogs.filter(([type]) => type === "confirm").length, 1);
  assert.equal(await modal().isVisible(), true);
  assert.deepEqual(await read(), before);
  for (const key of ["__proto__", "bad", "missing"]) {
    await open(key);
    assert.equal(await page.evaluate(() => {
      document.getElementById("classSchoolInput").value = "合成小学校";
      const grade = document.getElementById("classGradeInput"); grade.value = "6";
      document.getElementById("classNameInput").value = "3組";
      return saveClassFromModal();
    }), false, key);
    assert.equal(await error().isVisible(), true);
    assert.equal(await modal().isVisible(), true);
    assert.deepEqual(await read(), before);
  }
  assert.equal(await page.evaluate(() => ({}).polluted), undefined);
});

test("new reserved display names receive a safe key and unknown valid legacy grade labels are preserved", async () => {
  const legacy = { ...first, grade: "旧学年", className: "旧ラベル", group: "１" };
  await seed({ "6-1": legacy });
  await open();
  assert.equal(await page.locator("#classGradeInput").inputValue(), "旧学年");
  await save().click();
  await modal().waitFor({ state: "hidden" });
  assert.deepEqual(JSON.parse((await read()).profiles)["6-1"], legacy);
  for (const key of ["__proto__", "constructor", "prototype"]) {
    await open("");
    await page.locator("#classSchoolInput").fill(first.schoolName);
    await page.locator("#classGradeInput").selectOption("6");
    await nameInput().fill(key);
    await save().click();
    await modal().waitFor({ state: "hidden" });
    const state = await read();
    assert.equal(Object.hasOwn(JSON.parse(state.profiles), key), false);
    assert.equal(Object.hasOwn(JSON.parse(state.rosters), key), false);
    assert.equal(Object.values(JSON.parse(state.profiles)).find(profile => profile.className === key)?.group, null);
  }
  assert.equal(dialogs.filter(([type]) => type === "confirm").length, 3);
});

test("opening the class dialog does not steal focus when the user starts entering the class name", async () => {
  await seed();
  const initialFocus = await page.evaluate(() => {
    const nativeFrame = window.requestAnimationFrame;
    const openingFrames = [];
    document.getElementById("classNameInput").addEventListener("focus", () => {
      // A delayed opening frame can run after focus moves but before text is inserted.
      queueMicrotask(() => openingFrames.forEach(callback => callback(performance.now())));
    }, { once: true });
    window.requestAnimationFrame = callback => openingFrames.push(callback);
    try { openClassModal(); }
    finally { window.requestAnimationFrame = nativeFrame; }
    return document.activeElement.id;
  });
  const school = page.locator("#classSchoolInput");
  await school.fill(first.schoolName);
  await page.locator("#classGradeInput").selectOption("6");
  await nameInput().fill("新クラス");
  assert.deepEqual([await school.inputValue(), await nameInput().inputValue()], [first.schoolName, "新クラス"]);
  assert.equal(initialFocus, "classSchoolInput");
  await save().click();
  await modal().waitFor({ state: "hidden" });
  const added = Object.values(JSON.parse((await read()).profiles)).find(profile => profile.className === "新クラス");
  assert.equal(added?.schoolName, first.schoolName);
});

test("the real form rejects an object-valued stored group without changing either raw storage value", async () => {
  await seed({ ...profiles, "6-1": { ...first, group: { number: 1 } } });
  const before = await read();
  await open();
  await page.locator("#classRosterInput").fill("2\t変更した合成児童");
  await save().click();
  await page.waitForFunction(() => !classSavePending);
  assert.deepEqual(await read(), before);
  assert.equal(await modal().isVisible(), true);
  assert.match(await error().innerText(), /設定の形式が正しくない/);
  assert.deepEqual(dialogs, []);
});

async function markPdf(groups) {
  const printer = await page.context().newPage();
  try {
    // Physical fixture dimensions in millimeters; no dependence on the detector's coordinates.
    const sheets = groups.map(group => `<section><div class="mark"><img src="${harness.origin}/assets/test-mark-name-header.svg"><svg viewBox="0 0 4000 371"><ellipse cx="${group === 1 ? 183 : 278}" cy="97" rx="28" ry="44"/><ellipse cx="912" cy="272" rx="28" ry="44"/></svg></div></section>`).join("");
    await printer.setContent(`<style>@page{size:A4;margin:0}body{margin:0}section{height:296mm;break-after:page}.mark{position:relative;top:10mm;left:10mm;width:139mm;height:12.89225mm}img,svg{position:absolute;inset:0;width:100%;height:100%}</style>${sheets}`);
    await printer.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
    return await printer.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally { await printer.close(); }
}

async function importMarks(bytes, classes) {
  await page.evaluate(classes => {
    openGrading(); showNewGradingLoad();
    document.querySelectorAll("#classChecks input").forEach(input => { input.checked = classes.includes(input.value); });
    updateSelectedClassSummary();
  }, classes);
  await page.locator("#gradingAcademicYear").fill("2026");
  await page.locator("#gradingTerm").selectOption("term1");
  await page.locator("#pdfInput").setInputFiles({ name: "synthetic-marks.pdf", mimeType: "application/pdf", buffer: bytes });
  return page.evaluate(async () => {
    await processPdf();
    return { id: gradingState.sessionId, pages: gradingState.pdfPages.map(pdf => ({ mark: pdf.detectedGroup, no: pdf.detectedAttendanceNo,
      status: pdf.assignmentStatus, className: pdf.assignmentClass, resolved: resolvePageClass(pdf) })),
      summary: document.getElementById("pdfSummary").textContent };
  });
}

test("a malformed present profile stops real mixed-class assignment but an absent legacy profile can use its key", async () => {
  const rosters = { "6-1": [pupil], "6-2": [pupil] };
  await seed({ "6-1": [], "6-2": second }, rosters);
  const bytes = await markPdf([1, 2]);
  const classes = ["6-1", "6-2"];
  const malformed = await importMarks(bytes, classes);
  assert.deepEqual(malformed.pages.map(({ mark, status, className }) => [mark, status, className]),
    [[1, "class-unmatched", ""], [2, "class-unmatched", ""]]);
  assert.match(malformed.summary, /要確認\s*2ページ/);

  await seed({ "6-2": second }, rosters);
  const absent = await importMarks(bytes, classes);
  assert.deepEqual(absent.pages.map(({ mark, status, className }) => [mark, status, className]),
    [[1, "assigned", "6-1"], [2, "assigned", "6-2"]]);
  await seed({ "6-2": second }, { "6-1":[{...pupil,no:3}],"6-2":[pupil] });
  const outside=await importMarks(bytes,classes);
  assert.deepEqual(outside.pages.map(p=>p.status),["number-not-in-roster","assigned"]);
  assert.match(outside.summary,/番号自動割り当て\s*1ページ.*要確認\s*1ページ/);
});

test("real marked PDFs resolve full-width class names, reject ambiguous groups, and only send new imports to review after renaming to 11組", async () => {
  await seed({ "6-1": { ...first, className: "１組" }, "6-2": second, twin: { ...first, grade: "5", className: "1組" } });
  const bytes = await markPdf([1, 2]);
  const firstImport = await importMarks(bytes, ["6-1", "6-2"]);
  const view = (mark, status, className, groupMismatch = false) => ({ mark, no: 1, status, className, resolved: { className, groupMismatch } });
  assert.deepEqual(firstImport.pages, [view(1, "assigned", "6-1"), view(2, "assigned", "6-2")]);
  const historic = () => page.evaluate(id => JSON.parse(localStorage.getItem(sessionsKey())).find(session => session.id === id), firstImport.id);
  const firstSession = await historic();
  const ambiguous = await importMarks(bytes, ["6-1", "6-2", "twin"]);
  assert.deepEqual(ambiguous.pages, [view(1, "class-unmatched", ""), view(2, "assigned", "6-2")]);
  const single = await importMarks(bytes, ["6-2"]);
  assert.deepEqual(single.pages, [view(1, "group-mismatch", "6-2", true), view(2, "duplicate-number", "6-2")]);
  assert.match(single.summary,/番号自動割り当て\s*0ページ.*要確認\s*2ページ/);
  assert.match(firstImport.summary,/番号自動割り当て\s*2ページ.*要確認\s*0ページ/);
  assert.match(ambiguous.summary,/番号自動割り当て\s*1ページ.*要確認\s*1ページ/);
  await open();
  await nameInput().fill("11組");
  await save().click();
  await modal().waitFor({ state: "hidden" });
  assert.equal(JSON.parse((await read()).profiles)["6-1"].group, null);
  assert.deepEqual(await historic(), firstSession);
  assert.equal(dialogs.filter(([type]) => type === "confirm").length, 1);
  const renamed = await importMarks(bytes, ["6-1", "6-2"]);
  assert.deepEqual(renamed.pages, [view(1, "class-unmatched", ""), view(2, "class-unmatched", "")]);
  assert.match(renamed.summary, /要確認\s*2ページ/);
  assert.deepEqual(await historic(), firstSession);
});

for (const width of [320, 1200]) test(`the ${width}px dialog scrolls to save and scrolls the validation message into view`, async () => {
  await page.setViewportSize({ width, height: 560 });
  await seed();
  await page.locator("#classSettingsList article").first().getByRole("button", { name: "編集" }).click();
  await page.locator("#classSchoolInput").fill("");
  await save().click();
  assert.equal(await modal().isVisible(), true);
  assert.equal(await error().isVisible(), true);
  assert.match(await error().innerText(), /学校名/);
  assert.equal(await error().evaluate(box => {
    const rect = box.getBoundingClientRect(), dialog = box.closest("[role=dialog]").getBoundingClientRect();
    return rect.top >= dialog.top && rect.bottom <= dialog.bottom && rect.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
  }), true);
  await modal().getByRole("button", { name: "閉じる" }).click();
  await modal().waitFor({ state: "hidden" });
});

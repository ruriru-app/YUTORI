import assert from "node:assert/strict";
import test, { before, after, beforeEach, afterEach } from "node:test";
import { createYutoriBrowser } from "./helpers/yutori-browser.mjs";

let harness, page, errors;
before(async () => { harness = await createYutoriBrowser(); });
beforeEach(async () => {
  page = await harness.freshPage({ pathname: "/" });
  page.setDefaultTimeout(2500);
  errors = [];
  page.on("pageerror", error => errors.push(error.message));
});
afterEach(async () => { await page?.context().close(); assert.deepEqual(errors, []); });
after(async () => { await harness?.close(); });

const gradeKey = "k::1::0";
const pupil = { no: 1, name: "合成児童", pageId: "p" };
const reporting = { version: 1, classes: { k: { schoolName: "合成小学校", grade: "6", className: "1組", academicYear: 2026, term: "term1" } } };
const scenario = (id, testName, second) => ({
  id, assignmentMode: "attendance-mark", selectedTestId: "synthetic-original", testName, questions: ["q"], modelAnswers: ["a"],
  classes: ["k"], answers: { k: second ? [pupil, second] : [pupil] }, grades: { [gradeKey]: { mark: "ng", score: 0 } },
  files: [], pdfPages: [], reporting, status: "in-progress", lastSavedAt: 7, fullScore: 1, partialScore: 0.5,
});
const hostile = '<img src=x onerror="window.fixtureExecuted=true">';
const absent = scenario("absent", "欠席あり", { no: 2, name: "合成児童", absent: true });
const missing = scenario("missing", "答案なし", { no: 2, name: hostile, absent: false, pageId: "" });
const complete = scenario("complete", "全員採点済み", null);
const finished = { version: 1, state: "finished", changedAt: 12 };

function blankPdf() {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << >> >>",
    "<< /Length 4 >>\nstream\nq\nQ\nendstream"];
  let source = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = source.length;
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = source.length;
  source += "xref\n0 5\n0000000000 65535 f \n";
  source += offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  source += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: "synthetic.pdf", mimeType: "application/pdf", buffer: Buffer.from(source) };
}

async function seed(...sessions) {
  await page.evaluate(({ sessions, profile }) => {
    localStorage.setItem(sessionsKey(), JSON.stringify(sessions));
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify({ k: profile }));
    openGrading();
  }, { sessions, profile: reporting.classes.k });
  await resumeMenu().click();
  await active().waitFor({state:"visible"});
}
const active = () => page.locator("#resumeList");
const finishedToggle = () => page.getByRole("button",{ name:"終了した採点を確認する",exact:true });
const resumeMenu = () => page.getByRole("button",{ name:"採点を再開する",exact:true });
const item = title => page.locator(".resume-item").filter({ has: page.locator(".resume-title").getByText(title, { exact: true }) });
const move = title => item(title).getByRole("button", { name: "採点を完了", exact: true });
const reopen = title => item(title).getByRole("button", { name: "採点を再開するに戻す", exact: true });
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey()) || "[]"));
async function finishThroughUi(title, accept = true) {
  const messages = [];
  page.once("dialog", dialog => {
    messages.push(dialog.message());
    return accept ? dialog.accept() : dialog.dismiss();
  });
  await move(title).click();
  return messages[0];
}

test("grading entry separates finished work while preserving scores, pupils, blobs and bookshelf", async () => {
  await seed(absent, missing, complete);
  await page.evaluate(async () => {
    outputLibraryState.shelvedIds.add("missing"); saveOutputShelvedSessionIds();
    await savePdfFilesToIndexedDB("absent", [new File(["synthetic bytes"], "synthetic.pdf")]);
    await savePdfPageToIndexedDB("absent", { id: "p", name: "synthetic.pdf" }, new Blob(["synthetic image"]));
  });
  const snapshot = () => page.evaluate(async () => {
    const db = await openYutoriDb();
    try {
      const stores = await Promise.all(["pdfFiles", "pdfPages"].map(store => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      })));
      const sessions = JSON.parse(localStorage.getItem(sessionsKey()));
      return {
        sessions: sessions.map(({ gradingLifecycle, ...session }) => session),
        scores: sessions.map(session => resultAverageScore(session, "k", "class")),
        untested: sessions.map(sessionMissingStudents),
        shelf: [...readOutputShelvedSessionIds()],
        pdf: await Promise.all(stores.flat().map(async item => ({ ...item, blob: await item.blob.text() }))),
      };
    } finally { db.close(); }
  });
  const baseline = await snapshot();
  assert.deepEqual(baseline.shelf, ["missing"]);
  assert.deepEqual(baseline.pdf.map(item => item.blob), ["synthetic bytes", "synthetic image"]);
  assert.equal(await active().locator(".resume-item").count(), 3);
  assert.equal(await finishedToggle().getAttribute("aria-pressed"), "false");
  assert.match(await item("欠席あり").innerText(), /1組 02 合成児童/);
  assert.doesNotMatch((await active().locator(".resume-missing-names").allTextContents()).join("、"), /合成小学校|6年/);
  assert.match(await item("全員採点済み").innerText(), /未受験・答案なし 0名/);
  assert.equal(await item("答案なし").locator("img").count(), 0);
  assert.ok((await item("答案なし").innerText()).includes(hostile));
  await page.getByRole("button", { name: "新しく採点を始める", exact: true }).click();
  assert.equal(await page.locator("#loadView").isVisible(), true);
  await resumeMenu().click();

  assert.match(await finishThroughUi("欠席あり", false), /未受験・答案なし\s*1名/);
  assert.deepEqual(await stored(), [absent, missing, complete]);
  for (const [title, count] of [["欠席あり", 1], ["答案なし", 1], ["全員採点済み", 0]]) {
    assert.match(await finishThroughUi(title), new RegExp(`未受験・答案なし\\s*${count}名`));
  }
  assert.equal(await active().locator(".resume-item").count(), 0);
  assert.equal(await finishedToggle().getAttribute("aria-pressed"), "false");
  assert.deepEqual((await stored()).map(session => session.gradingLifecycle.state), ["finished", "finished", "finished"]);
  assert.deepEqual(await snapshot(), baseline);
  await finishedToggle(3).click();
  assert.equal(await item("答案なし").getByRole("button", { name: "個別のPDF読込", exact: true }).count(), 0);
  for (const title of ["欠席あり", "答案なし", "全員採点済み"]) {
    await reopen(title).click();
    await item(title).waitFor({state:"detached"});
  }
  await resumeMenu().click();
  assert.equal(await active().locator(".resume-item").count(), 3);
  assert.equal(await item("答案なし").getByRole("button", { name: "個別のPDF読込", exact: true }).isVisible(), true);
  assert.deepEqual((await stored()).map(session => session.gradingLifecycle.state), ["active", "active", "active"]);
  assert.deepEqual(await snapshot(), baseline);
});

test("identically named tests and classes show distinct card and late group headings but short pupil names",async()=>{
  const five={...absent,id:"five",classes:["f"],answers:{f:absent.answers.k},reporting:{version:1,classes:{f:{...reporting.classes.k,grade:"5"}}}};
  await seed(absent,five);
  await page.evaluate(()=>{
    localStorage.setItem(CLASS_PROFILES_KEY,JSON.stringify({k:{schoolName:"合成小学校",grade:"6",className:"1組"},
      f:{schoolName:"合成小学校",grade:"5",className:"1組"}}));openGrading();
  });
  await resumeMenu().click();
  const cards=active().locator(".resume-item");
  assert.deepEqual(await cards.locator(".resume-missing-names").allTextContents(),["1組 02 合成児童","1組 02 合成児童"]);
  const headings=await cards.locator(".resume-classes").allTextContents();
  await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem(sessionsKey()))[0];s.classes=["k","f"];
    s.answers.f=[{no:4,name:"候補甲"},{no:5,name:"候補乙"}];localStorage.setItem(sessionsKey(),JSON.stringify([s]));openLatePdfModal(s.id);});
  const list=page.locator("#latePdfCandidates");
  assert.deepEqual(await list.locator(".late-pdf-candidate").allTextContents(),["1組 02 合成児童","1組 04 候補甲","1組 05 候補乙"]);
  assert.equal((await list.innerText()).match(/合成小学校/g)?.length,2);
  assert.match(headings[0],/合成小学校\s+6年\s+1組/);assert.match(headings[1],/合成小学校\s+5年\s+1組/);
});

test("opening a finished result leaves it finished; invalid metadata is diagnosed without a move control", async () => {
  await seed({ ...complete, gradingLifecycle: finished, currentWorkflowStep: 4 },
    { ...missing, gradingLifecycle: { ...finished, version: 88 } },
    { ...absent, gradingLifecycle: { ...finished, state: hostile } });
  assert.match(await item("答案なし").innerText(), /対応していません/);
  assert.match(await item("欠席あり").innerText(), /正しくありません/);
  assert.equal(await move("答案なし").count(), 0);
  assert.equal(await reopen("欠席あり").count(), 0);
  assert.equal(await item("欠席あり").locator("img").count(), 0);
  await finishedToggle(1).click();
  await item("全員採点済み").getByRole("button", { name: "採点データを開く", exact: true }).click();
  await page.locator("#resultsScreen").waitFor({ state: "visible" });
  assert.deepEqual((await stored()).find(session => session.id === "complete").gradingLifecycle, finished);
});

test("a real new PDF import after viewing ended work starts active", { timeout: 12000 }, async () => {
  await seed({ ...complete, gradingLifecycle: finished });
  await page.evaluate(() => {
    localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([
      { id: "synthetic-original", testName: "新しい合成テスト", questions: ["q"], answers: ["a"] }
    ]));
    localStorage.setItem("yutori_rosters", JSON.stringify({ k: [{ no: 1, name: "合成児童" }] }));
    openGrading();
  });
  await finishedToggle(1).click();
  await item("全員採点済み").getByRole("button", { name: "採点データを開く", exact: true }).click();
  await page.waitForFunction(() => gradingState.gradingLifecycle?.state === "finished");
  await page.evaluate(() => openGrading());
  await page.getByRole("button", { name: "新しく採点を始める", exact: true }).click();
  await page.locator("#gradingTestSet").selectOption("synthetic-original");
  await page.locator("#classChecks input[value=k]").check();
  await page.locator("#gradingAcademicYear").fill("2026");
  await page.locator("#gradingTerm").selectOption("term1");
  await page.locator("#pdfInput").setInputFiles(blankPdf());
  await page.evaluate(() => processPdf());
  const [created, previous] = await stored();
  assert.equal(created.testName, "新しい合成テスト");
  assert.equal(created.pdfPages.length, 1);
  assert.equal(Object.hasOwn(created, "gradingLifecycle"), false);
  assert.deepEqual(previous, { ...complete, gradingLifecycle: finished });
});

test("each tab retains a lifecycle move made by the other tab when its stale grading screen autosaves", async () => {
  await seed(complete);
  const other = await page.context().newPage();
  other.on("pageerror", error => errors.push(error.message));
  await other.goto(page.url());
  await other.evaluate(() => yutoriAppInitialization);
  await page.evaluate(() => resumeGradingSession("complete"));
  await other.evaluate(() => resumeGradingSession("complete"));
  const set = (tab, state) => tab.evaluate(state => setGradingLifecycle("complete", state), state);
  const read = tab => tab.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey()))[0]);
  // Another tab's localStorage view is delivered asynchronously. Wait for
  // that specific store update, without refreshing the stale grading state.
  const waitForLifecycle = (tab, expected) => tab.waitForFunction(expected => {
    const current = JSON.parse(localStorage.getItem(sessionsKey()))[0]?.gradingLifecycle;
    return current?.state === expected.state && current?.changedAt === expected.changedAt;
  }, expected);
  const write = (tab, mark) => tab.evaluate(async ({ key, mark }) => {
    gradingState.grades[key] = { mark, score: mark === "ok" ? 1 : 0 };
    scheduleAutoSave();
  }, { key: gradeKey, mark }).then(() => tab.waitForFunction(() => !gradingSavePending));
  await set(other, "finished");
  const first = await read(other);
  assert.equal(first.lastSavedAt, 7);
  assert.equal(first.gradingLifecycle.state, "finished");
  await waitForLifecycle(page, first.gradingLifecycle);
  await write(page, "ok");
  const gradedFirst = await read(page);
  assert.deepEqual(gradedFirst.gradingLifecycle, first.gradingLifecycle);
  assert.deepEqual(gradedFirst.grades[gradeKey], { mark: "ok", score: 1 });
  await set(page, "active");
  const second = await read(page);
  assert.equal(second.gradingLifecycle.state, "active");
  await waitForLifecycle(other, second.gradingLifecycle);
  await write(other, "ng");
  const gradedSecond = await read(other);
  assert.deepEqual(gradedSecond.gradingLifecycle, second.gradingLifecycle);
  assert.deepEqual(gradedSecond.grades[gradeKey], { mark: "ng", score: 0 });
});

test("autosave preserves the latest raw own lifecycle property including absence, null, and future metadata", async () => {
  await seed(complete);
  const result = await page.evaluate(async () => {
    await resumeGradingSession("complete");
    await setGradingLifecycle("complete", "finished");
    const key = sessionsKey(), read = () => JSON.parse(localStorage.getItem(key))[0];
    const output = [];
    for (const value of [undefined, null, { version: 22, state: "frozen", changedAt: 7, data: ["kept"] }]) {
      const replacement = { ...read(), gradingLifecycle: value };
      localStorage.setItem(key, JSON.stringify([replacement]));
      saveGradingSessionNow();
      const updated = read();
      output.push({ own: Object.hasOwn(updated, "gradingLifecycle"), value: updated.gradingLifecycle });
    }
    return output;
  });
  assert.deepEqual(result, [{ own: false, value: undefined }, { own: true, value: null },
    { own: true, value: { version: 22, state: "frozen", changedAt: 7, data: ["kept"] } }]);
});

test("a dirty grade with no live timer is retried before completion, without a second timestamp update", async () => {
  await seed(complete);
  const result = await page.evaluate(async gradeKey => {
    await resumeGradingSession("complete");
    const key = sessionsKey(), read = () => JSON.parse(localStorage.getItem(key))[0];
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) {
      if (name === key) throw new DOMException("Fixture quota", "QuotaExceededError");
      return write.call(this, name, value);
    };
    gradingState.grades[gradeKey] = { mark: "ok", score: 1 };
    scheduleAutoSave();
    const failed = await setGradingLifecycle("complete", "finished").then(() => null, error => error.name)
      .finally(() => { Storage.prototype.setItem = write; });
    const before = { failed, pending: gradingSavePending, timer: autoSaveTimer, saved: read() };
    const writes = [];
    Storage.prototype.setItem = function(name, value) {
      if (name === key) writes.push(JSON.parse(value)[0]);
      return write.call(this, name, value);
    };
    try { await setGradingLifecycle("complete", "finished"); }
    finally { Storage.prototype.setItem = write; }
    return { before, writes, current: gradingState.gradingLifecycle };
  }, gradeKey);
  assert.deepEqual(result.before, { failed: "QuotaExceededError", pending: true, timer: null, saved: complete });
  assert.equal(result.writes.length, 2);
  const [gradeWrite, lifecycleWrite] = result.writes;
  assert.ok(gradeWrite.lastSavedAt > 7);
  assert.deepEqual(gradeWrite.grades[gradeKey], { mark: "ok", score: 1 });
  assert.equal(Object.hasOwn(gradeWrite, "gradingLifecycle"), false);
  assert.deepEqual(lifecycleWrite, { ...gradeWrite, gradingLifecycle: result.current });
  assert.equal(result.current.state, "finished");
});

test("a failed lifecycle-only write displays an error and is retryable without touching grading time", async () => {
  await seed(complete);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) {
      if (name === sessionsKey()) {
        Storage.prototype.setItem = write;
        throw new DOMException("Fixture quota", "QuotaExceededError");
      }
      return write.call(this, name, value);
    };
  });
  await finishThroughUi("全員採点済み");
  await page.getByRole("alert").filter({ hasText: "Fixture quota" }).waitFor({ state: "visible" });
  assert.deepEqual(await stored(), [complete]);
  assert.deepEqual(await page.evaluate(() => [gradingSavePending, autoSaveTimer]), [false, null]);
  await finishThroughUi("全員採点済み");
  await move("全員採点済み").waitFor({state:"detached"});
  assert.equal((await stored())[0].lastSavedAt, 7);
  assert.equal((await stored())[0].gradingLifecycle.state, "finished");
});

test("a missing or duplicate session cannot be silently selected or resurrected by a move", async () => {
  await seed(complete);
  const result = await page.evaluate(async raw => {
    await resumeGradingSession("complete");
    scheduleAutoSave();
    const key = sessionsKey(), observations = [];
    for (const sessions of [[], [raw, { ...raw, testName: "重複" }]]) {
      localStorage.setItem(key, JSON.stringify(sessions));
      const rejected = await setGradingLifecycle("complete", "finished").then(() => false, () => true);
      observations.push({ rejected, unchanged: localStorage.getItem(key) === JSON.stringify(sessions) });
    }
    cancelYutoriAutoSaves();
    return observations;
  }, complete);
  assert.deepEqual(result, [{ rejected: true, unchanged: true }, { rejected: true, unchanged: true }]);
});

test("rapid moves behind actual backup share one write and do not block backup's idle check", { timeout: 12000 }, async () => {
  await seed(complete);
  const result = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory(), handle = await root.getFileHandle("lifecycle-hold.yutori", { create: true });
    let release, entered;
    const idleHeld = new Promise(resolve => { release = resolve; });
    const ready = new Promise(resolve => { entered = resolve; });
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(handle), waitForIdle: async () => {
      entered(); await idleHeld; await waitForPersistenceIdle();
    } });
    const backup = YutoriBackup.savePrimaryBackup();
    await ready;
    const key = sessionsKey(), write = Storage.prototype.setItem, writes = [];
    Storage.prototype.setItem = function(name, value) {
      if (name === key) writes.push(JSON.parse(value)[0]);
      return write.call(this, name, value);
    };
    try {
      const one = setGradingLifecycle("complete", "finished"), two = setGradingLifecycle("complete", "finished");
      const before = JSON.parse(localStorage.getItem(key))[0];
      release();
      const [saved] = await Promise.all([backup, one, two]);
      let archived;
      await YutoriBackupArchive.readArchiveStream(await handle.getFile(), { onRecord: record => {
        if (record.key === key) archived = JSON.parse(record.value)[0];
      } });
      return { ok: saved.ok, shared: one === two, before, writes, archived };
    } finally { Storage.prototype.setItem = write; }
  });
  assert.equal(result.ok, true);
  assert.equal(result.shared, true);
  assert.deepEqual(result.before, complete);
  assert.deepEqual(result.archived, complete);
  assert.equal(result.writes.length, 1);
  const [{ gradingLifecycle, ...body }] = result.writes;
  assert.equal(gradingLifecycle.state, "finished");
  assert.deepEqual(body, complete);
});

test("replacement cancels queued moves and restores finished and legacy active records from a real backup", async () => {
  const archived = [{ ...complete, gradingLifecycle: finished }, absent];
  await seed(...archived);
  await page.getByRole("button",{name:"新しく採点を始める",exact:true}).click();
  await page.locator("#pdfInput").setInputFiles(blankPdf());
  const result = await page.evaluate(async current => {
    const root = await navigator.storage.getDirectory();
    const archive = await root.getFileHandle("lifecycle-original.yutori", { create: true });
    const safetyHandle = await root.getFileHandle("lifecycle-safety.yutori", { create: true });
    YutoriBackup.configure({ appVersion: "v0.3.40", pickSaveFile: () => Promise.resolve(archive) });
    const backup = await YutoriBackup.savePrimaryBackup();
    const file = await archive.getFile();
    localStorage.setItem(sessionsKey(), JSON.stringify([current]));
    let reloads = 0;
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(safetyHandle), reload: () => { reloads++; } });
    const candidate = await YutoriBackup.inspectRestoreFile(file);
    const safety = await YutoriBackup.saveSafetyBackup(candidate);
    const move = setGradingLifecycle(current.id, "finished").then(() => "resolved", error => error.name);
    const importing=processPdf().then(()=>"resolved",error=>error.name);
    const locked=[...document.querySelectorAll("[data-grading-mode]")].map(b=>b.disabled);
    YutoriBackup.setRestoreConfirmation(true);
    await YutoriBackup.replaceWithCandidate(candidate, safety);
    return { backedUp: backup.ok, reloads, aborted: await move,importing:await importing,locked,
      unlocked:[...document.querySelectorAll("[data-grading-mode]")].map(b=>!b.disabled) };
  }, missing);
  assert.deepEqual(result, { backedUp: true, reloads: 1, aborted: "AbortError",importing:"AbortError",locked:[true,true,true],unlocked:[true,true,true] });
  await page.reload();
  await page.evaluate(async () => { await yutoriAppInitialization; openGrading(); });
  await resumeMenu().click();
  assert.deepEqual(await stored(), archived);
  assert.equal(await active().locator(".resume-item").count(), 1);
  assert.equal(await move("欠席あり").isVisible(), true);
  assert.equal(await finishedToggle().getAttribute("aria-pressed"), "false");
});

for (const width of [320, 1200]) test(`grading entry fits ${width}px with long missing names and tappable controls`, async () => {
  await page.setViewportSize({ width, height: 780 });
  const name = "合成児童の長い氏名".repeat(12);
  await seed({ ...missing, answers: { k: [pupil, { no: 2, name }] } });
  assert.ok((await item("答案なし").innerText()).includes(name));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await finishThroughUi("答案なし");
  await finishedToggle(1).click();
  assert.equal(await reopen("答案なし").isVisible(), true);
  await reopen("答案なし").click();
  await resumeMenu().click();
  await move("答案なし").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

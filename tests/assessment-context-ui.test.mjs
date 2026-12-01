import assert from "node:assert/strict";
import test, { before, beforeEach, afterEach, after } from "node:test";
import { createYutoriBrowser } from "./helpers/yutori-browser.mjs";

let harness, page, pageErrors;
before(async () => { harness = await createYutoriBrowser(); });
beforeEach(async () => {
  page = await harness.freshPage({ pathname: "/", timezoneId: "Asia/Tokyo" });
  pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("dialog", dialog => dialog.accept());
});
afterEach(async () => { await page?.context().close(); assert.deepEqual(pageErrors, []); });
after(async () => { await harness?.close(); });

const savedContext = { academicYear: 2026, term: "term1", schoolName: "東小", grade: "6", className: "１組" };
const changedContext = { ...savedContext, academicYear: {key:"gregorian:2027",label:"2027"}, term: "term2" };
const legacy = { id: "legacy", assignmentMode: "attendance-mark", selectedTestId: "fixture", testName: "確認テスト",
  questions: ["q"], modelAnswers: ["a"], classes: ["6-1"], answers: { "6-1": [{ no: 1, name: "児童", pageId: "" }] },
  grades: { "6-1::1::0": { mark: "ok", score: 2 } }, files: [], pdfPages: [], lastSavedAt: 1100 };
const stored = { ...legacy, id: "stored", reporting: { version: 1, classes: { "6-1": savedContext } } };

// Keep the actual PDF.js render and IndexedDB saves in the lifecycle test.
function syntheticPdf(name) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << >> >>",
    "<< /Length 4 >>\nstream\nq\nQ\nendstream"];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name, mimeType: "application/pdf", buffer: Buffer.from(pdf) };
}

const otherTest = { id: "other-test", testName: "別のテスト", questions: ["別の問題"], answers: ["別の答え"] };

async function setupImport({ extraTests = [], extraRosters = {} } = {}) {
  await page.evaluate(({ schoolName, grade, className, extraTests, extraRosters }) => {
    localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([{ id: "fixture", testName: "確認テスト", questions: ["q"], answers: ["a"] }, ...extraTests]));
    localStorage.setItem("yutori_rosters", JSON.stringify({ "6-1": [{ no: 1, name: "児童" }], ...extraRosters }));
    localStorage.setItem(GRADE_SETTINGS_KEY, JSON.stringify(["5", "6"]));
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify({ "6-1": { schoolName, grade, className, group: "1", color: "grade3" } }));
    openGrading(); showNewGradingLoad();
  }, { ...savedContext, extraTests, extraRosters });
}

async function seed(...sessions) {
  await page.evaluate(sessions => localStorage.setItem(sessionsKey(), JSON.stringify(sessions)), sessions);
}

test("new PDF requires a year and term before replacing active grading or saving a file", async () => {
  await setupImport({ extraTests: [otherTest], extraRosters: { "6-2": [{ no: 1, name: "別クラスの児童" }] } });
  await seed(stored);
  await page.evaluate(() => resumeGradingSession("stored"));
  const snapshot = () => page.evaluate(async () => {
    const db = await openYutoriDb();
    const files = await new Promise(resolve => { const request = db.transaction("pdfFiles").objectStore("pdfFiles").count(); request.onsuccess = () => resolve(request.result); });
    db.close();
    return { files, id: gradingState.sessionId, testId: gradingState.selectedTestId, classes: gradingState.classes, grades: gradingState.grades,
      workflow: gradingState.workflowCompleted, activeFiles: gradingState.files, active: gradingState.reporting, saved: JSON.parse(localStorage.getItem(sessionsKey())) };
  });
  const before = await snapshot();
  const year = page.locator("#gradingAcademicYear"), term = page.locator("#gradingTerm");
  assert.equal(await term.count(), 1);
  assert.equal(await term.inputValue(), "");
  assert.equal(await year.inputValue(), await page.evaluate(() => {
    const today = new Date(); return "R"+(today.getFullYear()-(today.getMonth()<3?1:0)-2018);
  }));
  await page.locator("#gradingTestSet").selectOption("other-test");
  await page.locator("#classPicker summary").click();
  await page.locator('#classChecks input[value="6-1"]').uncheck();
  await page.locator('#classChecks input[value="6-2"]').check();
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("another.pdf"));
  await page.evaluate(() => processPdf());
  assert.deepEqual(await snapshot(), before);
  await term.selectOption("term3");
  await year.fill("");
  await page.evaluate(() => processPdf());
  assert.deepEqual(await snapshot(), before);
});

for (const failure of ["broken.pdf", "preference quota"]) test(`first import with ${failure} does not remember the suggestion or publish a session`,async()=>{
  await setupImport();await seed(stored);await page.evaluate(()=>resumeGradingSession("stored"));
  await page.locator("#gradingTerm").selectOption("term2");
  const files=[syntheticPdf("first.pdf")];
  if(failure==="broken.pdf")files.push({name:"broken.pdf",mimeType:"application/pdf",buffer:Buffer.from("not a PDF")});
  await page.locator("#pdfInput").setInputFiles(files);
  const result=await page.evaluate(async failure=>{
    const key="yutori_academic_year_preferences_v1",write=Storage.prototype.setItem;
    if(failure==="preference quota")Storage.prototype.setItem=function(k,v){
      if(k===key)throw new DOMException("fixture quota","QuotaExceededError");
      return write.call(this,k,v);
    };
    try{await processPdf();}finally{Storage.prototype.setItem=write;}
    const db=await openYutoriDb();
    const counts=await Promise.all(["pdfFiles","pdfPages"].map(store=>new Promise((resolve,reject)=>{
      const req=db.transaction(store).objectStore(store).count();req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    })));db.close();
    return {book:localStorage.getItem(key),active:gradingState.sessionId,grades:gradingState.grades,
      sessions:JSON.parse(localStorage.getItem(sessionsKey())),counts};
  },failure);
  assert.deepEqual(result,{book:null,active:"stored",grades:stored.grades,sessions:[stored],counts:[0,0]});
});

for(const failure of ["collection","mirror","rollback"])test(`failed import ${failure} keeps the prior work and backup references coherent after flush and reload`,async()=>{
  await setupImport();await page.locator("#gradingTerm").selectOption("term1");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("original.pdf"));
  const before=await page.evaluate(async()=>{
    await processPdf();gradingState.grades["6-1::1::0"]={mark:"partial",score:0.5};saveGradingSessionNow();
    const url=Object.values(gradingState.pageImageUrls)[0];
    return {session:JSON.parse(localStorage.getItem(sessionsKey()))[0],url,image:[...new Uint8Array(await (await fetch(url)).arrayBuffer())]};
  });
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("candidate.pdf"));
  const live=await page.evaluate(async({failure,url})=>{
    const write=Storage.prototype.setItem;let published=false,failed=false;
    Storage.prototype.setItem=function(k,v){
      if((failure==="collection"&&k===sessionsKey())||(published&&k==="yutori_grades_v021")||
        (failure==="rollback"&&published&&k===sessionsKey())){failed=true;throw new DOMException("fixture quota","QuotaExceededError");}
      write.call(this,k,v);if(k===sessionsKey())published=true;
    };
    try{await processPdf();}finally{Storage.prototype.setItem=write;}
    savePendingGradingSession();
    return {failed,id:gradingState.sessionId,dirty:gradingSavePending,mirror:JSON.parse(localStorage.getItem("yutori_grades_v021")),
      originalImage:await fetch(url).then(r=>r.ok,()=>false),summary:pdfSummary.textContent};
  },{failure,url:before.url});
  await page.reload();await page.evaluate(()=>yutoriAppInitialization);
  const archived=await page.evaluate(async()=>{
    const handle=await (await navigator.storage.getDirectory()).getFileHandle("checked.yutori",{create:true});
    YutoriBackup.configure({pickSaveFile:async()=>handle});
    if(!(await YutoriBackup.savePrimaryBackup()).ok)throw new Error("backup failed");
    const records=[];
    await YutoriBackupArchive.readArchiveStream(await handle.getFile(),{onRecord:r=>records.push(r)});
    const sessions=JSON.parse(records.find(r=>r.key===sessionsKey()).value);
    const assets=await Promise.all(records.filter(r=>["pdfFiles","pdfPages"].includes(r.store)).map(async r=>({
      store:r.store,id:r.value.sessionId,bytes:[...new Uint8Array(await r.value.blob.arrayBuffer())]
    })));
    return {sessions,assets};
  });
  assert.ok(live.failed);assert.equal(live.id,before.session.id);assert.equal(live.dirty,false);assert.ok(live.originalImage);
  assert.deepEqual(live.mirror,before.session.grades);assert.deepEqual(archived.sessions.find(s=>s.id===before.session.id),before.session);
  assert.equal(archived.sessions.length,failure==="rollback"?2:1);
  if(failure==="rollback")assert.match(live.summary,/保持|残/);
  for(const s of archived.sessions){
    const own=archived.assets.filter(a=>a.id===s.id);
    assert.equal(own.length,2);
    assert.deepEqual(own.find(a=>a.store==="pdfFiles").bytes,[...syntheticPdf("a.pdf").buffer]);
    assert.deepEqual(own.find(a=>a.store==="pdfPages").bytes,before.image);
  }
  assert.equal(archived.assets.length,2*archived.sessions.length);
});

async function queueImport(){
  await page.evaluate(()=>{window.importGate=runExclusiveOperation("backup",()=>new Promise(resolve=>window.releaseImport=resolve));});
  await page.waitForFunction(()=>typeof releaseImport==="function");
  await page.locator("#processPdfButton").click();
}
const drainImport=()=>page.evaluate(async()=>{releaseImport();await importGate;await runPersistenceOperation(()=>{});});
test("queued import uses all clicked controls once despite subsequent form changes and duplicate submit",async()=>{
  await setupImport({extraTests:[otherTest],extraRosters:{"6-2":[{no:1,name:"別児童"}]}});
  await page.evaluate(()=>{document.querySelector('#classChecks input[value="6-2"]').checked=false;});
  await page.locator("#gradingTerm").selectOption("term1");await page.locator("#pdfInput").setInputFiles(syntheticPdf("A.pdf"));
  await queueImport();
  const pending=await page.locator("#processPdfButton").isDisabled();
  assert.deepEqual(await page.locator("[data-grading-mode]").evaluateAll(nodes=>nodes.map(n=>n.disabled)),[true,true,true]);
  await page.evaluate(()=>setGradingEntryMode("finished"));
  await page.locator("#gradingToolbarWorkflow button").first().click();
  assert.ok(await page.locator("#loadView").isVisible());
  await page.locator("#gradingTestSet").selectOption("other-test");await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("B.pdf"));
  await page.evaluate(()=>{
    document.querySelectorAll("#classChecks input").forEach(el=>el.checked=el.value==="6-2");
    const saved=JSON.parse(localStorage.getItem("yutori_saved_tests_v1"));saved[0].questions=["編集中の新しい問題"];
    localStorage.setItem("yutori_saved_tests_v1",JSON.stringify(saved));processPdf();
  });
  await drainImport();
  assert.deepEqual(await page.locator("[data-grading-mode]").evaluateAll(nodes=>nodes.map(n=>n.disabled)),[false,false,false]);
  const sessions=await page.evaluate(()=>JSON.parse(localStorage.getItem(sessionsKey())||"[]"));
  assert.deepEqual(sessions.map(s=>[s.selectedTestId,s.files[0].name,s.classes,Object.values(s.reporting.classes)[0].term]),
    [["fixture","A.pdf",["6-1"],"term1"]]);assert.deepEqual(sessions[0].questions,["q"]);assert.ok(pending);
});
for(const removed of ["test","class"])test(`queued import rejects a captured ${removed} deleted before the writer opens`,async()=>{
  await setupImport({extraTests:[otherTest]});
  await page.locator("#gradingTerm").selectOption("term1");await page.locator("#pdfInput").setInputFiles(syntheticPdf("A.pdf"));
  await queueImport();
  await page.evaluate(removed=>{
    if(removed==="class")localStorage.setItem("yutori_rosters","{}");
    else{localStorage.setItem("yutori_saved_tests_v1",JSON.stringify([{id:"other-test",questions:["q"]}]));gradingTestSet.value="other-test";}
  },removed);
  await drainImport();assert.equal(await page.evaluate(()=>localStorage.getItem(sessionsKey())),null);
});
for(const timing of ["before submitting","during decode"])test(`other tab's explicit year ${timing} remains the default without relabeling a submitted PDF`,async()=>{
  await setupImport();await page.evaluate(async()=>{gradingAcademicYear.value="R8";await gradingAcademicYearChanged();});
  await page.reload();await page.evaluate(async()=>{await yutoriAppInitialization;openGrading();showNewGradingLoad();});
  const other=await page.context().newPage();await other.goto(page.url());await other.evaluate(()=>yutoriAppInitialization);
  await page.locator("#gradingTerm").selectOption("term1");await page.locator("#pdfInput").setInputFiles(syntheticPdf("year.pdf"));
  if(timing==="during decode"){
    await page.evaluate(()=>{
      const original=renderPdfFile;renderPdfFile=async(...args)=>{const pages=await original(...args);
        await new Promise(resolve=>window.finishDecode=resolve);return pages;};
      window.pendingImport=processPdf();
    });
    await page.waitForFunction(()=>typeof finishDecode==="function");
  }
  await other.evaluate(async()=>{gradingAcademicYear.value="R31";await gradingAcademicYearChanged();});
  if(timing==="before submitting")await page.evaluate(()=>processPdf());
  else await page.evaluate(async()=>{finishDecode();await pendingImport;});
  const result=await page.evaluate(()=>({year:JSON.parse(localStorage.getItem(sessionsKey()))[0].reporting.classes["6-1"].academicYear.label,
    current:readAcademicYearPreferences().book.current.label,field:gradingAcademicYear.value}));
  assert.deepEqual(result,{year:timing==="before submitting"?"R31":"R8",current:"R31",field:"R31"});
});

test("a dirty grading failure stops import before committing the untouched default",async()=>{
  await setupImport();await seed(stored);await page.evaluate(()=>resumeGradingSession("stored"));
  await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("blocked.pdf"));
  const result=await page.evaluate(async()=>{
    gradingState.grades["6-1::1::0"]={mark:"ng",score:0};scheduleAutoSave();
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){if(k===sessionsKey())throw new DOMException("quota","QuotaExceededError");return write.call(this,k,v);};
    try{await processPdf();}catch(e){if(e.name!=="QuotaExceededError")throw e;}finally{Storage.prototype.setItem=write;}
    for(const mode of ["resume","finished","new"])setGradingEntryMode(mode);
    return {year:localStorage.getItem("yutori_academic_year_preferences_v1"),active:gradingState.sessionId,dirty:gradingSavePending,stored:JSON.parse(localStorage.getItem(sessionsKey()))};
  });
  assert.deepEqual(result,{year:null,active:"stored",dirty:true,stored:[stored]});
  assert.deepEqual(await page.locator("[data-grading-mode]").evaluateAll(nodes=>nodes.map(n=>n.disabled)),[false,false,false]);
});

test("a failed year change never imports a PDF under the previous remembered year",async()=>{
  await setupImport();await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("retry-year.pdf"));
  const result=await page.evaluate(async()=>{
    await commitGradingAcademicYear("R8");
    const key="yutori_academic_year_preferences_v1",input=document.getElementById("gradingAcademicYear");
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException("quota","QuotaExceededError");return write.call(this,k,v);};
    try{
      input.value="R9";await gradingAcademicYearChanged();await processPdf();
      return {current:JSON.parse(localStorage.getItem(key)).current.label, requested:input.value,
        sessions:JSON.parse(localStorage.getItem(sessionsKey())||"[]")};
    }finally{Storage.prototype.setItem=write;}
  });
  assert.deepEqual(result,{current:"R8",requested:"R9",sessions:[]});
});

test("even a valid PDF cannot silently replace corrupt or future year settings",async()=>{
  await setupImport();await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("blocked.pdf"));
  for (const raw of ['{"version":1,"entries":1}','{"version":3}','not JSON']) {
    const result=await page.evaluate(async raw=>{
      const key="yutori_academic_year_preferences_v1";
      localStorage.setItem(key,raw);
      await processPdf();
      return {raw:localStorage.getItem(key),sessions:JSON.parse(localStorage.getItem(sessionsKey())||"[]")};
    },raw);
    assert.deepEqual(result,{raw,sessions:[]});
  }
});

test("resuming A keeps its snapshot and a new PDF selected for B uses B's original", async () => {
  await setupImport({ extraTests: [otherTest] });
  await seed({ ...stored, questions: ["Aの保存済みの問題"] });
  await page.evaluate(() => openGrading());
  await page.getByRole("button", { name: "採点を再開する",exact:true }).click();
  await page.getByRole("button", { name: "採点を再開",exact:true }).click();
  await page.locator("#gradingTestSet").selectOption("other-test");
  assert.deepEqual(await page.evaluate(() => serializeSession().questions), ["Aの保存済みの問題"]);
  await page.locator("#gradingAcademicYear").fill("2026");
  await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("test-b.pdf"));
  await page.locator("#processPdfButton").click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem(sessionsKey())).length === 2);
  const [newSession, resumed] = await page.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey())));
  assert.equal(newSession.selectedTestId, "other-test");
  assert.deepEqual(newSession.questions, ["別の問題"]);
  assert.deepEqual(resumed.questions, ["Aの保存済みの問題"]);
});

test("a new import rejects an original that is no longer available", async () => {
  await setupImport({ extraTests: [otherTest] });
  await seed(stored);
  await page.evaluate(() => resumeGradingSession("stored"));
  await page.locator("#gradingTestSet").selectOption("other-test");
  await page.evaluate(() => localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([{ id: "fixture", questions: ["q"] }])));
  await page.locator("#gradingAcademicYear").fill("2026");
  await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("unavailable.pdf"));
  const outcome = await page.evaluate(async () => {
    const alerts = [];
    globalThis.alert = message => alerts.push(message);
    await processPdf();
    return { alerts, selected: gradingState.selectedTestId, sessions: JSON.parse(localStorage.getItem(sessionsKey())) };
  });
  assert.equal(outcome.alerts.length, 1);
  assert.equal(outcome.selected, "fixture");
  assert.deepEqual(outcome.sessions, [stored]);
});

test("real PDF import snapshots context, and resume and late PDF keep it after profile and original changes", async () => {
  await setupImport();
  assert.equal(await page.locator("#gradingAcademicYear").count(), 1);
  assert.equal(await page.evaluate(()=>localStorage.getItem("yutori_academic_year_preferences_v1")),null);
  await page.locator("#gradingAcademicYear").evaluate(el=>{el.value="R8";});
  await page.locator("#gradingTerm").selectOption("term1");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("original.pdf"));
  const initial = await page.evaluate(async () => {
    await processPdf();
    return JSON.parse(localStorage.getItem(sessionsKey()))[0];
  });
  assert.deepEqual(initial.reporting, { version: 2, classes: { "6-1": { ...savedContext, academicYear:{key:"gregorian:2026",label:"R8"} } } });
  assert.equal(await page.evaluate(()=>readAcademicYearPreferences().book.current.label),"R8");
  assert.equal(initial.pdfPages.length, 1);
  await page.evaluate(async id => {
    localStorage.setItem("yutori_saved_tests_v1", JSON.stringify([{ id: "fixture", testName: "編集済", grade: "1", questions: ["別の問題"], answers: ["別の答え"] }]));
    localStorage.setItem(CLASS_PROFILES_KEY, JSON.stringify({ "6-1": { schoolName: "西小", grade: "5", className: "桜組", group: "1" } }));
    ensureRosters();
    await resumeGradingSession(id);
    openLatePdfModal(id);
  }, initial.id);
  assert.deepEqual(await page.evaluate(() => gradingState.reporting), initial.reporting);
  await page.locator("#gradingAcademicYear").evaluate(field => { field.value = "2030"; });
  await page.locator("#gradingTerm").evaluate(field => { field.value = "term3"; });
  await page.locator("#latePdfInput").setInputFiles(syntheticPdf("late.pdf"));
  const after = await page.evaluate(async () => {
    await processLatePdf();
    return JSON.parse(localStorage.getItem(sessionsKey()))[0];
  });
  assert.equal(after.id, initial.id);
  assert.deepEqual(after.reporting, initial.reporting);
  assert.deepEqual(after.questions, ["q"]);
  assert.deepEqual(after.files.map(file => file.name), ["original.pdf", "late.pdf"]);
  assert.equal(after.pdfPages.length, 2);
  await page.reload();await page.evaluate(()=>yutoriAppInitialization);
  await page.evaluate(() => { openGrading(); showNewGradingLoad(); });
  assert.equal(await page.locator("#gradingAcademicYear").inputValue(),"R8");
  await page.locator("#gradingTerm").selectOption("term2");
  await page.locator("#pdfInput").setInputFiles(syntheticPdf("next-term.pdf"));
  const [later, earlier] = await page.evaluate(async () => {
    await processPdf();
    return JSON.parse(localStorage.getItem(sessionsKey()));
  });
  assert.notEqual(later.id, earlier.id);
  assert.equal(later.selectedTestId, earlier.selectedTestId);
  assert.deepEqual(earlier.reporting, initial.reporting);
  assert.deepEqual(later.reporting.classes["6-1"], { academicYear: {key:"gregorian:2026",label:"R8"}, term: "term2", schoolName: "西小", grade: "5", className: "桜組" });
});

test("legacy resume and ordinary autosave do not invent reporting from the current class profile", async () => {
  await setupImport();
  await seed(stored, legacy);
  const flags = await page.evaluate(async () => {
    await resumeGradingSession("stored");
    await resumeGradingSession("legacy");
    saveGradingSessionNow();
    return { active: gradingState.reporting, saved: JSON.parse(localStorage.getItem(sessionsKey())).map(item => [item.id, Object.hasOwn(item, "reporting")]) };
  });
  assert.deepEqual(flags, { active: undefined, saved: [["legacy", false], ["stored", true]] });
});

for (const original of [stored, legacy]) test(`sequential tabs preserve a metadata edit on ${original.id} during a grading autosave`, async () => {
  await seed(original);
  await page.evaluate(id => resumeGradingSession(id), original.id);
  const editor = await page.context().newPage();
  editor.on("pageerror", error => pageErrors.push(error.message));
  await editor.goto(page.url());
  await editor.evaluate(() => yutoriAppInitialization);
  const reporting = { version: 2, classes: { "6-1": changedContext } };
  const read = () => editor.evaluate(() => JSON.parse(localStorage.getItem(sessionsKey()))[0]);
  await editor.evaluate(({ id, changed }) => persistAssessmentContextUpdates({ [id]: { "6-1": changed } }),
    { id: original.id, changed: changedContext });
  assert.deepEqual((await read()).reporting, reporting);
  const afterFailure = await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === sessionsKey()) throw new DOMException("Fixture quota", "QuotaExceededError");
      return write.call(this, key, value);
    };
    gradingState.grades["6-1::1::0"] = { mark: "ng", score: 0 };
    scheduleAutoSave();
    try { savePendingGradingSession(); }
    catch (error) { return { error: error.name, reporting: gradingState.reporting }; }
    finally { Storage.prototype.setItem = write; }
  });
  assert.equal(afterFailure.error, "QuotaExceededError");
  assert.deepEqual(afterFailure.reporting, original.reporting);
  assert.deepEqual((await read()).grades, original.grades);
  await page.evaluate(() => scheduleAutoSave());
  await page.waitForFunction(() => !gradingSavePending);
  const saved = await read();
  assert.deepEqual(saved.grades, { "6-1::1::0": { mark: "ng", score: 0 } });
  assert.deepEqual(saved.reporting, reporting);
  assert.deepEqual(await page.evaluate(() => gradingState.reporting), reporting);
});

test("ordinary settings changes keep historic affiliation, while explicit class migration follows the new key and display name", async () => {
  await setupImport();
  await seed(stored, legacy);
  const result = await page.evaluate(async () => {
    await resumeGradingSession("stored");
    openClassModal("6-1");
    document.getElementById("classSchoolInput").value = "転校先";
    document.getElementById("classGradeInput").value = "5";
    document.getElementById("classNameInput").value = "設定だけの名前";
    await saveClassFromModal();
    const setting = JSON.parse(localStorage.getItem(CLASS_PROFILES_KEY))["6-1"];
    const beforeMigration = gradingState.reporting;
    await migrateClassName("6-1", "east-sakura", "桜組");
    return { setting, beforeMigration, active: gradingState.reporting, saved: JSON.parse(localStorage.getItem(sessionsKey())) };
  });
  assert.equal(result.setting.className, "設定だけの名前");
  assert.equal(result.setting.schoolName, "転校先");
  assert.deepEqual(result.beforeMigration, stored.reporting);
  const expected = { version: 1, classes: { "east-sakura": { ...savedContext, className: "桜組" } } };
  assert.deepEqual(result.active, expected);
  assert.deepEqual(result.saved[0].reporting, expected);
  assert.equal(result.saved[1].reporting, undefined);
});

test("metadata batch waits behind backup, then commits a single sessions write without touching timestamps or other records", async () => {
  await seed(stored, legacy);
  const result = await page.evaluate(async changed => {
    clearTimeout(draftSaveTimer); draftSaveTimer = null;
    await resumeGradingSession("stored");
    const write = Storage.prototype.setItem, writes = [];
    Storage.prototype.setItem = function(key, value) { writes.push(key); return write.call(this, key, value); };
    try {
      let release, settled = false;
      const key = sessionsKey();
      const backup = runExclusiveOperation("backup", () => new Promise(resolve => { release = resolve; }));
      const updating = persistAssessmentContextUpdates({ stored: { "6-1": changed }, legacy: { "6-1": { ...changed, term: null } } }).then(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 0));
      const held = { settled, writes: [...writes], active: gradingState.reporting };
      release(); await backup; await updating;
      return { held, writes, active: gradingState.reporting, after: JSON.parse(localStorage.getItem(key)) };
    } finally { Storage.prototype.setItem = write; }
  }, changedContext);
  assert.deepEqual(result.held, { settled: false, writes: [], active: stored.reporting });
  assert.deepEqual(result.writes, ["yutori_grading_sessions_v023"]);
  assert.deepEqual(result.active, { version: 2, classes: { "6-1": changedContext } });
  assert.deepEqual(result.after, [
    { ...stored, reporting: result.active }, { ...legacy, reporting: { version: 2, classes: { "6-1": { ...changedContext, term: null } } } },
  ]);
});

test("batch validation and quota failure leave storage and active reporting untouched for later autosave", async () => {
  await seed(stored, legacy);
  const result = await page.evaluate(async changed => {
    await resumeGradingSession("stored");
    const sessionKey = sessionsKey();
    const write = Storage.prototype.setItem, read = () => JSON.parse(localStorage.getItem(sessionKey));
    const rejection = request => request.then(() => "resolved", error => error.name);
    const invalid = await rejection(persistAssessmentContextUpdates({ stored: { "6-1": changed }, deleted: { "6-1": changed } }));
    Storage.prototype.setItem = function(key, value) {
      if (key === sessionKey) throw new DOMException("Fixture quota reached", "QuotaExceededError");
      return write.call(this, key, value);
    };
    let exhausted;
    try { exhausted = await rejection(persistAssessmentContextUpdates({ stored: { "6-1": changed } })); }
    finally { Storage.prototype.setItem = write; }
    const before = { invalid, exhausted, active: gradingState.reporting, saved: read() };
    saveGradingSessionNow();
    return { before, after: read()[0].reporting };
  }, changedContext);
  assert.deepEqual(result.before, { invalid: "AssessmentContextError", exhausted: "QuotaExceededError", active: stored.reporting, saved: [stored, legacy] });
  assert.deepEqual(result.after, stored.reporting);
});

test("a delayed grading autosave flushes before the edit and later grading uses updated reporting", async () => {
  await seed(stored);
  const result = await page.evaluate(async changed => {
    await resumeGradingSession("stored");
    gradingState.grades["6-1::1::0"] = { mark: "partial", score: 0.5 };
    scheduleAutoSave();
    await persistAssessmentContextUpdates({ stored: { "6-1": changed } });
    const get = () => JSON.parse(localStorage.getItem(sessionsKey()))[0];
    const flushed = get();
    gradingState.grades["6-1::1::0"] = { mark: "ng", score: 0 };
    scheduleAutoSave();
    await new Promise(resolve => setTimeout(resolve, 400));
    return { flushed, later: get() };
  }, changedContext);
  for (const [session, value] of [[result.flushed, { mark: "partial", score: 0.5 }], [result.later, { mark: "ng", score: 0 }]]) {
    assert.deepEqual(session.grades, { "6-1::1::0": value });
    assert.deepEqual(session.reporting, { version: 2, classes: { "6-1": changedContext } });
    assert.ok(session.lastSavedAt > legacy.lastSavedAt);
  }
});

test("quota failure keeps the pending grade retryable so a metadata retry persists it across reload", async () => {
  await seed(stored);
  const result = await page.evaluate(async changed => {
    await resumeGradingSession("stored");
    const sessionKey = sessionsKey(), setItem = Storage.prototype.setItem;
    const read = () => JSON.parse(localStorage.getItem(sessionKey))[0];
    gradingState.grades["6-1::1::0"] = { mark: "partial", score: 0.5 };
    scheduleAutoSave();
    const updates = { stored: { "6-1": changed } };
    Storage.prototype.setItem = function(key, value) {
      if (key === sessionKey) throw new DOMException("Fixture quota reached", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
    let errorName;
    try { await persistAssessmentContextUpdates(updates); }
    catch (error) { errorName = error.name; }
    finally { Storage.prototype.setItem = setItem; }
    const failed = { errorName, stored: read(), active: gradingState.reporting, lastSavedAt: gradingState.lastSavedAt };
    await persistAssessmentContextUpdates(updates);
    return { failed, retry: read() };
  }, changedContext);
  await page.reload(); await page.evaluate(() => yutoriAppInitialization);
  const reloaded = await page.evaluate(async () => {
    await resumeGradingSession("stored");
    return { grades: gradingState.grades, reporting: gradingState.reporting, lastSavedAt: gradingState.lastSavedAt };
  });
  assert.deepEqual(reloaded.grades, { "6-1::1::0": { mark: "partial", score: 0.5 } });
  assert.deepEqual(result.failed, { errorName: "QuotaExceededError", stored, active: stored.reporting, lastSavedAt: stored.lastSavedAt });
  assert.ok(reloaded.lastSavedAt > stored.lastSavedAt);
  assert.equal(reloaded.lastSavedAt, result.retry.lastSavedAt);
  assert.deepEqual(reloaded.reporting, { version: 2, classes: { "6-1": changedContext } });
});

test("a failed grading save prevents changing or reopening the active session until its grades are durable", async () => {
  const pageMetadata = { id: "scan-a", name: "a.pdf", width: 200, height: 200 };
  const a = { ...stored, id: "session-a", pdfPages: [pageMetadata],
    answers: { "6-1": [{ no: 1, name: "児童", pageId: pageMetadata.id }] } };
  const b = { ...stored, id: "session-b", lastSavedAt: 2200, questions: ["Bの問題"],
    grades: { "6-1::1::0": { mark: "ng", score: 0 } } };
  const newGrades = { "6-1::1::0": { mark: "partial", score: 0.5 } };
  await setupImport();
  await seed(a, b);
  const result = await page.evaluate(async ({ pageMetadata, changed, newGrades }) => {
    await savePdfPageToIndexedDB("session-a", pageMetadata, new Blob(["Aの答案画像"]));
    await resumeGradingSession("session-a");
    const originalUrl = gradingState.pageImageUrls[pageMetadata.id];
    const key = sessionsKey(), setItem = Storage.prototype.setItem;
    const updates = { "session-a": { "6-1": changed } };
    const active = async () => ({ id: gradingState.sessionId, grades: gradingState.grades, lastSavedAt: gradingState.lastSavedAt,
      sameImageUrl: gradingState.pageImageUrls[pageMetadata.id] === originalUrl,
      image: await fetch(originalUrl).then(response => response.text(), () => null) });
    gradingState.grades = newGrades;
    scheduleAutoSave();
    Storage.prototype.setItem = function(name, value) {
      if (name === key) throw new DOMException("Fixture quota reached", "QuotaExceededError");
      return setItem.call(this, name, value);
    };
    let flushFailure, afterB, afterA;
    try {
      flushFailure = await persistAssessmentContextUpdates(updates).then(() => null, error => error.name);
      openGrading();
      await resumeGradingSession("session-b").catch(() => {});
      afterB = await active();
      await resumeGradingSession("session-a").catch(() => {});
      afterA = await active();
    } finally { Storage.prototype.setItem = setItem; }
    await resumeGradingSession("session-b");
    const openedB = gradingState.sessionId;
    await persistAssessmentContextUpdates(updates);
    return { flushFailure, afterB, afterA, openedB };
  }, { pageMetadata, changed: changedContext, newGrades });
  await page.reload(); await page.evaluate(() => yutoriAppInitialization);
  const reloaded = await page.evaluate(async () => {
    await resumeGradingSession("session-a");
    const a = { grades: gradingState.grades, reporting: gradingState.reporting, lastSavedAt: gradingState.lastSavedAt };
    await resumeGradingSession("session-b");
    const b = { grades: gradingState.grades, lastSavedAt: gradingState.lastSavedAt };
    return { a, b, saved: JSON.parse(localStorage.getItem(sessionsKey())) };
  });
  const preservedA = { id: "session-a", grades: newGrades, lastSavedAt: a.lastSavedAt, sameImageUrl: true, image: "Aの答案画像" };
  assert.deepEqual(result, { flushFailure: "QuotaExceededError", afterB: preservedA, afterA: preservedA, openedB: "session-b" });
  assert.deepEqual(reloaded.a.grades, newGrades);
  assert.deepEqual(reloaded.a.reporting, { version: 2, classes: { "6-1": changedContext } });
  assert.ok(reloaded.a.lastSavedAt > a.lastSavedAt);
  assert.deepEqual(reloaded.b, { grades: b.grades, lastSavedAt: b.lastSavedAt });
  assert.deepEqual(reloaded.saved.find(session => session.id === b.id), b);
});

test("reopening the same session reads its newly flushed grade, not the old stored value", async () => {
  await seed(stored);
  const result = await page.evaluate(async () => {
    await resumeGradingSession("stored");
    gradingState.grades["6-1::1::0"] = { mark: "partial", score: 0.5 };
    scheduleAutoSave();
    await resumeGradingSession("stored");
    return { active: gradingState.grades, saved: JSON.parse(localStorage.getItem(sessionsKey()))[0].grades };
  });
  const expected = { "6-1::1::0": { mark: "partial", score: 0.5 } };
  assert.deepEqual(result, { active: expected, saved: expected });
});

test("restoring an old backup cancels queued edits, and a deliberate edit after reload can fill the missing context", async () => {
  await seed(stored);
  const during = await page.evaluate(async ({ legacy, changed }) => {
    clearTimeout(draftSaveTimer); draftSaveTimer = null;
    const key = sessionsKey();
    const manifest = { formatVersion: 1, createdAt: "2026-10-01T01:02:03Z", appVersion: "v0.3.40",
      counts: { localStorage: 1 }, localStorageKeys: [key],
      indexedDB: { name: "YUTORI_DB", version: 2, stores: ["pdfFiles", "pdfPages"].map(name => ({ name, keyPath: "id", autoIncrement: false, indexes: [], count: 0 })) } };
    const records = [{ type: "localStorage", source: "localStorage", key, value: JSON.stringify([legacy]) }];
    const file = new File([await new Response(YutoriBackupArchive.createArchiveStream(manifest, records)).blob()], "old.yutori");
    const directory = await navigator.storage.getDirectory();
    const safetyHandle = await directory.getFileHandle("safety.yutori", { create: true });
    let reloads = 0;
    YutoriBackup.configure({ pickSaveFile: () => Promise.resolve(safetyHandle), reload: () => { reloads++; } });
    const candidate = await YutoriBackup.inspectRestoreFile(file);
    const safety = await YutoriBackup.saveSafetyBackup(candidate);
    let archived;
    await YutoriBackupArchive.readArchiveStream(await safetyHandle.getFile(), { onRecord: record => {
      if (record.key === key) archived = JSON.parse(record.value);
    } });
    const year = commitGradingAcademicYear("R9").then(()=>"resolved",e=>e.name);
    const queued = persistAssessmentContextUpdates({ stored: { "6-1": changed } }).then(() => "resolved", error => error.name);
    YutoriBackup.setRestoreConfirmation(true);
    await YutoriBackup.replaceWithCandidate(candidate, safety);
    const blocked = await persistAssessmentContextUpdates({ legacy: { "6-1": changed } }).then(() => "resolved", error => error.name);
    return { reloads, year: await year, aborted: await queued, blocked, restored: JSON.parse(localStorage.getItem(key)), archived };
  }, { legacy, changed: changedContext });
  assert.deepEqual(during, { reloads: 1, year:"AbortError", aborted: "AbortError", blocked: "AbortError", restored: [legacy], archived: [stored] });
  await page.reload(); await page.evaluate(() => yutoriAppInitialization);
  const after = await page.evaluate(async changed => {
    await resumeGradingSession("legacy");
    await persistAssessmentContextUpdates({ legacy: { "6-1": changed } });
    return JSON.parse(localStorage.getItem(sessionsKey()))[0];
  }, changedContext);
  assert.deepEqual(after, { ...legacy, reporting: { version: 2, classes: { "6-1": changedContext } } });
});

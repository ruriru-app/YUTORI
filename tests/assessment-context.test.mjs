import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

async function loadApi() {
  const sandbox = vm.createContext({});
  vm.runInContext(await readFile(new URL("../assets/yutori-academic-years.js", import.meta.url), "utf8"), sandbox);
  vm.runInContext(await readFile(new URL("../assets/yutori-assessment-context.js", import.meta.url), "utf8"), sandbox);
  return sandbox.YutoriAssessmentContext;
}

const copy = structuredClone;
const profiles = Object.freeze({
  "6-1": Object.freeze({ schoolName: "東小", grade: "6", className: "１組" }),
  "west-2": Object.freeze({ schoolName: "西小", grade: "5", className: "２組" }),
  "bare": Object.freeze({ schoolName: "", grade: "" }),
});
const first = Object.freeze({ academicYear: 2026, term: "term1", schoolName: "東小", grade: "6", className: "１組" });
const numeric = { key: "gregorian:2026", label: "2026" };
const second = Object.freeze({ academicYear: 2026, term: "term1", schoolName: "西小", grade: "5", className: "２組" });
const oldSession = Object.freeze({ id: "original", selectedTestId: "same-test", classes: Object.freeze(["6-1", "west-2"]),
  grades: Object.freeze({ "6-1::1::0": Object.freeze({ mark: "ok", score: 2 }) }), lastSavedAt: 1122 });

function assertContextError(callback, classKey) {
  assert.throws(callback, error => error.name === "AssessmentContextError" && Array.isArray(error.problems) &&
    error.problems.some(problem => typeof problem.code === "string" && typeof problem.message === "string" &&
      (classKey === undefined || problem.classKey === classKey)));
}

test("academic year changes in April and reports only the five supported terms", async () => {
  const api = await loadApi();
  assert.equal(api.defaultAcademicYear(new Date(2027, 0, 15)), 2026);
  assert.equal(api.defaultAcademicYear(new Date(2027, 2, 31)), 2026);
  assert.equal(api.defaultAcademicYear(new Date(2027, 3, 1)), 2027);
  assert.deepEqual(copy(api.TERMS), [
    { value: "term1", label: "１学期" }, { value: "term2", label: "２学期" }, { value: "term3", label: "３学期" },
    { value: "firstHalf", label: "前期" }, { value: "secondHalf", label: "後期" },
  ]);
});

test("snapshots the separate school and grade of each class without inferring missing affiliations", async () => {
  const api = await loadApi();
  const reporting = api.createReporting(["6-1", "west-2", "bare"], profiles, { academicYear: 2026, term: "term1" });
  assert.deepEqual(copy(reporting), { version: 2, classes: {
    "6-1": { ...first, academicYear: numeric }, "west-2": { ...second, academicYear: numeric }, bare: { academicYear: numeric, term: "term1", schoolName: "", grade: "", className: "bare" },
  } });
  const sameOriginalLater = { ...oldSession, id: "other-import", reporting: api.createReporting(["6-1"], profiles, { academicYear: 2026, term: "term2" }) };
  const earlier = { ...oldSession, reporting };
  const changedProfiles = { "6-1": { schoolName: "転校先", grade: "1", className: "別クラス" } };
  assert.deepEqual(copy(api.readContext(earlier, "6-1", changedProfiles)), { state: "stored", context: { ...first, academicYear: numeric }, suggestion: null, problems: [] });
  assert.equal(api.readContext(sameOriginalLater, "6-1").context.term, "term2");
});

test("distinguishes unconfirmed legacy suggestions from invalid restored reporting", async () => {
  const api = await loadApi();
  assert.deepEqual(copy(api.readContext(oldSession, "6-1", profiles)), {
    state: "legacy", context: null, suggestion: { schoolName: "東小", grade: "6", className: "１組" }, problems: [],
  });
  assert.equal(api.readContext(oldSession, "west-2").suggestion, null);
  const partial = { ...oldSession, reporting: { version: 1, classes: { "6-1": { ...first, academicYear: null, term: null } } } };
  assert.equal(api.readContext(partial, "west-2", profiles).state, "legacy");
  assert.equal(api.readContext(partial, "6-1").state, "stored");
  for (const reporting of [null, [], { version: 3, classes: { "6-1": first } }, { version: "1", classes: { "6-1": first } },
    { version: 2, classes: { "6-1": { ...first, academicYear: { key: "gregorian:2026", label: "R9" } } } },
    { version: 1, classes: [] }, ...[null, [], { ...first, academicYear: "2026" }, { ...first, term: "summer" },
      { ...first, grade: 6 }, { ...first, schoolName: {} }, { ...first, className: undefined }].map(context => ({ version: 1, classes: { "6-1": context } }))]) {
    const read = api.readContext({ ...oldSession, reporting }, "6-1", profiles);
    assert.equal(read.state, "invalid");
    assert.equal(read.context, null);
    assert.ok(read.problems.some(item => item.classKey === "6-1" && item.sessionId === "original" && typeof item.message === "string"));
  }
});

test("requires four-digit years and a recognized term on creation", async () => {
  const api = await loadApi();
  for (const academicYear of [null, "2026", 999, 10000, 2026.5, NaN]) {
    assertContextError(() => api.createReporting(["6-1"], profiles, { academicYear, term: "term1" }));
  }
  for (const term of [null, "", "unknown", 1]) {
    assertContextError(() => api.createReporting(["6-1"], profiles, { academicYear: 2026, term }));
  }
  for (const academicYear of [1000, 9999]) {
    assert.deepEqual(copy(api.createReporting(["6-1"], profiles, { academicYear, term: "firstHalf" }).classes["6-1"].academicYear), {key:`gregorian:${academicYear}`,label:String(academicYear)});
  }
});

test("updates only the requested class context, preserving grades, timestamp, and input objects", async () => {
  const api = await loadApi();
  const original = Object.freeze({ ...oldSession, reporting: Object.freeze({ version: 1, classes: Object.freeze({ "6-1": first, "west-2": second }) }) });
  const edits = Object.freeze({ "6-1": Object.freeze({ ...first, term: "term2" }) });
  const updated = api.withContextUpdates(original, edits);
  assert.notEqual(updated, original);
  assert.equal(updated.reporting.classes["6-1"].term, "term2");
  assert.deepEqual(copy(updated.reporting.classes["west-2"]), second);
  assert.deepEqual(copy(updated.grades), oldSession.grades);
  assert.equal(updated.lastSavedAt, 1122);
  assert.equal(original.reporting.classes["6-1"].term, "term1");
  assert.notEqual(updated.reporting.classes["6-1"], edits["6-1"]);
  const legacyEdit = api.withContextUpdates(oldSession, { "west-2": { ...second, academicYear: 2027, term: null } });
  assert.deepEqual(copy(legacyEdit.reporting), { version: 2, classes: { "west-2": { academicYear: {key:"gregorian:2027",label:"2027"}, term: null, schoolName: "西小", grade: "5", className: "２組" } } });
  assert.equal(Object.hasOwn(oldSession, "reporting"), false);
});

test("does not discard unsupported metadata or accept unrelated, partial, and dangerous edits", async () => {
  const api = await loadApi();
  assertContextError(() => api.withContextUpdates({ ...oldSession, reporting: { version: 3, classes: { "6-1": first } } }, { "6-1": first }));
  assertContextError(() => api.withContextUpdates(oldSession, { foreign: first }), "foreign");
  for (const context of [{ term: "term2" }, { ...first, academicYear: null }, { ...first, term: "summer" }]) {
    assertContextError(() => api.withContextUpdates(oldSession, { "6-1": context }), "6-1");
  }
  for (const dangerous of ["__proto__", "constructor", "prototype"]) {
    const session = { ...oldSession, classes: [dangerous] };
    assertContextError(() => api.createReporting([dangerous], { [dangerous]: first }, { academicYear: 2026, term: "term1" }), dangerous);
    assertContextError(() => api.withContextUpdates(session, { [dangerous]: first }), dangerous);
    assert.equal(api.readContext(session, dangerous, profiles).state, "invalid");
  }
  const foreign = {schoolName:"西小", grade:"5", academicYear:{key:"gregorian:2027",label:"R9"}, className:null, term:"new-term"};
  const snapshot = {reporting:{version:2, classes:{constructor:foreign}}};
  assert.deepEqual(copy(api.readScopeEvidence(snapshot, "constructor")), {schoolName:"西小",grade:"5",academicYear:{key:"gregorian:2027",label:"R9"}});
  assert.deepEqual(copy(api.readScopeEvidence({reporting:{...snapshot.reporting, version:3}}, "constructor")), {});
  const inherited = Object.create({ "6-1": first });
  assert.equal(api.readContext({ ...oldSession, reporting: { version: 1, classes: inherited } }, "6-1", inherited).state, "legacy");
  assert.equal(api.readContext(oldSession, "6-1", inherited).suggestion, null);
});

test("promoting v1 cannot legitimize a previously invalid sibling year without its explicit repair", async () => {
  const api=await loadApi(), invalidV1={...second,academicYear:{key:"gregorian:2026",label:"R8"}};
  const session={...oldSession,reporting:{version:1,classes:{"6-1":first,"west-2":invalidV1}}};
  assert.equal(api.readContext(session,"west-2").state,"invalid");
  assertContextError(()=>api.withContextUpdates(session,{"6-1":first}),"west-2");
  const repaired=api.withContextUpdates(session,{"6-1":first,"west-2":invalidV1});
  assert.equal(repaired.reporting.version,2);
  assert.deepEqual(copy(repaired.reporting.classes["west-2"]),invalidV1);
});

test("class-key migration changes only the display name and never invents a snapshot", async () => {
  const api = await loadApi();
  const original = Object.freeze({ version: 1, classes: Object.freeze({ "6-1": first, "west-2": second }) });
  assert.deepEqual(copy(api.renameReportingClass(original, "6-1", "east-sakura", "桜組")), { version: 1, classes: {
    "east-sakura": { academicYear: 2026, term: "term1", schoolName: "東小", grade: "6", className: "桜組" }, "west-2": second,
  } });
  assert.equal(original.classes["6-1"].className, "１組");
  assert.equal(api.renameReportingClass(undefined, "6-1", "east-sakura", "桜組"), undefined);
  assert.deepEqual(copy(api.renameReportingClass(original, "absent", "east-sakura", "桜組")), original);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

async function loadCatalog() {
  const context = vm.createContext({});
  for (const asset of ["academic-years", "assessment-context", "grading-lifecycle", "grading-catalog"]) {
    const source = await readFile(new URL(`../assets/yutori-${asset}.js`, import.meta.url), "utf8")
      .catch(error => {
        if (asset === "grading-catalog" && error.code === "ENOENT") return "";
        throw error;
      });
    vm.runInContext(source, context);
  }
  assert.ok(context.YutoriGradingCatalog, "YutoriGradingCatalog must expose the catalog API");
  return context.YutoriGradingCatalog;
}

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const ids = sessions => Array.from(sessions, session => session.id);
const east = { schoolName: "東小", grade: "5", className: "１組", academicYear: 2026, term: "term1" };
const west = { schoolName: "西小", grade: "6", className: "２組", academicYear: 2026, term: "term2" };
const r8 = { key: "gregorian:2026", label: "R8" };
const r9 = { key: "gregorian:2027", label: "R9" };
const legacy = { id: "legacy", classes: ["east"], testName: "以前のテスト", grade: "5" };
const fixtures = freeze([
  { id: "s1", classes: ["east", "west"], reporting: { version: 1, classes: { east, west } } },
  { id: "s2", classes: ["east"], reporting: { version: 1, classes: { east } } },
  { id: "s3", classes: ["east"], reporting: { version: 2, classes: { east: { ...east, academicYear: r8 } } } },
  { id: "s4", classes: ["east"], reporting: { version: 2, classes: { east: { ...east, academicYear: r9 } } } },
  legacy,
]);

test("affiliation filters require one class to meet every selected condition", async () => {
  const api = await loadCatalog();
  assert.deepEqual(ids(api.filterSessions(fixtures, { schoolName: "東小", grade: "6" })), []);
  assert.deepEqual(ids(api.filterSessions(fixtures, { schoolName: "東小", classKey: "west" })), []);
  assert.deepEqual(ids(api.filterSessions(fixtures, { term: "term1", classKey: "west" })), []);
  assert.deepEqual(ids(api.filterSessions(fixtures, {
    schoolName: "西小", grade: "6", classKey: "west", term: "term2", academicYearKey: "gregorian:2026",
  })), ["s1"]);
});

test("year keys match v1 and v2 snapshots without changing their saved labels or inferring a legacy year", async () => {
  const api = await loadCatalog();
  assert.deepEqual(ids(api.filterSessions(fixtures.slice(1), { academicYearKey: "gregorian:2026" })), ["s2", "s3"]);
  assert.deepEqual(structuredClone(api.sessionFacets(fixtures[1])), [
    { classKey: "east", state: "stored", schoolName: "東小", grade: "5", className: "１組",
      academicYear: { key: "gregorian:2026", label: "2026" }, term: "term1" },
  ]);
  assert.deepEqual(structuredClone(api.sessionFacets(fixtures[2])[0].academicYear), { key: "gregorian:2026", label: "R8" });
  assert.deepEqual(ids(api.filterSessions(fixtures, { query: "以前の" })), ["legacy"]);
  assert.deepEqual(ids(api.filterSessions(fixtures, { grade: "5" })), ["s1", "s2", "s3", "s4"]);
});

test("blank, null, invalid, and future affiliations remain unknown without hiding their sessions", async () => {
  const api = await loadCatalog();
  const blank = { schoolName: "", grade: "", className: "", academicYear: null, term: null };
  const sessions = freeze([
    { id: "blank", classes: ["east"], reporting: { version: 2, classes: { east: blank } } },
    { id: "null-context", classes: ["east"], reporting: { version: 2, classes: { east: null } } },
    { id: "invalid", classes: ["east"], reporting: { version: 2, classes: { east: { ...east, term: "bad" } } } },
    { id: "future", classes: ["east"], reporting: { version: 3, classes: { east } } },
    { id: "malformed-class", classes: [null, {}], reporting: { version: 2, classes: { east } } },
    { id: "no-classes", classes: [] },
    legacy,
  ]);
  assert.deepEqual(structuredClone(api.sessionFacets(sessions[0])), [{ classKey: "east", state: "stored", ...blank }]);
  for (const session of sessions.slice(1, 4)) {
    assert.deepEqual(structuredClone(api.sessionFacets(session)), [{ classKey: "east", state: "invalid", ...blank }]);
  }
  assert.deepEqual(structuredClone(api.sessionFacets(legacy)), [{ classKey: "east", state: "legacy", ...blank }]);
  const malformed = api.sessionFacets(sessions[4]);
  assert.ok(malformed.length > 0 && malformed.every(facet => facet.classKey === "" && facet.state === "invalid"));
  assert.deepEqual(ids(api.filterSessions(sessions)), ["blank", "null-context", "invalid", "future", "malformed-class", "no-classes", "legacy"]);
  assert.deepEqual(ids(api.filterSessions(sessions, { schoolName: "東小" })), []);
  assert.deepEqual(ids(api.filterSessions(sessions, { term: "term1" })), []);
  assert.deepEqual(ids(api.filterSessions(sessions, { classKey: "east" })), ["blank", "null-context", "invalid", "future", "legacy"]);
});

test("exact filters preserve saved text, including whitespace and full-width characters", async () => {
  const api = await loadCatalog();
  const sessions = freeze([
    { id: "raw", classes: ["Ａ"], subject: " ＡＢＣ ", reporting: { version: 1, classes: {
      "Ａ": { ...east, schoolName: " 東小 ", grade: "５" },
    }}},
    { id: "ascii", classes: ["A"], subject: "ABC", reporting: { version: 1, classes: { A: east } } },
  ]);
  assert.deepEqual(ids(api.filterSessions(sessions, { schoolName: " 東小 ", grade: "５", classKey: "Ａ", subject: " ＡＢＣ " })), ["raw"]);
  assert.deepEqual(ids(api.filterSessions(sessions, { schoolName: "東小", grade: "5", classKey: "A", subject: "ABC" })), ["ascii"]);
  assert.deepEqual(ids(api.filterSessions(sessions, { subject: "", schoolName: "", grade: "", classKey: "", term: "", academicYearKey: "" })), ["raw", "ascii"]);
});

test("query searches normalized titles, subjects, and units with a caller-provided title when supplied", async () => {
  const api = await loadCatalog();
  const sessions = freeze([
    { id: "display", classes: [], displayTitle: "　ＡＢＣ　テスト", testName: "別名" },
    { id: "name", testName: "ＡＢＣ", displayTitle: "" },
    { id: "subject", subject: "ABC 練習" },
    { id: "unit", unit: "abc 単元" },
    { id: "none", subject: "AB", unit: "C" },
  ]);
  assert.deepEqual(ids(api.filterSessions(sessions, { query: "　 AbC 　" })), ["display", "name", "subject", "unit"]);
  assert.deepEqual(ids(api.filterSessions(sessions, { query: "　　" })), ["display", "name", "subject", "unit", "none"]);
  assert.deepEqual(ids(api.filterSessions(sessions, { query: "  <Ｂ>  " },
    session => session.id === "none" ? "<b>合成</b>" : "別の題名")), ["none"]);
});

test("classification distinguishes legacy, explicit finished, malformed, and future lifecycle values", async () => {
  const api = await loadCatalog();
  const sessions = freeze([
    { id: "previous", status: "finished" },
    { id: "started", gradingLifecycle: { version: 1, state: "active", changedAt: 1 } },
    { id: "done", gradingLifecycle: { version: 1, state: "finished", changedAt: 0 } },
    { id: "invalid", gradingLifecycle: null },
    { id: "future", gradingLifecycle: { version: 2, state: "finished", changedAt: 1 } },
  ]);
  const classified = api.classifySessions(sessions);
  assert.deepEqual(ids(classified.active), ["previous", "started"]);
  assert.deepEqual(ids(classified.finished), ["done"]);
  assert.deepEqual(Array.from(classified.diagnostics, ({ session, problems }) => [session.id, problems[0].code]), [
    ["invalid", "invalid-grading-lifecycle"], ["future", "unsupported-grading-lifecycle-version"],
  ]);
  assert.equal(classified.diagnostics[0].session, sessions[3]);
  for (const { problems } of classified.diagnostics) {
    assert.ok(problems[0].message);
    assert.deepEqual(Object.keys(problems[0]).sort(), ["code", "message"]);
  }
});

test("every duplicate and missing ID is diagnosed without treating special strings as object keys or markup", async () => {
  const api = await loadCatalog();
  const html = "<img src=x onerror=alert(1)>";
  const sessions = freeze([
    { id: "duplicate" }, { id: "" }, { id: "__proto__" }, { id: html, displayTitle: html },
    { id: "duplicate", gradingLifecycle: { version: 1, state: "finished", changedAt: 1 } },
    { id: "　 " }, {}, { id: 17 }, { id: "constructor" }, null,
  ]);
  const classified = api.classifySessions(sessions);
  assert.deepEqual(ids(classified.active), ["__proto__", html, "constructor"]);
  assert.deepEqual(ids(classified.finished), []);
  assert.deepEqual(Array.from(classified.diagnostics, ({ session }) => sessions.indexOf(session)), [0, 1, 4, 5, 6, 7, 9]);
  assert.deepEqual(ids(api.filterSessions(classified.active, { query: html })), [html]);
  for (const { problems } of classified.diagnostics) {
    assert.ok(problems.length > 0);
    for (const { code, message } of problems) {
      assert.equal(typeof code, "string");
      assert.equal(typeof message, "string");
      assert.ok(code && message);
    }
  }
});

test("resume and finished sort by their own timestamps without reordering the frozen input", async () => {
  const api = await loadCatalog();
  const sessions = freeze([
    { id: "finished-later", lastSavedAt: 1, gradingLifecycle: { version: 1, state: "finished", changedAt: 300 } },
    { id: "saved-later", lastSavedAt: 999, gradingLifecycle: { version: 1, state: "finished", changedAt: 200 } },
  ]);
  assert.deepEqual(ids(api.sortSessions(sessions, { mode: "resume", sort: "newest" })), ["saved-later", "finished-later"]);
  assert.deepEqual(ids(api.sortSessions(sessions, { mode: "finished", sort: "newest" })), ["finished-later", "saved-later"]);
  assert.deepEqual(ids(api.sortSessions(sessions, { mode: "finished", sort: "oldest" })), ["saved-later", "finished-later"]);
  assert.deepEqual(ids(api.sortSessions(freeze([{ id: "no-change-date", lastSavedAt: 1200 }, ...sessions]), {
    mode: "finished", sort: "newest",
  })), ["finished-later", "saved-later", "no-change-date"]);
  assert.deepEqual(ids(sessions), ["finished-later", "saved-later"]);
});

test("unknown timestamps sort last in both directions, with stable ties", async () => {
  const api = await loadCatalog();
  const sessions = freeze([
    { id: "missing" },
    { id: "later-a", lastSavedAt: 2, gradingLifecycle: { version: 1, state: "finished", changedAt: 2 } },
    { id: "string", lastSavedAt: "999", gradingLifecycle: { version: 1, state: "finished", changedAt: "999" } },
    { id: "epoch", lastSavedAt: 0, gradingLifecycle: { version: 1, state: "finished", changedAt: 0 } },
    { id: "later-b", lastSavedAt: 2, gradingLifecycle: { version: 1, state: "finished", changedAt: 2 } },
    { id: "negative", lastSavedAt: -1, gradingLifecycle: { version: 1, state: "finished", changedAt: -1 } },
    { id: "infinite", lastSavedAt: Infinity, gradingLifecycle: { version: 1, state: "finished", changedAt: Infinity } },
    { id: "fraction", lastSavedAt: 1.5, gradingLifecycle: { version: 1, state: "finished", changedAt: 1.5 } },
  ]);
  for (const mode of ["resume", "finished"]) {
    assert.deepEqual(ids(api.sortSessions(sessions, { mode, sort: "newest" })), [
      "later-a", "later-b", "epoch", "missing", "string", "negative", "infinite", "fraction",
    ]);
    assert.deepEqual(ids(api.sortSessions(sessions, { mode, sort: "oldest" })), [
      "epoch", "later-a", "later-b", "missing", "string", "negative", "infinite", "fraction",
    ]);
  }
});

test("name sorting uses natural Japanese order and retains source order for equal titles", async () => {
  const api = await loadCatalog();
  const sessions = freeze([
    { id: "ten", displayTitle: "テスト10" },
    { id: "two-a", testName: "テスト2" },
    { id: "one", displayTitle: "テスト1" },
    { id: "two-b", displayTitle: "テスト2" },
  ]);
  assert.deepEqual(ids(api.sortSessions(sessions, { mode: "resume", sort: "name" })), ["one", "two-a", "two-b", "ten"]);
  const titles = { ten: "あ", "two-a": "い", one: "う", "two-b": "え" };
  assert.deepEqual(ids(api.sortSessions(sessions, { mode: "finished", sort: "name", titleFor: session => titles[session.id] })),
    ["ten", "two-a", "one", "two-b"]);
});

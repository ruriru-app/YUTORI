import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { parseResultsCsv } from "./helpers/csv-parser.mjs";

async function loadApi() {
  const sandbox = vm.createContext({});
  for (const name of ["yutori-academic-years", "yutori-assessment-context", "yutori-results-export"]) {
    vm.runInContext(await readFile(new URL(`../assets/${name}.js`, import.meta.url), "utf8"), sandbox);
  }
  return sandbox.YutoriResultsExport;
}

const scope = { schoolName: "東小", grade: "6", academicYear: 2026 };
const context = (className, changes = {}) => ({ ...scope, className, term: "term1", ...changes });
const east = context("6-1");
const west = context("6-1", { schoolName: "西小" });
const pupil = (no, name, pageId = "", absent = false) => ({ no, name, pageId, absent });
const makeSession = (id, contexts, options = {}) => ({
  id, selectedTestId: "same-original", testName: "算数,「単元」", subject: "算数",
  classes: Object.keys(contexts), reporting: { version: 1, classes: contexts },
  answers: Object.fromEntries(Object.keys(contexts).map(key => [key, []])),
  grades: {}, questions: ["q1", "q2"], questionScores: [{ ok: 8, partial: 3 }, { ok: 4, partial: 1.5 }],
  ...options,
});
const mark = mark => ({ mark, score: 0 }); // Saved per-mark history is not the scoring rule.

// A small deterministic adapter for testing the pure reducer. The browser test
// below also exercises the actual app adapter and persisted score policy.
const adapters = {
  title: session => session.testName,
  maximum: session => session.questions.reduce((sum, _, q) => sum + adapters.points(session, q, "ok"), 0),
  points: (session, q, mark) => mark === "ng" ? 0 : (session.questionScores?.[q] ?? {
    ok: session.fullScore ?? 1, partial: session.partialScore ?? 0.5,
  })[mark],
  result(session, classKey, person) {
    let score = 0, gradedCount = 0;
    for (let q = 0; q < session.questions.length; q++) {
      const grade = session.grades[`${classKey}::${person.no}::${q}`];
      if (grade) { score += adapters.points(session, q, grade.mark); gradedCount++; }
    }
    return { score, gradedCount, complete: !person.absent && gradedCount === session.questions.length, absent: !!person.absent };
  },
  formatScore: number => number.toFixed(1),
};
const copy = structuredClone;
const deepFreeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};
const build = (api, sessions, selectedKeys, columnOrder, includedScope = scope, options = adapters) =>
  api.buildResultsTable({ candidates: api.collectCandidates(sessions), selectedKeys: new Set(selectedKeys), columnOrder, scope: includedScope, adapters: options });

test("filters only the stored school, grade and year; possible legacy affiliations remain separate", async () => {
  const api = await loadApi();
  const sessions = deepFreeze([
    makeSession("one", { "6-1": east, "west-1": west }),
    makeSession("two", { "6-1": context("6-1", { term: "term2" }) }),
    makeSession("year", { "6-1": context("6-1", { academicYear: 2025 }) }),
    makeSession("grade", { "6-1": context("6-1", { grade: "5" }) }),
    makeSession("period-missing", { "6-1": context("6-1", { academicYear: null }) }),
    makeSession("west-missing", { "west-1": { ...west, academicYear: null } }),
    makeSession("legacy-suggested", { old: east }, { answers: { old: [] }, reporting: { version: 1, classes: {} } }),
    makeSession("legacy-unknown", { missing: east }, { answers: { missing: [] }, reporting: { version: 1, classes: {} } }),
    makeSession("legacy-west", { "west-1": west }, { reporting: { version: 1, classes: {} } }),
    makeSession("future", { "6-1": east }, { reporting: { version: 3, classes: { "6-1": east } } }),
    makeSession("subject", { "6-1": east }, { subject: "国語" }),
    makeSession("class", { "6-2": context("6-2") }),
    makeSession("query", { "6-1": east }, { testName: "別題" }),
    makeSession("term-missing", { "6-1": context("6-1", { term: null }) }),
  ]);
  const profiles = deepFreeze({ "6-1": { schoolName: "転校先", grade: "1" }, "west-1": west, old: east });
  const candidates = api.collectCandidates(sessions, profiles);
  const candidate = candidates.find(({ sessionId }) => sessionId === "future");
  assert.equal(candidate.contextRead.state, "invalid");
  assert.ok(candidate.problems.some(({ code }) => code === "unsupported-reporting-version"));
  assert.deepEqual(copy(candidates[0].contextRead.context), { ...east, academicYear:{key:"gregorian:2026",label:"2026"} });
  assert.deepEqual(copy(candidates[1].contextRead.context), { ...west, academicYear:{key:"gregorian:2026",label:"2026"} });
  assert.equal(candidates[1].session, sessions[0]);

  const keys = groups => Object.fromEntries(Object.entries(groups).map(([name, values]) => [name, copy(values.map(({ key }) => key))]));
  assert.deepEqual(keys(api.filterCandidates(candidates, { ...scope, term: "term1", subject: "算数", classKey: "6-1", query: "  単元  " })), {
    matches: ['["one","6-1"]'],
    others: ['["two","6-1"]', '["subject","6-1"]', '["class","6-2"]', '["query","6-1"]', '["term-missing","6-1"]'],
    unassigned: ['["period-missing","6-1"]', '["legacy-suggested","old"]', '["legacy-unknown","missing"]', '["future","6-1"]'],
  });
  assert.deepEqual(keys(api.filterCandidates(api.collectCandidates(sessions.slice(0, 2)), scope)), {
    matches: ['["one","6-1"]', '["two","6-1"]'], others: [], unassigned: [],
  });
  assert.deepEqual(keys(api.filterCandidates(candidates, { schoolName: "東小", grade: "6" })), { matches: [], others: [], unassigned: [] });
});

test("invalid version-1 context retains independently known scope boundaries for repair only", async () => {
  const api = await loadApi();
  const malformed = (id, changes) => makeSession(id, { "6-1": { ...east, term: "invalid", ...changes } });
  const sessions = [
    malformed("foreign-school", { schoolName: "西小" }),
    malformed("foreign-grade", { grade: "5", schoolName: 7, academicYear: "2026" }),
    malformed("foreign-year", { academicYear: 2025, grade: null }),
    malformed("compatible", {}),
    malformed("unknown-year", { academicYear: "2025" }),
    makeSession("future", { "6-1": east }, { reporting: { version: 3, classes: { "6-1": { ...west, academicYear: 2025 } } } }),
  ];
  const candidates = api.collectCandidates(sessions, { "6-1": east });
  assert.ok(candidates.every(candidate => candidate.contextRead.state === "invalid" && candidate.problems.length > 0));
  const classify = value => Object.fromEntries(Object.entries(api.filterCandidates(candidates, value)).map(([name, choices]) => [name, copy(choices.map(({ key }) => key))]));
  assert.deepEqual(classify(scope), { matches: [], others: [], unassigned: ['["compatible","6-1"]', '["unknown-year","6-1"]', '["future","6-1"]'] });
  assert.deepEqual(classify({ ...scope, schoolName: "西小" }), { matches: [], others: [], unassigned: ['["foreign-school","6-1"]', '["future","6-1"]'] });
  assert.deepEqual(classify({ ...scope, grade: "5" }), { matches: [], others: [], unassigned: ['["foreign-grade","6-1"]', '["future","6-1"]'] });
  assert.deepEqual(classify({ ...scope, academicYear: 2025 }), { matches: [], others: [], unassigned: ['["foreign-year","6-1"]', '["unknown-year","6-1"]', '["future","6-1"]'] });
  const table = build(api, sessions, ['["compatible","6-1"]'], ["compatible"]);
  assert.ok(table.errors.some(({ code }) => code === "invalid-term"));
  assert.throws(() => api.encodeResultsCsv(table));
});

test("only own supported metadata can exclude an invalid class identifier from a repair scope", async () => {
  const api = await loadApi();
  const foreign = { ...west, academicYear: 2025 };
  const sessions = [
    makeSession("own", { constructor: foreign, "6-1": east }),
    makeSession("inherited", { constructor: east }, { reporting: { version: 1, classes: Object.create({ constructor: foreign }) } }),
    makeSession("future", { constructor: east }, { reporting: { version: 3, classes: { constructor: foreign } } }),
    makeSession("sentinel", { null: foreign }, { classes: [null] }),
  ];
  const candidates = api.collectCandidates(sessions);
  const classify = value => Object.fromEntries(Object.entries(api.filterCandidates(candidates, value)).map(([name, choices]) => [name, copy(choices.map(({ key }) => key))]));
  assert.deepEqual(classify(scope), {
    matches: ['["own","6-1"]'], others: [], unassigned: ['["inherited","constructor"]', '["future","constructor"]', '["sentinel",null]'],
  });
  const foreignScope = { schoolName: "西小", grade: "6", academicYear: 2025 };
  assert.deepEqual(classify(foreignScope), {
    matches: [], others: [], unassigned: ['["own","constructor"]', '["inherited","constructor"]', '["future","constructor"]', '["sentinel",null]'],
  });
  const table = build(api, sessions, ['["own","constructor"]'], ["own"], foreignScope);
  assert.ok(table.errors.some(({ code }) => code === "invalid-class-key"));
  assert.throws(() => api.encodeResultsCsv(table));
});

test("places completed points and distinct answer statuses in one ordered column per selected session", async () => {
  const api = await loadApi();
  const first = makeSession("first", { "6-10": context("6-10", { term: "term2" }), "6-1": east, "foreign": west }, {
    pdfPages: [],
    answers: {
      "6-10": [pupil(3, "合成児童E")],
      "6-1": [pupil(10, "合成児童D", "p10"), pupil("01", "合成児童A"), pupil(2, "合成児童B", "p2")],
      foreign: [pupil(1, "別学校の児童")],
    },
    grades: { "6-1::01::0": mark("ok"), "6-1::01::1": mark("partial"), "6-1::2::0": mark("ng"), "6-1::2::1": mark("ng"), "6-1::10::0": mark("ng") },
  });
  const second = makeSession("second", { "6-10": context("6-10"), "6-1": east, "ignored": context("6-20") }, {
    answers: { "6-10": [pupil(2, "合成児童F", "p2"), pupil(3, "合成児童E", "p3")],
      "6-1": [pupil(2, "合成児童B", "p2"), pupil(1, "合成児童A", "", true)], ignored: [pupil(1, "未選択の児童")] },
    grades: { "6-10::2::0": mark("partial"), "6-10::2::1": mark("ok"), "6-10::3::0": mark("ok"), "6-10::3::1": mark("ok") },
  });
  const keys = ['["second","6-10"]', '["first","6-10"]', '["first","6-1"]', '["second","6-1"]'];
  const table = build(api, deepFreeze([second, first]), keys, ["first", "second"]);
  assert.deepEqual(copy(table.errors), []);
  assert.deepEqual(copy(table.headers.slice(0, 3)), ["クラス", "出席番号", "氏名"]);
  assert.equal(table.columns.length, 2);
  assert.ok(table.headers[3].includes("算数,「単元」") && table.headers[3].includes("１学期") && table.headers[3].includes("２学期") && table.headers[3].includes("12点満点"));
  assert.deepEqual(copy(table.rows), [
    ["6-1", 1, "合成児童A", 9.5, "欠席"],
    ["6-1", 2, "合成児童B", 0, "未採点"],
    ["6-1", 10, "合成児童D", "採点途中", "対象外"],
    ["6-10", 2, "合成児童F", "対象外", 7],
    ["6-10", 3, "合成児童E", "答案なし", 12],
  ]);
  const reversed = build(api, [first, second], keys, ["second", "first"]);
  assert.deepEqual(copy(reversed.rows[0]), ["6-1", 1, "合成児童A", "欠席", 9.5]);
  assert.notDeepEqual(copy(reversed.headers), copy(table.headers));
});

test("distinguishes matching test titles in separate imports without splitting one session by class", async () => {
  const api = await loadApi();
  const first = makeSession("a", { "6-1": east }, { answers: { "6-1": [pupil(1, "児童")] } });
  const second = { ...first, id: "b", lastSavedAt: 3000 };
  const table = build(api, [first, second], ['["a","6-1"]', '["b","6-1"]'], ["b", "a"]);
  assert.deepEqual(copy(table.errors), []);
  assert.deepEqual(copy(table.columns.map(({ sessionId }) => sessionId)), ["b", "a"]);
  assert.notEqual(table.headers[3], table.headers[4]);
  assert.ok(table.headers[3].includes("6-1") && table.headers[4].includes("6-1"));
  assert.match(table.headers[3], /1[）)]$/);
  assert.match(table.headers[4], /2[）)]$/);
});

test("reports invalid restored evidence per candidate and will not export a selected invalid unit", async () => {
  const api = await loadApi();
  const a = makeSession("a", { "6-1": east, "west-1": west }, { answers: { "6-1": [pupil(1, "児童")], "west-1": { length: 0 } } });
  const b = makeSession("b", { "6-1": east }, { answers: { "6-1": [pupil("01", "重複"), pupil(1, "児童")] } });
  const c = makeSession("c", { "6-1": east }, { answers: { "6-1": [pupil(1, "他の氏名")] } });
  const d = makeSession("d", { "6-1": east }, { classes: { length: 1, 0: "6-1" } });
  const candidates = api.collectCandidates([a, b, c, d]);
  assert.deepEqual(copy(candidates.map(({ key, problems }) => [key, problems.map(({ code }) => code)])), [
    ['["a","6-1"]', []], ['["a","west-1"]', ["invalid-roster"]], ['["b","6-1"]', ["duplicate-attendance-number"]],
    ['["c","6-1"]', []], ['["d","6-1"]', ["invalid-classes"]],
  ]);
  for (const [keys, order, code] of [
    [['["a","6-1"]', '["b","6-1"]'], ["a", "b"], "duplicate-attendance-number"],
    [['["a","6-1"]', '["c","6-1"]'], ["a", "c"], "student-name-conflict"],
    [['["a","west-1"]'], ["a"], "out-of-scope"],
    [['["d","6-1"]'], ["d"], "invalid-classes"],
    [['["a","6-1"]', '["missing","6-1"]'], ["a", "missing"], "unknown-selection"],
    [[], [], "empty-selection"],
  ]) {
    const table = build(api, [a, b, c, d], keys, order);
    assert.ok(table.errors.some(error => error.code === code), code);
    assert.throws(() => api.encodeResultsCsv(table));
  }
  assert.deepEqual(copy(build(api, [a, b, c, d], ['["a","6-1"]'], ["a"]).rows), [["6-1", 1, "児童", "答案なし"]]);
});

test("duplicate saved session IDs remain visible and block selection even across different classes", async () => {
  const api = await loadApi();
  const sessions = [makeSession("dup", { "6-1": east }), makeSession("dup", { "6-1": west, "6-2": context("6-2") })];
  const candidates = api.collectCandidates(sessions);
  assert.deepEqual(copy(candidates.map(({ key }) => key)), ['["dup","6-1"]', '["dup","6-1"]', '["dup","6-2"]']);
  assert.ok(candidates.every(({ problems }) => problems.some(({ code }) => code === "duplicate-session-id")));
  for (const key of ['["dup","6-1"]', '["dup","6-2"]']) {
    const table = build(api, sessions, [key], ["dup"]);
    assert.ok(table.errors.some(({ code }) => code === "duplicate-session-id"));
  }
});

test("rejects bad marks, contradictory absence and malformed raw points without permissive coercion", async () => {
  const api = await loadApi();
  const base = makeSession("bad", { "6-1": east }, { answers: { "6-1": [pupil(1, "児童")] } });
  for (const [overrides, code] of [
    [{ questions: { 0: "q", length: 1 } }, "invalid-questions"],
    [{ answers: { "6-1": [null] } }, "invalid-student"],
    [{ answers: { "6-1": [pupil("1e0", "児童")] } }, "invalid-attendance-number"],
    [{ grades: [] }, "invalid-grades"],
    [{ grades: { "6-1::1::0": mark("circle") } }, "invalid-mark"],
    [{ grades: { "6-1::1::0": null } }, "invalid-mark"],
    [{ grades: { "6-1::1::7": mark("ok") } }, "invalid-grade-key"],
    [{ grades: { "6-1::01::0": mark("ok") } }, "invalid-grade-key"],
    [{ answers: { "6-1": [pupil(1, "児童", "", true)] }, grades: { "6-1::1::0": mark("ng") } }, "absent-with-grades"],
    [{ questionScores: { 0: { ok: 1, partial: 0.5 } } }, "invalid-points"],
    [{ questionScores: [{ ok: "8", partial: 3 }, { ok: 4, partial: 1.5 }] }, "invalid-points"],
    [{ questionScores: [{ ok: 8, partial: Infinity }, { ok: 4, partial: 1.5 }] }, "invalid-points"],
    [{ questionScores: [{ ok: -1, partial: 0 }, { ok: 4, partial: 1.5 }] }, "invalid-points"],
    [{ questionScores: [{ ok: 8, partial: null }, { ok: 4, partial: 1.5 }] }, "invalid-points"],
    [{ questionScores: [], fullScore: Infinity }, "invalid-points"],
    [{ fullScore: -1 }, "invalid-points"],
    [{ partialScore: "0.5" }, "invalid-points"],
  ]) {
    const session = deepFreeze({ ...base, ...overrides });
    const candidates = api.collectCandidates([session]);
    assert.ok(candidates[0].problems.some(error => error.code === code), code);
    const table = build(api, [session], ['["bad","6-1"]'], ["bad"]);
    assert.ok(table.errors.some(error => error.code === code), code);
    assert.throws(() => api.encodeResultsCsv(table));
  }
});

test("rejects an extra grade-key tail for the real class without blocking a valid delimiter-containing sibling", async () => {
  const api = await loadApi();
  const source = makeSession("source", { "6-1": east, "north::6-2": context("6-2") }, {
    answers: { "6-1": [pupil(1, "児童A", "page1")], "north::6-2": [pupil(1, "児童B", "page2")] },
    grades: { "6-1::1::0::extra": mark("ok"), "north::6-2::1::0": mark("ok"), "north::6-2::1::1": mark("partial") },
  });
  const candidates = api.collectCandidates([source]);
  assert.deepEqual(copy(candidates.map(({ classKey, problems }) => [classKey, problems.map(({ code }) => code)])), [
    ["6-1", ["invalid-grade-key"]], ["north::6-2", []],
  ]);
  const broken = build(api, [source], ['["source","6-1"]'], ["source"]);
  assert.ok(broken.errors.some(({ code }) => code === "invalid-grade-key"));
  assert.throws(() => api.encodeResultsCsv(broken));
  const intact = build(api, [source], ['["source","north::6-2"]'], ["source"]);
  assert.deepEqual(copy(intact.errors), []);
  assert.deepEqual(copy(intact.rows), [["6-2", 1, "児童B", 9.5]]);
});

test("uses the exact grade-key grammar for overlapping class names and reports malformed ambiguous tails", async () => {
  const api = await loadApi();
  const source = makeSession("source", { "6-1": east, "6-1::1": context("6-3"), unrelated: context("6-4") }, {
    answers: { "6-1": [pupil(1, "親候補", "page1")], "6-1::1": [pupil(1, "子候補", "page2")], unrelated: [pupil(1, "無関係")] },
    grades: { "6-1::1::1::0": mark("ok"), "6-1::1::1::1": mark("partial") },
  });
  const scoped = build(api, [source], ['["source","6-1"]', '["source","6-1::1"]'], ["source"]);
  assert.deepEqual(copy(scoped.errors), []);
  assert.deepEqual(copy(scoped.rows), [["6-1", 1, "親候補", "未採点"], ["6-3", 1, "子候補", 9.5]]);
  const malformed = { ...source, grades: { ...source.grades, "6-1::1::0::extra": mark("ok") } };
  const candidates = api.collectCandidates([malformed]);
  assert.deepEqual(copy(candidates.map(({ classKey, problems }) => [classKey, problems.map(({ code }) => code)])), [
    ["6-1", ["invalid-grade-key"]], ["6-1::1", ["invalid-grade-key"]], ["unrelated", []],
  ]);
  const intact = build(api, [malformed], ['["source","unrelated"]'], ["source"]);
  assert.deepEqual(copy(intact.errors), []);
  assert.deepEqual(copy(intact.rows), [["6-4", 1, "無関係", "答案なし"]]);
});

test("CSV round-trips Japanese, delimiters and leading formula text with finite numeric points", async () => {
  const api = await loadApi();
  const text = '合成"児童",\n二行目';
  const headers = ["クラス", "出席番号", "氏名", ' \t=SUM(1,2)"標題"\r\n副題'];
  const table = { headers, rows: [
    ["6-1", 1, text, 9.5], ["6-1", 2, "\u202f+1", 0], ["6-1", 3, "\u0001-2", "未採点"],
    ["6-1", 4, "\r\u200b@例", "欠席"], ["6-1", 5, " -30", "答案なし"],
  ], errors: [] };
  const csv = api.encodeResultsCsv(table);
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [239, 187, 191]);
  const parsed = parseResultsCsv(csv);
  assert.deepEqual(parsed.map(row => row.map(({ value }) => value)), [
    ["クラス", "出席番号", "氏名", '\' \t=SUM(1,2)"標題"\r\n副題'],
    ["6-1", "1", '合成"児童",\n二行目', "9.5"], ["6-1", "2", "'\u202f+1", "0"],
    ["6-1", "3", "'\u0001-2", "未採点"], ["6-1", "4", "'\r\u200b@例", "欠席"],
    ["6-1", "5", "' -30", "答案なし"],
  ]);
  assert.equal(parsed[1][3].quoted, false);
  assert.equal(parsed[2][3].quoted, false);
  for (const score of [NaN, Infinity, -Infinity, null, {}]) {
    assert.throws(() => api.encodeResultsCsv({ ...table, rows: [["6-1", 1, "児童", score]] }));
  }
  assert.throws(() => api.encodeResultsCsv({ ...table, rows: [["6-1"]] }));
  assert.throws(() => api.encodeResultsCsv({ headers: headers.slice(0, 3), rows: [], errors: [] }));
  assert.throws(() => api.resultsCsvFilename(scope, String));
});

test("real selected classes and terms name mixed-year CSV without crossing boundaries", async () => {
  const api = await loadApi(), r8 = {key:"gregorian:2026",label:"R8"};
  const sc = {schoolName:"合成小",grade:"6",academicYear:r8};
  const fixture = (id, year, term, key="one", changes={}) => {
    const value={...sc, academicYear:year, term, className:key==="one"?"1組":"2組", ...changes};
    return makeSession(id, {[key]:value}, {reporting:{version:typeof year==="number"?1:2,classes:{[key]:value}},
      answers:{[key]:[pupil(1,"合成") ]}, grades:{[`${key}::1::0`]:mark("ok"),[`${key}::1::1`]:mark("partial")}});
  };
  const sessions=[fixture("a",2026,"term1"),fixture("b",{...r8,label:"令和8年度"},"term2"), fixture("c",r8,"term1","two"),
    fixture("d",2027,null),fixture("e",{key:"gregorian:2027",label:"R9"},null),fixture("f",{key:"custom:x",label:"x"},null),fixture("g",r8,null)];
  const candidates=api.collectCandidates(sessions);
  assert.deepEqual(copy(api.filterCandidates(candidates,sc).matches.map(c=>c.sessionId)), ["a","b","c","g"]);
  const table = (ids, scope=sc) => api.buildResultsTable({candidates,selectedKeys:candidates.filter(c=>ids.includes(c.sessionId)).map(c=>c.key),scope,columnOrder:ids,adapters});
  const name = (ids, scope=sc) => api.resultsCsvFilename(scope, g=>g+"年", table(ids,scope));
  assert.equal(name(["a"]), "合成小_R8_6年_1組_１学期_テスト結果.csv");
  assert.equal(name(["b","a"]), "合成小_R8_6年_1組_１学期・２学期_テスト結果.csv");
  assert.equal(name(["a","c","b"]), "合成小_R8_6年_１学期・２学期_テスト結果.csv");
  assert.equal(name(["g","a"],{...sc,academicYear:{...r8,label:"令和8年度"}}), "合成小_令和8年度_6年_1組_１学期・学期未設定_テスト結果.csv");
  assert.deepEqual(copy(table(["a","b"]).rows), [["1組",1,"合成",9.5,9.5]]);
  const t=table(["b","a","c"]);
  assert.deepEqual(copy(t.selection), {scope:{schoolName:"合成小",grade:"6",academicYearKey:"gregorian:2026"},terms:["term1","term2"],classes:[{key:"one",name:"1組"},{key:"two",name:"2組"}]});
  assert.throws(()=>api.resultsCsvFilename({...sc,grade:"5"},String,t));
  assert.throws(()=>api.resultsCsvFilename(sc,String,{...t,selection:null}));
  assert.throws(()=>api.resultsCsvFilename(sc,String,{...t,rows:[[1]]}));
  assert.throws(()=>api.resultsCsvFilename(sc,String,{...t,rows:[, ...t.rows]}), {message:"出力対象とプレビューを確認してください。"});
  assert.throws(()=>api.resultsCsvFilename(sc,String,{...t,headers:[...t.headers.slice(0,-1),null]}));
  assert.throws(()=>api.resultsCsvFilename(sc,String,{...t,selection:{...t.selection,classes:[{key:"one",name:"別組"},{key:"two",name:"2組"}]}}));
  assert.throws(()=>api.resultsCsvFilename(sc,String,table(["d"])));
  for (const [school,year,cls,grade] of [["CON.合成小",r8,"1組","6"],[' 東/西\\..:*?"<>|\n小 ',r8,"1組","6"],
      ["校".repeat(260),{key:"custom:"+encodeURIComponent("𠮷".repeat(80)),label:"𠮷".repeat(80)},"組".repeat(100),"長".repeat(260)]]) {
    const scope={schoolName:school,academicYear:year,grade};
    const s=fixture("long",year,"term1","one",{schoolName:school,className:cls,grade});
    const table=build(api,[s],['["long","one"]'],["long"],scope);
    const filename=api.resultsCsvFilename(scope,g=>g+"年",table);
    assert.doesNotMatch(filename, /[<>:"/\\|?*\p{Cc}]/u);
    assert.ok(Buffer.byteLength(filename)<=255 && filename.endsWith("_テスト結果.csv"));
    if(school.startsWith("CON.")) assert.ok(filename.startsWith("_CON."));
  }
});

test("app adapters match the existing result and displayed precision without loading PDF or the original", async () => {
  const { createYutoriBrowser } = await import("./helpers/yutori-browser.mjs");
  const harness = await createYutoriBrowser();
  try {
    const page = await harness.freshPage({ pathname: "/" });
    const source = makeSession("app", { "6-1": east }, {
      questions: ["a", "b", "c"], questionScores: [{ ok: 3, partial: 1.42 }, null, { ok: 10, partial: 2.25 }],
      fullScore: 4.34, partialScore: 2.17, answers: { "6-1": [pupil(1, "児童")] },
      grades: { "6-1::1::0": mark("partial"), "6-1::1::1": mark("ok"), "6-1::1::2": mark("partial") },
    });
    const output = await page.evaluate(({ source, scope }) => {
      const api = YutoriResultsExport;
      const build = value => api.buildResultsTable({ candidates: api.collectCandidates([value]), selectedKeys: new Set(['["app","6-1"]']), scope, columnOrder: ["app"], adapters: resultsExportAdapters });
      const table = build(source);
      const existing = calculateStudentResult(source, "6-1", source.answers["6-1"][0]);
      const legacy = build({ ...source, fullScore: null, partialScore: undefined, questionScores: [] });
      const zeroBase = build({ ...source, fullScore: 0 });
      const zeroQuestion = build({ ...source, questionScores: [{ ok: 0, partial: 0 }, { ok: 0, partial: 0 }, { ok: 0, partial: 0 }] });
      return { displayed: formatReturnScore(existing.score), rows: table.rows, errors: table.errors, header: table.headers[3], maximum: returnMaximumScore(source),
        legacy: { rows: legacy.rows, errors: legacy.errors }, zeroBase: zeroBase.errors, zeroQuestion: { rows: zeroQuestion.rows, errors: zeroQuestion.errors } };
    }, { source, scope });
    assert.deepEqual(output.errors, []);
    assert.deepEqual(output.rows, [["6-1", 1, "児童", 8]]);
    assert.equal(output.displayed, "8");
    assert.equal(output.maximum, 17.34);
    assert.ok(output.header.includes("17.3点満点"));
    assert.deepEqual(output.legacy, { rows: [["6-1", 1, "児童", 2]], errors: [] });
    assert.ok(output.zeroBase.some(({ code }) => code === "score-adapter-mismatch"));
    assert.deepEqual(output.zeroQuestion, { rows: [["6-1", 1, "児童", 0]], errors: [] });
  } finally {
    await harness.close();
  }
});

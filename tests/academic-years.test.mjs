import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

async function loadApi() {
  const sandbox = vm.createContext({});
  try {
    vm.runInContext(await readFile(new URL("../assets/yutori-academic-years.js", import.meta.url), "utf8"), sandbox);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  assert.ok(sandbox.YutoriAcademicYears, "Academic-year API is available to the browser");
  return sandbox.YutoriAcademicYears;
}

const copy = structuredClone;
const r8 = Object.freeze({ key: "gregorian:2026", label: "R8" });
const reiwa8 = Object.freeze({ key: "gregorian:2026", label: "令和8年度" });
const r7 = Object.freeze({ key: "gregorian:2025", label: "R7" });
const saved = Object.freeze({ version: 1, current: r8, entries: Object.freeze([
  Object.freeze({ key: "gregorian:2026", preferredLabel: "R8", aliases: Object.freeze(["R8"]) }),
]) });

function assertYearError(api, callback) {
  assert.throws(callback, error => error instanceof api.AcademicYearError && error.name === "AcademicYearError" &&
    Array.isArray(error.problems) && error.problems.length > 0 &&
    error.problems.every(problem => typeof problem.code === "string" && typeof problem.message === "string"));
}

test("equates complete Gregorian and Reiwa spellings without rewriting their labels", async () => {
  const api = await loadApi();
  for (const label of ["2026", "2026年度", "2026年", "R8", "Ｒ８", "r8", "令和8年度", "令和８年"]) {
    assert.deepEqual(copy(api.parseInput(`  ${label}　`)), { key: "gregorian:2026", label });
  }
  assert.deepEqual(copy(api.parseInput("令和元年度")), { key: "gregorian:2019", label: "令和元年度" });
  assert.equal(api.parseInput("1000").key, "gregorian:1000");
  assert.equal(api.parseInput("R7981").key, "gregorian:9999");
  for (const label of ["0999", "R0", "令和0年", "R7982", "令和7982年度"]) {
    assertYearError(api, () => api.parseInput(label));
  }
});

test("keeps non-year text as a normalized, case-sensitive custom identity", async () => {
  const api = await loadApi();
  assert.deepEqual(copy(api.parseInput(" R8第2期 ")), { key: "custom:R8%E7%AC%AC2%E6%9C%9F", label: "R8第2期" });
  assert.deepEqual(copy(api.parseInput("Ａ＆Ｂ")), { key: "custom:A%26B", label: "Ａ＆Ｂ" });
  assert.equal(api.parseInput("A&B").key, "custom:A%26B");
  assert.equal(api.parseInput("a&b").key, "custom:a%26b");
  assert.deepEqual(copy(api.parseInput("<b>夏</b>")), { key: "custom:%3Cb%3E%E5%A4%8F%3C%2Fb%3E", label: "<b>夏</b>" });
});

test("allows 80 Unicode code points but rejects empty, overlong, and invisible-control labels", async () => {
  const api = await loadApi();
  const limit = "𠮷".repeat(80);
  assert.equal(api.parseInput(` ${limit} `).label, limit);
  for (const label of ["𠮷".repeat(81), "　 ", "学\n年", "学\u0000年", "学\u200b年", "学\u202e年", "\ud800", 2026]) {
    assertYearError(api, () => api.parseInput(label));
  }
});

test("reads legacy integers and verifies the canonical identity of saved years", async () => {
  const api = await loadApi();
  assert.deepEqual(copy(api.readYear(2026)), { key: "gregorian:2026", label: "2026" });
  assert.deepEqual(copy(api.readYear(r8)), r8);
  assert.equal(api.readYear(null, { allowUnknown: true }), null);
  for (const raw of [null, undefined, "2026", 999, 10000, 2026.5, [], { label: "R8" }, { ...r8, label: "R9" }]) {
    assertYearError(api, () => api.readYear(raw));
  }
  assertYearError(api, () => api.readYear(undefined, { allowUnknown: true }));
});

test("compares years by identity and formats their display labels", async () => {
  const api = await loadApi();
  assert.equal(api.sameYear(2026, r8), true);
  assert.equal(api.sameYear(r8, r7), false);
  assert.equal(api.sameYear({ key: "custom:Club", label: "Ｃｌｕｂ" }, { key: "custom:club", label: "club" }), false);
  assert.equal(api.formatYear(2026), "2026年度");
  assert.equal(api.formatYear(r8), "R8年度");
  assert.equal(api.formatYear(reiwa8), "令和8年度");
  assert.equal(api.formatYear({ key: "custom:%E5%B9%B4%E5%BA%A62", label: "年度2" }), "年度2");
});

test("defaults to the April-start fiscal year with a Reiwa label only from 2019", async () => {
  const api = await loadApi();
  assert.equal(api.fiscalYearNumber(new Date(2027, 2, 31, 23, 59)), 2026);
  assert.equal(api.fiscalYearNumber(new Date(2027, 3, 1)), 2027);
  assert.deepEqual(copy(api.defaultYear(new Date(2027, 2, 31))), r8);
  assert.deepEqual(copy(api.defaultYear(new Date(2019, 2, 31))), { key: "gregorian:2018", label: "2018" });
  assert.deepEqual(copy(api.defaultYear(new Date(2019, 3, 1))), { key: "gregorian:2019", label: "R1" });
});

test("reads valid preference books without treating a missing book as a stored empty one", async () => {
  const api = await loadApi();
  assert.deepEqual(copy(api.emptyBook()), { version: 1, current: null, entries: [] });
  assert.deepEqual(copy(api.readBook(undefined)), { state: "missing", book: null, problems: [] });
  assert.deepEqual(copy(api.readBook(saved)), { state: "stored", book: saved, problems: [] });
  const noCurrent = { version: 1, current: null, entries: [{ key: "gregorian:2026", preferredLabel: "R8", aliases: [] }] };
  assert.deepEqual(copy(api.readBook(noCurrent)), { state: "stored", book: noCurrent, problems: [] });
});

test("keeps inconsistent or future preference data invalid instead of silently making it usable", async () => {
  const api = await loadApi();
  for (const raw of [null, [], { ...saved, version: 2 }, { ...saved, version: "1" }, { ...saved, entries: null },
    { ...saved, entries: [saved.entries[0], { ...saved.entries[0], preferredLabel: "2026" }] },
    { ...saved, entries: [{ ...saved.entries[0], preferredLabel: "R9" }] },
    { ...saved, entries: [{ ...saved.entries[0], aliases: ["2027"] }] },
    { ...saved, entries: [{ ...saved.entries[0], aliases: "R8" }] },
    { ...saved, current: r7 }, { ...saved, current: reiwa8 }, { ...saved, current: 2026 },
    { version: 1, entries: [] }]) {
    const before = copy(raw);
    const result = api.readBook(raw);
    assert.equal(result.state, "invalid");
    assert.equal(result.book, null);
    assert.ok(result.problems.some(problem => typeof problem.code === "string" && typeof problem.message === "string"));
    assert.deepEqual(raw, before);
  }
});

test("remembers history and aliases without changing the current selection or preferred spelling", async () => {
  const api = await loadApi();
  const updated = api.rememberYear(saved, r7, { makeCurrent: false });
  const withAlias = api.rememberYear(updated, reiwa8, { makeCurrent: false });
  assert.deepEqual(copy(withAlias), { version: 1, current: r8, entries: [
    { key: "gregorian:2026", preferredLabel: "R8", aliases: ["R8", "令和8年度"] },
    { key: "gregorian:2025", preferredLabel: "R7", aliases: ["R7"] },
  ] });
  assert.deepEqual(copy(api.rememberYear(withAlias, reiwa8, { makeCurrent: false })), copy(withAlias));
  assert.deepEqual(updated.entries[0].aliases, saved.entries[0].aliases);
  assert.equal(api.rememberYear(api.emptyBook(), r7, { makeCurrent: false }).current, null);
});

test("updates the preferred spelling and selection only when explicitly made current", async () => {
  const api = await loadApi();
  const updated = api.rememberYear(saved, reiwa8, { makeCurrent: true });
  assert.deepEqual(copy(updated), { version: 1, current: reiwa8, entries: [
    { key: "gregorian:2026", preferredLabel: "令和8年度", aliases: ["R8", "令和8年度"] },
  ] });
  assert.equal(api.readBook(updated).state, "stored");
  assert.deepEqual(copy(api.rememberYear(api.emptyBook(), r8, { makeCurrent: true })), saved);
  assert.deepEqual(copy(api.rememberYear(updated, r7, { makeCurrent: true }).current), r7);
});

test("lists one preferred spelling per year, newest Gregorian year first and then natural Japanese order", async () => {
  const api = await loadApi();
  const cohort2 = Object.freeze({ key: "custom:%E7%AC%AC2%E6%9C%9F", label: "第2期" });
  const cohort10 = Object.freeze({ key: "custom:%E7%AC%AC10%E6%9C%9F", label: "第10期" });
  const nextYear = Object.freeze({ key: "gregorian:2027", label: "2027" });
  const history = Object.freeze([cohort10, reiwa8, r7, nextYear, cohort2, { ...nextYear, label: "R9" }]);
  assert.deepEqual(copy(api.listYears(saved, history)), [nextYear, r8, r7, cohort2, cohort10]);
  assert.deepEqual(copy(api.listYears(saved, [])), [r8]);
});

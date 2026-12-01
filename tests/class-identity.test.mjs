import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { before } from "node:test";
import vm from "node:vm";

let api;
before(async () => {
  const context = vm.createContext({});
  const source = await readFile(new URL("../assets/yutori-class-identity.js", import.meta.url), "utf8")
    .catch(error => { if (error.code === "ENOENT") return ""; throw error; });
  vm.runInContext(source, context);
  api = context.YutoriClassIdentity;
  assert.ok(api, "class identity API is available offline");
});

const base = { schoolName: "合成小", grade: "6", className: "6-1", group: "1" };
const profile = (className, overrides = {}) => ({ schoolName: "合成小", grade: "6", className, ...overrides });
const problem = error => error instanceof api.ClassIdentityError && error.problems.length > 0 &&
  error.problems.every(({ code, message }) => typeof code === "string" && typeof message === "string");

test("normalizes full-width text, case and whitespace but does not merge distinct grade labels", () => {
  assert.equal(api.normalizedIdentity(" Ａ ＢＣ\t１　組 "), "abc1組");
  assert.deepEqual(JSON.parse(api.profileIdentity(profile("１ 組", { grade: " ６ " }), "6-1")), ["合成小", "6", "1組"]);
  assert.notEqual(api.profileIdentity(profile("１組", { grade: "6年" }), "6-1"), api.profileIdentity(profile("１組"), "6-1"));
});

test("accepts a cross-grade rename and rejects a normalized match only in the same school and grade", () => {
  const profiles = Object.freeze({ "5-1": Object.freeze(profile("1組", { grade: "5" })), "6-1": Object.freeze(base) });
  const draft = Object.freeze(profile("１組"));
  const before = structuredClone({ profiles, draft });
  const edit = api.prepareClassEdit(profiles, "6-1", draft);
  assert.equal(edit.profile.className, "１組");
  assert.equal(edit.profile.group, "1");
  assert.equal(edit.previousGroup, 1);
  assert.equal(edit.nextGroup, 1);
  assert.equal(edit.requiresConfirmation, false);
  assert.deepEqual({ profiles, draft }, before);
  for (const target of [null, "6-2"]) {
    assert.throws(() => api.prepareClassEdit({ ...profiles, "6-1": profile("1 組", { schoolName: " 合成　小", grade: "６" }), "6-2": profile("2組") }, target, draft), problem);
  }
  assert.equal(api.prepareClassEdit(profiles, null, profile("１組", { grade: "6年" })).requiresConfirmation, false);
});

test("recognizes only complete numeric labels and never uses an internal key over a displayed name", () => {
  for (const label of ["1", "１", "1組", "１組", "6-1", " ６－１ "]) {
    assert.deepEqual(structuredClone(api.parseClassGroupLabel(label)), { kind: "supported", group: 1 });
  }
  for (const label of ["11組", "6-11", "0", "9組"]) {
    assert.deepEqual(structuredClone(api.parseClassGroupLabel(label)), { kind: "unsupported-number", group: null });
  }
  for (const label of ["桜組", "A1", "5-1-east", "桜1組", "1.0", "6-1-2", "1 組"]) {
    assert.deepEqual(structuredClone(api.parseClassGroupLabel(label)), { kind: "named", group: null });
  }
  assert.equal(api.effectiveClassGroup({ className: "11組", group: null }, "6-1"), null);
  assert.equal(api.effectiveClassGroup({ className: "11組" }, "6-1"), null);
  assert.equal(api.effectiveClassGroup({ className: "11組", group: 1 }, "6-1"), 1);
  assert.equal(api.effectiveClassGroup({ className: "桜組", group: "1.0" }, "6-1"), null);
  assert.equal(api.effectiveClassGroup({}, "legacy-6-1"), null);
  assert.equal(api.effectiveClassGroup({ className: " " }, "6-1"), 1);
  assert.equal(api.effectiveClassGroup({}, "6-1"), 1);
});

test("retains old explicit numbers for unchanged or renamed named profiles but confirms true renumbering", () => {
  const profiles = { "6-1": { ...base, className: "11組", note: "preserve" } };
  for (const name of ["11組", "設定だけの名前"]) {
    const result = api.prepareClassEdit(profiles, "6-1", profile(name));
    assert.equal(result.previousGroup, 1);
    assert.equal(result.nextGroup, 1);
    assert.equal(result.requiresConfirmation, false);
    assert.equal(result.profile.note, "preserve");
  }
  for (const [name, group] of [["2組", 2], ["6-11", null]]) {
    const result = api.prepareClassEdit(profiles, "6-1", profile(name));
    assert.equal(result.previousGroup, 1);
    assert.equal(result.nextGroup, group);
    assert.equal(result.profile.group, group);
    assert.equal(result.requiresConfirmation, true);
  }
  for (const name of ["桜組", "11組"]) {
    const result = api.prepareClassEdit({}, null, profile(name, { group: 1 }));
    assert.equal(result.nextGroup, null);
    assert.equal(result.profile.group, null);
    assert.equal(result.requiresConfirmation, true);
  }
});

test("a new exact numeric display label derives a group even when duplicate identity is unchanged", () => {
  const edit = api.prepareClassEdit({ "6-1": profile("1 組", { group: 2 }) }, "6-1", profile("1組"));
  assert.equal(edit.previousGroup, 2);
  assert.equal(edit.nextGroup, 1);
  assert.equal(edit.requiresConfirmation, true);
  const unnamed = api.prepareClassEdit({ "1": {} }, "1", profile("1"));
  assert.equal(unnamed.previousGroup, null);
  assert.equal(unnamed.nextGroup, 1);
  assert.equal(api.prepareClassEdit({ "6-1": profile("1組", { group: null }) }, "6-1", profile("1組")).nextGroup, null);
});

test("rejects missing, malformed and reserved legacy edit targets without changing other profiles", () => {
  const profiles = JSON.parse('{"__proto__":{"group":1},"constructor":{},"prototype":{},"bad":[1]}');
  profiles["6-1"] = base;
  const before = structuredClone(profiles);
  for (const key of ["__proto__", "constructor", "prototype", "bad", "missing"]) {
    assert.throws(() => api.prepareClassEdit(profiles, key, profile("2組")), problem);
  }
  assert.deepEqual(profiles, before);
  assert.equal(Object.getPrototypeOf(profiles), Object.prototype);
  assert.equal(Object.prototype.group, undefined);
});

test("rejects malformed stored group types without rejecting missing, null or valid legacy strings", () => {
  for (const group of [{ number: 1 }, [1], true]) {
    const stored = { "6-1": profile("1組", { group }) };
    const before = structuredClone(stored);
    assert.throws(() => api.prepareClassEdit(stored, "6-1", profile("1組")), problem);
    assert.deepEqual(stored, before);
  }
  const absent = api.prepareClassEdit({ "6-1": profile("1組") }, "6-1", profile("1組"));
  const unknown = api.prepareClassEdit({ "6-1": profile("1組", { group: null }) }, "6-1", profile("1組"));
  const legacy = api.prepareClassEdit({ "6-1": profile("1組", { group: "１" }) }, "6-1", profile("1組"));
  assert.equal(absent.profile.group, 1);
  assert.equal(unknown.profile.group, null);
  assert.equal(legacy.profile.group, "１");
});

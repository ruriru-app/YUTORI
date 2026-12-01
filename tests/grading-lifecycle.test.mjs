import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

async function loadLifecycle() {
  const context = vm.createContext({});
  vm.runInContext(await readFile(new URL("../assets/yutori-grading-lifecycle.js", import.meta.url), "utf8"), context);
  return context.YutoriGradingLifecycle;
}

test("legacy is active; a lifecycle move preserves the grading snapshot and same-state retries preserve the date", async () => {
  const api = await loadLifecycle();
  const source={id:'s',lastSavedAt:7,grades:{'k::1::0':{mark:'ng'}},answers:{k:[{no:1,name:'合成児童',pageId:'p'}]}};
  source.reporting = { version: 1, classes: { k: { academicYear: 2026, term: "term1", schoolName: "合成校", grade: "6", className: "1組" } } };
  source.status = "in-progress";
  const before=structuredClone(source);
  assert.equal(api.readLifecycle({}).state, 'active');
  assert.deepEqual(structuredClone(api.readLifecycle(source)), { state: "active", problems: [] });
  assert.equal(api.readLifecycle(api.withLifecycle(source,'finished',12)).state,'finished');
  assert.equal(api.withLifecycle(api.withLifecycle(source,'finished',12),'finished',13).gradingLifecycle.changedAt,12);
  assert.deepEqual(source,before);
  const { gradingLifecycle, ...finished } = api.withLifecycle(source, "finished", 12);
  assert.deepEqual(structuredClone(gradingLifecycle), { version: 1, state: "finished", changedAt: 12 });
  assert.deepEqual(finished, before);
  assert.deepEqual(structuredClone(api.withLifecycle({ ...finished, gradingLifecycle }, "active", 0)),
    { ...source, gradingLifecycle: { version: 1, state: "active", changedAt: 0 } });
  assert.deepEqual(structuredClone(api.withLifecycle(source, "active", 12)), source);
});

test("malformed and future lifecycle metadata is diagnosed instead of overwritten", async () => {
  const api = await loadLifecycle();
  for (const gradingLifecycle of [undefined, null, [], "active", {}, { version: "1", state: "active", changedAt: 1 },
    { version: 2, state: "finished", changedAt: 7 }, { version: 1, state: "future", changedAt: 7 },
    ...[-1, 0.5, "2", NaN, Infinity].map(changedAt => ({ version: 1, state: "active", changedAt }))]) {
    const fixture = { id: "s", gradingLifecycle };
    const result = api.readLifecycle(fixture);
    assert.equal(result.state, "invalid");
    assert.ok(result.problems.some(problem => problem.sessionId === "s" && problem.code && problem.message));
    assert.throws(() => api.withLifecycle(fixture, "finished", 100));
    assert.deepEqual(fixture, { id: "s", gradingLifecycle });
  }
  for (const [state, now] of [["future", 1], ["finished", -1], ["finished", 2.5], ["finished", Infinity]]) {
    assert.throws(() => api.withLifecycle({ id: "s" }, state, now));
  }
});

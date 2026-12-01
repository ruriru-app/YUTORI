(function (global) {
  "use strict";

  const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const own = (record, key) => isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
  const validState = state => state === "active" || state === "finished";
  const validTime = time => Number.isInteger(time) && time >= 0;

  function readLifecycle(session) {
    const invalid = (code, message) => {
      const sessionId = own(session, "id");
      return { state: "invalid", problems: [{ code, message, ...(typeof sessionId === "string" ? { sessionId } : {}) }] };
    };
    const invalidFormat = () => invalid("invalid-grading-lifecycle", "保存された採点の作業状態の形式が正しくありません。");
    if (!isRecord(session)) return invalidFormat();
    if (!Object.hasOwn(session, "gradingLifecycle")) return { state: "active", problems: [] };
    const value = session.gradingLifecycle;
    const version = own(value, "version");
    if (Number.isInteger(version) && version > 1) {
      return invalid("unsupported-grading-lifecycle-version", "この採点の作業状態の保存形式には対応していません。");
    }
    const state = own(value, "state");
    if (version !== 1 || !validState(state) || !validTime(own(value, "changedAt"))) return invalidFormat();
    return { state, problems: [] };
  }

  function withLifecycle(session, state, now) {
    const current = readLifecycle(session);
    if (current.state === "invalid") throw new Error(current.problems[0].message);
    if (!validState(state) || !validTime(now)) throw new TypeError("変更する採点の作業状態または日時が正しくありません。");
    if (current.state === state) return session;
    return { ...session, gradingLifecycle: { version: 1, state, changedAt: now } };
  }

  global.YutoriGradingLifecycle = Object.freeze({ readLifecycle, withLifecycle });
})(globalThis);

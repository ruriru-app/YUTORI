(function (root) {
  "use strict";

  const TERMS = Object.freeze([
    { value: "term1", label: "１学期" }, { value: "term2", label: "２学期" }, { value: "term3", label: "３学期" },
    { value: "firstHalf", label: "前期" }, { value: "secondHalf", label: "後期" },
  ].map(Object.freeze));
  const termValues = new Set(TERMS.map(({ value }) => value));
  const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
  const isRecord = value => Object.prototype.toString.call(value) === "[object Object]";
  const own = (object, key) => isRecord(object) && Object.hasOwn(object, key) ? object[key] : undefined;
  const validKey = value => typeof value === "string" && value.trim() !== "" && !forbiddenKeys.has(value);
  function normalizedYear(raw, version = 2) {
    if (version === 1 && raw !== null && typeof raw !== "number") return undefined;
    try { return root.YutoriAcademicYears.readYear(raw, { allowUnknown: true }); }
    catch { return undefined; }
  }
  const affiliationFields = ["schoolName", "grade", "className"];

  class AssessmentContextError extends Error {
    constructor(problems) {
      super(problems[0]?.message || "採点データの年度・学期・所属を確認してください。");
      this.name = "AssessmentContextError";
      this.problems = problems;
    }
  }

  function problem(code, message, session, classKey) {
    const sessionId = own(session, "id");
    return { code, message,
      ...(typeof sessionId === "string" ? { sessionId } : {}),
      ...(typeof classKey === "string" ? { classKey } : {}) };
  }

  function periodProblems(academicYear, term, { allowUnknownYear = false, allowUnknownTerm = false, version = 2 } = {}, session, classKey) {
    const problems = [];
    if (!normalizedYear(academicYear, version) && !(allowUnknownYear && academicYear === null)) {
      problems.push(problem("invalid-academic-year", "年度の入力・保存形式を確認してください。", session, classKey));
    }
    if (!termValues.has(term) && !(allowUnknownTerm && term === null)) {
      problems.push(problem("invalid-term", "学期を選択してください。", session, classKey));
    }
    return problems;
  }

  function contextProblems(context, options, session, classKey) {
    if (!isRecord(context)) return [problem("invalid-context", "保存されたクラスの設定形式が正しくありません。", session, classKey)];
    const problems = periodProblems(own(context, "academicYear"), own(context, "term"), options, session, classKey);
    if (affiliationFields.some(field => typeof own(context, field) !== "string")) {
      problems.push(problem("invalid-affiliation", "学校・学年・クラス名を確認してください。", session, classKey));
    }
    return problems;
  }

  function reportingProblem(reporting, session, classKey) {
    if (!isRecord(reporting)) return problem("invalid-reporting", "保存された年度・学期・所属の形式が正しくありません。", session, classKey);
    const version = own(reporting, "version");
    if (version !== 1 && version !== 2) {
      return Number.isInteger(version) && version > 2
        ? problem("unsupported-reporting-version", "この年度・学期・所属の保存形式には対応していません。", session, classKey)
        : problem("invalid-reporting", "保存された年度・学期・所属の形式が正しくありません。", session, classKey);
    }
    if (!isRecord(own(reporting, "classes"))) return problem("invalid-reporting", "保存されたクラス一覧の形式が正しくありません。", session, classKey);
    return null;
  }

  function profileAffiliation(profile, classKey) {
    const text = field => typeof own(profile, field) === "string" ? profile[field] : "";
    return { schoolName: text("schoolName"), grade: text("grade"), className: text("className") || classKey };
  }

  function copyContext(context) {
    const { academicYear, term, schoolName, grade, className } = context;
    return { academicYear: normalizedYear(academicYear), term, schoolName, grade, className };
  }

  function defaultAcademicYear(now = new Date()) {
    return now.getFullYear() - (now.getMonth() < 3 ? 1 : 0);
  }

  function createReporting(classKeys, profiles, period) {
    const academicYear = own(period, "academicYear"), term = own(period, "term");
    const problems = periodProblems(academicYear, term);
    if (!Array.isArray(classKeys)) problems.push(problem("invalid-classes", "採点するクラスを確認してください。"));
    else for (const key of classKeys) {
      if (!validKey(key)) problems.push(problem("invalid-class-key", "使用できないクラス識別子です。", null, key));
    }
    if (problems.length) throw new AssessmentContextError(problems);
    return { version: 2, classes: Object.fromEntries(classKeys.map(key => [key, { academicYear: normalizedYear(academicYear), term, ...profileAffiliation(own(profiles, key), key) }])) };
  }

  function readContext(session, classKey, profiles = {}) {
    const invalid = problems => ({ context: null, suggestion: null, state: "invalid", problems });
    if (!validKey(classKey)) return invalid([problem("invalid-class-key", "使用できないクラス識別子です。", session, classKey)]);
    if (!isRecord(session)) return invalid([problem("invalid-session", "採点データの形式が正しくありません。", session, classKey)]);
    const legacy = () => {
      const profile = own(profiles, classKey);
      return { context: null, suggestion: isRecord(profile) ? profileAffiliation(profile, classKey) : null, state: "legacy", problems: [] };
    };
    if (!Object.hasOwn(session, "reporting")) return legacy();
    const reporting = session.reporting, issue = reportingProblem(reporting, session, classKey);
    if (issue) return invalid([issue]);
    if (!Object.hasOwn(reporting.classes, classKey)) return legacy();
    const context = reporting.classes[classKey];
    const problems = contextProblems(context, { allowUnknownYear: true, allowUnknownTerm: true, version: reporting.version }, session, classKey);
    return problems.length ? invalid(problems) : { context: copyContext(context), suggestion: null, state: "stored", problems: [] };
  }

  // Partial snapshots may exclude a candidate, never confirm one.
  function readScopeEvidence(session, classKey) {
    const reporting = own(session, "reporting");
    if (typeof classKey !== "string" || reportingProblem(reporting)) return {};
    const context = own(reporting.classes, classKey), evidence = {};
    for (const field of ["schoolName", "grade"]) {
      const text = own(context, field);
      if (typeof text === "string" && text.trim()) evidence[field] = text;
    }
    const year = normalizedYear(own(context, "academicYear"), reporting.version);
    if (year) evidence.academicYear = year;
    return evidence;
  }

  function withContextUpdates(session, updates) {
    if (!isRecord(session)) throw new AssessmentContextError([problem("invalid-session", "採点データの形式が正しくありません。", session)]);
    if (!isRecord(updates)) throw new AssessmentContextError([problem("invalid-updates", "変更するクラスの設定を確認してください。", session)]);
    const reporting = Object.hasOwn(session, "reporting") ? session.reporting : { version: 1, classes: {} };
    const issue = reportingProblem(reporting, session);
    if (issue) throw new AssessmentContextError([issue]);
    const classes = new Set(Array.isArray(own(session, "classes")) ? session.classes : []);
    const entries = Object.entries(updates), problems = [];
    for (const [classKey, context] of entries) {
      if (!validKey(classKey)) problems.push(problem("invalid-class-key", "使用できないクラス識別子です。", session, classKey));
      else if (!classes.has(classKey)) problems.push(problem("unknown-class", "採点データに変更対象のクラスがありません。", session, classKey));
      else problems.push(...contextProblems(context, { allowUnknownTerm: true }, session, classKey));
    }
    if (problems.length) throw new AssessmentContextError(problems);
    if (!entries.length) return { ...session };
    if (reporting.version === 1) {
      for (const [key, sibling] of Object.entries(reporting.classes)) {
        const raw = own(sibling, "academicYear");
        if (!Object.hasOwn(updates, key) && isRecord(raw) && normalizedYear(raw)) {
          throw new AssessmentContextError([problem("ambiguous-legacy-year", `「${key}」の保存年度も明示的に修正してください。`, session, key)]);
        }
      }
    }
    return { ...session, reporting: { ...reporting, version: 2, classes: { ...reporting.classes,
      ...Object.fromEntries(entries.map(([classKey, context]) => [classKey, copyContext(context)])) } } };
  }

  function renameReportingClass(reporting, oldKey, newKey, newDisplayName) {
    if (reportingProblem(reporting) || !Object.hasOwn(reporting.classes, oldKey)) return reporting;
    if (!validKey(oldKey) || !validKey(newKey) || typeof newDisplayName !== "string") {
      throw new AssessmentContextError([problem("invalid-class-key", "クラス変更の識別子と表示名を確認してください。", null, newKey)]);
    }
    if (oldKey !== newKey && Object.hasOwn(reporting.classes, newKey)) {
      throw new AssessmentContextError([problem("class-key-conflict", "変更先のクラスに保存済みの設定があります。", null, newKey)]);
    }
    const classes = { ...reporting.classes }, context = classes[oldKey];
    delete classes[oldKey];
    classes[newKey] = isRecord(context) ? { ...context, className: newDisplayName } : context;
    return { ...reporting, classes };
  }

  root.YutoriAssessmentContext = Object.freeze({ TERMS, AssessmentContextError, defaultAcademicYear, createReporting, readContext, readScopeEvidence, withContextUpdates, renameReportingClass });
})(globalThis);

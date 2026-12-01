(function (root) {
  "use strict";

  const { TERMS, AssessmentContextError, readContext, readScopeEvidence } = root.YutoriAssessmentContext;
  const leadingHeaders = ["クラス", "出席番号", "氏名"];
  const marks = new Set(["ok", "partial", "ng"]);
  const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
  const naturalOrder = new Intl.Collator("ja", { numeric: true });
  const isRecord = value => Object.prototype.toString.call(value) === "[object Object]";
  const own = (record, key) => isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
  const nonblank = value => typeof value === "string" && value.trim() !== "";
  const validClassKey = value => nonblank(value) && !forbiddenKeys.has(value);
  function scopeYear(raw) {
    try { return root.YutoriAcademicYears.readYear(raw); } catch { return null; }
  }
  const termOrder = [...TERMS.map(({ value }) => value), null];
  const validQuestionKey = value => /^(0|[1-9]\d*)$/.test(value);
  const validPoints = value => Number.isFinite(value) && value >= 0;
  const candidateKey = (sessionId, classKey) => JSON.stringify([sessionId, classKey]);
  const classLabel = ({ contextRead, classKey }) => contextRead.context.className || classKey;

  function problem(code, message, sessionId, classKey, detail) {
    return { code, message, ...(typeof sessionId === "string" ? { sessionId } : {}),
      ...(typeof classKey === "string" ? { classKey } : {}), ...detail };
  }

  function attendanceNumber(raw) {
    const number = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  }

  function knownReportingClasses(session) {
    const reporting = own(session, "reporting");
    return [1, 2].includes(own(reporting, "version")) ? own(reporting, "classes") : undefined;
  }

  function inspectSession(session) {
    const sessionId = own(session, "id"), problems = [], points = [], gradesByClass = new Map();
    const add = (code, message, detail) => problems.push(problem(code, message, sessionId, undefined, detail));
    const questions = own(session, "questions"), overrides = own(session, "questionScores");
    // Legacy sessions use the saved base points at null/sparse overrides.
    // The established app defaults only apply when those base values are absent.
    const base = { ok: own(session, "fullScore") ?? 1, partial: own(session, "partialScore") ?? 0.5 };
    if (!validPoints(base.ok) || !validPoints(base.partial)) add("invalid-points", "保存された基本配点を確認してください。");
    if (!Array.isArray(questions) || !questions.length || Array.from(questions).some(value => typeof value !== "string")) {
      add("invalid-questions", "保存された問題一覧の形式を確認してください。");
    }
    if (overrides !== undefined && !Array.isArray(overrides)) {
      add("invalid-points", "保存された設問別配点の形式を確認してください。");
    } else if (Array.isArray(questions)) {
      for (let questionIndex = 0; questionIndex < questions.length; questionIndex++) {
        const entry = overrides?.[questionIndex], raw = entry ?? base;
        const ok = own(raw, "ok"), partial = own(raw, "partial");
        if (entry != null && (!validPoints(ok) || !validPoints(partial))) {
          add("invalid-points", `問題${questionIndex + 1}の配点を確認してください。`, { questionIndex });
        }
        points.push({ ok, partial, ng: 0 });
      }
    }

    const grades = own(session, "grades");
    if (!isRecord(grades)) {
      add("invalid-grades", "保存された採点値の形式を確認してください。");
    } else {
      const classes = own(session, "classes");
      const declaredKeys = new Set(Array.isArray(classes) ? classes.filter(validClassKey) : []);
      const addGrade = (classKey, entry) => {
        if (!gradesByClass.has(classKey)) gradesByClass.set(classKey, []);
        gradesByClass.get(classKey).push(entry);
      };
      for (const [key, grade] of Object.entries(grades)) {
        // An exact two-part grading suffix wins even if the declared class
        // contains `::` and starts with another class key.
        const last = key.lastIndexOf("::"), previous = last < 2 ? -1 : key.lastIndexOf("::", last - 2);
        if (previous >= 0) {
          const classKey = key.slice(0, previous), rawNo = key.slice(previous + 2, last), rawQuestion = key.slice(last + 2);
          if (declaredKeys.has(classKey) && attendanceNumber(rawNo) !== null && validQuestionKey(rawQuestion)) {
            addGrade(classKey, { grade, rawNo, rawQuestion });
            continue;
          }
        }
        // No exact owner: preserve the malformed evidence for every declared
        // prefix that could own it, without creating an invented class bucket.
        for (const classKey of declaredKeys) if (key === classKey || key.startsWith(`${classKey}::`)) addGrade(classKey, { grade });
      }
    }
    return { points, problems, gradesByClass };
  }

  function inspectClass(session, classKey, sessionData) {
    const sessionId = own(session, "id"), problems = [], people = new Map();
    const add = (code, message, detail) => problems.push(problem(code, message, sessionId, classKey, detail));
    const roster = own(own(session, "answers"), classKey);
    if (!Array.isArray(roster)) {
      add("invalid-roster", "保存されたクラスの名簿一覧の形式を確認してください。");
      return { people, problems };
    }
    for (const person of roster) {
      if (!isRecord(person)) {
        add("invalid-student", "保存された名簿内の児童データの形式を確認してください。");
        continue;
      }
      const no = attendanceNumber(own(person, "no")), name = own(person, "name");
      const pageId = own(person, "pageId"), absent = own(person, "absent");
      if (no === null) {
        add("invalid-attendance-number", "名簿の出席番号は正の整数を入力してください。");
        continue;
      }
      const detail = { attendanceNo: no };
      if (people.has(no)) {
        add("duplicate-attendance-number", `${no}番が同じ名簿内で重複しています。`, detail);
        continue;
      }
      if (!nonblank(name)) add("invalid-student-name", `${no}番の氏名を確認してください。`, detail);
      if ((pageId != null && typeof pageId !== "string") || (absent != null && typeof absent !== "boolean")) {
        add("invalid-student", `${no}番の欠席・答案割り当てを確認してください。`, detail);
      } else if (absent && nonblank(pageId)) {
        add("absent-with-answer", `${no}番は欠席ですが答案が割り当てられています。`, detail);
      }
      people.set(no, { person, name, hasAnswer: nonblank(pageId), absent: absent === true, marks: new Map() });
    }

    for (const { grade, rawNo, rawQuestion } of sessionData.gradesByClass.get(classKey) || []) {
      const no = attendanceNumber(rawNo), student = people.get(no), questionIndex = Number(rawQuestion);
      const detail = { ...(no === null ? {} : { attendanceNo: no }), ...(Number.isSafeInteger(questionIndex) ? { questionIndex } : {}) };
      if (!student || rawNo !== String(student.person.no) || !validQuestionKey(rawQuestion) ||
          questionIndex >= (Array.isArray(session.questions) ? session.questions.length : 0)) {
        add("invalid-grade-key", "名簿または問題と照合できない採点値があります。", detail);
        continue;
      }
      const mark = own(grade, "mark");
      if (!marks.has(mark)) add("invalid-mark", `${no}番・問題${questionIndex + 1}の採点値を確認してください。`, detail);
      else student.marks.set(questionIndex, mark);
      if (student.absent) add("absent-with-grades", `${no}番は欠席ですが採点値があります。`, detail);
    }
    return { people, problems };
  }

  function collectCandidates(sessions, profiles = {}) {
    const snapshots = Array.isArray(sessions) ? sessions : [sessions];
    const idCounts = new Map();
    for (const session of snapshots) {
      const id = own(session, "id");
      if (nonblank(id)) idCounts.set(id, (idCounts.get(id) || 0) + 1);
    }
    return Array.from(snapshots).flatMap(session => {
      const rawId = own(session, "id"), sessionId = typeof rawId === "string" ? rawId : null;
      const classes = own(session, "classes"), validClasses = Array.isArray(classes) && classes.length > 0;
      const data = inspectSession(session);
      // Recover identifiers for diagnostics only. A broken class list is not
      // permission to export based on inferred assignments.
      const recordKeys = value => isRecord(value) ? Object.keys(value) : [];
      const inferred = validClasses ? [] : [...new Set([...recordKeys(knownReportingClasses(session)), ...recordKeys(own(session, "answers"))])];
      const classKeys = validClasses ? Array.from(classes) : inferred.length ? inferred : [null];
      const classCounts = new Map();
      for (const key of classKeys) classCounts.set(key, (classCounts.get(key) || 0) + 1);
      return classKeys.map(rawClassKey => {
        const classKey = typeof rawClassKey === "string" ? rawClassKey : null;
        const contextRead = readContext(session, classKey, profiles);
        const problems = [...contextRead.problems];
        const add = (code, message) => problems.push(problem(code, message, sessionId, classKey));
        if (!isRecord(session)) add("invalid-session", "採点データの形式を確認してください。");
        if (!nonblank(sessionId)) add("invalid-session-id", "採点データの識別子を確認してください。");
        else if (idCounts.get(sessionId) > 1) add("duplicate-session-id", "同じ識別子の採点データが重複しています。");
        if (!validClasses) add("invalid-classes", "保存されたクラス一覧の形式を確認してください。");
        else if (classCounts.get(rawClassKey) > 1) add("duplicate-class", "同じクラスが採点データ内で重複しています。");
        for (const issue of data.problems) problems.push({ ...issue, ...(classKey === null ? {} : { classKey }) });
        if (validClassKey(classKey)) problems.push(...inspectClass(session, classKey, data).problems);
        return { key: candidateKey(sessionId, classKey), sessionId, classKey, session, contextRead, problems };
      });
    });
  }

  const validScope = value => isRecord(value) && nonblank(value.schoolName) && nonblank(value.grade) && Boolean(scopeYear(value.academicYear));
  const exactScope = (context, scope) => context && context.schoolName === scope.schoolName &&
    context.grade === scope.grade && context.academicYear?.key === scopeYear(scope.academicYear)?.key;

  function filterCandidates(candidates, filters) {
    const groups = { matches: [], others: [], unassigned: [] };
    if (!validScope(filters)) return groups;
    const searchText = value => typeof value === "string" ? value.normalize("NFKC").trim().toLocaleLowerCase("ja") : "";
    const query = searchText(filters.query);
    for (const candidate of candidates) {
      const { context, suggestion, state } = candidate.contextRead, { session, classKey } = candidate;
      // An incomplete context can be repaired here only when none of its known
      // boundaries puts it elsewhere. Never promote a profile suggestion to a match.
      if (!exactScope(context, filters)) {
        const affiliation = context || suggestion || readScopeEvidence(session, classKey);
        const school = own(affiliation, "schoolName"), grade = own(affiliation, "grade"), year = own(affiliation, "academicYear");
        if ((!nonblank(school) || school === filters.schoolName) && (!nonblank(grade) || grade === filters.grade) &&
            (!year || year.key === scopeYear(filters.academicYear).key)) {
          groups.unassigned.push(candidate);
        }
        continue;
      }
      const searchable = [session.testName, session.displayTitle, session.subject, session.unit];
      const matches = (filters.term == null || context.term === filters.term) && (filters.classKey == null || classKey === filters.classKey) &&
        (filters.subject == null || session.subject === filters.subject) && (!query || searchable.some(value => searchText(value).includes(query)));
      groups[matches ? "matches" : "others"].push(candidate);
    }
    return groups;
  }

  function formattedNumber(adapters, score) {
    const value = adapters.formatScore(score);
    const number = nonblank(value) || typeof value === "number" ? Number(value) : NaN;
    if (!validPoints(number)) throw new Error("Invalid formatted score");
    return number;
  }

  function scoreColumn(group, adapters) {
    const { session, data, units } = group;
    // Validate the app's effective points against the raw values before it
    // can coerce malformed or falsey values into apparently valid grades.
    const expectedMaximum = data.points.reduce((sum, point) => sum + point.ok, 0);
    for (const [q, point] of data.points.entries()) {
      for (const mark of marks) if (adapters.points(session, q, mark) !== point[mark]) throw new Error("Invalid effective points");
    }
    const maximum = adapters.maximum(session);
    if (!validPoints(maximum) || maximum !== expectedMaximum) throw new Error("Invalid maximum");
    const title = adapters.title(session);
    if (!nonblank(title)) throw new Error("Invalid title");
    const distinctTerms = new Set(units.map(({ candidate }) => candidate.contextRead.context.term));
    const terms = [...TERMS.map(({ value }) => value), null].filter(value => distinctTerms.has(value));
    const labels = terms.map(value => TERMS.find(term => term.value === value)?.label ?? "学期未設定");
    const header = `${title}（${labels.join("・")}・${formattedNumber(adapters, maximum)}点満点）`;
    return { sessionId: session.id, title, header, terms, maximum, classKeys: units.map(({ candidate }) => candidate.classKey) };
  }

  function studentCell(session, classKey, student, points, adapters) {
    const { person, marks, absent, hasAnswer } = student;
    if (absent) return "欠席";
    if (!marks.size) return hasAnswer ? "未採点" : "答案なし";
    const complete = marks.size === points.length;
    const result = adapters.result(session, classKey, person);
    const score = points.reduce((sum, point, q) => sum + (marks.has(q) ? point[marks.get(q)] : 0), 0);
    if (!validPoints(result?.score) || result.score !== score || result.gradedCount !== marks.size ||
        result.complete !== complete || result.absent !== false) throw new Error("Invalid calculated result");
    return complete ? formattedNumber(adapters, result.score) : "採点途中";
  }

  function buildResultsTable({ candidates, selectedKeys, scope, columnOrder, adapters }) {
    const errors = [], headers = [...leadingHeaders], columns = [];
    const empty = { headers, rows: [], columns, errors };
    if (!validScope(scope)) {
      errors.push(problem("invalid-scope", "学校・学年・年度を確認してください。"));
      return empty;
    }
    const selection = new Set(selectedKeys);
    if (!selection.size) {
      errors.push(problem("empty-selection", "結果を出力する採点データを選択してください。"));
      return empty;
    }
    const selected = new Map(), snapshots = new Map();
    for (const candidate of candidates) {
      const { sessionId, key } = candidate;
      if (!selection.has(key)) continue;
      if (!selected.has(key)) selected.set(key, []);
      selected.get(key).push(candidate);
    }
    const groups = new Map();
    for (const key of selection) {
      const units = selected.get(key);
      if (!units) {
        errors.push(problem("unknown-selection", "選択した採点データを読み込めません。"));
        continue;
      }
      if (units.length > 1) {
        errors.push(...units.flatMap(({ problems }) => problems), problem("ambiguous-selection", "同じ採点データ・クラスが重複しています。", units[0].sessionId, units[0].classKey));
        continue;
      }
      const [candidate] = units, { sessionId, classKey, session } = candidate;
      const contextRead = readContext(session, classKey);
      if (!exactScope(contextRead.context, scope)) {
        errors.push(problem("out-of-scope", "選択した採点データの学校・学年・年度が出力範囲と一致しません。", sessionId, classKey), ...candidate.problems);
        continue;
      }
      if (candidate.problems.length) {
        errors.push(...candidate.problems);
        continue;
      }
      if (!Array.isArray(session.classes) || !session.classes.includes(classKey) || session.id !== sessionId) {
        errors.push(problem("unknown-selection", "選択した採点データを読み込めません。", sessionId, classKey));
        continue;
      }
      if (!snapshots.has(session)) snapshots.set(session, inspectSession(session));
      const data = snapshots.get(session), checked = inspectClass(session, classKey, data);
      if (data.problems.length || checked.problems.length) {
        errors.push(...data.problems.map(issue => ({ ...issue, classKey })), ...checked.problems);
        continue;
      }
      if (!groups.has(sessionId)) groups.set(sessionId, { session, data, units: [] });
      const group = groups.get(sessionId);
      if (group.session !== session) {
        errors.push(problem("duplicate-session-id", "同じ識別子の採点データが重複しています。", sessionId, classKey));
        continue;
      }
      group.units.push({ candidate: { ...candidate, contextRead }, people: checked.people });
    }
    const ordered = [], usedIds = new Set();
    for (const id of Array.isArray(columnOrder) ? columnOrder : []) {
      const group = groups.get(id);
      if (!group) continue;
      if (usedIds.has(id)) errors.push(problem("invalid-column-order", "同じ採点データが列順に重複しています。", id));
      else { usedIds.add(id); ordered.push(group); }
    }
    for (const id of groups.keys()) if (!usedIds.has(id)) errors.push(problem("invalid-column-order", "選択した採点データの列順を確認してください。", id));

    const collate = (a, b) => naturalOrder.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
    const rosterRows = new Map(), classLabels = new Map();
    for (const group of ordered) {
      const id = group.session.id;
      group.units.sort((a, b) => collate(classLabel(a.candidate), classLabel(b.candidate)) || collate(a.candidate.classKey, b.candidate.classKey));
      try {
        columns.push(scoreColumn(group, adapters));
      } catch {
        errors.push(problem("score-adapter-mismatch", "保存された配点を既存の採点規則で計算できません。", id));
        continue;
      }
      for (const { candidate, people } of group.units) {
        const { classKey } = candidate;
        if (!classLabels.has(classKey)) classLabels.set(classKey, classLabel(candidate));
        for (const [no, student] of people) {
          const key = JSON.stringify([classKey, no]);
          if (!rosterRows.has(key)) rosterRows.set(key, { classKey, no, name: student.name, cells: new Map() });
          const row = rosterRows.get(key);
          const detail = { attendanceNo: no };
          if (row.name !== student.name) {
            errors.push(problem("student-name-conflict", `${no}番の氏名が選択した採点データ間で一致しません。`, id, classKey, detail));
          }
          try {
            row.cells.set(id, studentCell(group.session, classKey, student, group.data.points, adapters));
          } catch {
            errors.push(problem("score-adapter-mismatch", `${no}番の得点を既存の採点規則で計算できません。`, id, classKey, detail));
          }
        }
      }
    }

    const headerCounts = new Map();
    for (const { header } of columns) headerCounts.set(header, (headerCounts.get(header) || 0) + 1);
    columns.forEach((column, index) => {
      if (headerCounts.get(column.header) > 1) {
        const group = groups.get(column.sessionId);
        column.header += `（${group.units.map(({ candidate }) => classLabel(candidate)).join("・")}・${index + 1}）`;
      }
      headers.push(column.header);
    });
    const rows = [...rosterRows.values()].sort((a, b) => collate(classLabels.get(a.classKey), classLabels.get(b.classKey)) ||
      collate(a.classKey, b.classKey) || a.no - b.no).map(({ classKey, no, name, cells }) => [
      classLabels.get(classKey), no, name, ...columns.map(({ sessionId }) => cells.get(sessionId) ?? "対象外"),
    ]);
    return { headers, rows, columns, errors, selection: {
      scope: { schoolName: scope.schoolName, grade: scope.grade, academicYearKey: scopeYear(scope.academicYear).key },
      terms: termOrder.filter(term => columns.some(column => column.terms.includes(term))),
      classes: [...classLabels].map(([key, name]) => ({ key, name })),
    } };
  }

  function encodeResultsCsv(table) {
    if (Array.isArray(table?.errors) && table.errors.length) throw new AssessmentContextError(table.errors);
    const invalid = () => new AssessmentContextError([problem("invalid-table", "CSVに出力する列・行・得点を確認してください。")]);
    if (!Array.isArray(table?.errors) || !Array.isArray(table.headers) || table.headers.length <= leadingHeaders.length ||
        Array.from(table.headers).some(header => typeof header !== "string") || !Array.isArray(table.rows)) throw invalid();
    function encodeCell(value) {
      if (Number.isFinite(value)) return String(value);
      if (typeof value !== "string") throw invalid();
      const dangerous = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(value.normalize("NFKC")) || /^[\t\r\n]/.test(value);
      return `"${dangerous ? "'" : ""}${value.replaceAll('"', '""')}"`;
    }
    const lines = [table.headers, ...table.rows].map(row => {
      if (!Array.isArray(row) || row.length !== table.headers.length) throw invalid();
      return Array.from(row, encodeCell).join(",");
    });
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  function utf8Width(character) {
    const cp = character.codePointAt(0);
    return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  const utf8Size = text => Array.from(text).reduce((bytes, c) => bytes + utf8Width(c), 0);

  function filenamePart(value, byteLimit) {
    const safe = String(value).replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "_").trim().replace(/^\.+|\.+$/g, "");
    let result = "", bytes = 0;
    for (const character of safe) {
      bytes += utf8Width(character);
      if (bytes > byteLimit) break;
      result += character;
    }
    return result.replace(/[.\s]+$/u, "") || "_";
  }

  function resultsCsvFilename(scope, gradeLabelFn, table) {
    if (!validScope(scope)) throw new AssessmentContextError([problem("invalid-scope", "学校・学年・年度を確認してください。")]);
    const invalid = () => new AssessmentContextError([problem("invalid-table", "出力対象とプレビューを確認してください。")]);
    if (table?.errors?.length) throw new AssessmentContextError(table.errors);
    const selection = table?.selection, year = scopeYear(scope.academicYear);
    if (!Array.isArray(table?.errors) || !Array.isArray(table.columns) || !table.columns.length ||
        !Array.isArray(table.headers) || table.headers.length !== 3 + table.columns.length ||
        !Array.isArray(table.rows) || !selection || selection.scope?.schoolName !== scope.schoolName ||
        selection.scope?.grade !== scope.grade || selection.scope?.academicYearKey !== year.key ||
        !Array.isArray(selection.terms) || !Array.isArray(selection.classes)) throw invalid();
    const keys = new Set(), terms = new Set();
    for (const column of table.columns) {
      if (!Array.isArray(column?.terms) || !column.terms.length || column.terms.some(t => !termOrder.includes(t)) ||
          !Array.isArray(column.classKeys) || !column.classKeys.length || column.classKeys.some(key => !validClassKey(key))) throw invalid();
      column.classKeys.forEach(key => keys.add(key));
      column.terms.forEach(term => terms.add(term));
    }
    const orderedTerms = termOrder.filter(t => terms.has(t));
    if (selection.terms.length !== orderedTerms.length || orderedTerms.some((t,i) => selection.terms[i] !== t) ||
        selection.classes.length !== keys.size || selection.classes.some(c => !nonblank(c?.name) || !keys.delete(c.key))) throw invalid();
    const names = new Set(selection.classes.map(c => c.name));
    if (leadingHeaders.some((text, i) => table.headers[i] !== text) ||
        table.columns.some((c, i) => !nonblank(c.header) || table.headers[3+i] !== c.header)) throw invalid();
    for (const row of table.rows) {
      if (!Array.isArray(row) || row.length !== table.headers.length || !names.has(row[0]) ||
          Array.from(row).some(cell => typeof cell !== "string" && !Number.isFinite(cell))) throw invalid();
    }
    const labels = orderedTerms.map(t => TERMS.find(({value}) => value === t)?.label || "学期未設定");
    const parts = [scope.schoolName, year.label, gradeLabelFn(scope.grade),
      ...(selection.classes.length === 1 ? [selection.classes[0].name] : []), labels.join("・")];
    // Reserve the suffix, separators and a possible device-name guard. Short
    // components donate their remaining bytes to the longer components.
    const suffix = "_テスト結果.csv";
    let budget = 255 - utf8Size(suffix) - (parts.length - 1) - 1;
    const safe = parts.map(value => filenamePart(value, 255));
    const shortestFirst = safe.map((text, i) => [utf8Size(text), i]).sort((a,b) => a[0] - b[0]);
    shortestFirst.forEach(([,i], index) => {
      safe[i] = filenamePart(safe[i], Math.floor(budget / (parts.length - index)));
      budget -= utf8Size(safe[i]);
    });
    const name = safe.join("_") + suffix;
    // Windows reserves these device names even when followed by an extension.
    return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*\./i.test(name) ? `_${name}` : name;
  }

  root.YutoriResultsExport = Object.freeze({ collectCandidates, filterCandidates, buildResultsTable, encodeResultsCsv, resultsCsvFilename });
})(globalThis);

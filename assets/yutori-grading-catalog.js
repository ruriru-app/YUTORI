(function (root) {
  "use strict";

  const own = (record, key) => record !== null && typeof record === "object" && !Array.isArray(record)
    && Object.hasOwn(record, key) ? record[key] : undefined;
  const nonblank = value => typeof value === "string" && value.trim() !== "";
  const text = value => typeof value === "string" ? value : "";
  const defaultTitle = session => text(own(session, "displayTitle")) || text(own(session, "testName"));
  const searchText = value => text(value).normalize("NFKC").trim().toLocaleLowerCase("ja");
  const japanese = new Intl.Collator("ja", { numeric: true });
  const timestamp = value => Number.isInteger(value) && value >= 0 ? value : null;

  function sessionFacets(session) {
    const classes = own(session, "classes");
    if (!Array.isArray(classes)) return [];
    return Array.from(classes, key => {
      const classKey = nonblank(key) ? key : "";
      const { state, context } = root.YutoriAssessmentContext.readContext(session, classKey);
      if (state === "stored") return { classKey, state, ...context };
      return { classKey, state, schoolName: "", grade: "", className: "", academicYear: null, term: null };
    });
  }

  function classifySessions(sessions) {
    const active = [], finished = [], diagnostics = [];
    const idCounts = new Map();
    for (const session of sessions) {
      const id = own(session, "id");
      if (nonblank(id)) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    }
    for (const session of sessions) {
      const id = own(session, "id");
      const lifecycle = root.YutoriGradingLifecycle.readLifecycle(session);
      const problems = lifecycle.problems.map(({ code, message }) => ({ code, message }));
      if (!nonblank(id)) {
        problems.push({ code: "invalid-session-id", message: "採点データの識別子が正しくありません。" });
      } else if (idCounts.get(id) > 1) {
        problems.push({ code: "duplicate-session-id", message: "同じ識別子の採点データが複数あります。" });
      }
      if (problems.length) diagnostics.push({ session, problems });
      else (lifecycle.state === "finished" ? finished : active).push(session);
    }
    return { active, finished, diagnostics };
  }

  function filterSessions(sessions, filters = {}, titleFor = defaultTitle) {
    const { academicYearKey, schoolName, grade, term, classKey, subject, query } = filters;
    const needle = searchText(query);
    const hasAffiliationFilter = academicYearKey || schoolName || grade || term || classKey;
    return sessions.filter(session => {
      if (subject && own(session, "subject") !== subject) return false;
      if (needle && ![titleFor(session), own(session, "subject"), own(session, "unit")]
        .some(value => searchText(value).includes(needle))) return false;
      // All affiliation conditions must describe the same class snapshot.
      return !hasAffiliationFilter || sessionFacets(session).some(facet =>
        (!academicYearKey || facet.academicYear?.key === academicYearKey)
        && (!schoolName || facet.schoolName === schoolName)
        && (!grade || facet.grade === grade)
        && (!term || facet.term === term)
        && (!classKey || facet.classKey === classKey));
    });
  }

  function sortSessions(sessions, { mode, sort, titleFor = defaultTitle }) {
    const keyFor = sort === "name" ? session => text(titleFor(session))
      : session => timestamp(mode === "finished"
        ? own(own(session, "gradingLifecycle"), "changedAt")
        : own(session, "lastSavedAt"));
    const keyed = sessions.map(session => ({ session, key: keyFor(session) }));
    return keyed.sort(({ key: a }, { key: b }) => {
      if (sort === "name") return japanese.compare(a, b);
      if (a === null) return b === null ? 0 : 1;
      if (b === null) return -1;
      return sort === "oldest" ? a - b : b - a;
    }).map(({ session }) => session);
  }

  root.YutoriGradingCatalog = Object.freeze({ sessionFacets, classifySessions, filterSessions, sortSessions });
})(globalThis);

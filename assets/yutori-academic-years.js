(function (root) {
  "use strict";

  const yearPrefix = "gregorian:";
  const isRecord = value => Object.prototype.toString.call(value) === "[object Object]";
  const own = (record, key) => Object.hasOwn(record, key) ? record[key] : undefined;
  const validGregorian = year => Number.isInteger(year) && year >= 1000 && year <= 9999;

  class AcademicYearError extends Error {
    constructor(problems) {
      super(problems[0]?.message || "年度を確認してください。");
      this.name = "AcademicYearError";
      this.problems = problems;
    }
  }

  function yearError(code, message) {
    return new AcademicYearError([{ code, message }]);
  }

  function parseInput(input) {
    const label = typeof input === "string" ? input.trim() : "";
    if (!label || [...label].length > 80 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(label)) {
      throw yearError("invalid-year-label", "年度は制御文字を含まない１～８０文字で入力してください。");
    }
    const normalized = label.normalize("NFKC");
    const gregorian = /^([0-9]{4})(?:年度|年)?$/.exec(normalized);
    const reiwa = /^[Rr]([0-9]+)$/.exec(normalized) || /^令和([0-9]+|元)(?:年度|年)?$/.exec(normalized);
    if (!gregorian && !reiwa) return { key: `custom:${encodeURIComponent(normalized)}`, label };

    const reiwaNumber = reiwa?.[1] === "元" ? 1 : Number(reiwa?.[1]);
    const year = gregorian ? Number(gregorian[1]) : 2018 + reiwaNumber;
    if (!validGregorian(year) || (reiwa && reiwaNumber < 1)) {
      throw yearError("invalid-year-range", "西暦１０００～９９９９年（令和は元年以降）の年度を入力してください。");
    }
    return { key: `${yearPrefix}${year}`, label };
  }

  function readYear(raw, { allowUnknown = false } = {}) {
    if (raw === null && allowUnknown) return null;
    if (validGregorian(raw)) return { key: `${yearPrefix}${raw}`, label: String(raw) };
    if (!isRecord(raw)) throw yearError("invalid-year", "保存された年度の形式が正しくありません。");
    const year = parseInput(own(raw, "label"));
    if (year.key !== own(raw, "key")) throw yearError("year-key-mismatch", "保存された年度の識別子と表示名が一致しません。");
    return year;
  }

  function sameYear(a, b) {
    return readYear(a).key === readYear(b).key;
  }

  function formatYear(raw) {
    const { label } = readYear(raw);
    return label.includes("年度") ? label : `${label}年度`;
  }

  function fiscalYearNumber(now) {
    return now.getFullYear() - (now.getMonth() < 3 ? 1 : 0);
  }

  function defaultYear(now = new Date()) {
    const year = fiscalYearNumber(now);
    return year >= 2019 ? parseInput(`R${year - 2018}`) : readYear(year);
  }

  function emptyBook() {
    return { version: 1, current: null, entries: [] };
  }

  function readBook(raw) {
    if (raw === undefined) return { state: "missing", book: null, problems: [] };
    try {
      if (!isRecord(raw)) throw yearError("invalid-year-book", "保存された年度設定の形式が正しくありません。");
      const version = own(raw, "version");
      if (version !== 1) throw yearError("unsupported-year-book-version", "この年度設定の保存形式には対応していません。");
      const rawEntries = own(raw, "entries"), rawCurrent = own(raw, "current");
      if (!Array.isArray(rawEntries) || (rawCurrent !== null && !isRecord(rawCurrent))) {
        throw yearError("invalid-year-book", "保存された年度設定の形式が正しくありません。");
      }
      const entriesByKey = new Map();
      for (const entry of rawEntries) {
        if (!isRecord(entry) || !Array.isArray(own(entry, "aliases"))) {
          throw yearError("invalid-year-entry", "保存された年度候補の形式が正しくありません。");
        }
        const { key, label: preferredLabel } = readYear({ key: own(entry, "key"), label: own(entry, "preferredLabel") });
        if (entriesByKey.has(key)) throw yearError("duplicate-year-key", "同じ年度の候補が重複して保存されています。");
        const aliases = [];
        for (const alias of entry.aliases) aliases.push(readYear({ key, label: alias }).label);
        entriesByKey.set(key, { key, preferredLabel, aliases });
      }

      const current = readYear(rawCurrent, { allowUnknown: true });
      if (current && entriesByKey.get(current.key)?.preferredLabel !== current.label) {
        throw yearError("invalid-current-year", "現在の年度が保存された候補と一致しません。");
      }
      return { state: "stored", book: { version, current, entries: [...entriesByKey.values()] }, problems: [] };
    } catch (error) {
      if (!(error instanceof AcademicYearError)) throw error;
      return { state: "invalid", book: null, problems: error.problems };
    }
  }

  function rememberYear(book, rawYear, { makeCurrent }) {
    const year = readYear(rawYear);
    const { key, label } = year;
    const entries = [...book.entries];
    const index = entries.findIndex(entry => entry.key === key);
    if (index === -1) entries.push({ key, preferredLabel: label, aliases: [label] });
    else {
      const entry = entries[index];
      entries[index] = { key, preferredLabel: makeCurrent ? label : entry.preferredLabel,
        aliases: entry.aliases.includes(label) ? entry.aliases : [...entry.aliases, label] };
    }
    return { ...book, entries, current: makeCurrent ? year : book.current };
  }

  function listYears(book, history) {
    const byKey = new Map(book.entries.map(({ key, preferredLabel }) => [key, { key, label: preferredLabel }]));
    for (const raw of history) {
      const year = readYear(raw);
      if (!byKey.has(year.key)) byKey.set(year.key, year);
    }
    const japanese = new Intl.Collator("ja", { numeric: true });
    return [...byKey.values()].sort((a, b) => {
      const knownA = a.key.startsWith(yearPrefix), knownB = b.key.startsWith(yearPrefix);
      if (knownA && knownB) return Number(b.key.slice(yearPrefix.length)) - Number(a.key.slice(yearPrefix.length));
      if (knownA !== knownB) return knownA ? -1 : 1;
      return japanese.compare(a.label, b.label);
    });
  }

  root.YutoriAcademicYears = Object.freeze({ AcademicYearError, parseInput, readYear, sameYear, formatYear,
    fiscalYearNumber, defaultYear, emptyBook, readBook, rememberYear, listYears });
})(globalThis);

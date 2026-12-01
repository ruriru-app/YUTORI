(function (global) {
  "use strict";

  const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const own = (record, key) => isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
  const cleanLabel = value => typeof value === "string" ? value.normalize("NFKC").trim() : "";
  const isReservedClassKey = key => ["__proto__", "constructor", "prototype"].includes(key);

  class ClassIdentityError extends Error {
    constructor(problems) {
      super(problems.map(problem => problem.message).join("\n"));
      this.name = "ClassIdentityError";
      this.problems = problems;
    }
  }
  function reject(code, message) { throw new ClassIdentityError([{ code, message }]); }

  function normalizedIdentity(value) {
    return cleanLabel(value).replace(/\s+/g, "").toLocaleLowerCase("ja");
  }

  function profileIdentity(profile, classKey) {
    return JSON.stringify([
      normalizedIdentity(own(profile, "schoolName")),
      normalizedIdentity(own(profile, "grade")),
      normalizedIdentity(own(profile, "className")) || normalizedIdentity(classKey)
    ]);
  }

  function parseClassGroupLabel(label) {
    const text = cleanLabel(label);
    const match = /^(\d+)組?$/.exec(text) || /^\d+-(\d+)$/.exec(text);
    if (!match) return { kind: "named", group: null };
    const group = Number(match[1]);
    return group >= 1 && group <= 8 ? { kind: "supported", group } : { kind: "unsupported-number", group: null };
  }

  function explicitClassGroup(profile) {
    const value = own(profile, "group"), text = cleanLabel(value);
    const group = typeof value === "number" ? value : /^\d+$/.test(text) ? Number(text) : null;
    return Number.isInteger(group) && group >= 1 && group <= 8 ? group : null;
  }

  function effectiveClassGroup(profile, classKey) {
    if (isReservedClassKey(classKey) || (profile !== undefined && !isRecord(profile))) return null;
    if (isRecord(profile) && Object.hasOwn(profile, "group")) return explicitClassGroup(profile);
    const label = own(profile, "className");
    if (label !== undefined && typeof label !== "string") return null;
    if (cleanLabel(label)) return parseClassGroupLabel(label).group;
    // Only legacy grade-group keys are a compatibility source, and only
    // when the record has neither an explicit group nor a display name.
    return /^\d+-\d+$/.test(cleanLabel(classKey)) ? parseClassGroupLabel(classKey).group : null;
  }

  function classEditTarget(profiles, key) {
    if (isReservedClassKey(key)) reject("reserved-class-key", "このクラスは保存された識別子が不正なため編集できません。");
    const profile = own(profiles, key);
    if (profile === undefined) reject("unknown-class", "編集するクラスが見つかりません。設定を開き直してください。");
    const group = own(profile, "group");
    if (!isRecord(profile) ||
        ["schoolName", "grade", "className"].some(field => Object.hasOwn(profile, field) && typeof profile[field] !== "string") ||
        (Object.hasOwn(profile, "group") && group !== null && typeof group !== "number" && typeof group !== "string")) {
      reject("invalid-class-profile", "このクラスは保存された設定の形式が正しくないため編集できません。");
    }
    return profile;
  }

  function prepareClassEdit(profiles, editingKey, draftProfile) {
    const previous = editingKey === null ? undefined : classEditTarget(profiles, editingKey);
    const fields = [
      ["schoolName", "学校名を入力してください。"],
      ["grade", "学年を選択してください。"],
      ["className", "クラス名を入力してください。"]
    ];
    for (const [field, message] of fields) {
      if (!cleanLabel(own(draftProfile, field))) reject(`missing-${field}`, message);
    }
    const identity = profileIdentity(draftProfile, "");
    if (Object.entries(profiles).some(([key, candidate]) => key !== editingKey && isRecord(candidate) && profileIdentity(candidate, key) === identity)) {
      reject("duplicate-class", "同じ学校・学年・クラス名の登録がすでにあります。");
    }

    const previousGroup = previous ? effectiveClassGroup(previous, editingKey) : null;
    const parsed = parseClassGroupLabel(draftProfile.className);
    const previousName = cleanLabel(own(previous, "className"));
    // Duplicate identity ignores interior whitespace; mark parsing does not.
    const nameUnchanged = previous && (previousName || previousGroup !== null || Object.hasOwn(previous, "group")) &&
      (previousName || cleanLabel(editingKey)) === cleanLabel(draftProfile.className);
    const explicitGroup = explicitClassGroup(previous);
    const nextGroup = nameUnchanged || (explicitGroup !== null && parsed.kind === "named") ? previousGroup : parsed.group;
    const keepExplicit = explicitGroup !== null && explicitGroup === nextGroup;
    return {
      profile: { ...previous, ...draftProfile, group: keepExplicit ? previous.group : nextGroup },
      requiresConfirmation: previous ? previousGroup !== null && nextGroup !== previousGroup : nextGroup === null,
      previousGroup,
      nextGroup
    };
  }

  global.YutoriClassIdentity = Object.freeze({
    ClassIdentityError, normalizedIdentity, profileIdentity, parseClassGroupLabel, effectiveClassGroup,
    prepareClassEdit, isReservedClassKey, classEditTarget
  });
})(globalThis);

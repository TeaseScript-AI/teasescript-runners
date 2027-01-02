/** Holds what a checker says of a listed case against the answer that was written beforehand. */
import type { Checker } from "../checker-type.js";
import type { ListedCase } from "./listed.js";
import { type Message, type Told, toldOf } from "./told.js";

/**
 * Two things fail a case, each counted apart: an error where none belongs, and an owed error that is missing. An owed
 * warning that is missing is counted beside them. A warning on a right script fails nothing and is listed.
 */
export interface Verdict {
  readonly isFalseError: boolean;
  readonly isMissingError: boolean;
  readonly isMissingWarning: boolean;
  readonly isUnaskedWarning: boolean;
  /** In words, one of a closed set. */
  readonly word: string;
}

export function verdictOf(answer: ListedCase, said: readonly Message[]): Verdict {
  const at = (severity: Message["severity"]) =>
    new Set(said.filter((each) => each.severity === severity).map((each) => each.at));
  const errors = at("error");
  const warnings = at("warning");
  const extra = [...errors].filter((place) => !answer.errors.includes(place));
  const missing = answer.errors.filter((place) => !errors.has(place));
  const unwarned = answer.warnings.filter((place) => !warnings.has(place) && !errors.has(place));
  const unasked = [...warnings].filter(
    (place) =>
      !answer.warnings.includes(place) &&
      !answer.letIn.includes(place) &&
      !answer.errors.includes(place),
  );
  const parts = [
    missing.length > 0 && missing.every((place) => warnings.has(place))
      ? "only a warning for an error"
      : missing.length > 0 && extra.length > 0
        ? "the error at another line"
        : missing.length > 0
          ? "no error"
          : extra.length > 0 && answer.errors.length > 0
            ? "one more error"
            : extra.length > 0 && answer.warnings.length > 0
              ? "an error for a warning"
              : extra.length > 0
                ? "an error on a right script"
                : null,
    unwarned.length > 0 ? "no warning" : null,
    unasked.length > 0 && answer.errors.length === 0 ? "a warning nobody asked for" : null,
  ].filter((part) => part !== null);
  return {
    isFalseError: extra.length > 0,
    isMissingError: missing.length > 0,
    isMissingWarning: unwarned.length > 0,
    isUnaskedWarning: unasked.length > 0,
    word: parts.length === 0 ? "right" : parts.join(", "),
  };
}

/** Rule 11 is a piece of its own, behind piece 0: its cases are told and fail nothing. */
const isLater = ({ rule }: ListedCase): boolean => rule.startsWith("rule-11");

/** Why nothing can be held against the answer, or null where the checker was asked. */
function unaskedWord(answer: ListedCase, told: Told): string | null {
  if (answer.files.some(({ source }) => /^check: *"strict"/mu.test(source))) return "strict";
  const [first] = told.refusedBefore;
  return first === undefined ? null : `refused before the checker by ${first.code}`;
}

/** The whole count: one row for each rule of each list, and a line for each case that is not simply right. */
export function heldToAnswers(
  cases: readonly ListedCase[],
  checker: Checker,
): { readonly table: string; readonly differences: readonly string[]; readonly isFailed: boolean } {
  const rows = new Map<string, Map<string, number>>();
  const count = (row: string, column: string): void => {
    const own = rows.get(row) ?? new Map<string, number>();
    rows.set(row, own.set(column, (own.get(column) ?? 0) + 1));
  };
  const differences: string[] = [];
  let isFailed = false;
  for (const answer of cases) {
    const columns: string[] = ["cases"];
    let word: string;
    let said: readonly Message[] = [];
    try {
      const told = toldOf(answer, checker, { errors: "errors" });
      ({ said } = told);
      const unasked = unaskedWord(answer, told);
      if (unasked === null) {
        const verdict = verdictOf(answer, said);
        ({ word } = verdict);
        const fails = verdict.isFalseError || verdict.isMissingError;
        isFailed ||= fails && !isLater(answer);
        columns.push("asked");
        if (!fails && !verdict.isMissingWarning && !verdict.isUnaskedWarning) columns.push("right");
        if (verdict.isFalseError) columns.push("an error where none belongs");
        if (verdict.isMissingError) columns.push("an owed error missing");
        if (verdict.isMissingWarning) columns.push("an owed warning missing");
        if (verdict.isUnaskedWarning && answer.errors.length === 0)
          columns.push("a warning nobody asked for");
      } else {
        word = unasked;
        columns.push(unasked === "strict" ? "strict" : "refused before");
      }
    } catch (error) {
      word = `threw: ${error instanceof Error ? error.message : String(error)}`;
      columns.push("threw");
      isFailed = true;
    }
    const sums = isLater(answer) ? [] : [answer.list, "all"];
    for (const column of columns)
      for (const row of [...sums, `${answer.list}, ${answer.rule}`]) count(row, column);
    if (word !== "right") differences.push(lineOf(answer, word, said));
  }
  return { table: tableOf(rows), differences, isFailed };
}
const places = (word: string, all: readonly string[]) =>
  all.length === 0 ? [] : [`${word} ${all.join(" ")}`];
function lineOf(answer: ListedCase, word: string, said: readonly Message[]): string {
  const owed = [...places("error", answer.errors), ...places("warning", answer.warnings)];
  const own = said.map(({ severity, at, text }) => `${severity} ${at} ${text}`);
  return [
    answer.list,
    answer.rule,
    answer.name,
    word,
    `owed: ${owed.join(", ") || "nothing"}`,
    `said: ${own.join(" ;; ") || "nothing"}`,
    answer.basis,
  ]
    .map((cell) => cell.replaceAll(/\s+/gu, " "))
    .join("\t");
}

const COLUMNS = [
  "cases",
  "asked",
  "right",
  "an error where none belongs",
  "an owed error missing",
  "an owed warning missing",
  "a warning nobody asked for",
  "strict",
  "refused before",
  "threw",
] as const;
function tableOf(rows: ReadonlyMap<string, ReadonlyMap<string, number>>): string {
  const lines = [...rows].map(([name, own]) =>
    [name, ...COLUMNS.map((column) => String(own.get(column) ?? 0))].join("\t"),
  );
  return [["", ...COLUMNS].join("\t"), ...lines].join("\n");
}

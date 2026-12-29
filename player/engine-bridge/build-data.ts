import type { InstructionPlan, PlanSourceLocation } from "../../src/plan/model.js";
import {
  type BuildTable,
  type GeneratedBuild,
  type GeneratedLibrary,
  loadBuild,
  type ProgramFunction,
} from "../../src/generated-route.js";
import { isRecord } from "./argument-checks.js";
import { positiveSafeInteger } from "../../src/session-formats.js";

/** The engine interface level a table's text names, a positive safe integer; `null` for any other text. */
export function namedRuntimeAbi(tableText: string): number | null {
  try {
    const table: unknown = JSON.parse(tableText);
    return isRecord(table) && positiveSafeInteger(table.runtimeAbi) ? table.runtimeAbi : null;
  } catch {
    return null;
  }
}

/**
 * The build of `plan` from `tableText`, the generated table as JSON, with `program` as its program: the table checked in
 * shape here and by the build load (`loadBuild`), and of `form` (marks only in the debug form, #3027). Throws what was
 * wrong: a `TypeError` for a table of the wrong shape or form, or the build load's refusal. It imports no module.
 */
export function loadBuildData(
  plan: InstructionPlan,
  tableText: string,
  form: "release" | "debug",
  program: ProgramFunction<GeneratedLibrary>,
): GeneratedBuild<GeneratedLibrary> {
  const build = loadBuild<GeneratedLibrary>(plan, buildTable(tableText, plan), program);
  if ((build.debug !== null) !== (form === "debug"))
    throw new TypeError(
      form === "debug"
        ? "A generated build loaded as the debug form is a debug build: its table has debug marks."
        : "A generated build this host loads is a release build: its table has no debug marks.",
    );
  return build;
}

/** The program of a build that only reads saves (`readGeneratedSave`), which never calls it. */
export const UNCALLED_PROGRAM: ProgramFunction<GeneratedLibrary> = () => {
  throw new Error("This build reads saves only and runs no program.");
};

/**
 * The table `text` holds for `plan`, its places checked in shape: each a span whose start comes before its end, and a
 * place in each file of the plan, as the table's own places name each file's start. The build load checks what they
 * name.
 */
function buildTable(text: string, plan: InstructionPlan): BuildTable {
  let table: unknown;
  try {
    table = JSON.parse(text);
  } catch {
    throw new TypeError("A generated table is JSON.");
  }
  if (!isBuildTable(table))
    throw new TypeError(
      "A generated table has its places, each an instruction, a file and a span.",
    );
  const covered = new Set<number>();
  for (const place of table.places) {
    if (!isOrderedSpan(place.span))
      throw new TypeError(
        "A generated table's span starts before it ends, in offsets, lines and columns.",
      );
    covered.add(place.file);
  }
  if (!plan.files.every((_, file) => covered.has(file)))
    throw new TypeError("A generated table has a place in each file of its plan.");
  return table;
}

/**
 * Whether `span`'s start comes at or before its end, in offsets and lines, and in columns on one line, where it is
 * empty in columns exactly when it is in offsets; a span over several lines is not empty.
 */
function isOrderedSpan({ so, sl, sc, eo, el, ec }: PlanSourceLocation): boolean {
  if (so > eo || sl > el) return false;
  if (sl === el) return sc <= ec && (so === eo) === (sc === ec);
  return so < eo;
}

/** Whether `value` has places of the right shape; `loadBuild` reads every other field as outside data. */
function isBuildTable(value: unknown): value is BuildTable {
  return isRecord(value) && Array.isArray(value.places) && value.places.every(isPlace);
}

function isPlace(value: unknown): boolean {
  return (
    isRecord(value) &&
    isIndex(value.instruction) &&
    isIndex(value.file) &&
    isRecord(value.span) &&
    ["so", "sl", "sc", "eo", "el", "ec"].every(
      (key) => isRecord(value.span) && isIndex(value.span[key]),
    )
  );
}

function isIndex(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

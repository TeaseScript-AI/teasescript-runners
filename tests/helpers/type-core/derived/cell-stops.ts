// A literal cell's own check (r4-509) beside the derived runs, which check the store whole: the plan's checked cells,
// and a run's stop at one of them read where the derivation sites its store's.

import type { InstructionPlan } from "../../../../src/plan/model.js";
import { planCheckList } from "../../plan-checks.js";
import type { PredictedRun } from "./type-core-derived-runs.js";

/** The literal cells `plan` checks (`cellCheck`), `path:start:end` each, as `planCheckList` lists them. */
export function cellSites(plan: InstructionPlan): ReadonlySet<string> {
  return new Set(
    planCheckList(plan)
      .filter((check) => check.field === "cellCheck")
      .map((check) => `${check.path}:${check.offset}:${check.end}`),
  );
}

/**
 * Whether `cells`, `plan`'s, holds a cell at `at`, `start:end`, in the file `path`; a run, sited by its offsets alone,
 * only in a plan of one file.
 */
export function cellAt(
  plan: InstructionPlan,
  cells: ReadonlySet<string>,
  at: string,
  path: string | undefined = plan.files.length === 1 ? plan.files[0]!.path : undefined,
): boolean {
  return path !== undefined && cells.has(`${path}:${at}`);
}

/**
 * `ran` with a stop at a cell `plan` checks (`cells`), inside the span of the derived run's TSR058, sited as the
 * derivation sites it: the cell's check stops the misfit the store's check would. Any other run stays as it ran.
 */
export function cellStopAsDerived(
  ran: PredictedRun,
  derived: PredictedRun,
  plan: InstructionPlan,
  cells: ReadonlySet<string> = cellSites(plan),
): PredictedRun {
  const [code, at] = ran.failure?.split("@") ?? [];
  const [derivedCode, derivedAt] = derived.failure?.split("@") ?? [];
  if (code !== "TSR058" || derivedCode !== "TSR058" || at === derivedAt) return ran;
  const [start, end] = at!.split(":").map(Number);
  const [derivedStart, derivedEnd] = derivedAt!.split(":").map(Number);
  return cellAt(plan, cells, at!) && start! >= derivedStart! && end! <= derivedEnd!
    ? { ...ran, failure: derived.failure }
    : ran;
}

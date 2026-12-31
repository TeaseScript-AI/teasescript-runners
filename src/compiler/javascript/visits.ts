import type { Generation } from "./generation-state.js";
import { instructionSite } from "./instructions/instruction-parts.js";
import { countVisit, countWay, countWrite } from "./meter.js";
import type { TraceSite } from "./trace-declarations.js";
import { defaultVisit, roundVisit, tracedBranch, visit } from "./trace-hooks.js";

// What each form writes where an instruction runs or a condition takes its way: the debug form its trace's hooks, the
// counted form its meter's calls, the release form nothing. Every place that emits such code asks here, but for the
// value of an expression, which `ExpressionContext.told` tells.

const DEFAULT_VISIT: TraceSite = { of: "construct", kind: "default", variant: "fresh guard" };

/** Where instruction `index` runs, which the debug form's trace knows as `site`. */
export function visitCode(generation: Generation, site: TraceSite, index: number): string[] {
  if (generation.counted) return [countVisit(index)];
  return generation.marks === null ? [] : [visit(site, generation.table.place(index))];
}

/** Before the guard of the `prepareParameterDefault` at `index`, which a resume inside the default passes. */
export function defaultVisitCode(generation: Generation, index: number): string[] {
  if (generation.counted) {
    const count = countVisit(index);
    return [generation.dispatches ? `if (p < 0) ${count}` : count];
  }
  return generation.marks === null
    ? []
    : [defaultVisit(DEFAULT_VISIT, generation.table.place(index))];
}

/** Once the condition of instruction `index` is checked to be true or false, its value `checked`. */
export function wayCode(
  generation: Generation,
  site: TraceSite,
  index: number,
  checked: string,
): string[] {
  if (generation.counted) return [countWay(index, checked)];
  return generation.marks === null
    ? []
    : [tracedBranch(site, generation.table.place(index), checked)];
}

/** At the top of each round of the `repeat` or `for` loop at `index`, `over` the test that no round is left. */
export function roundCode(generation: Generation, index: number, over: string): string[] {
  if (generation.counted) return [countWay(index, `!(${over})`)];
  return generation.marks === null
    ? []
    : [roundVisit(instructionSite(generation, index, "round"), generation.table.place(index))];
}

/** What tells the host that instruction `index` puts `value` into a variable (`Meter.write`): the counted form's call. */
export function writeCode(
  generation: Generation,
  index: number,
  old: string,
  value: string,
  nth?: number,
): string[] {
  return generation.counted ? [countWrite(index, old, value, nth)] : [];
}

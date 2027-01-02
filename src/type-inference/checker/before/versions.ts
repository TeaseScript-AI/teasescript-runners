/**
 * Which stores may have put in what stands in a variable at a read, as links in place of sets. Each store makes a
 * version of its variable; where ways meet, behind a call and behind a wait a version only points at the ones it may
 * come from; and a read points at one version. The kinds then run along the links, so that nobody goes through a set.
 */
import type { Step } from "../graph.js";

/** What holds for good of a version once no store behind it says otherwise. */
type Settled = "isRead" | "isSpoken" | "isSaying";

export class Version {
  /** The versions that it may come from, and those that may come from it. */
  readonly from: Version[] = [];
  readonly out: Version[] = [];
  /** The one store behind it, `many`, or null where there is none. */
  only: Step | "many" | null = null;
  /** Whether a store behind it is no whole value, and whether something was taken out. */
  isMixed = false;
  isDrained = false;
  /** A line behind it that leaves the variable empty. */
  empty: Step | null = null;
  readonly settled: Record<Settled, boolean> = { isRead: false, isSpoken: false, isSaying: false };
  mark = 0;

  constructor(readonly step: Step | null = null) {}
}
/** Nothing put in. */
export const NONE = new Version();

/** Fills in the links the other way, and what holds of each version whatever the kinds are. */
export function linked(all: readonly Version[]): void {
  for (const own of all) for (const each of own.from) if (each !== NONE) each.out.push(own);
  const todo: Version[] = [];
  for (const own of all) {
    const { step } = own;
    if (step === null) continue;
    own.only = step;
    own.isMixed = step.kind !== "store" && step.kind !== "each";
    own.isDrained = step.kind === "known" && step.row.change !== "clears";
    own.empty = leavesEmpty(step) ? step : null;
    todo.push(own);
  }
  for (let own = todo.pop(); own !== undefined; own = todo.pop())
    for (const next of own.out) {
      const only = next.only === null || next.only === own.only ? own.only : "many";
      const isMixed = next.isMixed || own.isMixed;
      const isDrained = next.isDrained || own.isDrained;
      const empty = next.empty ?? own.empty;
      const isSame =
        only === next.only &&
        isMixed === next.isMixed &&
        isDrained === next.isDrained &&
        empty === next.empty;
      if (isSame) continue;
      Object.assign(next, { only, isMixed, isDrained, empty });
      todo.push(next);
    }
}
function leavesEmpty(step: Step): boolean {
  if (step.kind === "known") return true;
  if (step.kind !== "store") return false;
  const { value } = step;
  return value.kind === "list"
    ? value.cells.length === 0
    : value.kind === "literal" && value.value === null;
}

let round = 0;
/**
 * A store behind this version of which `is` holds, or null. `settled` names what holds for good once there is none: then
 * nobody looks there again.
 */
export function find(
  version: Version | undefined,
  is: (step: Step) => boolean,
  settled: Settled | null = null,
): Step | null {
  if (version === undefined || (settled !== null && version.settled[settled])) return null;
  const own = (round += 1);
  const todo = [version];
  const been = [version];
  version.mark = own;
  for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
    if (at.step !== null && is(at.step)) return at.step;
    for (const each of at.from) {
      if (each.mark === own || (settled !== null && each.settled[settled])) continue;
      each.mark = own;
      todo.push(each);
      been.push(each);
    }
  }
  if (settled !== null) for (const each of been) each.settled[settled] = true;
  return null;
}
/** All stores behind a version: only for a question that names them. */
export function storesOf(version: Version): ReadonlySet<Step> {
  const all = new Set<Step>();
  find(version, (step) => {
    all.add(step);
    return false;
  });
  return all;
}

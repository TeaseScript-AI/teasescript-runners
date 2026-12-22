import type { PlaceId } from "../../../graph.js";
import { joinSteps } from "../../budget.js";
import type { Consumers } from "../../consumers.js";
import type { Definition } from "../../definitions.js";
import { STOPPED } from "../../items.js";
import { targetName, type StoreRoot, type StoreStep } from "../../result.js";
import { placeText, storeRoot, storeSteps, storeWarning } from "../reports/warnings.js";

// The marks a store, a literal or a typed call leaves where admission decides no type for it.

/** What a mark names of its destination: its target, its place's words, its root and its path's steps. */
export interface MarkNames {
  readonly label: string;
  readonly into: string;
  readonly root: StoreRoot | null;
  readonly steps: readonly StoreStep[];
}

/** A destination's `MarkNames`, its steps the contract's above each element step (`storeSteps`). */
export function markNames(walk: Consumers, place: PlaceId, path: readonly string[]): MarkNames {
  return {
    label: targetName(walk.pass.program.place(place).label, path),
    into: placeText(walk, place, path),
    root: storeRoot(walk, place),
    steps: storeSteps(walk, place, path),
  };
}

/**
 * A store into a place admission leaves undecided: marked at its site, its type undecided, once; `names`
 * where the caller made them once for every store into the destination.
 */
export function storeMark(
  walk: Consumers,
  d: Definition,
  path: readonly string[],
  names?: () => MarkNames,
): void {
  if (walk.marked.has(d.uid)) return;
  walk.marked.add(d.uid);
  const { label, into, root, steps } = names?.() ?? markNames(walk, d.place, path);
  storeWarning(
    walk,
    d.site,
    label,
    STOPPED[0]!,
    ["unknown"],
    {
      rule: "store",
      into,
      type: ["unknown"],
      written: false,
      decider: null,
      brought: null,
      root,
      steps,
    },
    [],
  );
}

/**
 * A literal whose element needs a decision admission did not make (`Admission.literalElements`, before admission
 * settled, or after it where a stop left its cell undecided, #2289: each definition of the outermost literal holding it marked (`storeMark`: a store, an add, an argument
 * whether one call or several reaches its parameter, a return), standing for its records within its value, the mixed
 * elements' among them; a literal no definition holds (a consumer's own, `say [count, "bad"]`, or a
 * receiver's) marked itself, standing for its records within it.
 */
export function markHolder(walk: Consumers, cell: PlaceId): void {
  const owner = walk.pass.program.cellOwner.get(cell)?.owner;
  if (owner !== undefined) markValue(walk, owner);
}

/**
 * A value whose type needs a decision admission did not make, a literal (`markHolder`) or a list join
 * (`Admission.joinElements`, #1272): each definition of the outermost literal holding it, or of the value itself,
 * marked; a value no definition holds marked itself.
 */
export function markValue(walk: Consumers, value: PlaceId): void {
  const { program, definitions } = walk.pass;
  if (walk.heldIn === null) {
    walk.heldIn = new Map();
    for (const [at, list] of definitions.cellDefs)
      for (const d of list) {
        program.work.charge("checks");
        if (d.value !== undefined) walk.heldIn.set(d.value, at);
      }
    walk.storesOf = new Map();
    for (const d of [...definitions.storeDefs, ...definitions.transferDefs]) {
      program.work.charge("checks");
      if (d.value === undefined) continue;
      const list = walk.storesOf.get(d.value);
      if (list === undefined) walk.storesOf.set(d.value, [d]);
      else list.push(d);
    }
  }
  let outer = value;
  for (let up: PlaceId | undefined = value; up !== undefined;) {
    program.work.charge("checks");
    outer = up;
    const holder = walk.heldIn.get(up);
    up = holder === undefined ? undefined : program.cellOwner.get(holder)?.owner;
  }
  const holders = walk.storesOf?.get(outer) ?? [];
  for (const d of holders)
    storeMark(walk, d, d.kind === "add" ? joinSteps(d.path, ["element"]) : d.path);
  if (holders.length === 0) literalMark(walk, outer);
}

/** A value no definition holds, a literal or a join, marked at its own site, its type undecided, once. */
function literalMark(walk: Consumers, literal: PlaceId): void {
  const { program } = walk.pass;
  const site = program.ownPlaces[literal]?.site ?? null;
  if (site === null || walk.markedLiterals.has(literal)) return;
  walk.markedLiterals.add(literal);
  storeWarning(
    walk,
    site,
    program.place(literal).label,
    STOPPED[0]!,
    ["unknown"],
    {
      rule: "store",
      into: placeText(walk, literal, []),
      type: ["unknown"],
      written: false,
      decider: null,
      brought: null,
      root: null,
      steps: [],
    },
    [],
  );
}

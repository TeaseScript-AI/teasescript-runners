import type { Admission } from "../admission.js";
import { stepsRest, type PathRef, type Rest } from "../contract/key-ids.js";
import type { Definition, Key } from "../definitions.js";
import type { Item, ItemTag } from "../items.js";
import type { PlaceId } from "../../graph.js";
import { defaultOf, literalNull } from "../contract/terms.js";
import type { AnalysisInput } from "../region/input.js";
import type { Reads } from "../inherited/reads.js";
import { addRest } from "./classes.js";
import { eligibleOf, hostRead } from "./eligibility.js";
import { concrete } from "./kinds.js";
import type { Candidate } from "./model.js";

/**
 * Whether the analysis is the candidate route's (`backend.ts`): only that route passes `leftSlice`
 * (`CoreAnalysisRequest.leftSlice`, "the candidate route's alone").
 */
export function candidateRouteAnalysis(program: AnalysisInput): boolean {
  return program.leftSlice !== undefined;
}

/** What a key's contributions bring in their values at the store (`storesBring`). */
export interface Brought {
  /** Each concrete kind some contribution gives with no mark of one possible only through external data. */
  readonly own: ReadonlySet<ItemTag>;
  /** Whether some contribution brings a marked kind that is not the host data's at its own store (`isHostOperation`). */
  readonly unproved: boolean;
}

/**
 * What a key's contributions (`scanAt`'s) bring in their values at the store. The contract reads a copied value without
 * the flow's type tests, so it may mark a kind the program's test proved or a copy carried; where every marked kind
 * comes from host data at its own store (`n = n - hostValue`, `isHostOperation`), the mark is that data's (ADR 0021
 * 1.2). `Item.extOnly` marks a kind the contract holds as possible only through external data.
 */
export function* storesBring(
  admission: Admission,
  direct: readonly Candidate[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
): Reads<Brought> {
  const work = admission.pass.program.work;
  const own = new Set<ItemTag>();
  let unproved = false;
  function* take(d: Definition, items: readonly Item[], whole: boolean): Reads<void> {
    work.charge("checks", items.length);
    let marked = false;
    for (const item of items)
      if (!concrete(item)) continue;
      else if (item.extOnly !== true) own.add(item.tag);
      else marked = true;
    if (marked && !unproved) unproved = !(whole && (yield* isHostOperation(admission, d)));
  }
  for (const { d, at } of direct) {
    work.charge("checks");
    yield* take(d, yield* admission.valueAtRead(d, stepsRest(at)), at.length === 0);
  }
  for (const { key: prefix, rest } of prefixes) {
    const below: Rest = rest.kind === "span" ? rest : stepsRest(rest.steps());
    for (const d of yield* eligibleOf(admission, prefix, below)) {
      work.charge("checks");
      yield* take(d, yield* admission.valueAtRead(d, below), false);
    }
    if (rest.length > 0 && rest.at(0) === "element")
      for (const d of yield* eligibleOf(admission, prefix, below, true)) {
        work.charge("checks");
        yield* take(d, yield* admission.valueAtRead(d, addRest(d, below)), false);
      }
  }
  return { own, unproved };
}

/**
 * #2727: whether a store's value is an operation over host data itself: no receiver or named operand, each operand a
 * host read, a parse or load beside `default: null` (`outsideRead`), at least one, or the program's unmarked whole
 * number. The place keeps its decided kind then, and the store owes its check. Else a tested operand, a copy, or the
 * program's collection or fraction would bring its own kind under the mark; an unmodeled built-in's result is no host
 * data (#2935).
 */
function* isHostOperation(admission: Admission, d: Definition): Reads<boolean> {
  if ((d.kind !== "whole" && d.kind !== "add") || d.value === undefined) return false;
  const made = admission.pass.program.opOf.get(d.value);
  if (made?.kind !== "operation" || made.receiver !== null || made.named.length > 0) return false;
  let host = false;
  for (const operand of made.arguments) {
    admission.pass.program.work.charge("checks");
    if (hostRead(admission, operand) || outsideRead(admission.pass.program, operand)) host = true;
    else
      for (const item of yield* admission.itemsRead(operand, d.node, stepsRest([])))
        if (item.tag !== "integer" || item.extOnly === true) return false;
  }
  return host;
}

/**
 * #6710: whether a value is made by a read of outside data itself: a `fromJson` or a `load` beside a `default:` written
 * `null` (V30 §13, §25; ADR 0021 rule 7.4), whose items still show a type a declared key gives. Every other value is
 * none, a new form too until it is named.
 */
function outsideRead(program: AnalysisInput, value: PlaceId | undefined): boolean {
  const made = value === undefined ? undefined : program.opOf.get(value);
  if (made?.kind === "load") return made.fallback !== null && literalNull(program, made.fallback);
  if (made?.kind !== "operation" || made.receiver !== null) return false;
  const { family, name } = made.contract;
  if (family !== "conversion" || name !== "fromJson") return false;
  const fallback = defaultOf(made);
  return fallback !== undefined && literalNull(program, fallback);
}

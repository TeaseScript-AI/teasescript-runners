import type { Admission } from "../admission.js";
import { stepsRest, type PathRef, type Rest } from "../contract/key-ids.js";
import type { Definition, Key } from "../definitions.js";
import type { Item, ItemTag } from "../items.js";
import type { PlaceId, PlaceKind } from "../../graph.js";
import type { ValueConstraint } from "../program.js";
import { defaultOf, literalNull } from "../contract/terms.js";
import type { AnalysisInput } from "../region/input.js";
import type { Reads } from "../inherited/reads.js";
import { addRest } from "./classes.js";
import { eligibleOf, hostRead } from "./eligibility.js";
import { concrete } from "./kinds.js";
import type { Candidate } from "./model.js";

/**
 * long-comment -- what the route guarantees for a store of outside data and where its record is not exact, which the code of several files cannot show
 * #2727: how a decision classes a store of outside data as it reaches it (`Item.extOnly` marks a kind the contract
 * holds as possible only through external data). What the route guarantees: no plan it gives lets a marked kind into a
 * place its stores decide without the check; P is checked as today's checker checks; R is recorded where a decision
 * reads a store that brings a marked kind into such a place, and the route refuses the first recorded one by name; a
 * store into a written place, and an argument beside a default, are checked by their own rules (ADR 0021 rules 1.7 and
 * 1.5).
 * - P (`"own"`): the stored value is an operation with no receiver and no named operand, and every operand is either a
 *   read of a host value, a parse or a load beside a literal `null` (`hostRead`, `outsideRead`, at least one) or the
 *   program's own unmarked `integer` (`hostOperation`). The place keeps its decided kind, and the store owes its check.
 * - R (an `OutsideReason`): any other store such a decision reads that brings a marked kind. The analysis cannot show
 *   the mark is not a kind the program's type test proved or a copy forwarded, which the contract does not follow.
 * The record is made per key and per read of the decision (`computeDecided`), not per store, so it is not exact: a P
 * store also read through a prefix (`xs.add(hostValue / 4)`) is recorded as R, and an R store a decision reads
 * only by its scan, behind a contract that lost the mark or a store a compile error rejected, is not recorded, where
 * the program has a compile error anyway (#2949: class each store once).
 */
export type OutsideClass = "own" | OutsideReason;

/** Why a store is R, closed: each of `outsideClass`'s branches (#6900). */
export type OutsideReason =
  | "a store above or below the key"
  | "a clear"
  | "a removal"
  | "a fixed value"
  | "a literal, a read or a copy"
  | "a part of a value"
  | "a fallback"
  | "a call's result"
  | "a load"
  | "an operation with a receiver or a named operand"
  | "an operation with an operand neither host data nor an unmarked integer"
  | "an operation with no host operand";

/**
 * Whether the analysis is the candidate route's (`backend.ts`): only that route passes `leftSlice`
 * (`CoreAnalysisRequest.leftSlice`, "the candidate route's alone"). The route alone records class R
 * (`Admission.unprovedOutside`), so the core's own analysis does the work and makes the records it did before.
 */
export function candidateRouteAnalysis(program: AnalysisInput): boolean {
  return program.leftSlice !== undefined;
}

/** What a key's contributions bring in their values at the store (`storesBring`). */
export interface Brought {
  /** Each concrete kind some contribution gives with no mark of one possible only through external data. */
  readonly own: ReadonlySet<ItemTag>;
  /**
   * The contributions of class R (`outsideClass`), each with its reason: the first found, or with `every` each in the
   * order read. None where each marked kind comes from host data at its own store.
   */
  readonly unproved: readonly { readonly d: Definition; readonly reason: OutsideReason }[];
}

/**
 * What a key's contributions (`scanAt`'s) bring in their values at the store. The contract reads a copied value without
 * the flow's type tests, so it may mark a kind the program's test proved or a copy carried; where every marked kind
 * comes from host data at its own store (`n = n - hostValue`, `hostOperation`), the mark is that data's (ADR 0021
 * 1.2). Without `every`, the scan classes no store after the first R one.
 */
export function* storesBring(
  admission: Admission,
  direct: readonly Candidate[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
  every = false,
): Reads<Brought> {
  const work = admission.pass.program.work;
  const own = new Set<ItemTag>();
  const unproved: { d: Definition; reason: OutsideReason }[] = [];
  function* take(d: Definition, items: readonly Item[], whole: boolean): Reads<void> {
    work.charge("checks", items.length);
    let marked = false;
    for (const item of items)
      if (!concrete(item)) continue;
      else if (item.extOnly !== true) own.add(item.tag);
      else marked = true;
    if (marked && (every || unproved.length === 0)) {
      const reason = yield* outsideClass(admission, d, whole);
      if (reason !== "own") unproved.push({ d, reason });
    }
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
 * The class of a contribution `d` that brings a marked kind, closed over what the definition does to its key and how
 * its value is made (`ValueConstraint`, or none); `whole`: the store is of the key itself. Every case but the one
 * `hostOperation` accepts is R with its branch's reason, a new case too. Asked only for a store into a place its stores
 * decide, never into a written place (r4-524's message `text` included) or an argument beside a default.
 */
function* outsideClass(admission: Admission, d: Definition, whole: boolean): Reads<OutsideClass> {
  if (!whole) return "a store above or below the key";
  switch (d.kind) {
    case "whole":
    case "add":
      break;
    case "clear": // (nothing stored)
      return "a clear";
    case "weaken": // (no value of its own)
      return "a removal";
    case "const": // (a result `null`, a dict loop's text key)
      return "a fixed value";
    default:
      return closed(d.kind);
  }
  // (no constraint makes the value)
  const made = d.value === undefined ? undefined : admission.pass.program.opOf.get(d.value);
  if (made === undefined) return "a literal, a read or a copy";
  switch (made.kind) {
    case "operation":
      return (yield* hostOperation(admission, d, made)) ?? "own";
    case "get":
      return "a part of a value";
    case "fallback": // (either side's kinds)
      return "a fallback";
    case "call": // (its returns' kinds)
      return "a call's result";
    case "load": // (a saved value)
      return "a load";
    default:
      return closed(made);
  }
}

function closed(value: never): never {
  throw new Error(`#2727: an unclassed contribution ${JSON.stringify(value)}`);
}

/**
 * Why a store's value is no operation over host data itself, or `null`: no receiver or named operand, each operand a
 * host read, a parse or load beside `default: null` (`outsideRead`), at least one, or the program's unmarked whole
 * number. Else a tested operand, a copy, or the program's collection or fraction would bring its own kind under the
 * mark; an unmodeled built-in's result is no host data (#2935).
 */
function* hostOperation(
  admission: Admission,
  d: Definition,
  operation: Extract<ValueConstraint, { readonly kind: "operation" }>,
): Reads<OutsideReason | null> {
  if (operation.receiver !== null || operation.named.length > 0)
    return "an operation with a receiver or a named operand";
  let host = false;
  for (const operand of operation.arguments) {
    admission.pass.program.work.charge("checks");
    // (not a profile field's read: it names no ingress, so no check covers it at the store, #6710)
    const read = outsideRead(admission.pass.program, operand);
    if (hostRead(admission, operand) || read === "parse" || read === "load") host = true;
    else
      for (const item of yield* admission.itemsRead(operand, d.node, stepsRest([])))
        if (item.tag !== "integer" || item.extOnly === true)
          return "an operation with an operand neither host data nor an unmarked integer";
  }
  return host ? null : "an operation with no host operand";
}

/**
 * #6900: an R store's line in the route's census (`Answers.unprovedOutsideStores`' `because`): its reason, and where it
 * lands, as the decision that reads it holds that: the store's form (`Definition.how`, or what a store of no value
 * does), the decided key's root place, and whether the key is a part of it.
 */
export function outsideCensus(
  reason: OutsideReason,
  d: Definition,
  root: PlaceKind,
  part: boolean,
): string {
  const form = d.kind === "whole" || d.kind === "add" ? d.how : d.kind;
  const place = root.kind === "binding" ? `${root.declared} binding` : root.kind;
  return `${reason} (${form} into ${place}${part ? " part" : ""})`;
}

export type OutsideRead = "profile field" | "parse" | "load";

/**
 * #6710: which read of outside data itself a value is made by, or `null`: a person field of the player profile
 * (`speakerField`, V30 §37), or a `fromJson` or a `load` beside a `default:` written `null` (§13, §25; ADR 0021 rule
 * 7.4), whose items still show a type a declared key gives. Every other value is none, a new form too until it is
 * named.
 */
export function outsideRead(
  program: AnalysisInput,
  value: PlaceId | undefined,
): OutsideRead | null {
  const made = value === undefined ? undefined : program.opOf.get(value);
  if (made?.kind === "load")
    return made.fallback !== null && literalNull(program, made.fallback) ? "load" : null;
  if (made?.kind !== "operation" || made.receiver !== null) return null;
  const { family, name } = made.contract;
  if (family === "speakerField") return "profile field";
  if (family !== "conversion" || name !== "fromJson") return null;
  const fallback = defaultOf(made);
  return fallback !== undefined && literalNull(program, fallback) ? "parse" : null;
}

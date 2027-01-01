import { VALUE_KINDS } from "../../../values/value-kinds.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import { joinParts, joinSteps, keptSlice } from "../budget.js";
import { operandsOf } from "../carriers.js";
import type { Contract } from "../contract.js";
import { destinationOf, keyOf, type Definition } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { isMissing, makeItem, mergeItems, type Item } from "../items.js";
import { methodCategory } from "../method-categories.js";
import { propertyStep } from "../program.js";
import { Retained, retainedModule } from "../retained/retained.js";
import type { Work } from "../solver.js";
import { put, reversalsBefore, runsBefore, storesBefore } from "./edit-order.js";

// What a store into a choice object's `text` or `value` may add to its button's answer (V30 §19, §20).

/** The longest path the walk follows below a value; past it, every such store of the script may reach the buttons. */
const DEEPEST = 8;

/** What stores into a `text` or a `value` may reach, found once per pass. */
interface Edits {
  /** Those stores, by the variable they go into. */
  readonly stores: ReadonlyMap<PlaceId, readonly Definition[]>;
  /** The values that may hold a record so changed, and by variable, parameter or function result, what gives it one. */
  readonly holding: ReadonlySet<PlaceId>;
  readonly given: ReadonlyMap<PlaceId, readonly Definition[]>;
  /** Each literal's values at a step, in the order written (`partsAt`). */
  readonly slots: Map<PlaceId, readonly PlaceId[]>;
}

const EDITS = retainedModule<Contract, Edits>("returned-edits.EDITS", "weakMap");

/** A property a button may return its value from. */
const returnedKey = (step: string | undefined): boolean => step === "text" || step === "value";

const NONE: readonly Item[] = Object.freeze([]);

/**
 * The kinds that stores into the returned property of the choice objects at `path` below `value` may add to what their
 * records hold as written: each possible, and marked so that a use checks it with a warning (`Item.tested`). Left out
 * is a store into the `text` of a record that has a `value`, its label, and one that runs only after the value is read.
 */
export function* returnedEdits(
  contract: Contract,
  value: PlaceId,
  path: readonly string[],
): Work<readonly Item[]> {
  if (!holdsEdited(contract, value)) return NONE;
  // #1668: a choice's reads: its includer records `opaque`
  return yield* asked(contract, joinParts("re", value, ...path), value, () =>
    // #1668: a choice's reads: its includer records `opaque`
    editsAt(contract, value, path),
  );
}

/** A demand of this module under `key`, at the site of `at`. */
function* asked(
  contract: Contract,
  key: string,
  at: PlaceId,
  make: () => Work<readonly Item[]>,
): Work<readonly Item[]> {
  const site = contract.pass.program.ownPlaces[at]?.site ?? null;
  // #1668: a choice's reads: its includer records `opaque`
  return yield { key, kind: "contract", file: site?.file ?? -1, offset: site?.start ?? -1, make };
}

/** Whether `value` may hold a record with a store into its `text` or its `value`. */
export function holdsEdited(contract: Contract, value: PlaceId): boolean {
  return editsOf(contract).holding.has(value);
}

function* editsAt(
  contract: Contract,
  value: PlaceId,
  path: readonly string[],
): Work<readonly Item[]> {
  const { program } = contract.pass;
  program.work.charge("invSteps");
  const out: Item[] = [];
  const binding = program.occurrenceOf.get(value);
  const c = program.opOf.get(value);
  if (path.length > DEEPEST)
    // #1668: a choice's reads: its includer records `opaque`
    return yield* asked(contract, "ra", value, function* () {
      for (const stores of editsOf(contract).stores.values())
        // #1668: a choice's reads: its includer records `opaque`
        for (const d of stores) out.push(...(yield* kindsOf(contract, d)));
      return mergeItems(out, program.scope);
    });
  if (binding !== undefined)
    yield* heldEdits(contract, binding, path, program.occNode.get(value) ?? null, out);
  else if (c?.kind === "call")
    yield* heldEdits(contract, program.functionOf(c.fn).result, path, null, out);
  else if (program.hasOf.has(value))
    for (const has of program.hasOf.get(value)!)
      for (const element of partsAt(contract, has.type, path[0]))
        // #1668: a choice's reads: its includer records `opaque`
        out.push(...(yield* returnedEdits(contract, element, keptSlice(program.work, path, 1))));
  else {
    const operands = operandsOf(program, value);
    for (const { operand, below } of operands)
      // #1668: a choice's reads: its includer records `opaque`
      out.push(...(yield* returnedEdits(contract, operand, joinSteps(below, path))));
    // (a method that gives some of its receiver's elements, which the walk's table leaves to its reader)
    if (
      operands.length === 0 &&
      c?.kind === "operation" &&
      c.receiver !== null &&
      methodCategory(c.contract.name)?.gives.kind === "filtered"
    )
      // #1668: a choice's reads: its includer records `opaque`
      out.push(...(yield* returnedEdits(contract, c.receiver, path)));
  }
  return mergeItems(out, program.scope);
}

/** `returnedEdits` of a variable, a parameter or a function's result `place`, read at `node` (`null`: at its return). */
function* heldEdits(
  contract: Contract,
  place: PlaceId,
  path: readonly string[],
  node: FlowNode | null,
  out: Item[],
): Work<void> {
  const edits = editsOf(contract);
  const stores = edits.stores.get(place) ?? [];
  // (what the stores may add wherever they are read, asked once: a read looks no further than for these)
  const all =
    stores.length === 0
      ? NONE
      : // #1668: a choice's reads: its includer records `opaque`
        yield* asked(contract, joinParts("rs", place, ...path), place, function* () {
          const kinds: Item[] = [];
          // #1668: a choice's reads: its includer records `opaque`
          for (const d of stores) kinds.push(...(yield* storeKinds(contract, d, path)));
          return mergeItems(kinds, contract.pass.program.scope);
        });
  const added = (kinds: readonly Item[]): readonly Item[] =>
    kinds.filter(({ tag }) => !out.some((item) => item.tag === tag));
  if (all.length > 0)
    for (const d of storesBefore(contract, place, stores, node)) {
      // #1668: a choice's reads: its includer records `opaque`
      out.push(...added(yield* storeKinds(contract, d, path)));
      if (added(all).length === 0) break;
    }
  for (const d of edits.given.get(place) ?? []) {
    contract.pass.program.work.charge("invSteps");
    const at = d.how === "elements" ? d.path : destinationOf(d);
    if (!at.every((step, index) => path[index] === step)) continue;
    // #1668: a choice's reads: its includer records `opaque`
    const kinds = added(yield* returnedEdits(contract, d.value!, path.slice(at.length)));
    if (kinds.length > 0 && runsBefore(contract, d, node)) out.push(...kinds);
  }
}

/** What a store adds to the options at `path`: nothing where it goes elsewhere, is an error or changes a label alone. */
function* storeKinds(
  contract: Contract,
  d: Definition,
  path: readonly string[],
): Work<readonly Item[]> {
  const { length } = path;
  if (d.path.length !== length + 1 || !path.every((step, at) => d.path[at] === step)) return NONE;
  // #1668: a choice's reads: its includer records `opaque`
  return yield* asked(contract, joinParts("rk", d.uid), d.value!, function* () {
    if (!contract.pass.lists.kept(d)) return NONE;
    // #1668: a choice's reads: its includer records `opaque`
    const kinds = yield* kindsOf(contract, d);
    return kinds.length === 0 || (yield* onlyLabel(contract, d, path)) ? NONE : kinds;
  });
}

/** The choice values a store may put in a button's property, each a doubt its use checks. */
function* kindsOf(contract: Contract, d: Definition): Work<Item[]> {
  // #1668: a choice's reads: its includer records `opaque`
  const items = withoutEmpty(yield* contract.contractOfValueAt(d.value!, []));
  return items
    .filter(
      (item) => item.tag !== "unknown" && item.tag !== "empty" && VALUE_KINDS[item.tag].choice,
    )
    .map((item) => ({ ...item, cert: "pos", tested: true }));
}

/** Whether a store into a `text` of the options at `path` surely changes only a label: its record has a `value`. */
function* onlyLabel(contract: Contract, d: Definition, path: readonly string[]): Work<boolean> {
  if (d.path.at(-1) !== "text") return false;
  // #1668: a choice's reads: its includer records `opaque`
  if (yield* hasValue(contract.contractOf(keyOf(d.place, joinSteps(path, ["value"]))))) return true;
  const list = path.slice(0, -1);
  if (path.at(-1) !== "element" || list.includes("element")) return false;
  const position = positionOf(contract, d);
  if (position === null) return false;
  return yield* slotHasValue(contract, d.place, list, position, d.node);
}

/** Whether a read of `value` finds it on every record. */
function* hasValue(read: Work<readonly Item[]>): Work<boolean> {
  // #1668: a choice's reads: its includer records `opaque`
  const items = withoutEmpty(yield* read);
  return items.length > 0 && !items.some(isMissing);
}

/** The element a store goes into: an index as written, or one counted from the end (`last`, -1); `null` for another. */
function positionOf(contract: Contract, d: Definition): number | null {
  const { projOf } = contract.pass.program;
  const record = d.into === undefined ? undefined : projOf.get(d.into)?.owner;
  const step = record === undefined ? undefined : projOf.get(record)?.step;
  if (step?.op === "selection") return step.draws ? null : step.stored === "last" ? -1 : 0;
  const statement = d.node.statement;
  const target = statement?.kind === "assignmentStatement" ? statement.target : null;
  const element = target?.kind === "propertyAccessExpression" ? target.object : null;
  const index = element?.kind === "indexExpression" ? element.index : null;
  return step?.op === "index" && index?.kind === "numberLiteral" && Number.isInteger(index.value)
    ? index.value
    : null;
}

/**
 * Whether the record at `position` of the list at `path` below `place` has a `value` at `node`, in each list written
 * there: nothing added to it or moved its elements before, or only reversals that each ran once did.
 */
function* slotHasValue(
  contract: Contract,
  place: PlaceId,
  path: readonly string[],
  position: number,
  node: FlowNode,
): Work<boolean> {
  const reversals = reversalsBefore(contract, place, path, node);
  if (reversals === null) return false;
  const at = reversals % 2 === 0 ? position : -1 - position;
  // #1668: a choice's reads: its includer records `opaque`
  return yield* holds(contract, joinParts("rp", place, at, ...path), place, () =>
    everyListHas(contract, place, path, at),
  );
}

/** `slotHasValue` once the reversals are counted: of each record stored into the list, and of each list given whole. */
function* everyListHas(
  contract: Contract,
  place: PlaceId,
  path: readonly string[],
  position: number,
): Work<boolean> {
  const { program, definitions, lists } = contract.pass;
  for (const d of definitions.byKey.get(keyOf(place, joinSteps(path, ["element"]))) ?? []) {
    program.work.charge("invSteps");
    // #1668: a choice's reads: its includer records `opaque`
    if (d.kind === "whole" && !(yield* hasValue(contract.contractOfValueAt(d.value!, ["value"]))))
      return false;
  }
  let given = false;
  for (let length = path.length; length >= 0; length -= 1)
    for (const d of definitions.byKey.get(keyOf(place, path.slice(0, length))) ?? []) {
      program.work.charge("invSteps");
      if (d.kind === "weaken" || d.kind === "clear" || !lists.kept(d)) continue;
      if (d.kind === "add" || d.value === undefined) return false;
      if (!(yield* writtenSlot(contract, d.value, path.slice(length), position))) return false;
      given = true;
    }
  return given;
}

/** A question of this module answered as a demand: a chain of copies asks the same of each list before. */
function* holds(
  contract: Contract,
  key: string,
  at: PlaceId,
  answer: () => Work<boolean>,
): Work<boolean> {
  // #1668: a choice's reads: its includer records `opaque`
  const found = yield* asked(contract, key, at, function* () {
    return (yield* answer()) ? HAS : NONE;
  });
  return found.length > 0;
}

/** `slotHasValue` of the list at `path` below a value: a list written there, or the one a variable or a call gives. */
// DEPTH: a call for each step of the path, at most `DEEPEST`
function* writtenSlot(
  contract: Contract,
  value: PlaceId,
  path: readonly string[],
  position: number,
): Work<boolean> {
  const { program } = contract.pass;
  // #1668: a choice's reads: its includer records `opaque`
  return yield* holds(contract, joinParts("rl", value, position, ...path), value, function* () {
    const c = program.opOf.get(value);
    if (c?.kind === "call") {
      const { result } = program.functionOf(c.fn);
      return yield* slotHasValue(contract, result, path, position, program.flow.program.end);
    }
    const has = program.hasOf.get(value)?.[0];
    if (has === undefined) {
      const { root, path: steps } = program.targetRoot(program.occurrenceOf.get(value) ?? value);
      const node = program.nameNode(value);
      return root === value || node === null
        ? false
        : yield* slotHasValue(contract, root, joinSteps(steps, path), position, node);
    }
    const parts = partsAt(contract, has.type, path[0] ?? "element");
    if (path.length > 0)
      return (
        parts.length === 1 && (yield* writtenSlot(contract, parts[0]!, path.slice(1), position))
      );
    const record = has.type.kind === "list" ? parts.at(position) : undefined;
    // #1668: a choice's reads: its includer records `opaque`
    return record !== undefined && (yield* hasValue(contract.contractOfValueAt(record, ["value"])));
  });
}

const HAS: readonly Item[] = Object.freeze([makeItem("boolean")]);

/** The values a literal writes at a step: a collection's elements in their order, or a property's value. */
function partsAt(contract: Contract, type: TypeTerm, step: string | undefined): readonly PlaceId[] {
  const { definitions, program } = contract.pass;
  const { slots } = editsOf(contract);
  const cell =
    type.kind === "object"
      ? type.properties?.find(({ name }) => propertyStep(name) === step)?.type
      : step === "element" && (type.kind === "list" || type.kind === "set" || type.kind === "dict")
        ? type.element
        : undefined;
  if (cell?.kind !== "ref") return [];
  let parts = slots.get(cell.place);
  if (parts === undefined) {
    const written = definitions.cellDefs.get(cell.place) ?? [];
    program.work.charge("invSteps", written.length);
    parts = written.flatMap((d) => (d.value === undefined ? [] : [d.value]));
    slots.set(cell.place, parts);
  }
  return parts;
}

function editsOf(contract: Contract): Edits {
  const known = EDITS().get(contract);
  if (known !== undefined) return known;
  const { program, definitions } = contract.pass;
  const stores = Retained.map<PlaceId, Definition[]>("returned-edits.stores");
  const given = Retained.map<PlaceId, Definition[]>("returned-edits.given");
  const holding = Retained.set<PlaceId>("returned-edits.holding");
  for (const d of definitions.storeDefs) {
    program.work.charge("invSteps");
    if (d.kind === "whole" && d.value !== undefined && returnedKey(d.path.at(-1)))
      put(stores, d.place, d);
  }
  const edits: Edits = { stores, given, holding, slots: Retained.map("returned-edits.slots") };
  EDITS().set(contract, edits);
  if (stores.size === 0) return edits;
  const results = new Map<PlaceId, PlaceId[]>();
  for (const c of program.constraints) {
    program.work.charge("invSteps");
    if (c.kind !== "operation" || c.receiver === null) continue;
    put(results, c.receiver, c.result);
  }
  const waiting = [...stores.keys()];
  for (let place = waiting.pop(); place !== undefined; place = waiting.pop()) {
    program.work.charge("invSteps");
    if (holding.has(place)) continue;
    holding.add(place);
    const owner = program.cellOwner.get(place)?.owner;
    if (owner !== undefined) waiting.push(owner);
    waiting.push(...(results.get(place) ?? []));
    for (const d of definitions.byValue.get(place) ?? []) {
      program.work.charge("invSteps");
      put(given, d.place, d);
      waiting.push(d.place);
    }
    for (const use of program.consumersOf.get(place) ?? []) {
      program.work.charge("invSteps");
      if (use.kind === "read") waiting.push(use.occurrence);
      else if (use.kind === "access") waiting.push(use.step.into);
      else if (use.kind === "operand") waiting.push(use.operation.result);
      else if (use.kind === "part") waiting.push(use.result);
    }
  }
  return edits;
}

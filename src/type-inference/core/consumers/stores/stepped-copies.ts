// Where a cycle of copies that takes a step owes no check at the copy (ADR 0021 rule 1.1,
// docs/specifications/type-inference-accepted-record/admission.md#r4-478): the certificate a store's warning at a path
// must hold to be waived.

import type { PlaceId, SourceSite } from "../../../graph.js";
import type { Consumers } from "../../consumers.js";
import { keyPlace, type Definition } from "../../definitions.js";
import type { Item, ItemTag } from "../../items.js";
import { projectionKind, siteKey } from "../../program.js";
import { propertyStep, type ResolvedStep } from "../../projection-steps.js";
import type { Obligation } from "../../result.js";
import { childrenOf } from "./reach.js";

/**
 * A store's waived paths below its destination, each with the obligations of the warnings the certified store made
 * there: the plan leaves out the path from the store's check and those warnings together
 * (`check-result/waived-paths.ts`).
 */
export interface Waiver {
  /** By each path's `JSON.stringify`. */
  readonly paths: Map<
    string,
    { readonly path: readonly string[]; readonly obligations: Set<Obligation> }
  >;
}

/** The paths the binding's reads select: each read's steps below its root, `end` where a read selects no further. */
interface Observed {
  readonly next: Map<string, Observed>;
  end: boolean;
}

/**
 * The initializer's literals beside the spine, by path below each level: the values each level holds at the path, in
 * depth order; `opaque` where a level holds a value there that is no object literal, so no longer path is followed;
 * `ambiguous` where a level holds more than one value there.
 */
interface Leaves {
  readonly next: Map<string, Leaves>;
  readonly values: { readonly depth: number; readonly value: PlaceId }[];
  opaque: boolean;
  ambiguous: boolean;
}

/** A binding's one stepped copy: its object-literal initializer, the copy `a = a.s`, `s`, and what reads it. */
interface Stepped {
  readonly initializer: Definition;
  readonly copy: Definition;
  readonly step: string;
  /** `null` where a value along `s` is no object literal, so its levels are unknown. */
  readonly leaves: Leaves | null;
  readonly observed: Observed;
}

interface ProgramIndex {
  readonly defs: Map<PlaceId, Definition[]>;
  readonly occurrences: Map<PlaceId, PlaceId[]>;
  /** Each value's projections, by the value they select from. */
  readonly projections: Map<PlaceId, PlaceId[]>;
}

const indexes = new WeakMap<Consumers, ProgramIndex>();
const stepped = new WeakMap<Consumers, Map<PlaceId, Stepped | null>>();
/**
 * The literals whose kind is their own, where no operation makes them (`opOf`): a string with an interpolation is made
 * by one, whose operands may read outside data, and is no such literal.
 */
const SCALAR_LITERALS: ReadonlySet<string> = new Set([
  "booleanLiteral",
  "durationLiteral",
  "nullLiteral",
  "numberLiteral",
  "regexLiteral",
  "stringLiteral",
]);

function indexOf(walk: Consumers): ProgramIndex {
  const known = indexes.get(walk);
  if (known !== undefined) return known;
  const { program, definitions } = walk.pass;
  const work = program.work;
  work.charge("indexSteps");
  const made: ProgramIndex = { defs: new Map(), occurrences: new Map(), projections: new Map() };
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    work.charge("indexSteps");
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  };
  for (const list of definitions.byKey.values())
    for (const d of list) add(made.defs, keyPlace(d.key), d);
  for (const [occurrence, binding] of program.occurrenceOf)
    add(made.occurrences, binding, occurrence);
  for (const [projected, { owner }] of program.projOf) add(made.projections, owner, projected);
  indexes.set(walk, made);
  return made;
}

/**
 * A step that names a property (`projectionKind`): an object's property, or a list property's name (a length or a
 * selection), which on the spine and on a waived path's proper prefixes is read from an object literal, so it is a
 * property read there; no element, entry, index or iteration step, whose property twins are quoted. A read elsewhere
 * only records the names it selects.
 */
function named(step: ResolvedStep): boolean {
  const kind = projectionKind(step);
  return kind === "property" || kind === "length" || kind === "selection";
}

/** `named` for a key path's step: any but an element, entry, index or iteration step, a property twin of which is quoted. */
function namedKey(step: string): boolean {
  return propertyStep(step) === step;
}

function literalOf(walk: Consumers, value: PlaceId): string | null {
  const kind = walk.pass.program.ownPlaces[value]?.kind;
  return kind?.kind === "value" ? kind.node : null;
}

/** Adds to `observed` the named properties a read selects in a row from the binding's value, up to its first other step. */
function observe(
  walk: Consumers,
  index: ProgramIndex,
  occurrence: PlaceId,
  observed: Observed,
): void {
  const { program } = walk.pass;
  let node = observed;
  for (let at = occurrence; ;) {
    program.work.charge("indexSteps");
    const next = index.projections.get(at);
    if (next === undefined || next.length !== 1) break;
    const step = program.projOf.get(next[0]!)!.step;
    if (!named(step)) break;
    let below = node.next.get(step.stored);
    if (below === undefined) node.next.set(step.stored, (below = { next: new Map(), end: false }));
    node = below;
    at = next[0]!;
  }
  node.end = true;
}

/**
 * The literals beside the spine `levels` (each but the deepest holding the next under `step`), indexed by path in
 * one walk of their object literals: a unit a member.
 */
function leavesOf(walk: Consumers, levels: readonly PlaceId[], step: string): Leaves {
  const work = walk.pass.program.work;
  const root: Leaves = { next: new Map(), values: [], opaque: false, ambiguous: false };
  for (const [depth, level] of levels.entries()) {
    const stack: { readonly literal: PlaceId; readonly node: Leaves }[] = [
      { literal: level, node: root },
    ];
    while (stack.length > 0) {
      const { literal, node } = stack.pop()!;
      for (const [child, values] of childrenOf(walk, literal) ?? []) {
        if (node === root && child === step) continue;
        work.charge("checks");
        let below = node.next.get(child);
        if (below === undefined)
          node.next.set(
            child,
            (below = { next: new Map(), values: [], opaque: false, ambiguous: false }),
          );
        if (values.length !== 1) {
          below.ambiguous = true;
          continue;
        }
        const value = values[0]!;
        below.values.push({ depth, value });
        if (literalOf(walk, value) === "objectLiteral") stack.push({ literal: value, node: below });
        else below.opaque = true;
      }
    }
  }
  return root;
}

/**
 * A binding with one stepped copy (rule 1 of the construction): an unwritten `let` whose only writes are its
 * object-literal initializer and one live whole store, on a loop, of a named property of its own read.
 */
function steppedOf(walk: Consumers, root: PlaceId): Stepped | null {
  let memo = stepped.get(walk);
  if (memo === undefined) stepped.set(walk, (memo = new Map()));
  const known = memo.get(root);
  if (known !== undefined) return known;
  const made = makeStepped(walk, root);
  memo.set(root, made);
  return made;
}

function makeStepped(walk: Consumers, root: PlaceId): Stepped | null {
  const { program, lists } = walk.pass;
  program.work.charge("checks");
  const kind = program.place(root).kind;
  if (kind.kind !== "binding" || kind.declared !== "let" || kind.written !== null) return null;
  const index = indexOf(walk);
  const defs = index.defs.get(root) ?? [];
  if (defs.length !== 2) return null;
  const initializer = defs.find((d) => d.how === "initializer");
  const copy = defs.find((d) => d !== initializer);
  if (initializer === undefined || copy === undefined) return null;
  const whole = (d: Definition): boolean => d.kind === "whole" && !d.weak && d.path.length === 0;
  if (!whole(initializer) || !whole(copy) || copy.how !== "assignment") return null;
  // (live: admission keeps it and the flow reaches it; a copy in `repeat 0` or `while false` passes no value)
  if (!lists.live(copy) || !program.live(copy.node) || copy.node.loops.length === 0) return null;
  if (initializer.value === undefined || literalOf(walk, initializer.value) !== "objectLiteral")
    return null;
  const projection = copy.value === undefined ? undefined : program.projOf.get(copy.value);
  if (projection === undefined || !named(projection.step)) return null;
  if (program.occurrenceOf.get(projection.owner) !== root) return null;
  // (the initializer's literals along the copy's step: where one holds another value there, its levels are unknown)
  let spine: PlaceId[] | null = [initializer.value];
  for (;;) {
    program.work.charge("checks");
    const values = childrenOf(walk, spine.at(-1)!)?.get(projection.step.stored);
    if (values === undefined) break;
    if (values.length !== 1 || literalOf(walk, values[0]!) !== "objectLiteral") {
      spine = null;
      break;
    }
    spine.push(values[0]!);
  }
  const leaves = spine === null ? null : leavesOf(walk, spine, projection.step.stored);
  const observed: Observed = { next: new Map(), end: false };
  for (const at of index.occurrences.get(root) ?? []) observe(walk, index, at, observed);
  return { initializer, copy, step: projection.step.stored, leaves, observed };
}

/** Whether a read selects a path above, at or below `path`: one walk of the reads' trie along it. */
function overlaps(observed: Observed, path: readonly string[]): boolean {
  let node: Observed | undefined = observed;
  for (const step of path) {
    if (node.end) return true;
    node = node.next.get(step);
    if (node === undefined) return false;
  }
  return true;
}

/** Records the store at `site`'s waiver of `path` for the warnings it made there with `obligations`. */
export function waive(
  walk: Consumers,
  site: SourceSite,
  path: readonly string[],
  obligations: readonly Obligation[],
): void {
  const key = siteKey(site);
  let waiver = walk.waivers.get(key);
  if (waiver === undefined) walk.waivers.set(key, (waiver = { paths: new Map() }));
  const text = JSON.stringify(path);
  let entry = waiver.paths.get(text);
  if (entry === undefined) waiver.paths.set(text, (entry = { path, obligations: new Set() }));
  for (const obligation of obligations) entry.obligations.add(obligation);
}

/**
 * Whether the warnings of whole store `d` into its place `root` at `pathOf()` below it, of `offending` kinds against
 * the decision that `decider` decided and `fitsAny` admits, owe no check at the copy: the other kind reaches the path
 * only through the cycle (rule 1) and nothing reads or relays the path (rule 2), so no run meets it unchecked.
 */
export function steppedPathUnused(
  walk: Consumers,
  d: Definition,
  root: PlaceId,
  pathOf: () => readonly string[],
  offending: readonly Item[],
  fitsAny: (item: Item) => boolean,
  decider: Definition | null,
): boolean {
  // (a store that is no whole copy on a loop of a projection asks for no index of the program)
  if (
    d.how !== "assignment" ||
    d.kind !== "whole" ||
    d.path.length > 0 ||
    d.node.loops.length === 0
  )
    return false;
  if (offending.length === 0 || d.value === undefined || !walk.pass.program.projOf.has(d.value))
    return false;
  const work = walk.pass.program.work;
  work.charge("checks");
  const found = steppedOf(walk, root);
  if (found === null || found.copy !== d || found.leaves === null) return false;
  const path = pathOf();
  if (!path.every(namedKey)) return false;
  if (decider !== found.initializer || path[0] === found.step) return false;
  if (walk.admission.atCopy(root, path)) return false;
  // (rule 2: every read of the binding selects a path apart from this one, neither above it nor below)
  work.charge("checks", path.length);
  if (overlaps(found.observed, path)) return false;
  // (rule 1: each level's value at the path is a scalar literal no operation makes, or absent, and no level holds a
  // value other than an object literal above it; the initializer's own settles the kind, one level down one fits it,
  // and every offending kind is such a literal's of another kind two or more levels down, so it arrives only after an
  // earlier round of the loop; a computed value, however constant, is no such literal)
  let node: Leaves | undefined = found.leaves;
  for (const [at, step] of path.entries()) {
    node = node.next.get(step);
    if (node === undefined || node.ambiguous || (at < path.length - 1 && node.opaque)) return false;
  }
  if (node.values[0]?.depth !== 0) return false;
  const brought = new Set<ItemTag>();
  for (const { depth, value } of node.values) {
    const literal = literalOf(walk, value);
    if (literal === null || !SCALAR_LITERALS.has(literal) || walk.pass.program.opOf.has(value))
      return false;
    for (const item of walk.valueRun(value, found.initializer.node, [])) {
      work.charge("checks");
      if (item.cert !== "def") return false;
      const fitting = fitsAny(item);
      if (depth < 2 && !fitting) return false;
      if (!fitting) brought.add(item.tag);
    }
  }
  return offending.every((item) => brought.has(item.tag));
}

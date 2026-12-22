import type { Expression, LetStatement } from "../../../../ast.js";
import { unwrap } from "../../../../expression-children.js";
import type { TypeCheckPlan } from "../../../../plan/model.js";
import type { PlaceId } from "../../../graph.js";
import { CARRIED, ORDERED } from "../../check-result/literal-cell-forms.js";
import type { SliceIndex } from "../../check-result/slice-index.js";
import { keptKey } from "../../definitions.js";
import { walkedMentions } from "../../narrowing/mentions.js";
import {
  placeAt,
  siteKey,
  type CoreProgram,
  type ReservedRead,
  type ReserveRequest,
} from "../../program.js";
import { propertyStep } from "../../projection-steps.js";
import { fitDescriptors, type Descriptor } from "./cell.js";

/** A reserved cell: the kind its literal fits there, and, where it holds the host's value, its check and the host's name. */
export interface ReservedCell {
  readonly kind: "integer" | "number";
  readonly check: TypeCheckPlan | null;
  readonly host: string | null;
}

/** What `reserveCells` decided, and what that decision relies on. */
export interface Reservations {
  /** Each reserved cell's store, by its index among the program's constraints, with what its value reads as there. */
  readonly stores: ReadonlyMap<number, ReservedRead>;
  /** Each reserved cell by its cell's site key, under the key of a literal holding it and the path below (`keyOf`). */
  readonly cells: ReadonlyMap<string, ReadonlyMap<string, ReservedCell>>;
  /** The roots tests may name, where they were walked (`walkedMentions`), for the pass to keep. */
  readonly mentioned: ReadonlySet<PlaceId> | null;
}

export const NO_RESERVATIONS: Reservations = {
  stores: new Map(),
  cells: new Map(),
  mentioned: null,
};

/** The cells that are no number whatever the script does: a literal's cell of these is never reserved. */
const NO_NUMBER: ReadonlySet<Expression["kind"]> = new Set([
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
]);

/** Whether `literal`'s value goes to an element read alone: the object of an index read, parentheses aside. */
function selected(index: SliceIndex, literal: Expression): boolean {
  let parent = index.parentOf(literal);
  while (parent?.kind === "parenthesizedExpression") parent = index.parentOf(parent);
  return parent?.kind === "indexExpression" && unwrap(parent.object) === literal;
}

/**
 * Whether the program may hold a literal `reserveCells` reserves: some file reads a host value, and some list or dict
 * literal is selected at once or stands as an untyped `let`'s start value. Read from the syntax index before the program's
 * constraints are scanned.
 */
export function mayReserve(index: SliceIndex, globals: ReadonlySet<string>): boolean {
  if (!index.reads.some((read) => globals.has(read.name))) return false;
  return [...index.lists, ...index.dicts].some((literal) => {
    if (selected(index, literal)) return true;
    const store = index.storeOf(literal);
    return (
      store?.kind === "letStatement" &&
      store.typeAnnotation === null &&
      unwrap(store.initializer) === literal
    );
  });
}

/**
 * The index's request for `reserveCells` (`CoreProgram.index`): guard P's facts from the syntax index, and the run,
 * whose decision goes to `decided`.
 */
export function reserveRequest(
  program: CoreProgram,
  index: SliceIndex,
  settledLater: () => readonly PlaceId[],
  decided: (reserved: Reservations) => void,
): ReserveRequest {
  return {
    namesHost: (site) => {
      const at = index.findExpressionAt(site);
      const held = at === undefined ? undefined : unwrap(at);
      return held?.kind === "identifier" && program.globals.has(held.name);
    },
    run: (keep) => {
      const reserved = reserveCells(program, index, settledLater);
      if (keep) decided(reserved);
      return reserved.stores;
    },
  };
}

/**
 * #4551 (V30 §12): the cells checked where their literal is built, chosen before any pass: a list or dict that only
 * element reads take, directly or through an unwritten untyped `let`, with cells along one path, each the host's value
 * alone or a written number, none an identity call (#3856), one numeric kind. A literal with any other cell keeps the
 * base's answer (ruling 140490).
 */
function reserveCells(
  program: CoreProgram,
  index: SliceIndex,
  /** The targets a pass's admission settles (`selectingStores`), whose roots stay unknown before it. */
  settledLater: () => readonly PlaceId[],
): Reservations {
  const work = program.work;
  work.charge("indexSteps");
  const written = program.identity.request.options.written;
  if (written === undefined) return NO_RESERVATIONS;
  const id = (e: Expression): PlaceId => placeAt(program, index.fileOf(e), unwrap(e).span) ?? -1;
  const binding = (e: Expression): PlaceId => program.occurrenceOf.get(id(e)) ?? -1;
  // (each untyped `let` no code writes, by its binding, and its start value when that is a literal)
  const inits = new Map<PlaceId, LetStatement>();
  const fresh = new Map<Expression, PlaceId>();
  // (each value stored into a cell, with its store's index)
  const cellStores = new Map<PlaceId, number>();
  work.charge("indexSteps", program.constraints.length);
  for (const [at, c] of program.constraints.entries()) {
    if (c.kind !== "store") continue;
    if (program.cellOwner.has(c.into)) cellStores.set(c.value, at);
    if (c.how !== "initializer") continue;
    const site = program.places[c.value]?.site;
    const e = site === undefined || site === null ? undefined : index.findExpressionAt(site);
    const s = e === undefined ? undefined : index.storeOf(e);
    if (
      s?.kind !== "letStatement" ||
      s.typeAnnotation !== null ||
      unwrap(s.initializer) !== e ||
      written.lets.has(s) ||
      program.writes.has(c.into)
    )
      continue;
    inits.set(c.into, s);
    fresh.set(e, c.into);
  }
  // (what a pass decides later: the roots a test may name, and the places a selecting store or an identity call leaves
  // unknown; walked once, at the first read of a host value)
  let facts:
    | { readonly mentioned: ReadonlySet<PlaceId>; readonly uncertain: ReadonlySet<PlaceId> }
    | undefined;
  const known = (): NonNullable<typeof facts> => {
    if (facts !== undefined) return facts;
    work.charge("indexSteps");
    const mentioned = walkedMentions({ program });
    const uncertain = new Set<PlaceId>();
    for (const into of settledLater()) {
      const { root } = program.targetRoot(into, true);
      uncertain.add(program.occurrenceOf.get(root) ?? root);
    }
    if (program.identity.calls)
      for (const e of index.expressions) {
        work.charge("indexSteps");
        if (
          e.kind === "parenthesizedExpression" &&
          program.identity.sourceOf(e).kind === "callExpression"
        )
          uncertain.add(id(e));
      }
    return (facts = { mentioned, uncertain });
  };
  /** Whether `e` is, through its parentheses, an identity call the view reads as its argument: a peer #3856 owns. */
  const substituted = (e: Expression): boolean => {
    work.charge("indexSteps");
    for (let at = e; at.kind === "parenthesizedExpression"; at = at.expression) {
      work.charge("indexSteps");
      if (program.identity.calls && program.identity.sourceOf(at).kind === "callExpression")
        return true;
    }
    return false;
  };
  /**
   * The name of the host value `e` holds alone: a read of it, or of an untyped `let` read once whose start value is one,
   * where no test may name either and nothing the script writes stores into the host's binding.
   */
  const origin = (e: Expression): string | null => {
    work.charge("indexSteps");
    if (e.kind !== "identifier") return null;
    const b = binding(e);
    const s = inits.get(b);
    const source =
      s !== undefined && program.consumersOf.get(b)?.length === 1 ? unwrap(s.initializer) : e;
    if (source.kind !== "identifier" || !program.globals.has(source.name)) return null;
    const { mentioned, uncertain } = known();
    if (mentioned.has(b) || uncertain.has(id(e)) || uncertain.has(id(source))) return null;
    const held = binding(source);
    return program.isHost(held) && !program.writes.has(held) && !mentioned.has(held)
      ? source.name
      : null;
  };
  /** Whether each read of the `let` that holds `literal` is an element read. */
  const kept = (literal: Expression): boolean => {
    const b = fresh.get(literal);
    if (b === undefined) return false;
    const uses = program.consumersOf.get(b) ?? [];
    work.charge("indexSteps", uses.length);
    return (
      uses.length > 0 &&
      uses.every((use) => {
        if (use.kind !== "read") return false;
        const site = program.places[use.occurrence]?.site;
        const read = site === undefined || site === null ? undefined : index.findExpressionAt(site);
        return read !== undefined && selected(index, read);
      })
    );
  };
  const describe = (e: Expression, host: boolean): Descriptor | null => {
    work.charge("indexSteps");
    const value = id(e);
    const site = program.places[value]?.site ?? null;
    const uses = program.consumersOf.get(value);
    if (
      site === null ||
      !cellStores.has(value) ||
      uses?.length !== 1 ||
      uses[0]?.kind !== "store" ||
      !CARRIED.has(e.kind) ||
      !ORDERED.has(e.kind)
    )
      return null;
    const base = { value, site, own: false, nullable: false, term: null };
    if (host) return { ...base, host: true, tags: [] };
    // (a peer neither outside nor a written number keeps its literal's base answer: where a selection beside it goes
    // next is no question a reservation can answer before a pass, ruling 140490)
    return e.kind === "numberLiteral" ? { ...base, host: false, tags: [e.numericType] } : null;
  };
  const stores = new Map<number, ReservedRead>();
  const cells = new Map<string, Map<string, ReservedCell>>();
  const claimed = new Set<Expression>();
  for (const top of [...index.lists, ...index.dicts]) {
    work.charge("indexSteps");
    if (!selected(index, top) && !kept(top)) continue;
    // (the steps of the cells' one path, and the literal holding each cell: the top one, or the innermost nested one)
    const steps = ["element"];
    const raw = top.kind === "listLiteral" ? top.elements : top.entries.map((e) => e.value);
    if (raw.some(substituted)) continue;
    let level = raw.map((e) => unwrap(e));
    let holders: readonly Expression[] = level.map(() => top);
    for (;;) {
      work.charge("checks", level.length);
      const first = level[0];
      if (first === undefined || (first.kind !== "listLiteral" && first.kind !== "objectLiteral"))
        break;
      const name = first.kind === "objectLiteral" ? first.properties[0]?.name.name : undefined;
      const inner: Expression[] = [];
      for (const e of level)
        if (first.kind === "listLiteral" && e.kind === "listLiteral" && e.elements.length === 1)
          inner.push(e.elements[0]!);
        else if (
          first.kind === "objectLiteral" &&
          e.kind === "objectLiteral" &&
          e.properties.length === 1 &&
          e.properties[0]!.name.name === name
        )
          inner.push(e.properties[0]!.value);
      if (inner.length !== level.length || inner.some(substituted)) {
        level = [];
        break;
      }
      steps.push(name === undefined ? "element" : propertyStep(name));
      holders = level;
      level = inner.map((e) => unwrap(e));
    }
    const leaves = level;
    // (cells that are all numbers written there already state their literal's type, and a text, a truth value or
    // `null` is no number: nothing to reserve)
    if (
      leaves.every((e) => e.kind === "numberLiteral") ||
      leaves.some((e) => claimed.has(e) || NO_NUMBER.has(e.kind))
    )
      continue;
    const named = leaves.map(origin);
    // (a literal with no outside value of its own has no cell to check)
    if (named.every((name) => name === null)) continue;
    const ds = leaves.map((e, i) => describe(e, named[i] !== null));
    if (!ds.every((d): d is Descriptor => d !== null)) continue;
    const fit = fitDescriptors(work, ds);
    if (fit.kind !== "fit" || fit.nullable || fit.decided === null) continue;
    const tags = fit.decided ?? fit.tags;
    const kind = tags[0];
    if (tags.length !== 1 || (kind !== "number" && kind !== "integer")) continue;
    for (const [i, cell] of leaves.entries()) {
      work.charge("indexSteps", steps.length);
      claimed.add(cell);
      const d = ds[i]!;
      const host = named[i]!;
      // (an outside value in a literal of numbers reads as a whole number written beside a fraction reads, ruling
      // 138457 and #7619; a written number as the kind)
      stores.set(
        cellStores.get(d.value)!,
        host !== null && kind === "number" ? "integer|number" : kind,
      );
      const reserved: ReservedCell = {
        kind,
        check: host === null ? null : { type: { kind }, place: "this literal cell" },
        host,
      };
      const site = siteKey({
        file: index.fileOf(cell),
        start: cell.span.start.offset,
        end: cell.span.end.offset,
      });
      // (the literal holding the cell names it at its own step, as `reservedCells` asks it)
      const key = keptKey(program.work, id(holders[i]!), [steps[steps.length - 1]!]);
      let below = cells.get(key);
      if (below === undefined) cells.set(key, (below = new Map()));
      below.set(site, reserved);
    }
  }
  return { stores, cells, mentioned: facts?.mentioned ?? null };
}

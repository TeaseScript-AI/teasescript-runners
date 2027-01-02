/** What comes out of a step, by what goes into it. Whoever works out kinds asks this, and nobody else says it. */
import { fitting, isChoice, type Type } from "./fitting.js";
import type { Each, List, Literal, Put, Step, StepOf, Sum } from "./graph.js";
import type { Kinds, KindTable } from "./kinds.js";

function literalKind({ value }: Literal, table: KindTable): Kinds {
  if (value === null) return table.of("null");
  if (typeof value === "number") return table.of(Number.isInteger(value) ? "integer" : "fraction");
  return table.of(typeof value === "string" ? "string" : "boolean");
}

const MOMENTS = ["date", "time", "datetime", "absoluteDateTime"] as const;
const LENGTHS = ["duration", "calendarDuration", "angle"] as const;
/** Where one side is not known, the other one tells of which kind the sum is. */
function sumOf({ operator }: Sum, left: Kinds, right: Kinds): Kinds {
  const { table } = left;
  const all = left.or(right).drop("null");
  // (with dates and lengths nobody works out here what comes of it)
  if (all.has(...MOMENTS, ...LENGTHS)) {
    const isLength = all === table.of("duration") && (operator === "+" || operator === "-");
    return isLength ? all : table.of("unknown");
  }
  if (all.collections.length > 0 && operator === "+") return all.lists;
  if (all.has("unknown")) return table.of("unknown");
  if (operator === "/") return all.isEmpty ? all : table.of("calculated");
  if (operator === "+" && all.has("string")) return table.of("string");
  if (operator === "+" && all.isOpen && !all.hasNumber) return all.only("unknown", "outside");
  if (all.isOpen || all.has("fraction", "calculated")) return table.of("calculated");
  const isWhole = all.has("integer") || (operator === "-" && !all.isEmpty);
  return isWhole && all.collections.length === 0 ? table.of("integer") : table.none;
}
/** What a round of a `for` takes out: the items, or the keys of a dict. */
export const eachOf = ({ takes }: Each, kinds: Kinds): Kinds =>
  takes === "keys" && kinds.hasShape("dict") ? kinds.table.of("string") : kinds.items;

/** The kind of a collection into which these items go, so many steps deep. */
// DEPTH: how many steps the text goes into a collection.
export function putInto(kinds: Kinds, depth: number, items: Kinds): Kinds {
  return kinds.collections.reduce((all, { shape, items: own }) => {
    const inside = depth === 1 ? items : own.or(putInto(own, depth - 1, items));
    return all.or(inside.in(shape));
  }, kinds.table.none);
}
/** What goes in with a `put`: with `addAll`, the items of a collection. */
export const goesInWith = ({ how }: Put, kinds: Kinds): Kinds =>
  how === "addAll" ? kinds.items : kinds;

/**
 * What the cells of a written collection hold together: what fits the type that is written for them, or else the first
 * one (ADR 0044, rule 7). `into` is what stands where it goes.
 */
export function cellsTogether(list: List, cells: readonly Kinds[], into: Kinds): Kinds {
  const type = typeOfCells(list, cells, into);
  return cells.reduce((all, kinds) => all.or(fitting(kinds, type)), into.table.none);
}
function typeOfCells(list: List, cells: readonly Kinds[], into: Kinds): Type {
  // (a written choice goes along with a copy of the variable that it was written for)
  const copied = into.collections.map(({ items }) => items).filter(isChoice);
  const [first, ...others] = [...itemsWrittenFor(list), ...copied].map((kinds): Type => ({
    kinds,
    isWritten: true,
  }));
  if (first !== undefined) {
    const fits = (type: Type): boolean => cells.every((kinds) => fitting(kinds, type) === kinds);
    return [first, ...others].find(fits) ?? first;
  }
  return { kinds: cells.find(({ says }) => says) ?? into.table.none, isWritten: false };
}
/** What is written for the items of this list, by the place that it goes straight into: one for each list in a union. */
// DEPTH: a list literal in another one, which the parser bounds.
function itemsWrittenFor({ goesInto }: List): readonly Kinds[] {
  return goesInto === null ? [] : itemsWrittenIn(goesInto);
}
const itemsIn = (kinds: Kinds | undefined): readonly Kinds[] =>
  kinds?.collections.map(({ items }) => items) ?? [];
function itemsWrittenIn(place: NonNullable<List["goesInto"]>): readonly Kinds[] {
  switch (place.kind) {
    case "store":
    case "parameter":
      return itemsIn(place.variable.written?.kinds);
    case "return":
      return itemsIn(place.body.writtenResult?.kinds);
    case "list":
      return itemsWrittenFor(place).flatMap(itemsIn);
    case "put": {
      const written = place.variable?.written?.kinds;
      let all = written === undefined ? [] : [written];
      for (let i = 0; i < place.depth; i += 1) all = all.flatMap(itemsIn);
      return all.flatMap(itemsIn);
    }
  }
}
/** The steps whose value hangs on nothing but the values that they take. */
export type PlainStep = StepOf<
  | "literal"
  | "text"
  | "host"
  | "handle"
  | "compare"
  | "nullTest"
  | "same"
  | "kindTest"
  | "anyOf"
  | "logic"
  | "range"
  | "ask"
  | "known"
  | "sum"
  | "either"
  | "part"
>;
/** What such a step gives, where `of` says what each value that it takes may be. */
export function givenBy(step: PlainStep, of: (step: Step) => Kinds, table: KindTable): Kinds {
  switch (step.kind) {
    case "literal":
      return literalKind(step, table);
    case "text":
      return table.of("string");
    case "host":
      return table.of("outside");
    case "handle":
      return table.of(step.side);
    case "compare":
    case "nullTest":
    case "same":
    case "kindTest":
    case "anyOf":
    case "logic":
      return table.of("boolean");
    case "range":
      return table.of("integer").in("list");
    case "ask":
    case "known":
      return step.row.gives(step.inputs.map(of), table);
    case "sum":
      return sumOf(step, of(step.left), of(step.right));
    case "either": {
      const kinds = of(step.of);
      return kinds.isEmpty ? kinds : kinds.drop("null").or(of(step.other));
    }
    case "part": {
      const { items } = of(step.of);
      const nothing = table.of("null");
      if (step.other !== null)
        return items.or(step.other.value === null ? nothing : of(step.other.value));
      // (behind a test an item that is not there counts as `null`)
      return step.isTested && !items.isEmpty ? items.or(nothing) : items;
    }
  }
}

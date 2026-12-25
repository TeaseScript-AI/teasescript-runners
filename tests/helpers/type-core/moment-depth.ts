import type { PlaceId } from "../../../src/type-inference/graph.js";
import { Expressions } from "../../../src/type-inference/core/moments/expressions.js";
import {
  COLLECTIONS,
  DEEPEST,
  GROWN,
  UNTYPED,
  type Value,
  Values,
} from "../../../src/type-inference/core/moments/values.js";
import type { Held } from "../../../src/type-inference/core/moments/maps.js";
import { PLACES, Places } from "../../../src/type-inference/core/moments/places.js";
import { Records, type Stores } from "../../../src/type-inference/core/moments/records.js";

/*
 * What every walk's end rests on ("Growth" in the README of `moments/`), held to a walk: no method of `Values`, a later one
 * too, makes a value deeper but by a `Part`; no more levels stand in a row unsigned, and no place has a longer way down,
 * than the script writes; and no expression waits for its own value, the one thing that is replaced and not joined.
 */

/** The methods that put a part one level below another value; what they take there is a `Part`, which `put` alone makes. */
const PUTS_BELOW: ReadonlySet<string> = new Set(["of", "with", "added", "replaced", "property"]);

type Made = object | string | number | boolean | null | undefined;
type Method = (this: Values, ...given: readonly unknown[]) => Made;

const isHeld = (given: unknown): given is Held =>
  typeof given === "object" && given !== null && "depth" in given;
const isValue = (given: unknown): given is Value => isHeld(given) && "kinds" in given;

/** How deep a method may make its result by one thing it is given. */
function depthOf(given: unknown, below: number): number {
  if (isHeld(given)) return given.depth + below;
  if (typeof given !== "object" || given === null || !("element" in given)) return 0;
  return isHeld(given.element) ? given.element.depth + 1 : 0;
}

/** The most levels that one literal, written type or path of the script has. */
function writtenLevels(source: string): number {
  const code = source.replaceAll(/"(?:[^"\\]|\\.)*"/g, '""');
  let open: boolean[] = [];
  let nest = 0;
  for (const [at, sign] of [...code].entries()) {
    if (sign === "[" || sign === "(") open.push(true);
    else if (sign === "{") open.push(/^\{\s*(?:\}|[\w"]+\??\s*:)/.test(code.slice(at, at + 80)));
    else if (sign === "]" || sign === ")" || sign === "}") open = open.slice(0, -1);
    nest = Math.max(nest, open.filter(Boolean).length);
  }
  const paths = code.split(/\s+/).map((word) => word.replaceAll(/[^.[]/g, "").length);
  return nest + Math.max(...paths);
}

/** What of a value the checks ask, worked out once for each. */
class Shapes {
  readonly #empties = new Map<Value, number>();
  readonly #rows = new Map<Value, { readonly top: number; readonly most: number }>();

  #below(values: Values, { element, parts, cells }: Value): Value[] {
    const named = [...values.trees.entries(parts), ...values.trees.entries(cells)];
    return [...(element === null ? [] : [element]), ...named.map(([, part]) => part)];
  }

  /** How many levels down the deepest collection stands that has no elements; 0 where none does. */
  public emptyAt(values: Values, value: Value): number {
    let at = this.#empties.get(value);
    if (at === undefined) {
      const below = this.#below(values, value).map((part) => this.emptyAt(values, part));
      const empty =
        (value.kinds & COLLECTIONS) !== 0 && value.element === null && (value.marks & GROWN) === 0;
      at = Math.max(empty ? 1 : 0, ...below.map((levels) => (levels === 0 ? 0 : levels + 1)));
      this.#empties.set(value, at);
    }
    return at;
  }

  /** How many levels stand in a row that no store signed: from the top, and at most. A value with nothing in it is none. */
  public unsigned(values: Values, value: Value): { readonly top: number; readonly most: number } {
    let row = this.#rows.get(value);
    if (row === undefined) {
      const below = this.#below(values, value);
      const rows = below.map((part) => ({ part, ...this.unsigned(values, part) }));
      const top =
        below.length === 0
          ? 0
          : 1 + Math.max(...rows.map((each) => (each.part.by === null ? each.top : 0)));
      row = { top, most: Math.max(top, ...rows.map((each) => each.most)) };
      this.#rows.set(value, row);
    }
    return row;
  }
}

/** Whether one of these numbers is a place's. */
const holdsPlace = (steps: Stores | null): boolean =>
  steps !== null &&
  ((steps.value !== null && steps.key > PLACES) || holdsPlace(steps.low) || holdsPlace(steps.high));

/** Watches how places are named, with `written` levels in the script; gives what ends it. */
function watchPlaces(found: Set<string>, written: number): () => void {
  /** How many levels down from its root each place stands, or from its last step where that is named by the root alone. */
  const ways = new Map<number, number>();
  const { below, signed, record } = Object.getOwnPropertyDescriptors(Places.prototype);
  const { add } = Object.getOwnPropertyDescriptors(Records.prototype);
  Places.prototype.below = function (place, part) {
    const made = below.value!.call(this, place, part);
    const way = (ways.get(place) ?? 0) + 1;
    ways.set(made, way);
    if (way > written) found.add("a place is named by a longer way down than the script writes");
    return made;
  };
  Places.prototype.signed = function (place, steps) {
    if (holdsPlace(steps)) found.add("a place is named by another one");
    const made = signed.value!.call(this, place, steps);
    ways.set(made, ways.get(this.rootOf(place)) ?? 0);
    return made;
  };
  Places.prototype.record = function (steps) {
    if (holdsPlace(steps)) found.add("what steps put in is named by a place");
    return record.value!.call(this, steps);
  };
  Records.prototype.add = function (by, value) {
    if ((ways.get(by.key) ?? 0) + value.depth > DEEPEST)
      found.add("a place holds more levels than are left where it stands");
    add.value!.call(this, by, value);
  };
  return () => {
    Object.defineProperties(Places.prototype, { below, signed, record });
    Object.defineProperties(Records.prototype, { add });
  };
}

/** Watches which expression's value asks for which, as an operand or a receiver; gives what ends it, and finds a ring. */
function watchAsks(found: Set<string>): () => void {
  const asks = new Map<PlaceId, Set<PlaceId>>();
  const { valueOf } = Object.getOwnPropertyDescriptors(Expressions.prototype);
  Expressions.prototype.valueOf = function (value, here) {
    const asked = asks.get(value) ?? new Set();
    asks.set(value, asked);
    const noted =
      (read: (each: PlaceId) => Value) =>
      (each: PlaceId): Value => {
        asked.add(each);
        return read(each);
      };
    const { operand, receiver } = here;
    const watched = { ...here, operand: noted(operand), receiver: noted(receiver) };
    return valueOf.value!.call(this, value, watched);
  };
  return () => {
    Object.defineProperties(Expressions.prototype, { valueOf });
    // (what asks for nothing that is left waits for nothing: what stays is in a ring, or asks for one)
    let before: number;
    do {
      before = asks.size;
      for (const [value, asked] of asks)
        if (![...asked].some((each) => asks.has(each))) asks.delete(value);
    } while (asks.size < before);
    if (asks.size > 0) found.add("an expression waits for its own value");
  };
}

/** The methods that made a value deeper than they may while `walk` ran, over a script of these sources; each once. */
export function deepened(sources: readonly string[], walk: () => void): string[] {
  const written = Math.max(...sources.map(writtenLevels));
  const found = new Set<string>();
  const shapes = new Shapes();
  const unwatched = watchPlaces(found, written);
  const settled = watchAsks(found);
  /** What the calls that run have read of what the stores ever put in: that stands below a grown part it was given. */
  const reads: number[] = [];
  const own = new Map<string, PropertyDescriptor>();
  for (const name of Object.getOwnPropertyNames(Values.prototype)) {
    const descriptor = Object.getOwnPropertyDescriptor(Values.prototype, name)!;
    if (typeof descriptor.value !== "function" || name === "constructor") continue;
    own.set(name, descriptor);
    const method: Method = descriptor.value;
    const watched: Method = function (...given) {
      reads.push(0);
      const made = method.call(this, ...given);
      const read = reads.pop()!;
      if (!isHeld(made)) return made;
      // (`evened` reads a list by itself)
      const [first, type = first] = name === "evened" ? given.slice(0, 1) : given;
      // (a part with a note of a type is read by it: that may fill an empty collection, as `widened` does)
      const noted = isValue(first) && (first.as !== null || (first.marks & UNTYPED) !== 0);
      const reader = name === "whole" || name === "opened";
      if (reader && isValue(first) && (noted || (first.marks & GROWN) !== 0))
        reads.forEach((each, at) => (reads[at] = Math.max(each, made.depth)));
      else {
        const below = PUTS_BELOW.has(name) ? 1 : 0;
        let most = Math.max(1, read, ...given.map((each, at) => depthOf(each, at && below)));
        if ((name === "widened" || name === "evened") && isValue(first) && isValue(type)) {
          // (a read may fill an empty collection by the place's type, and nothing else)
          const empty = shapes.emptyAt(this, first);
          most = Math.max(first.depth, empty && Math.max(type.depth, empty + Math.max(read, 1)));
        }
        if (made.depth > most) found.add(`${name} made a value deeper than it was given`);
      }
      if (isValue(made) && shapes.unsigned(this, made).most > written)
        found.add("more levels stand in a row without a store than the script writes");
      return made;
    };
    Object.defineProperty(Values.prototype, name, { ...descriptor, value: watched });
  }
  try {
    walk();
  } finally {
    unwatched();
    settled();
    for (const [name, descriptor] of own) Object.defineProperty(Values.prototype, name, descriptor);
  }
  return [...found];
}

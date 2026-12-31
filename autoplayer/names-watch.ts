// A watch on names: over all plays of a script it keeps which names the script put into the save, into a dict and into an
// object, and which it asked for where nothing was. A name of the second kind and not of the first is one that no play
// ever held: every play goes the way of "not there", with no crash and no other sign (#9439).
//
// It works nothing out: that a name is not there, that a default is owed and what a save holds are the engine's answers.
import { looksMisspelled, NameIndex } from "../src/nearest-name.js";
import type { GeneratedLibrary } from "../src/runtime/entries/library.js";
import { NativeSet } from "../src/runtime/native/values/native-set.js";
import {
  NativeDict,
  NativeObject,
  type NativeValue,
} from "../src/runtime/native/values/native-value.js";
import type { Reading } from "./readings.js";

/** What holds a name. No speaker: the compiler refuses a name that no line gives to one. */
const HOLDERS = ["save", "dict", "object"] as const;
type Holder = (typeof HOLDERS)[number];

const eachHolder = <T>(make: (holder: Holder) => T): Record<Holder, T> => ({
  save: make("save"),
  dict: make("dict"),
  object: make("object"),
});

/**
 * So many names it keeps of each holder, and so long ones: a script can work out names without end. A name that is
 * asked for is dropped where it cannot be told whether it was there, and never the other way round.
 */
const MOST_HELD = 5_000;
const MOST_ASKED = 1_000;
const LONGEST = 200;
/** For so many names, those asked for most, it looks for one that looks like it: each costs a look at all held. */
const COMPARED = 100;

/** A name that a script asked for and that was not there: the lines that asked, and how often they did. */
interface Missed {
  readonly holder: Holder;
  readonly name: string;
  readonly at: readonly string[];
  readonly times: number;
}

/** What a run of GOD, all its plays together, saw of names. */
export interface Seen {
  /** Those that none of its plays held. */
  readonly never: readonly Missed[];
  readonly held: Readonly<Record<Holder, readonly string[]>>;
  /** Those whose `held` lacks names, since there were too many. */
  readonly full: readonly Holder[];
}

/** A name that none of several runs held; `by`: which of them asked for it, from 0. */
export interface NeverThere extends Missed {
  readonly by: readonly number[];
  /** The name that was there and looks like it, or `null`. */
  readonly near: string | null;
}

/** The names that `runs` asked for and that none of them held, and how many more one may have held unseen. */
export function neverThere(runs: readonly Seen[]): {
  readonly never: NeverThere[];
  readonly unsure: number;
} {
  const never: Omit<NeverThere, "near">[] = [];
  let unsure = 0;
  const held = eachHolder((holder) => new Set(runs.flatMap((run) => run.held[holder])));
  for (const holder of HOLDERS) {
    const asked = runs.map(
      (run) =>
        new Map(run.never.flatMap((each) => (each.holder === holder ? [[each.name, each]] : []))),
    );
    for (const name of new Set(asked.flatMap((names) => [...names.keys()]))) {
      if (held[holder].has(name)) continue;
      // A run that asked for it itself knows that it was not there, however much it held.
      if (runs.some(({ full }, run) => full.includes(holder) && !asked[run]!.has(name))) {
        unsure += 1;
        continue;
      }
      const by = asked.flatMap((names, run) => (names.has(name) ? [run] : []));
      const all = by.map((run) => asked[run]!.get(name)!);
      never.push({
        holder,
        name,
        at: [...new Set(all.flatMap(({ at }) => at))],
        times: all.reduce((sum, { times }) => sum + times, 0),
        by,
      });
    }
  }
  const known = eachHolder((holder) => new NameIndex(held[holder]));
  const near = ({ holder, name }: Pick<NeverThere, "holder" | "name">): string | null =>
    known[holder].nearest(name, (other) => looksMisspelled(name, other)) ?? null;
  return {
    never: never
      .sort((a, b) => b.times - a.times)
      .map((each, at) => ({ ...each, near: at < COMPARED ? near(each) : null })),
    unsure,
  };
}

export class NamesWatch {
  /** Set by whoever plays: whether it looks at all. */
  on = true;
  /** How many reads found nothing under their name, and of how many it could not keep the name. */
  looks = 0;
  lost = 0;
  readonly #isChanged: () => boolean;
  readonly #textAt: (place: number) => string;
  readonly #held = eachHolder(() => new Set<string>());
  readonly #full = new Set<Holder>();
  /** By name the places that asked, and how often. */
  readonly #asked = eachHolder(
    () => new Map<string, { readonly at: Set<number>; times: number }>(),
  );
  /** The places of the object literals that ran. */
  readonly #literals = new Set<number>();
  /** The places that read JSON, and whether any read there did without its default. */
  readonly #json = new Map<number, boolean>();

  /** `isChanged` tells whether GOD changed something from outside in this play; `textAt` gives the source at a place. */
  constructor(isChanged: () => boolean, textAt: (place: number) => string) {
    this.#isChanged = isChanged;
    this.#textAt = textAt;
  }

  // ---- What the program tells.

  /** The script put `name` there. */
  holds(holder: Holder, name: string): void {
    const held = this.#held[holder];
    if (held.has(name) || name.length > LONGEST) return;
    if (held.size < MOST_HELD) held.add(name);
    else this.#full.add(holder);
    this.#asked[holder].delete(name);
  }

  /** The read at `place` asked for `name`, and it was not there. */
  asks(holder: Holder, name: string, place: number): void {
    // The name itself can be one that GOD put there.
    if (this.#isChanged()) return;
    this.looks += 1;
    const [held, names] = [this.#held[holder], this.#asked[holder]];
    if (held.has(name)) return;
    let asked = names.get(name);
    if (asked === undefined) {
      if (this.#full.has(holder) || names.size >= MOST_ASKED || name.length > LONGEST) {
        this.lost += 1;
        return;
      }
      names.set(name, (asked = { at: new Set(), times: 0 }));
    }
    asked.at.add(place);
    asked.times += 1;
  }

  /** The object with these `names` was made at `place`, by the script or, for the arguments of its ask, by the compiler. */
  literal(place: number, names: readonly string[]): void {
    if (this.#literals.has(place)) return;
    this.#literals.add(place);
    // What the compiler makes stands where the ask does, which begins with a word.
    if (this.#textAt(place).startsWith("{")) for (const name of names) this.holds("object", name);
  }

  /** The script read something from outside. */
  reads({ word, place, key, value, isCompleted }: Reading): void {
    if (!this.on) return;
    if (word === "load") {
      if (value === undefined) this.asks("save", key, place);
      return;
    }
    if (value !== undefined) this.within(value);
    if (isCompleted || this.#isChanged()) return;
    this.#json.set(place, value !== undefined || this.#json.get(place) === true);
  }

  /** The names of `made` are there, where that is an object or a dict. */
  names(made: unknown): made is NativeDict | NativeObject {
    if (made instanceof NativeDict)
      for (const name of made.entries.keys()) this.holds("dict", name);
    else if (made instanceof NativeObject)
      for (const name of made.properties.keys()) this.holds("object", name);
    else return false;
    return true;
  }

  /** The names in `whole` and in its parts are there. */
  within(whole: NativeValue): void {
    const parts = [whole];
    for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
      if (this.names(part))
        for (const each of (part instanceof NativeDict ? part.entries : part.properties).values())
          parts.push(each);
      else if (Array.isArray(part) || part instanceof NativeSet)
        for (const each of part) parts.push(each);
    }
  }

  // ---- What the plays showed.

  /** All that it saw; `lineAt` gives `path:line` of a place. */
  seen(lineAt: (place: number) => string): Seen {
    const linesOf = (at: Iterable<number>): string[] => [...new Set([...at].map(lineAt))];
    return {
      never: HOLDERS.flatMap((holder) =>
        [...this.#asked[holder]].map(([name, { at, times }]) => ({
          holder,
          name,
          at: linesOf(at),
          times,
        })),
      ),
      held: eachHolder((holder) => [...this.#held[holder]]),
      full: [...this.#full],
    };
  }

  /** The places that read JSON and needed their default every time. */
  defaultedJson(): number[] {
    return [...this.#json].flatMap(([at, didWithout]) => (didWithout ? [] : [at]));
  }
}

/** `library`, of a session that is being made, with its names told to `names`: as in `watched`, the entries go into it. */
export function tellingNames(names: NamesWatch, library: GeneratedLibrary): GeneratedLibrary {
  const {
    object,
    dict,
    storeIndex,
    storageWrite,
    builtin,
    property,
    index,
    prepareProperty,
    prepareIndex,
    method,
  } = library;
  /** The read at `place` found no `name` in `value`; an empty list has no `first` either, but that is no name. */
  const lacks = (value: NativeValue, name: NativeValue, place: number): void => {
    if (typeof name !== "string") return;
    if (value instanceof NativeDict) names.asks("dict", name, place);
    else if (value instanceof NativeObject) names.asks("object", name, place);
  };
  return Object.assign(library, {
    object: (constant, place, values) => {
      names.literal(place, constant.names);
      return object(constant, place, values);
    },
    dict: (constant, place, entries) => {
      const made = dict(constant, place, entries);
      names.names(made);
      return made;
    },
    storeIndex: (constant, place, target, key, value) => {
      storeIndex(constant, place, target, key, value);
      if (typeof key === "string") names.holds("dict", key);
    },
    storageWrite: (constant, place, value, key) => {
      storageWrite(constant, place, value, key);
      // A `null` takes the key out of the save, as `delete` does.
      if (value !== null && typeof key === "string") names.holds("save", key);
    },
    builtin: (constant, place, args) => {
      const result = builtin(constant, place, args);
      // One such as `linearRegression` makes an object itself. One inside a list would be missed here; JSON is `reads`' own.
      names.names(result);
      return result;
    },
    property: (constant, place, value, handle) => {
      const result = property(constant, place, value, handle);
      if (result === undefined) lacks(value, constant.name, place);
      return result;
    },
    index: (constant, place, value, key, handle) => {
      const result = index(constant, place, value, key, handle);
      if (result === undefined) lacks(value, key, place);
      return result;
    },
    prepareProperty: (constant, place, target) => {
      const isThere = prepareProperty(constant, place, target);
      if (!isThere) lacks(target.preparing!.value, constant.name, place);
      return isThere;
    },
    prepareIndex: (constant, place, target, key) => {
      const isThere = prepareIndex(constant, place, target, key);
      if (!isThere) lacks(target.preparing!.value, key, place);
      return isThere;
    },
    method: (constant, place, receiver, args, handle) => {
      const result = method(constant, place, receiver, args, handle);
      if (!(receiver instanceof NativeDict)) return result;
      // With a default `get` gives whether that is owed too, and `contains` gives `false`.
      const isOwed = constant.defaulted === true && Array.isArray(result) && result[1] === true;
      if (isOwed || (constant.name === "contains" && result === false))
        lacks(receiver, args[0]!, place);
      return result;
    },
  } satisfies Partial<GeneratedLibrary>);
}

// A watch on what a script's places hold: at every store it takes the kind of what comes, and over all plays of a
// script it keeps which line brought which kind to which place. It only reads the sessions. See "Watches" in README.md.
import type { PlanControlFlow } from "../src/plan/control-flow.js";
import type { InstructionPlan, TypePlan } from "../src/plan/model.js";
import { describeType } from "../src/runtime/values/value-types.js";
import {
  familyOf,
  VALUE_KIND_NAMES,
  VALUE_KINDS,
  type ValueKind,
} from "../src/values/value-kinds.js";
import { NativeSet } from "../src/runtime/native/values/native-set.js";
import { NativeDict, type NativeValue } from "../src/runtime/native/values/native-value.js";
import { CallChains, SessionCalls } from "./call-chains.js";
import {
  type Filling,
  isWhole,
  kindsOf,
  NOWHERE,
  Origins,
  type Path,
  takesNull,
} from "./origins.js";
import { Unknown } from "./unknown.js";
import type { ProgramPlace } from "../src/plan/program-facts.js";
import type { Played } from "./world.js";

/**
 * Another kind that GOD put into what a script reads from outside: `at` is the instruction that reads it, `part` which of
 * its parts got it, by `stepText`, "" for the whole, and `value` what it was, as a script writes it.
 */
export interface Change {
  readonly at: number;
  readonly part: string;
  readonly kind: string;
  readonly value: string;
}

/** Something that play came to. */
interface Met {
  /** How play first came to it: `undefined` until known, and where only a changed value brought it. */
  way: Played | undefined;
}

/** What one line brought to one place, of one kind. */
interface Brought extends Met {
  visits: number;
  /** In how many plays, each from the start or from a copy of a session. */
  plays: number;
  lastPlay: number;
  /** The store that brought it last, by `KindsWatch.looks`. */
  lastLook: number;
  /** The change it first came by, or `null`. */
  readonly change: Change | null;
}

/** One line that fills one place, and the places inside what it puts there. */
interface Line {
  readonly filling: Filling;
  /** The steps from what the line fills to this place. */
  readonly below: Path;
  readonly place: Place;
  /** Whether a written type leaves the kind open there, or names several: then nothing is said of what it brings. */
  readonly free: boolean;
  /** What the written type of the place takes, or `null` where nobody wrote one. */
  readonly written: Written | null;
  readonly brought: Map<string, Brought>;
  /**
   * The kind of a value without parts that store `simpleAt` brought: another such value in the same store tells nothing
   * new, as `typeof` alone shows. A list of thousands of texts comes by at every store.
   */
  simple: string;
  simpleAt: number;
  element: Line | null;
  readonly parts: Map<string, Line>;
}

interface Written {
  readonly type: TypePlan;
  /** By the tag that a value carries. */
  readonly takes: ReadonlySet<string>;
  readonly whole: boolean;
}

/** What a number that is not whole counts as where the script wrote `integer`. */
const HALF = "number that is not whole";

interface Place {
  readonly slot: string;
  /** The chain of calls whose variable it is (`CallChains`), or 0. */
  readonly chain: number;
  readonly path: Path;
  readonly lines: Line[];
  /** Kinds that stood there when a line brought another, and that no line was seen to bring. */
  readonly stood: Set<string>;
}

/** What a report says of one kind that a line brought: the line is `null` where only the value standing there was seen. */
export interface KindSeen {
  readonly instruction: number | null;
  readonly kind: string;
  readonly visits: number;
  readonly plays: number;
  readonly way: Played | undefined;
  readonly change: Change | null;
}

/**
 * Whom a place that held several kinds is about. `compiler`: the script says or decides one kind there, so the compiler
 * let a line through that it should have refused. `outside`: only what nobody described comes there, so that anything
 * may. `unsure`: that and values of the script's own, or it cannot be told.
 */
export type About = "compiler" | "outside" | "unsure";

export interface KindsFound {
  /** The place, the same in every play of the same script. */
  readonly id: string;
  readonly place: string;
  readonly about: About;
  /** The kinds that the script wrote for the place and that this breaks, or `null`. */
  readonly written: string | null;
  /** The two that disagree first, then the others. */
  readonly seen: readonly KindSeen[];
}

/** The word a script has for the values with a tag. */
const WORDS = new Map<string, string>(
  VALUE_KIND_NAMES.map((kind) => [VALUE_KINDS[kind].stored, familyOf(kind)]),
);
const tagOf = (kind: ValueKind): string => VALUE_KINDS[kind].stored;

const tag = (value: NativeValue): string => {
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  return Array.isArray(value) ? "list" : value.kind;
};
/** The first of `values`, the elements of a list or a set, that is not `null`. */
function firstOf(values: Iterable<NativeValue>): NativeValue | undefined {
  for (const each of values) if (each !== null) return each;
  return undefined;
}
/** The elements of a list or a set, and nothing of another value. */
export const elementsOf = (value: NativeValue | undefined): Iterable<NativeValue> =>
  Array.isArray(value) || value instanceof NativeSet ? value : [];
const isHalf = (value: NativeValue): boolean =>
  typeof value === "number" && !Number.isInteger(value);

export class KindsWatch {
  /** Set by whoever plays: whether it looks at all. */
  on = true;
  /** Which play this is: one from the start or from a copy of a session. */
  play = 0;
  /** What was changed in this play, or `null`. */
  change: Change | null = null;
  /** The stores it looked at, and those of a variable of which it did not know the call. */
  looks = 0;
  lost = 0;
  /** What the script read from outside, by the source: the key of a save, and the value. */
  readonly read = new Map<string, Met & { readonly key: string; readonly value: NativeValue }>();
  /** Gives what a source reads another kind, or is `null`. */
  swap: ((source: string, value: NativeValue) => NativeValue) | null = null;
  readonly origins: Origins;
  readonly #unknown: Unknown;
  readonly #lines = new Map<Filling, Map<number, Line>>();
  readonly #places = new Map<string, Place>();
  /** What the step that is played now met for the first time. */
  readonly #fresh: Met[] = [];
  readonly chains = new CallChains();
  /** The calls of the session that runs, or that is being made. */
  calls: SessionCalls;

  constructor(plan: InstructionPlan, flow: PlanControlFlow, places: readonly ProgramPlace[]) {
    this.origins = new Origins(plan, flow, places);
    this.#unknown = new Unknown(this.origins);
    this.calls = new SessionCalls(this.chains, null);
  }

  // ---- The sessions.

  /** The session that `make` makes, a copy of the one that `from` belongs to if given, and its calls. */
  made<Session>(
    make: () => Session,
    from: SessionCalls | null = null,
  ): readonly [Session, SessionCalls] {
    const calls = new SessionCalls(this.chains, from);
    this.calls = calls;
    return [make(), calls];
  }

  /** The step that is played now is written down: by `way`, play came to what it met. */
  came(way: Played): void {
    for (const each of this.#fresh) each.way = way;
    this.#fresh.length = 0;
  }

  // ---- What the program tells.

  /** `instruction` puts `value` into its `nth` variable, which holds `old`. */
  write(instruction: number, old: NativeValue | undefined, value: NativeValue, nth?: number): void {
    this.store(this.origins.storeAt(instruction, nth), old, value);
  }

  /**
   * `value` came where `old` stood, by the line `filling`; `undefined` where nothing stood. Where the line brings the
   * elements of `value`, `old` is the list or set that they join.
   */
  store(filling: Filling | undefined, old: NativeValue | undefined, value: NativeValue): void {
    if (!this.on || filling === undefined || filling.slot === NOWHERE) return;
    const chain = filling.perCall ? this.calls.running : 0;
    if (chain === null) {
      this.lost += 1;
      return;
    }
    this.looks += 1;
    const line = this.#lineOf(filling, chain);
    // Then nothing is said of what stands inside it either.
    if (line.free) return;
    if (filling.within.length === 0) {
      this.#see(line, value);
      this.#compare(line, old, value);
    } else {
      for (const each of elementsOf(value)) if (!this.#isSeen(line, each)) this.#see(line, each);
      this.#compare(line, firstOf(elementsOf(old)), firstOf(elementsOf(value)));
    }
  }

  /** The script read `value` from outside; one that says something is kept before `null`. */
  reads(source: string, key: string, value: NativeValue): void {
    if (!this.on || this.change !== null) return;
    const known = this.read.get(source);
    if (known !== undefined && (known.value !== null || value === null)) return;
    const met = { key, value, way: undefined };
    this.read.set(source, met);
    this.#fresh.push(met);
  }

  #lineOf(filling: Filling, chain: number): Line {
    let chains = this.#lines.get(filling);
    if (chains === undefined) this.#lines.set(filling, (chains = new Map()));
    let line = chains.get(chain);
    if (line === undefined) chains.set(chain, (line = this.#newLine(filling, chain, [])));
    return line;
  }

  #newLine(filling: Filling, chain: number, below: Path): Line {
    const path = [...filling.path, ...below];
    const key = `${filling.slot} ${chain} ${JSON.stringify(path)}`;
    let place = this.#places.get(key);
    if (place === undefined)
      this.#places.set(
        key,
        (place = { slot: filling.slot, chain, path, lines: [], stood: new Set() }),
      );
    const type = this.origins.writtenAt(filling.slot, path);
    const line: Line = {
      filling,
      below,
      place,
      free: type === null || (type === undefined && this.origins.isMixed(filling, below)),
      written:
        type === undefined || type === null
          ? null
          : {
              type,
              takes: new Set(
                [...kindsOf(type)].map(tagOf).concat(takesNull(type) ? tagOf("null") : []),
              ),
              whole: isWhole(type),
            },
      brought: new Map(),
      simple: "",
      simpleAt: -1,
      element: null,
      parts: new Map(),
    };
    place.lines.push(line);
    return line;
  }

  /** Whether `value` shows nothing that this store did not bring by `line` already. */
  #isSeen(line: Line | null, value: NativeValue): boolean {
    return line !== null && line.simpleAt === this.looks && line.simple === typeof value;
  }

  #see(line: Line, value: NativeValue): void {
    if (line.free) return;
    const { written } = line;
    // A place without a written type takes `null` beside its kind.
    if (value === null && written === null) return;
    const whole = written?.whole === true;
    const kind = whole && isHalf(value) ? HALF : tag(value);
    this.#count(line, kind);
    if (typeof value === "object") {
      if (value !== null) this.#seeInside(line, value);
    } else if (!whole) {
      line.simple = kind;
      line.simpleAt = this.looks;
    }
  }

  #seeInside(line: Line, value: Exclude<NativeValue, string | number | boolean | null>): void {
    // One loop over whatever has elements would be slower: each kind of collection goes round in its own way.
    if (Array.isArray(value)) {
      for (const each of value)
        if (!this.#isSeen(line.element, each)) this.#see(this.#elementOf(line), each);
    } else if (value instanceof NativeSet) {
      for (const each of value)
        if (!this.#isSeen(line.element, each)) this.#see(this.#elementOf(line), each);
    } else if (value instanceof NativeDict) {
      for (const each of value.entries.values())
        if (!this.#isSeen(line.element, each)) this.#see(this.#elementOf(line), each);
    } else if (value.kind === "object") {
      for (const [name, each] of value.properties) {
        let part = line.parts.get(name);
        if (part === undefined)
          line.parts.set(
            name,
            (part = this.#newLine(line.filling, line.place.chain, [...line.below, name])),
          );
        this.#see(part, each);
      }
    }
  }

  #elementOf(line: Line): Line {
    return (line.element ??= this.#newLine(line.filling, line.place.chain, [...line.below, null]));
  }

  /**
   * Notes the kind that `value` takes the place of, for where no line was seen to bring that. Of two lists or sets the
   * first elements are compared.
   */
  #compare(line: Line, old: NativeValue | undefined, value: NativeValue | undefined): void {
    if (line.free || line.written !== null) return;
    if (old === undefined || old === null || value === undefined || value === null) return;
    if (typeof old !== "object" && typeof old === typeof value) return;
    const kind = tag(old);
    if (kind !== tag(value)) line.place.stood.add(kind);
    else {
      const [before, now] = [firstOf(elementsOf(old)), firstOf(elementsOf(value))];
      if (before !== undefined && now !== undefined)
        this.#compare(this.#elementOf(line), before, now);
    }
  }

  /** Counts `kind` once for each store that brings it. */
  #count(line: Line, kind: string): void {
    let brought = line.brought.get(kind);
    if (brought === undefined) {
      const { change } = this;
      brought = { visits: 0, plays: 0, lastPlay: -1, lastLook: -1, way: undefined, change };
      line.brought.set(kind, brought);
      if (change === null) this.#fresh.push(brought);
    }
    if (brought.lastLook === this.looks) return;
    brought.lastLook = this.looks;
    brought.visits += 1;
    if (brought.lastPlay === this.play) return;
    brought.lastPlay = this.play;
    brought.plays += 1;
  }

  // ---- What the plays showed.

  /** The lines that filled a place, each with the way play first came there. */
  *lines(): Generator<{ readonly filling: Filling; readonly ways: readonly Played[] }> {
    for (const { lines } of this.#places.values())
      for (const { filling, brought } of lines) {
        const ways = [...brought.values()].flatMap(({ way }) => (way === undefined ? [] : [way]));
        if (ways.length > 0) yield { filling, ways };
      }
  }

  /** How many places it saw filled, and those that only one line ever filled, which can disagree only with itself. */
  get places(): { readonly filled: number; readonly single: number } {
    const seen = [...this.#places.values()]
      .map(({ lines }) => lines.filter(({ brought }) => brought.size > 0).length)
      .filter((lines) => lines > 0);
    return { filled: seen.length, single: seen.filter((lines) => lines === 1).length };
  }

  /** The places that held several kinds, or one that the script wrote otherwise; one place for all calls of a function. */
  found(): KindsFound[] {
    const found = new Map<string, KindsFound>();
    for (const place of this.#places.values()) {
      const each = this.#judged(place);
      if (each === null) continue;
      const known = found.get(each.id);
      if (known === undefined) found.set(each.id, each);
      else {
        const about = ORDER.find((one) => one === known.about || one === each.about)!;
        found.set(each.id, { ...each, about, seen: joined([...known.seen, ...each.seen]) });
      }
    }
    return [...found.values()].sort((a, b) => ORDER.indexOf(a.about) - ORDER.indexOf(b.about));
  }

  #judged({ slot, path, lines: filled, stood }: Place): KindsFound | null {
    const id = `${slot} ${JSON.stringify(path)}`;
    const place = this.origins.nameOf(slot, path);
    const seenOf = (lines: readonly Line[]): KindSeen[] =>
      lines.flatMap(({ filling, brought }) =>
        [...brought].map(([kind, { visits, plays, way, change }]) => ({
          instruction: filling.instruction,
          kind: WORDS.get(kind) ?? kind,
          visits,
          plays,
          way,
          change,
        })),
      );
    const written = filled[0]!.written;
    if (written !== null) {
      const takes = new Set([...written.takes].map((kind) => WORDS.get(kind)!));
      const breaks = seenOf(filled).filter(({ kind }) => !takes.has(kind));
      if (breaks.length === 0) return null;
      const text = describeType(written.type);
      return { id, place, about: "compiler", written: text, seen: joined(breaks) };
    }
    if (new Set([...filled.flatMap(({ brought }) => [...brought.keys()]), ...stood]).size < 2)
      return null;
    // Asked again: play can have found since that a speaker has more lines than its own name shows.
    const lines = filled.filter(
      (line) => !line.free && !this.origins.isMixed(line.filling, line.below),
    );
    const all = seenOf(lines);
    for (const kind of stood)
      if (!lines.some(({ brought }) => brought.has(kind)))
        all.push({
          instruction: null,
          kind: WORDS.get(kind) ?? kind,
          visits: 1,
          plays: 1,
          way: undefined,
          change: null,
        });
    if (new Set(all.map(({ kind }) => kind)).size < 2) return null;
    const own = new Set(all.flatMap(({ kind, change }) => (change === null ? [kind] : [])));
    const about = !this.#unknown.isPlace(slot, path)
      ? // Another value from outside can send play another way, to a line that nobody can say is wrong.
        own.size > 1
        ? "compiler"
        : "unsure"
      : lines.every(
            (line) => line.brought.size === 0 || this.#unknown.isBrought(line.filling, line.below),
          )
        ? "outside"
        : "unsure";
    return { id, place, about, written: null, seen: joined(all) };
  }
}

const ORDER: readonly About[] = ["compiler", "unsure", "outside"];

/** One entry for each line and kind, of all calls of its function, the two that disagree most often first. */
function joined(all: readonly KindSeen[]): KindSeen[] {
  const each = new Map<string, KindSeen>();
  for (const seen of all) {
    const key = `${seen.instruction} ${seen.kind}`;
    const known = each.get(key);
    each.set(
      key,
      known === undefined
        ? seen
        : {
            ...(known.change === null ? known : seen),
            visits: known.visits + seen.visits,
            // A play can go through several calls, so this is the least it can be.
            plays: Math.max(known.plays, seen.plays),
          },
    );
  }
  const [first, ...rest] = [...each.values()].sort((a, b) => b.visits - a.visits);
  return [
    first!,
    ...rest.filter(({ kind }) => kind !== first!.kind),
    ...rest.filter(({ kind }) => kind === first!.kind),
  ];
}

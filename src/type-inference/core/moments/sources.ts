import type { PlaceId, SourceSite } from "../../graph.js";
import { writtenOf } from "../contract.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { FlowNode } from "../flow-graph/model.js";
import type { Allowed } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { pathOf } from "./paths.js";
import { find } from "./maps.js";
import { type Moments, momentsOf } from "./moments.js";
import {
  EACH,
  NOBODY,
  UNASKED,
  UNCHECKED,
  type Value,
  namedKinds,
} from "./values.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-which-line`). Which store brought a value, and which one decided a type: the lines a message names. The walk
 * goes once more, over the same nodes, values and rules, and each store of a variable that is asked about then puts its
 * number on what it brings; tests, joins and later stores take kinds off it as they do off the value. Nothing of it goes
 * back: where that walk ends in another value than the first one, no line is known.
 */

/** How a store came before the place that reads it, as far as their places in the source say. */
export type Came =
  /** The expression that is asked about brings it itself: a literal, a `load`, the right side of an `otherwise`. */
  | "here"
  /** Above it, in the same code. */
  | "before"
  /** Below it in a loop around both: in an earlier round. */
  | "round"
  /** In the code around the function, block or file that reads it: before that began, whose body inherits no test (V30 §13). */
  | "around"
  /** In another function or file, or as an argument, a default or a `return`; or in an earlier call of the same function. */
  | "call"
  /** In a button's, a timer's or a media block, or in what one calls; or in an earlier run of the same block. */
  | "block"
  /**
   * Below it in a file's own code, with no loop around both: by a `goto`, in an earlier run of that file, or by the type
   * alone, for a place that a later store makes a `number` is one before it too (V30 §12).
   */
  | "after";

/** A store that a message may name. */
export interface Source {
  /** The expression it stores; `null` for a variable that starts without a value. */
  readonly value: PlaceId | null;
  /** What it stores, as `Definition.site`: the line to name. */
  readonly site: SourceSite;
  /** The store's kind, as `Definition.how`. */
  readonly how: string;
  readonly came: Came;
}

interface Stored {
  readonly place: PlaceId;
  readonly value: PlaceId | null;
}

/** The allowance for a question. Independent questions can share a walk within one allowance. */
const PER_NODE = 50;
const LEAST = 200_000;
/** Of more stores than this no message can name one, nor say what they share. */
const MOST_STORES = 32;

export class Sources {
  readonly #named = new Map<PlaceId, Pick<Found, "seen" | "stored">>();
  /** An immutable value and its parts have one writer. Keep its number once, even for a wide object. */
  readonly #only = new Map<PlaceId, Stored>();
  readonly #stored = new Map<number, Stored>();
  /** The stores of each place, by the expression they store. */
  readonly #defsOf = new Map<PlaceId, Map<PlaceId, Definition>>();
  readonly #moments: Moments;

  /** `asked`: the expressions that messages are about; without them each variable's stores are named. */
  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    asked: Iterable<PlaceId> | null,
    most = LEAST + PER_NODE * program.flow.nodes.length,
  ) {
    this.#moments = momentsOf(program, definitions);
    const { found } = this.#moments;
    program.work.apart(() => {
      const questions = new Set(asked ?? found.seen.keys());
      if (questions.size === 0) return;
      program.work.charge("momentSteps", definitions.byKey.size + questions.size);
      for (const d of [...definitions.storeDefs, ...definitions.transferDefs]) {
        if (d.value === undefined) continue;
        const own = this.#defsOf.get(d.place);
        if (own === undefined) this.#defsOf.set(d.place, new Map([[d.value, d]]));
        else if (!own.has(d.value)) own.set(d.value, d);
      }
      const needs: PlaceId[] = [];
      for (const value of questions) {
        const given = found.seen.get(value);
        if (given === undefined) continue;
        const read = pathOf(program, value);
        const d = read === null ? undefined : definitions.declOf.get(read.root);
        if (
          d?.how === "initializer" &&
          d.value !== undefined &&
          this.#defsOf.get(d.place)?.size === 1 &&
          writtenOf(program.place(d.place).kind) === null &&
          // A sibling question can ask for an operation that needs this operand's name.
          program.consumersOf.get(value)?.every(
            ({ kind }) => kind === "store" || kind === "return" || kind === "argument",
          ) === true &&
          found.values.closed(given) &&
          found.values.closed(found.stored.get(d.place) ?? found.values.unknown) &&
          found.values.closed(found.seen.get(d.value) ?? found.values.unknown)
        ) {
          this.#only.set(value, { place: d.place, value: d.value });
        } else needs.push(value);
      }
      this.#replay(needs, most);
    });
  }

  /** Keep completed answers. Split an over-budget batch until only the expensive question is left. */
  #replay(asked: readonly PlaceId[], most: number): void {
    if (asked.length === 0) return;
    const { program } = this;
    const { found } = this.#moments;
    const { values } = found;
    const { places, reads, tracked } = this.#needed(asked);
    if (places.size === 0) {
      for (const value of asked) this.#named.set(value, found);
      return;
    }
    const result = found.named(
      {
        replay: { places: tracked, reads, first: found },
        stored: (value, place, given) => {
          if (!places.has(place)) return values.nameless(value);
          // (0 is nobody's number, and a variable that starts without a value has one past the expressions')
          const store = 1 + (given ?? program.places.length + place);
          if (!this.#stored.has(store)) this.#stored.set(store, { place, value: given });
          return values.named(value, store);
        },
      },
      most,
      program.work,
    );
    if (result !== null) {
      // A subexpression can itself be asked about in a different batch. Its own answer takes precedence.
      for (const value of reads) if (!this.#named.has(value)) this.#named.set(value, result);
      for (const value of asked) this.#named.set(value, result);
    } else if (asked.length > 1) {
      const mid = Math.floor(asked.length / 2);
      this.#replay(asked.slice(0, mid), most);
      this.#replay(asked.slice(mid), most);
    }
  }

  /**
   * Every store that may have brought one of `kinds` to the part at `path` of what the expression `value` gives where it
   * stands, in source order; those that another store or a test undid since are not among them. `null`: not known. Where
   * only a test around a block or a function says that the value is not of those kinds, it is every store of the variable.
   */
  // NOT KNOWN (before, at, share): names lines for a message; no verdict reads it
  public broughtBy(
    value: PlaceId,
    kinds: Allowed,
    path: readonly string[] = [],
  ): readonly Source[] | null {
    const { values } = this.#moments.found;
    const read = this.#readBy(value);
    const only = this.#only.get(value);
    const table = only === undefined ? this.#named.get(value) : this.#moments.found;
    if (table === undefined) return null;
    const node = this.#nodeOf(value);
    if (node === null) return null;
    let at = this.#partOf(table, "seen", value, path);
    if (at === null) return null;
    // A read in a body has already regained the kinds that only an outer test excluded.
    // The value held just before the read still says which kinds came from that widening.
    if (read !== null) {
      const below = [...read.path, ...path];
      const held = this.#moments.found.heldAt(node, read.root);
      const before = held === undefined ? at : this.#below(held, below);
      if (before !== null && !before.unknown && (namedKinds(before) & kinds) === 0 && (before.marks & (UNASKED | UNCHECKED)) !== 0)
        at = this.#partOf(table, "stored", read.root, below);
    }
    if (at === null || at.unknown) return null;
    if (only !== undefined) return (namedKinds(at) & kinds) === 0 ? null : [this.#source(only, node)];
    const sources: Source[] = [];
    let left = namedKinds(at) & kinds;
    for (const [store, share] of values.trees.entries(values.broughtBy(at))) {
      if (sources.length === MOST_STORES) return null;
      // (data from outside may be of the kind too)
      if (share.unknown || ((namedKinds(share) & kinds) === 0 && !share.outside)) continue;
      left &= ~namedKinds(share);
      if (store !== NOBODY) sources.push(this.#source(this.#stored.get(store)!, node));
      else if (read !== null) return null;
      else
        sources.push({ value, site: this.program.place(value).site!, how: "here", came: "here" });
    }
    if (left !== 0 || sources.length === 0) return null;
    return sources.sort((a, b) => a.site.file - b.site.file || a.site.start - b.site.start);
  }

  /** The part at `path` of what the second walk says; `null` where it has none or ended in another value than the first. */
  #partOf(
    named: Pick<Found, "seen" | "stored">,
    table: "seen" | "stored",
    key: PlaceId,
    path: readonly string[],
  ): Value | null {
    const { found } = this.#moments;
    const whole = named[table].get(key);
    const first = found[table].get(key);
    if (whole === undefined || (whole !== first && found.values.nameless(whole) !== first)) return null;
    return this.#below(whole, path);
  }

  #below(whole: Value, path: readonly string[]): Value | null {
    const { found } = this.#moments;
    let at: Value | null = whole;
    for (const step of path) {
      if (at === null) return null;
      const name = found.names.get(step);
      const isElement: boolean = step === "element" || step === EACH;
      at = isElement ? at.element : name === undefined ? null : find(at.parts, name);
    }
    return at;
  }

  /** The variable, parameter or result that an expression reads, with the way to its part; `null` for any other. */
  #readBy(value: PlaceId): ReturnType<typeof pathOf> {
    const read = pathOf(this.program, value);
    if (read !== null) return read;
    const root = this.program.callSites.get(value)?.knownResult();
    return root === undefined ? null : { root, path: [] };
  }

  #nodeOf(value: PlaceId): FlowNode | null {
    const { site } = this.program.place(value);
    // (what a `+=` makes stands at its statement, which is no expression)
    const [d] = this.definitions.byValue.get(value) ?? [];
    return (site === null ? null : this.program.exprAt(site)) ?? d?.node ?? null;
  }

  #defOf(place: PlaceId, value: PlaceId | null): Definition | undefined {
    return value === null
      ? this.definitions.declOf.get(place)
      : this.#defsOf.get(place)?.get(value);
  }

  #source({ place, value }: Stored, read: FlowNode): Source {
    const d = this.#defOf(place, value);
    const site = d?.site ?? this.program.place(value ?? place).site!;
    return { value, site, how: d?.how ?? "argument", came: this.#came(d, read) };
  }

  #came(d: Definition | undefined, read: FlowNode): Came {
    const { program } = this;
    if (
      d === undefined ||
      d.how === "argument" ||
      d.how === "parameter default" ||
      d.how === "return"
    )
      return "call";
    const { node } = d;
    const inBlock = program.inBlockCode(node);
    if (
      inBlock &&
      (!program.inBlockCode(read) || program.handlerOf(node) !== program.handlerOf(read))
    )
      return "block";
    if (node.region !== read.region) {
      for (
        let at = program.flow.regions[read.region]?.parent ?? null;
        at !== null;
        at = program.flow.regions[at]!.parent
      )
        if (at === node.region) return "around";
      const own = program.flow.regions[node.region]!;
      return own.kind === "file" && program.flow.sitesOf(own).length === 0 ? "around" : "call";
    }
    if (node.id < read.id) return "before";
    if (node.loops.some((loop) => read.loops.includes(loop))) return "round";
    return inBlock
      ? "block"
      : program.flow.regions[node.region]!.kind === "function"
        ? "call"
        : "after";
  }

  /** Name the same stores as the verdict. Replay all operands even where an operation makes its own result. */
  #needed(asked: Iterable<PlaceId>) {
    const { program } = this;
    const { calls } = this.#moments;
    const places = new Set<PlaceId>();
    const reads = new Set(asked);
    for (const value of reads)
      for (const leaf of calls.leaves(value)) {
        const cells = program.hasOf.has(leaf) ? calls.cellsOf(leaf) : [];
        program.work.charge("momentSteps", cells.length);
        for (const cell of cells) if (!program.hasOf.has(cell)) reads.add(cell);
        let at = leaf;
        for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at))
          at = step.owner;
        const place = program.occurrenceOf.get(at) ?? program.callSites.get(at)?.knownResult();
        if (place === undefined || places.has(place)) continue;
        places.add(place);
        for (const own of this.#defsOf.get(place)?.keys() ?? []) reads.add(own);
      }
    // A choice, method or load can use a value that also has a name for another question. Taking its final
    // answer early would lose that name and can even change when a loop stops widening.
    const tracked = new Set(places);
    for (const value of reads) {
      program.work.charge("momentSteps");
      const place = program.occurrenceOf.get(value) ?? program.callSites.get(value)?.knownResult();
      if (place !== undefined && !tracked.has(place)) {
        tracked.add(place);
        for (const own of this.#defsOf.get(place)?.keys() ?? []) reads.add(own);
      }
      const projection = program.projOf.get(value);
      if (projection !== undefined) reads.add(projection.owner);
      if (program.hasOf.has(value)) for (const cell of calls.cellsOf(value)) reads.add(cell);
      const op = program.opOf.get(value);
      if (op?.kind === "operation") {
        for (const arg of op.arguments) reads.add(arg);
        if (op.receiver !== null) reads.add(op.receiver);
      } else if (op?.kind === "fallback") {
        reads.add(op.left);
        reads.add(op.right);
      } else if (op?.kind === "get") {
        reads.add(op.receiver);
        reads.add(op.fallback);
      } else if (op?.kind === "load" && op.fallback !== null) reads.add(op.fallback);
    }
    return { places, reads, tracked };
  }
}

import type { PlaceId, SourceSite } from "../../graph.js";
import { writtenOf } from "../contract.js";
import type { DefinitionIndex } from "../definitions.js";
import { kindBits } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { Retained } from "../retained/retained.js";
import { type Ask, EACH_CALL, type Level, Levels } from "./levels.js";
import { OUTSIDE, RAW, type Value, type Values } from "./values.js";
import type { Found } from "./walk.js";
import { type InCall, pathOf } from "./in-call.js";
import { orderOf } from "./script.js";

/*
 * What type a variable or a result without a written type takes, level by level, and which store decides it: the earliest
 * in source order that brings a kind there (ADR 0021 rules 1.1 to 1.7). It is worked out from the finished walk, and
 * nothing of it goes back in. Data from outside that a place checked stands in the walk as a reference to that place, so
 * a store may wait for what another place takes; places that wait for each other in a circle are not known.
 */

interface Store {
  readonly path: readonly string[];
  readonly value: Value | null;
  readonly order: number;
  readonly site: SourceSite;
  readonly draft: boolean;
  /** The expression it stores, where that may be worked out better from what other places take. */
  readonly from: PlaceId | null;
  /** The other places it waits for. */
  readonly needs: readonly PlaceId[];
}

/** Stores in their order, each with what the place takes after it: which of them decided a part is read from that. */
export class Trail {
  readonly #after: Level[] = [];
  /** The first and the last of the stores that stand at one site and follow each other. */
  readonly #at = new Map<SourceSite, [number, number]>();

  public constructor(
    private readonly levels: Levels,
    /** What the place takes in the end. */
    public level: Level,
  ) {}

  public add(site: SourceSite, after: Level): void {
    const at = this.#after.push(after) - 1;
    const run = this.#at.get(site);
    if (run === undefined) this.#at.set(site, [at, at]);
    else if (run[1] === at - 1) run[1] = at;
  }

  #around(path: readonly string[], site: SourceSite): readonly [Level, Level] | null {
    const run = this.#at.get(site);
    if (run === undefined) return null;
    const [first, last] = run;
    const to = (at: Level | undefined): Level =>
      path.reduce((level, step) => this.levels.down(level, step), at ?? this.levels.nothing);
    return [to(this.#after[first - 1]), to(this.#after[last])];
  }

  /** Whether a store at `site` decided what is taken at `path`. */
  public decides(path: readonly string[], site: SourceSite): boolean {
    const around = this.#around(path, site);
    return (
      around !== null &&
      around[0].taken.answer !== "decided" &&
      around[1].taken.answer === "decided"
    );
  }

  /** Whether the stores at `site` alone decided what is taken at `path` and below, and left nothing of it open. */
  public decidesAll(path: readonly string[], site: SourceSite): boolean {
    const around = this.#around(path, site);
    if (around === null || around[0].taken.answer !== "nothing") return false;
    const end = path.reduce((level, step) => this.levels.down(level, step), this.level);
    return !this.levels.isOpen(end) && this.levels.skeleton(end) === this.levels.skeleton(around[1]);
  }
}

/** What a store brought of data from outside, by the places that checked it, to the level at a path. */
interface Flow {
  readonly path: readonly string[];
  readonly value: Value;
}

/** Stores that follow each other, as they come (`Takes.inRow`). */
interface Row {
  readonly add: (store: Pick<Store, "path" | "value" | "site">) => void;
  readonly trail: () => Trail;
}

export class Takes {
  readonly #places = Retained.map<PlaceId, Trail>("Takes.places");
  readonly #flows = new Map<PlaceId, Flow[]>();
  readonly #values: Values;
  public readonly levels: Levels;

  public constructor(
    private readonly program: CoreProgram,
    definitions: DefinitionIndex,
    private readonly found: Found,
    private readonly calls: InCall,
  ) {
    this.#values = found.values;
    this.levels = new Levels(found.values, found, calls, () => program.work.charge("momentSteps"));
    this.#spread(this.#solve(this.#storesOf(definitions)));
  }

  /** `null` for a place with a written type, and for one of the host's. */
  public at(place: PlaceId, path: readonly string[]): Level | null {
    const { kind } = this.program.place(place);
    if (writtenOf(kind) !== null || this.program.isHost(place)) return null;
    if (kind.kind === "parameter") return this.levels.of(EACH_CALL);
    const own = this.#places.get(place);
    return own === undefined
      ? this.found.took.has(place)
        ? this.levels.unknown
        : this.levels.nothing
      : path.reduce((level, step) => this.levels.read(level, step), own.level);
  }

  /** The stores of a place without a written type, where it has any that may run. */
  public trailOf(place: PlaceId): Trail | undefined {
    return this.#places.get(place);
  }

  /** The level at a path below one. */
  public downTo(from: Level, path: readonly string[]): Level {
    return path.reduce((level, step) => this.levels.down(level, step), from);
  }

  /** What the part that a reference names takes. */
  readonly ofRef: Ask = (ref) => {
    if (ref === RAW) return this.levels.nothing;
    const { place, path } = this.#values.refs[ref]!;
    return place < 0 ? this.levels.unknown : (this.at(place, path) ?? this.levels.unknown);
  };

  // What a value is once the references in it are followed, for the one who asks after the walk

  /** A value with each reference replaced by what its place takes; still from outside where one does not say. */
  public resolved(value: Value): Value {
    return this.levels.resolved(value, this.ofRef);
  }

  /** What stores that follow each other would make a place take: the cells of a literal, the two sides of a join. */
  public ofStores(stores: readonly Pick<Store, "path" | "value" | "site">[]): Trail {
    const row = this.inRow();
    for (const store of stores) row.add(store);
    return row.trail();
  }

  /** The same store by store, for one who asks in between what the place takes so far. */
  public inRow(): Row {
    let level = this.levels.nothing;
    const trail = new Trail(this.levels, level);
    const flows: Flow[] = [];
    let end: Level | null = level;
    return {
      add: (store) => {
        this.program.work.charge("momentSteps");
        trail.level = level;
        this.#offer(trail, store, this.ofRef, flows);
        ({ level } = trail);
        end = null;
      },
      trail: () => {
        trail.level = end ??= this.#pulled(level, flows);
        return trail;
      },
    };
  }

  #offer(
    trail: Trail,
    { path, value, site }: Pick<Store, "path" | "value" | "site">,
    ask: Ask,
    flows: Flow[],
  ): void {
    const { levels } = this;
    trail.level = levels.changed(trail.level, path, (level) => {
      if (value === null) return level;
      const made = levels.brought(level, value, ask);
      const reached = levels.reached(value, made);
      if (reached !== this.#values.nothing) flows.push({ path, value: reached });
      return made;
    });
    trail.add(site, trail.level);
  }

  #pulled(level: Level, flows: readonly Flow[]): Level {
    return flows.reduce(
      (made, { path, value }) =>
        this.levels.changed(made, path, (at) => this.levels.pulled(at, value, this.ofRef)),
      level,
    );
  }

  /**
   * Lets `null` and fractions go along the references until nothing changes: both only ever come, also in a circle.
   * `places` stand in the order in which they were worked out, so what one refers to mostly stands before it.
   */
  #spread(places: readonly PlaceId[]): void {
    const askers = new Map<PlaceId, Set<PlaceId>>();
    for (const [place, flows] of this.#flows)
      for (const { value } of flows)
        for (const asked of this.#values.placesIn(value)) {
          const own = askers.get(asked);
          if (own === undefined) askers.set(asked, new Set([place]));
          else own.add(place);
        }
    const waiting = new Set(places.filter((place) => this.#flows.has(place)));
    for (const place of waiting) {
      this.program.work.charge("momentSteps");
      waiting.delete(place);
      const own = this.#places.get(place)!;
      const level = this.#pulled(own.level, this.#flows.get(place)!);
      if (level === own.level) continue;
      own.level = level;
      for (const asker of askers.get(place) ?? []) waiting.add(asker);
    }
  }

  #storesOf(definitions: DefinitionIndex): ReadonlyMap<PlaceId, Store[]> {
    const { program, found } = this;
    const stores = new Map<PlaceId, Store[]>();
    const loops = [...definitions.declOf.values()].filter(({ kind }) => kind === "const");
    for (const d of [...definitions.storeDefs, ...definitions.transferDefs, ...loops]) {
      program.work.charge("momentSteps");
      const { kind } = program.place(d.place);
      if (kind.kind !== "binding" && kind.kind !== "result") continue;
      if (writtenOf(kind) !== null || program.isHost(d.place) || d.orig !== undefined) continue;
      if (d.kind !== "whole" && d.kind !== "add" && d.how !== "loop variable") continue;
      const seen = d.value === undefined ? undefined : this.calls.seen(d.value);
      const whole =
        d.value === undefined ? this.#values.of(kindBits("string")) : (seen ?? this.#values.unknown);
      const store: Store = {
        path: d.kind === "add" ? [...d.path, "element"] : d.path,
        value:
          d.how !== "elements"
            ? this.#values.copied(whole)
            : whole === this.#values.unknown
              ? whole
              : this.#values.copied(this.calls.elementOf(whole)),
        order: orderOf(d),
        site: d.site,
        draft: !d.node.mayRun || !found.came(d.node),
        from: d.value === undefined || d.how === "elements" ? null : d.value,
        needs: d.value === undefined || d.how === "elements" ? [] : this.#needsOf(d.value, d.place),
      };
      const own = stores.get(d.place);
      if (own === undefined) stores.set(d.place, [store]);
      else own.push(store);
    }
    // (code that nothing runs decides among itself alone)
    for (const [place, own] of stores) {
      const live = own.filter(({ draft }) => !draft);
      const list = live.length > 0 ? live : own;
      stores.set(
        place,
        list.sort((a, b) => a.order - b.order),
      );
    }
    return stores;
  }

  /**
   * Goes through each place's stores as far as what they refer to is known; the places left wait in a circle. Gives the
   * places in the order in which that ended.
   */
  #solve(stores: ReadonlyMap<PlaceId, Store[]>): readonly PlaceId[] {
    const { levels } = this;
    const at = new Map<PlaceId, number>();
    const waiters = new Map<PlaceId, PlaceId[]>();
    const done = new Set<PlaceId>();
    const queue = [...stores.keys()];
    for (const place of queue) this.#places.set(place, new Trail(levels, levels.nothing));
    const isWaiting = (place: PlaceId): boolean => stores.has(place) && !done.has(place);
    // (a place that waits in a circle is not known to the others, and what a place checked itself brings it no more than
    // it takes by then)
    const ask =
      (own: PlaceId): Ask =>
      (ref) =>
        ref !== RAW && this.#values.refs[ref]!.place !== own && isWaiting(this.#values.refs[ref]!.place)
          ? levels.unknown
          : this.ofRef(ref);
    const take = (place: PlaceId, store: Store): void => {
      const flows = this.#flows.get(place) ?? [];
      this.#offer(this.#places.get(place)!, store, ask(place), flows);
      if (flows.length > 0) this.#flows.set(place, flows);
    };
    for (let place = queue.pop(); place !== undefined; place = queue.pop()) {
      const own = stores.get(place)!;
      const trail = this.#places.get(place)!;
      let next = at.get(place) ?? 0;
      let waits: PlaceId | undefined;
      while (next < own.length) {
        this.program.work.charge("momentSteps");
        waits = own[next]!.needs.find(isWaiting);
        if (waits !== undefined) break;
        // (asked first, so that a store is taken whole or not at all)
        const store = this.#kept(own[next]!, place);
        if (store.value !== null)
          levels.asks(this.downTo(trail.level, store.path), store.value, null, (ref) => {
            const { place: other } = this.#values.refs[ref]!;
            if (other !== place && isWaiting(other)) waits ??= other;
          });
        if (waits !== undefined) break;
        take(place, store);
        next += 1;
      }
      at.set(place, next);
      if (waits !== undefined) {
        const list = waiters.get(waits);
        if (list === undefined) waiters.set(waits, [place]);
        else list.push(place);
        continue;
      }
      done.add(place);
      queue.push(...(waiters.get(place) ?? []));
      waiters.delete(place);
    }
    const left = [...stores.keys()].filter((place) => !done.has(place));
    for (const place of left)
      for (const store of stores.get(place)!.slice(at.get(place))) take(place, this.#kept(store, place));
    return [...done, ...left];
  }

  /** The places other than `place` that say more of the expression `value`. */
  #needsOf(value: PlaceId, place: PlaceId): readonly PlaceId[] {
    const leaves = this.calls.leaves(value);
    const needs = new Set<PlaceId>();
    for (const cell of this.calls.cellsOf(value)) {
      const source = sourceOf(this.program, cell);
      if (source !== null) needs.add(source.root);
    }
    for (const leaf of leaves) {
      const source = sourceOf(this.program, leaf);
      if (source !== null) needs.add(source.root);
      // (a value that is stored as it is waits for these only where they may decide: `#asks`)
      if (leaf === value) continue;
      const seen = this.found.seen.get(leaf);
      const refs = seen === undefined || (seen.marks & OUTSIDE) === 0 ? null : seen.refs;
      for (const [ref] of this.#values.trees.entries(refs))
        if (ref !== RAW && this.#values.refs[ref]!.place >= 0) needs.add(this.#values.refs[ref]!.place);
    }
    needs.delete(place);
    return [...needs];
  }

  /**
   * A store with its value as the places it was read from left it (ADR 0021 rule 1.1: a refused value changes nothing), and
   * an operation as those operands make it.
   */
  #kept(store: Store, place: PlaceId): Store {
    const { from, value } = store;
    if (from === null || value === null) return store;
    const own = this.calls.after(from, (leaf, raw) =>
      leaf === from && sourceOf(this.program, leaf)?.root === place ? raw : this.leaf(leaf, raw, leaf !== from),
    );
    return own === undefined || own === this.found.seen.get(from)
      ? store
      : { ...store, value: this.#values.copied(own) };
  }

  /** What a read of a place gives, by what that place takes; with `whole`, also what data from outside was checked to be. */
  public leaf(place: PlaceId, raw: Value, whole = true): Value {
    if (this.program.hasOf.has(place)) return this.#literal(place, raw);
    const source = sourceOf(this.program, place);
    const level = source === null ? null : this.at(source.root, source.path);
    const own = level === null ? raw : this.levels.fitted(raw, level);
    return whole ? this.resolved(own) : own;
  }

  /** A literal without what the places its cells were read from refused. */
  // DEPTH: the literals of one expression, one within the other
  #literal(literal: PlaceId, raw: Value): Value {
    const made = this.calls.literal(literal, raw, (cell) => {
      const own = this.calls.seen(cell);
      return own === undefined ? own : this.leaf(cell, own, false);
    });
    return made;
  }

}

interface Source {
  readonly root: PlaceId;
  readonly path: readonly string[];
}

/** The variable or part that a value is read from; `null` for any other value and for a place with a written type. */
export function sourceOf(program: CoreProgram, value: PlaceId): Source | null {
  const source = pathOf(program, value);
  return source === null ||
    program.isHost(source.root) ||
    writtenOf(program.place(source.root).kind) !== null
    ? null
    : source;
}

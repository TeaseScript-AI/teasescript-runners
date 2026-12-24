import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import { unwrap } from "../../../expression-children.js";
import type { PlaceId, SourceSite } from "../../graph.js";
import { conditionShape } from "../../narrowing-shapes.js";
import { writtenOf } from "../contract.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import { type CoreProgram, placeAt } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { Retained } from "../retained/retained.js";
import { FailedTest } from "./evidence.js";
import { type Ask, EACH_CALL, type Level, Levels } from "./levels.js";
import { EACH, OBJECT, OPEN, OUTSIDE, PASSED, RAW, SUMMED, UNKNOWN, UNMET, type Value, type Values } from "./values.js";
import type { Found } from "./walk.js";
import type { Pass } from "./ways.js";
import type { Given, InCall } from "./in-call.js";
import { pathOf } from "./paths.js";
import { orderOf } from "./script.js";

/*
 * What type a variable or a result without a written type takes, level by level, and which store decides it: the earliest
 * in source order that brings a kind there (ADR 0021 rules 1.1 to 1.7). It is worked out from the finished walk, and
 * nothing of it goes back in. Data from outside that a place checked stands in the walk as a reference to that place, so
 * a store may wait for what another place takes; places that wait for each other in a circle are not known.
 *
 * It is asked through a view (`Takes`): for all calls together (`AllCalls`), or for one, whose arguments type the
 * parameters without a written type and all that hangs on them (`OneCall`, V30 §11). `Views` says which view to ask.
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

/** One kind of call of a function: what it gives the parameters that matter, and the first outermost call that does. */
export interface CallKind {
  /** What it gives, by the text that says it (`Views`). */
  readonly facts: ReadonlyMap<PlaceId, string>;
  readonly first: SourceSite;
}

/** The store that decided a type, and the kind of call that brought its value where several calls store into one variable. */
export interface Decider {
  readonly site: SourceSite;
  readonly call: CallKind | null;
}

/** A store as one who goes through several gives it. */
interface Offered extends Pick<Store, "path" | "value" | "site"> {
  readonly call?: CallKind;
}

/** Stores in their order, each with what the place takes after it: which of them decided a part is read from that. */
export class Trail {
  /** What reached an unmodified binding after the checks of its source. */
  public single: Value | null = null;
  readonly #after: Level[] = [];
  /** The first and the last of the stores that stand at one site and follow each other. */
  readonly #at = new Map<SourceSite, [number, number]>();
  readonly #stores: Decider[] = [];
  /** The answers of `decider`, for the stores up to now. */
  #deciders = new Map<string, Decider | null>();

  public constructor(
    private readonly levels: Levels,
    /** What the place takes in the end. */
    public level: Level,
  ) {}

  public add(site: SourceSite, after: Level, call: CallKind | null = null, single: Value | null = null): void {
    const at = this.#after.push(after) - 1;
    this.single = at === 0 ? single : null;
    this.#stores.push({ site, call });
    if (this.#deciders.size > 0) this.#deciders = new Map();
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

  /**
   * The first store after which `path` takes the kind that it takes in the end: of a `number` the one that makes it that
   * (V30 §12). `null` where no store alone says it.
   */
  public decider(path: readonly string[]): Decider | null {
    const key = JSON.stringify(path);
    let by = this.#deciders.get(key);
    if (by === undefined) {
      const takenIn = (level: Level): Level["taken"] => {
        this.levels.charge();
        return path.reduce((at, step) => this.levels.down(at, step), level).taken;
      };
      const end = takenIn(this.level);
      // (one object for each kind: `decidedAs`)
      const at =
        end.answer === "decided" ? this.#after.findIndex((after) => takenIn(after) === end) : -1;
      this.#deciders.set(key, (by = this.#stores[at] ?? null));
    }
    return by;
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

  /**
   * Whether the stores at `site` alone decided what is taken at `path` and below, and left nothing of it open: in the
   * calls that `view` stands for, since another call that comes to the same store decides nothing for this one.
   */
  public decidesAll(path: readonly string[], site: SourceSite, view: Takes): boolean {
    const around = this.#around(path, site);
    if (around === null || around[0].taken.answer !== "nothing") return false;
    const call = this.decider(path)?.call ?? null;
    if (call !== null && ![...call.facts].every(([parameter, fact]) => view.brings(parameter) === fact)) return false;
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
  readonly add: (store: Offered) => void;
  readonly trail: () => Trail;
}

/** What the views of one script share. */
export interface Ground {
  readonly definitions: DefinitionIndex;
  readonly records: Map<PlaceId, Level>;
  /** Writes beneath a test of the incoming field, including the body of a repair loop. */
  readonly repairs: ReadonlyMap<PlaceId, readonly { store: Definition; path: readonly string[] }[]>;
  /** What a call gives in a view, by the view of the function it calls (`Views`); `null` where that says no more. */
  returned?: (value: PlaceId, view: Takes) => CompileTask<Value | null>;
  readonly program: CoreProgram;
  readonly found: Found;
  readonly calls: InCall;
  readonly levels: Levels;
  /** The stores into each place without its arguments, in source order. */
  readonly into: ReadonlyMap<PlaceId, readonly Definition[]>;
}

const NO_STORES: readonly Definition[] = [];
/** How often what places take that wait for each other in a circle is supposed anew (`Takes.#suppose`). */
const TURNS = 8;

/** What stands at an expression and what a place takes, for all calls or for one. */
export abstract class Takes {
  readonly #places = Retained.map<PlaceId, Trail>("Takes.places");
  readonly #flows = new Map<PlaceId, Flow[]>();
  /** The places that are being worked out: a store that is still to come may bring them more. */
  readonly #unsettled = new Set<PlaceId>();
  readonly #values: Values;
  protected readonly program: CoreProgram;
  protected readonly calls: InCall;
  public readonly levels: Levels;

  protected constructor(
    public readonly ground: Ground,
    /** How often what the script's own variables take was worked out from the calls that store into them (`Views`). */
    public readonly round: number,
  ) {
    this.program = ground.program;
    this.calls = ground.calls;
    this.levels = ground.levels;
    this.#values = ground.found.values;
  }

  /** What a place without a written type takes, with the stores that decided it, where it has any that may run. */
  public abstract trailOf(place: PlaceId): Trail | undefined;
  /** What such a place takes. */
  protected abstract levelOf(place: PlaceId): CompileTask<Level>;
  /** A value of the walk as this view has it. */
  protected abstract here(raw: Value): Value;

  /** The ways of the calls that this view stands for; `null` for calls that are not alike. */
  public *ways(): CompileTask<Pass | null> {
    return null;
  }

  /** What keeps the calls that this view stands for from a node; `null` where one may come there. */
  public keptFrom(node: FlowNode): FailedTest | null {
    const ways = runCompileTask(this.ways());
    return ways === null ? null : FailedTest.before(node, ways);
  }

  public comesTo(node: FlowNode): boolean {
    return this.keptFrom(node) === null;
  }

  /** Whether each call that this view stands for comes to a node, whatever happens before it. */
  public surelyComesTo(node: FlowNode): boolean {
    return runCompileTask(this.ways())?.surely(node) === true;
  }

  /** What the calls that this view stands for give a parameter, by the text that says it; `undefined` where they differ. */
  public brings(_parameter: PlaceId): string | undefined {
    return undefined;
  }

  /** What an expression gives where it stands. */
  public seen(value: PlaceId): Value | undefined {
    return runCompileTask(this.seenTask(value));
  }

  public *seenTask(value: PlaceId): CompileTask<Value | undefined> {
    const raw = this.calls.seen(value);
    if (raw === undefined) return raw;
    const own = this.program.callSites.has(value) ? this.ground.returned?.(value, this) : null;
    const result = own == null ? null : yield* compileChild(own);
    return result ?? this.here(raw);
  }

  /** `null` for a place with a written type, and for one of the host's. */
  public at(place: PlaceId, path: readonly string[]): Level | null {
    return runCompileTask(this.#at(place, path));
  }

  readonly #unchecked = new WeakMap<Trail, { before: Level; after: Level }>();

  *#at(place: PlaceId, path: readonly string[]): CompileTask<Level | null> {
    if (writtenOf(this.program.place(place).kind) !== null || this.program.isHost(place)) return null;
    let level = yield* compileChild(this.levelOf(place));
    const repairs = this.ground.repairs.get(place);
    if (repairs !== undefined) {
      const trail = this.trailOf(place);
      if (trail === undefined) return this.downTo(level, path);
      const cached = this.#unchecked.get(trail);
      if (cached?.before === level) return this.downTo(cached.after, path);
      const before = level;
      // The write may be skipped, also by a break. A read still has to account for the unchecked input.
      for (const { store: d, path } of repairs) {
        if (trail.decider(d.path)?.site !== d.site) continue;
        const open = this.levels.nothing;
        level = yield* this.levels.changed(level, path, function* () { return open; });
      }
      this.#unchecked.set(trail, { before, after: level });
    }
    return this.downTo(level, path);
  }

  /** The stores of a value into a place, but for the arguments of a parameter, in source order: the one list of them. */
  public storesInto(place: PlaceId): readonly Definition[] {
    return this.ground.into.get(place) ?? NO_STORES;
  }

  /** The level at a path below one. */
  public downTo(from: Level, path: readonly string[]): Level {
    return path.reduce((level, step) => this.levels.down(level, step), from);
  }

  /** What the part that a reference names takes. */
  readonly ofRef: Ask = (ref) => this.#reference(ref);

  *#reference(ref: number, waiting?: (place: PlaceId) => boolean): CompileTask<Level> {
    if (ref === RAW) return this.levels.nothing;
    const { place, path } = this.#values.refs[ref]!;
    if (place < 0 || waiting?.(place) === true) return this.levels.unknown;
    return (yield* this.#at(place, path)) ?? this.levels.unknown;
  }

  // What a value is once the references in it are followed, for the one who asks after the walk

  /** A value with each reference replaced by what its place takes; still from outside where one does not say. */
  public resolved(value: Value): Value {
    return runCompileTask(this.levels.resolved(value, this.ofRef));
  }

  /** What stores that follow each other would make a place take: the cells of a literal, the two sides of a join. */
  public ofStores(stores: readonly Offered[]): Trail {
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
        runCompileTask(this.#offer(trail, store, this.ofRef, flows));
        ({ level } = trail);
        end = null;
      },
      trail: () => {
        trail.level = end ??= runCompileTask(this.#pulled(level, flows));
        return trail;
      },
    };
  }

  *#offer(
    trail: Trail,
    { path, value, site, call }: Offered,
    ask: Ask,
    flows: Flow[],
  ): CompileTask<void> {
    const { levels } = this;
    const nothing = this.#values.nothing;
    trail.level = yield* levels.changed(trail.level, path, function* (level) {
      if (value === null) return level;
      const made = yield* levels.brought(level, value, ask);
      const reached = levels.reached(value, made);
      if (reached !== nothing) flows.push({ path, value: reached });
      return made;
    });
    trail.add(site, trail.level, call, path.length === 0 ? value : null);
  }

  *#pulled(level: Level, flows: readonly Flow[]): CompileTask<Level> {
    let made = level;
    for (const { path, value } of flows)
      made = yield* this.levels.changed(made, path, (at) => this.levels.pulled(at, value, this.ofRef));
    return made;
  }

  /**
   * Lets `null` and fractions go along the references until nothing changes: both only ever come, also in a circle.
   * `places` stand in the order in which they were worked out, so what one refers to mostly stands before it.
   */
  *#spread(places: readonly PlaceId[]): CompileTask<void> {
    const askers = new Map<PlaceId, Set<PlaceId>>();
    for (const place of places)
      for (const { value } of this.#flows.get(place) ?? [])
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
      const level = yield* this.#pulled(own.level, this.#flows.get(place)!);
      if (level === own.level) continue;
      own.level = level;
      for (const asker of askers.get(place) ?? []) waiting.add(asker);
    }
  }

  /** A store as this view has it. */
  protected *storeOf(d: Definition): CompileTask<Store> {
    const { calls } = this;
    const seen = d.value === undefined ? undefined : yield* this.seenTask(d.value);
    const whole =
      d.value === undefined ? this.#values.of(kindBits("string")) : (seen ?? this.#values.unknown);
    const own = d.value === undefined || d.how === "elements" ? null : d.value;
    return {
      path: d.kind === "add" ? [...d.path, "element"] : d.path,
      value:
        d.how !== "elements"
          ? this.#values.copied(whole)
          : whole === this.#values.unknown
            ? whole
            : this.#values.copied(calls.elementOf(whole)),
      order: orderOf(d),
      site: d.site,
      draft: !d.node.mayRun || !this.ground.found.came(d.node),
      from: own,
      needs: own === null ? [] : this.placesRead(own, d.place),
    };
  }

  /** Works out what places take, each from its own stores. */
  protected *workOut(stores: ReadonlyMap<PlaceId, readonly Store[]>): CompileTask<void> {
    const all = new Map<PlaceId, Store[]>();
    // (code that nothing runs decides among itself alone)
    for (const [place, own] of stores) {
      const live = own.filter(({ draft }) => !draft);
      all.set(
        place,
        [...(live.length > 0 ? live : own)].sort((a, b) => a.order - b.order),
      );
    }
    this.#unwindCopies(all);
    for (const place of all.keys()) this.#unsettled.add(place);
    yield* this.#spread(yield* this.#solve(all));
    for (const place of all.keys()) this.#unsettled.delete(place);
  }

  /** What `workOut` found of a place. */
  protected workedOut(place: PlaceId): Trail | undefined {
    return this.#places.get(place);
  }

  /** Passing outside data straight back through unchanged copies supplies no independent decision (V30 §12). */
  #unwindCopies(stores: Map<PlaceId, Store[]>): void {
    const source = (store: Store): PlaceId | undefined => {
      if (store.from === null || store.path.length !== 0 || store.value === null) return undefined;
      if (this.#values.bareOfRefs(store.value) !== this.#values.outside) return undefined;
      return this.program.occurrenceOf.get(store.from);
    };
    const roots = new Map<PlaceId, PlaceId>();
    for (const [place, own] of stores) {
      if (own.length < 2) continue;
      for (const [i, store] of own.entries()) {
        let at = source(store);
        if (at === undefined || at === place) continue;
        const path = new Set<PlaceId>();
        while (!path.has(at) && !roots.has(at)) {
          this.levels.charge();
          const link = stores.get(at);
          if (link?.length !== 1) break;
          const next = source(link[0]!);
          if (next === undefined) break;
          path.add(at);
          at = next;
        }
        const root = roots.get(at) ?? at;
        for (const step of path) roots.set(step, root);
        if (root !== place) continue;
        own[i] = { ...store, value: this.#values.outside, from: null, needs: [] };
      }
    }
  }

  /**
   * Goes through each place's stores as far as what they refer to is known; the places left wait in a circle. Gives the
   * places in the order in which that ended.
   */
  *#solve(stores: ReadonlyMap<PlaceId, readonly Store[]>): CompileTask<readonly PlaceId[]> {
    const { levels } = this;
    const at = new Map<PlaceId, number>();
    const waiters = new Map<PlaceId, PlaceId[]>();
    const done = new Set<PlaceId>();
    const queue = [...stores.keys()];
    for (const place of queue) this.#places.set(place, new Trail(levels, levels.nothing));
    const isWaiting = (place: PlaceId): boolean => stores.has(place) && !done.has(place);
    // (a place that waits in a circle is not known to the others, and what a place checked itself brings it no more than
    // it takes by then)
    const ask = (own: PlaceId): Ask => (ref) => this.#reference(ref, (place) => place !== own && isWaiting(place));
    const take = (place: PlaceId, store: Store): CompileTask<void> => {
      const flows = this.#flows.get(place) ?? [];
      return this.#take(place, store, ask(place), flows);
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
        const store = yield* this.#kept(own[next]!, place);
        if (store.value !== null)
          levels.asks(this.downTo(trail.level, store.path), store.value, null, (ref) => {
            const { place: other } = this.#values.refs[ref]!;
            if (other !== place && isWaiting(other)) waits ??= other;
          });
        if (waits !== undefined) break;
        yield* take(place, store);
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
      // (what comes along references comes at the end)
      if (!this.#flows.has(place)) this.#unsettled.delete(place);
      for (const waiter of waiters.get(place) ?? []) queue.push(waiter);
      waiters.delete(place);
    }
    const left = [...stores.keys()].filter((place) => !done.has(place));
    if (left.length > 0 && !(yield* this.#suppose(left, stores)))
      for (const place of left)
        for (const store of stores.get(place)!.slice(at.get(place))) yield* take(place, yield* this.#kept(store, place));
    return [...done, ...left];
  }

  /**
   * What places take that wait for each other in a circle: supposed first by the stores that wait for none of them, then by
   * all stores, asked by what was supposed before. Where that comes back the same, each store brings no more than this as
   * long as the places hold no more before it, so it holds. A place asks itself what it takes by then, as elsewhere: what
   * was supposed too wide would else come back as wide. Gives whether it did; else the places are left as they were.
   */
  *#suppose(
    left: readonly PlaceId[],
    stores: ReadonlyMap<PlaceId, readonly Store[]>,
  ): CompileTask<boolean> {
    const { levels } = this;
    const inCircle = new Set(left);
    const before = left.map((place) => [place, this.#places.get(place)!] as const);
    for (let turn = 0; turn <= TURNS; turn += 1) {
      const made: (readonly [PlaceId, Trail, Flow[]])[] = [];
      // (what was supposed of a place is all that it takes, so who reads it counts on its checks)
      if (turn === 1) for (const place of left) this.#unsettled.delete(place);
      for (const place of left) {
        const supposed = this.#places.get(place)!;
        const trail = new Trail(levels, levels.nothing);
        this.#places.set(place, trail);
        this.#unsettled.add(place);
        const flows: Flow[] = [];
        for (const store of stores.get(place)!) {
          this.program.work.charge("momentSteps");
          if (turn === 0 && store.needs.some((each) => inCircle.has(each))) continue;
          yield* this.#offer(trail, yield* this.#kept(store, place), this.ofRef, flows);
        }
        trail.level = yield* this.#pulled(trail.level, flows);
        made.push([place, trail, flows]);
        this.#places.set(place, supposed);
        if (turn > 0) this.#unsettled.delete(place);
      }
      const isSame = turn > 0 && made.every(([place, { level }]) => level === this.#places.get(place)!.level);
      for (const [place, trail] of made) this.#places.set(place, trail);
      if (!isSame) continue;
      for (const [place, , flows] of made) if (flows.length > 0) this.#flows.set(place, flows);
      return true;
    }
    for (const [place, trail] of before) {
      this.#places.set(place, trail);
      this.#unsettled.add(place);
    }
    return false;
  }

  *#take(place: PlaceId, store: Store, ask: Ask, flows: Flow[]): CompileTask<void> {
    const trail = this.#places.get(place)!;
    if (store.from !== null && store.path.length === 0) {
      const record = yield* this.#recordOf(store.from);
      if (record !== null) {
        this.ground.records.set(store.from, record);
        trail.level = yield* this.levels.copied(trail.level, record);
        trail.add(store.site, trail.level);
        return;
      }
    }
    yield* this.#offer(trail, store, ask, flows);
    if (flows.length > 0) this.#flows.set(place, flows);
  }

  /** Preserve a closed record across the depth cut, using the literal's cells and sharing each unchanged projection. */
  *#recordOf(value: PlaceId): CompileTask<Level | null> {
    const { records, found, definitions } = this.ground;
    if (records.has(value)) return records.get(value)!;
    const raw = found.seen.get(value);
    if (raw === undefined || (raw.has & OPEN) !== 0 || found.values.closed(raw)) return null;
    const from = sourceOf(this.program, value);
    if (from !== null) {
      if (!fieldsOnly(from.path)) return null;
      const own = this.storesInto(from.root);
      if (own.length !== 1 || own[0]?.how !== "initializer" || own[0].value === undefined) return null;
      const root = records.get(own[0].value);
      if (root === undefined) return null;
      const level = this.downTo(root, from.path);
      return level.taken.answer === "decided" ? level : null;
    }
    const levels = new Map<PlaceId, Level>();
    const pending: { id: PlaceId; fields?: [string, PlaceId][] }[] = [{ id: value }];
    let cut = false;
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      this.levels.charge();
      const { id, fields } = at;
      if (fields !== undefined) {
        levels.set(id, this.levels.record(fields.map(([key, child]) => [key, levels.get(child)!])));
        continue;
      }
      const seen = found.seen.get(id);
      if (seen === undefined) return null;
      if (found.values.closed(seen) && seen.kinds !== OBJECT) {
        const { kind } = this.program.place(id);
        if (kind.kind !== "value" || !/^(boolean|duration|number|regex|string)Literal$/.test(kind.node) ||
            this.program.opOf.has(id)) return null;
        const level = yield* this.levels.brought(this.levels.nothing, seen, this.ofRef);
        if (level.taken.answer !== "decided" || this.levels.isOpen(level)) return null;
        levels.set(id, level);
        continue;
      }
      const types = this.program.hasOf.get(id);
      const type = types?.[0]?.type;
      if (types?.length !== 1 || type?.kind !== "object" || type.properties === null) return null;
      if (seen === found.values.unknown) cut = true;
      else if (seen.kinds !== OBJECT || seen.marks !== 0) return null;
      const parts: [string, PlaceId][] = [];
      pending.push({ id, fields: parts });
      for (const { name, type: ref } of type.properties) {
        if (ref.kind !== "ref") return null;
        const cells = definitions.cellDefs.get(ref.place);
        if (cells?.length !== 1 || cells[0]?.value === undefined) return null;
        parts.push([propertyStep(name), cells[0].value]);
        pending.push({ id: cells[0].value });
      }
    }
    return cut ? levels.get(value)! : null;
  }

  /** The places other than `place` that say more of the expression `value`. */
  public placesRead(value: PlaceId, place?: PlaceId): readonly PlaceId[] {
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
      const seen = this.ground.found.seen.get(leaf);
      const refs = seen === undefined || (seen.marks & OUTSIDE) === 0 ? null : seen.refs;
      for (const [ref] of this.#values.trees.entries(refs))
        if (ref !== RAW && this.#values.refs[ref]!.place >= 0) needs.add(this.#values.refs[ref]!.place);
    }
    if (place !== undefined) needs.delete(place);
    return [...needs];
  }

  /**
   * A store with its value as the places it was read from left it (ADR 0021 rule 1.1: a refused value changes nothing), and
   * an operation as those operands make it.
   */
  *#kept(store: Store, place: PlaceId): CompileTask<Store> {
    const { from, value } = store;
    if (from === null || value === null) return store;
    const own = yield* this.calls.after(from, (leaf) => this.#operand(leaf, from, place));
    return own === undefined || own === this.ground.found.seen.get(from)
      ? store
      : { ...store, value: this.#values.copied(own) };
  }

  *#operand(leaf: PlaceId, from: PlaceId, place?: PlaceId): CompileTask<Value> {
    const raw = (yield* this.seenTask(leaf))!;
    if (leaf !== from) return yield* this.leafTask(leaf, raw, true);
    if (place === undefined) return this.program.hasOf.has(leaf) ? yield* this.leafTask(leaf, raw, true) : raw;
    return sourceOf(this.program, leaf)?.root === place ? raw : yield* this.leafTask(leaf, raw, false);
  }

  /** What a read of a place gives, by what that place takes; with `whole`, also what data from outside was checked to be. */
  public leaf(place: PlaceId, raw: Value, whole = true): Value {
    return runCompileTask(this.leafTask(place, raw, whole));
  }

  public *leafTask(place: PlaceId, raw: Value, whole: boolean): CompileTask<Value> {
    if (this.program.hasOf.has(place)) return yield* this.calls.literal(place, raw, (cell) => this.#cell(cell));
    const source = sourceOf(this.program, place);
    const own = source === null ? raw : yield* this.#readFrom(source, raw);
    return whole ? yield* this.levels.resolved(own, this.ofRef) : own;
  }

  /** What a read gives of what the walk says stands there, without what the place's own stores refused. */
  *#readFrom({ root, path }: Source, value: Value): CompileTask<Value> {
    const level = yield* this.#at(root, path);
    if (level === null) return value;
    // A test that the source's check rules out brings no value through a literal either.
    if (path.length > 0 && fieldsOnly(path) && level.taken.answer === "nothing" && !this.#unsettled.has(root)) {
      let held = this.trailOf(root)?.single ?? null;
      for (const step of path) {
        if (held === null) break;
        held = this.calls.part(held, step);
      }
      if (held === this.#values.nothing) return held;
    }
    // A computed selection can still bring the untested sibling of a tested field (V30 §13).
    if (
      level.taken.answer === "nothing" &&
      path.includes("element") &&
      path.at(-1) !== "element" &&
      (value.bare & ~NULL) === 0
    )
      return this.#values.loose(value);
    const own = this.levels.fitted(value, level);
    // (a parameter may also hold what a call brings and nobody checked)
    const isChecked = this.program.place(root).kind.kind === "binding" && !this.#unsettled.has(root);
    if (!isChecked || level.taken.answer !== "decided" || (own.marks & (UNKNOWN | SUMMED | UNMET)) !== 0) return own;
    let { kinds, marks } = own;
    if ((marks & OUTSIDE) !== 0) {
      // (data from outside has the variable's type, whichever call brought it)
      kinds &= this.levels.valueOf(level).kinds | NULL;
      marks &= ~PASSED;
    } else if (path.length === 0 && !level.nullable && (kinds & ~NULL) !== 0)
      // (a variable that no store brings a `null` never holds one: the walk joins the calls that may give it one)
      kinds &= ~NULL;
    return kinds === own.kinds && marks === own.marks
      ? own
      : this.#values.with(own, { kinds, marks, bare: own.bare & kinds });
  }

  *#cell(cell: PlaceId): CompileTask<Value | undefined> {
    if (this.calls.readerDefault(cell) !== undefined)
      return yield* this.calls.after(cell, (leaf) => this.#operand(leaf, cell));
    const own = yield* this.seenTask(cell);
    return own === undefined ? own : yield* this.leafTask(cell, own, false);
  }

  // What a store brings, for its verdict

  readonly #made = new Map<PlaceId, Value | undefined>();

  /** What a value is once the references are followed, without what the place it was read from refused. */
  public brought(value: PlaceId, raw: Value, elements = false): { readonly value: Value; readonly late: boolean } {
    const whole = this.resolved(raw);
    if (elements) return { value: whole, late: false };
    // (what an operator makes is worked out once, however many of its operators ask)
    const again = runCompileTask(this.calls.after(value, (leaf) => this.#operand(leaf, value), this.#made));
    if (again !== undefined && again !== this.seen(value)) return { value: this.resolved(again), late: false };
    const from = sourceOf(this.program, value);
    const own = from === null ? whole : runCompileTask(this.#readFrom(from, whole));
    return { value: own, late: own === this.#values.nothing && whole !== own };
  }

  /** What a store brings its place for good, as the places it was read from left it. */
  public offered(d: Definition): Value | null {
    const { value } = runCompileTask(this.#kept(runCompileTask(this.storeOf(d)), d.place));
    return value === null ? null : lasting(this.#values, value);
  }
}

/** A value as it counts for the type of its place: true at any moment. */
export function lasting(values: Values, value: Value): Value {
  const own = values.copied(values.stored(value));
  return (own.marks & UNMET) !== 0 ? own : values.timeless(own);
}

/** For all calls together: a parameter without a written type is not known, nor is what hangs on one. */
export class AllCalls extends Takes {
  public constructor(program: CoreProgram, definitions: DefinitionIndex, found: Found, calls: InCall) {
    const into = new Map<PlaceId, Definition[]>();
    const levels = new Levels(found.values, found, calls, () => program.work.charge("momentSteps"));
    const repairs = new Map<PlaceId, { store: Definition; path: readonly string[] }[]>();
    super({ program, found, calls, levels, into, repairs, definitions, records: new Map() }, 0);
    const loops = [...definitions.declOf.values()].filter(({ kind }) => kind === "const");
    // A speaker in a literal keeps its identity. A store through it can reach a field outside the literal.
    const through = program.speakers.size === 0 ? [] : [...definitions.cellDefs].flatMap(([place, defs]) =>
      program.hasOf.has(place) ? defs.filter((d) => d.path.length > 0) : [],
    );
    const all = [...definitions.storeDefs, ...definitions.transferDefs, ...loops, ...through].filter(
      (d) =>
        d.orig === undefined && (d.kind === "whole" || d.kind === "add" || d.how === "loop variable"),
    );
    const stores = new Map<PlaceId, Store[]>();
    for (const d of all.flatMap((each) => calls.fields.stores(each))) {
      program.work.charge("momentSteps");
      const { kind } = program.place(d.place);
      if (d.value !== undefined && d.how !== "argument") {
        const own = into.get(d.place);
        if (own === undefined) into.set(d.place, [d]);
        else own.push(d);
      }
      if (kind.kind !== "binding" && kind.kind !== "result" && !calls.fields.has(d.place)) continue;
      if (writtenOf(kind) !== null || program.isHost(d.place)) continue;
      const own = stores.get(d.place);
      const store = runCompileTask(this.storeOf(d));
      if (own === undefined) stores.set(d.place, [store]);
      else own.push(store);
    }
    for (const own of into.values()) own.sort((a, b) => orderOf(a) - orderOf(b));
    const tested = new Map<PlaceId, { node: FlowNode; path: readonly string[] }[]>();
    for (const { condition, file, branches, falseExit } of program.flow.conditionUses) {
      const test = conditionShape(program.identity.sourceOf(condition));
      if (test.kind !== "type") continue;
      const value = placeAt(program, file, unwrap(test.tested).span);
      const source = value === undefined ? null : sourceOf(program, value);
      if (source === null || source.path.length === 0 || !fieldsOnly(source.path)) continue;
      const list = tested.get(source.root) ?? [];
      for (const node of falseExit === true ? branches.slice(0, 1) : branches)
        if (node.mayRun) list.push({ node, path: source.path });
      tested.set(source.root, list);
    }
    for (const [root, guards] of tested) {
      const own = into.get(root) ?? [];
      const initial = own.filter((d) => d.path.length === 0);
      if (initial.length !== 1 || initial[0]?.value === undefined) continue;
      // An explicitly stored literal field is itself an ingress, even if its value is outside data.
      if (program.hasOf.has(initial[0].value)) continue;
      const entry = found.seen.get(initial[0].value);
      if (entry === undefined) continue;
      const start = (node: FlowNode) => program.position(node);
      guards.sort((a, b) => start(a.node) - start(b.node));
      const active: typeof guards = [];
      let next = 0;
      for (const d of [...own].sort((a, b) => start(a.node) - start(b.node))) {
        if (d.path.length === 0 || d.value === undefined) continue;
        const at = start(d.node);
        while (next < guards.length && start(guards[next]!.node) <= at) active.push(guards[next++]!);
        while (active.length && program.positionEnd(active.at(-1)!.node) < at) active.pop();
        for (const { node, path } of active) {
          levels.charge();
          if (node.region !== d.node.region || program.positionEnd(node) < at) continue;
          if (!path.every((step, i) => step === d.path[i])) continue;
          const field = path.reduce<Value | null>((v, step) => v && calls.part(v, step), entry);
          if (field === null || (field.kinds & ~NULL) !== 0 || (field.marks & UNKNOWN) !== 0) continue;
          const list = repairs.get(root);
          if (list === undefined) repairs.set(root, [{ store: d, path }]);
          else list.push({ store: d, path });
          break;
        }
      }
    }
    runCompileTask(this.workOut(stores));
  }

  public trailOf(place: PlaceId): Trail | undefined {
    return this.workedOut(place);
  }

  protected here(raw: Value): Value {
    return raw;
  }

  protected *levelOf(place: PlaceId): CompileTask<Level> {
    if (this.program.place(place).kind.kind === "parameter") return this.levels.of(EACH_CALL);
    return this.trailOf(place)?.level ?? (this.ground.found.took.has(place) ? this.levels.unknown : this.levels.nothing);
  }
}

/**
 * The same, but that a variable of the script takes what each call that stores into it brings (V30 §12: one type for all
 * calls). It asks only the view before it, so that nothing hangs on the order of the questions.
 */
export class EachStored extends Takes {
  readonly #trails = new Map<PlaceId, Trail | undefined>();

  public constructor(
    ground: Ground,
    private readonly before: Takes,
    round: number,
    /** What the stores of a variable bring, call by call; `null` where it is none of the script's. */
    private readonly storesOf: (place: PlaceId) => Trail | null,
  ) {
    super(ground, round);
  }

  public trailOf(place: PlaceId): Trail | undefined {
    if (this.#trails.has(place)) return this.#trails.get(place);
    const own = this.before.trailOf(place);
    let made = own;
    if (own !== undefined && (own.level.nullable || this.levels.isOpen(own.level))) {
      const each = this.storesOf(place);
      if (each !== null && each.level.taken.answer !== "not known") made = each;
    }
    this.#trails.set(place, made);
    return made;
  }

  protected here(raw: Value): Value {
    return raw;
  }

  protected *levelOf(place: PlaceId): CompileTask<Level> {
    return this.trailOf(place)?.level ?? this.before.at(place, [])!;
  }
}

/** The same, but that one variable takes what is supposed of it (`Views`). */
export class Supposed extends Takes {
  public constructor(
    private readonly before: Takes,
    round: number,
    private readonly place: PlaceId,
    private readonly trail: Trail,
  ) {
    super(before.ground, round);
  }

  public trailOf(place: PlaceId): Trail | undefined {
    return place === this.place ? this.trail : this.before.trailOf(place);
  }

  protected here(raw: Value): Value {
    return raw;
  }

  protected *levelOf(place: PlaceId): CompileTask<Level> {
    return place === this.place ? this.trail.level : this.before.at(place, [])!;
  }
}

/** What one call has of its own (`OneCall`). */
export interface Own {
  readonly given: Given;
  /** The same, by the text that says what it is. */
  readonly facts: ReadonlyMap<PlaceId, string>;
  /**
   * The view of the calls that are alike in all on which `place` hangs, in which it is worked out for each of them; `null`
   * for a place of no call.
   */
  readonly holding: (place: PlaceId) => OneCall | null;
  /** The places from which what `place` takes is worked out, itself among them. */
  readonly around: (place: PlaceId) => readonly PlaceId[];
  readonly ways: () => CompileTask<Pass | null>;
}

/** For one call: what its arguments make of the parameters, and of all that hangs on them. */
export class OneCall extends Takes {
  public constructor(
    ground: Ground,
    private readonly outer: Takes,
    private readonly own: Own,
  ) {
    super(ground, outer.round);
  }

  public trailOf(place: PlaceId): Trail | undefined {
    return runCompileTask(this.#trail(place));
  }

  readonly #holding = new Map<PlaceId, OneCall | null>();

  *#trail(place: PlaceId): CompileTask<Trail | undefined> {
    const known = this.workedOut(place);
    if (known !== undefined) return known;
    // (one place has one type in a call, whoever asks: what its stores are held to is what a read of it counts on)
    let holding = this.#holding.get(place);
    if (holding === undefined) this.#holding.set(place, (holding = this.own.holding(place)));
    if (holding === null) return this.outer.trailOf(place);
    if (holding !== this) return yield* compileChild(holding.#trail(place));
    const stores = new Map<PlaceId, readonly Store[]>();
    for (const each of this.own.around(place))
      if (this.workedOut(each) === undefined && this.own.holding(each) === this)
        stores.set(each, yield* this.#storesOf(each));
    yield* this.workOut(stores);
    return this.workedOut(place);
  }

  protected here(raw: Value): Value {
    return this.calls.of(raw, this.own.given);
  }

  public override ways(): CompileTask<Pass | null> {
    return this.own.ways();
  }

  public override brings(parameter: PlaceId): string | undefined {
    return this.own.facts.get(parameter);
  }

  protected *levelOf(place: PlaceId): CompileTask<Level> {
    return (yield* this.#trail(place))?.level ?? this.outer.at(place, [])!;
  }

  *#storesOf(place: PlaceId): CompileTask<readonly Store[]> {
    const ways = yield* compileChild(this.ways());
    const live = this.storesInto(place).filter((d) => d.how !== "parameter default" && ways?.comes(d.node) !== false);
    const stores: Store[] = [];
    for (const d of live) stores.push(yield* this.storeOf(d));
    const given = this.own.given(place);
    if (given === undefined) return stores;
    const { values, took } = this.ground.found;
    const value = lasting(values, values.asWide(given, took.get(place) ?? given));
    // (what the call brings comes before every store of the body)
    const site = this.program.place(place).site ?? { file: 0, start: 0, end: 0 };
    const first = { path: [], value, order: -(2 ** 60), site, draft: false, from: null, needs: [] };
    return [first, ...stores];
  }
}

/** Only named fields follow a single record. An index or a loop visit can select different cells. */
function fieldsOnly(path: readonly string[]): boolean {
  return path.every((step) => step !== "element" && step !== EACH);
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

/** Direct uses of a path, including through unchanged copies of an enclosing object (V30 §12). */
export class CopyUses {
  readonly #reads = new Map<PlaceId, PlaceId[]>();
  readonly #next = new Map<PlaceId, PlaceId[]>();
  readonly #copies = new Map<PlaceId, Definition>();

  public constructor(private readonly view: Takes) {
    const { program, into } = view.ground;
    const add = (index: Map<PlaceId, PlaceId[]>, key: PlaceId, value: PlaceId) => {
      view.levels.charge();
      const list = index.get(key);
      if (list === undefined) index.set(key, [value]);
      else list.push(value);
    };
    for (const [value, root] of program.occurrenceOf) add(this.#reads, root, value);
    for (const [value, { owner }] of program.projOf) add(this.#next, owner, value);
    for (const [root, stores] of into) {
      const [d] = stores;
      if (stores.length !== 1 || d?.how !== "initializer" || d.value === undefined) continue;
      if (writtenOf(program.place(root).kind) === null) this.#copies.set(d.value, d);
    }
  }

  /** null for an unused path, undefined if a whole use could observe it indirectly. */
  public first<T extends { path: readonly string[] }>(
    d: Definition,
    conflicts: readonly T[],
  ): { site: SourceSite; said: T } | null | undefined {
    const { program } = this.view.ground;
    interface Paths {
      below: Map<string, Paths>;
      conflict?: T;
    }
    const paths: Paths = { below: new Map() };
    for (const conflict of conflicts) {
      let at = paths;
      for (const step of conflict.path) {
        this.view.levels.charge();
        let next = at.below.get(step);
        if (next === undefined) at.below.set(step, (next = { below: new Map() }));
        at = next;
      }
      at.conflict = conflict;
    }
    let first: { site: SourceSite; said: T } | null = null;
    const pending: { value: PlaceId; at: Paths }[] = [];
    const follow = (root: PlaceId, at: Paths) => {
      for (const value of this.#reads.get(root) ?? []) {
        const node = program.occNode.get(value);
        if (node?.mayRun === false) continue;
        // A use before the loop cannot observe a later copy, even through a new binding.
        if (node != null && node.region === d.node.region && node.loops.length === 0 &&
            d.node.loops.length > 0 && program.flow.regions[node.region]?.kind === "file" &&
            program.position(node) < program.position(d.node) && program.positionEnd(node) >= program.position(d.node))
          continue;
        pending.push({ value, at });
      }
    };
    follow(d.place, paths);
    for (let use = pending.pop(); use !== undefined; use = pending.pop()) {
      this.view.levels.charge();
      const { value, at } = use;
      if (value === d.value || value === d.into) continue;
      if (at.conflict !== undefined) {
        const site = program.place(value).site;
        if (site === null) return undefined;
        if (first === null || site.file < first.site.file ||
            (site.file === first.site.file && site.start < first.site.start))
          first = { site, said: at.conflict };
        continue;
      }
      const next = this.#next.get(value);
      if (next === undefined) {
        const copy = this.#copies.get(value);
        if (copy === undefined) return undefined;
        follow(copy.place, at);
        continue;
      }
      for (const part of next) {
        const below = at.below.get(program.projOf.get(part)!.step.key);
        if (below !== undefined) pending.push({ value: part, at: below });
      }
    }
    return first;
  }
}

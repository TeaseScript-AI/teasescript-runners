import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import type { FunctionId, FunctionSignature, PlaceId, SourceSite } from "../../graph.js";
import { writtenOf } from "../contract.js";
import type { Definition } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { type Arrivals, arrivalsOf, factsKey, type Follows, type Reaching } from "../invocations/arrivals.js";
import type { CoreProgram } from "../program.js";
import type { Given } from "./in-call.js";
import { pathOf } from "./paths.js";
import { type CallKind, EachStored, type Ground, OneCall, Supposed, type Takes, Trail } from "./takes.js";
import { LOST, RAW, type Value } from "./values.js";
import type { Pass } from "./ways.js";

/*
 * Which view answers a question (V30 §11: each call types a parameter without a written type from its argument, and the
 * variables that depend on it): the one for all calls where nothing asked about hangs on a parameter, else one for each
 * call that may come, by what it gives the parameters that matter. A store, what it reads, what stands in for that and
 * its check all ask the same views, so an answer of one call is never held against that of another.
 */

/**
 * The kinds of calls of one function that are gone through one by one. Of a function that is called in more ways the
 * view for all calls is asked: it says of what hangs on a parameter that it is not known, never that it fits.
 */
const MOST_CALLS = 64;
/**
 * How often what the script's own variables take is worked out anew from the calls that store into them, where that still
 * changes: such a variable may be stored into another by a second function, or handed to one. Each time says no more than
 * holds by what the time before said, so of what still changes then it is not known what it takes.
 */
const MOST_ROUNDS = 8;
/** How often what a variable takes that is stored into itself is supposed anew. */
const TURNS = 2;

/** One kind of call: its view, and the outermost calls that bring it. */
export interface Row {
  readonly view: Takes;
  /** What it gives the parameters asked about; `null` for all calls together. */
  readonly given: Given | null;
  /** The same, by the text that says what it is. */
  readonly facts: Facts;
  /** The first of them in the source. */
  readonly first: SourceSite | null;
  readonly sites: () => readonly SourceSite[];
}

export interface Rows {
  readonly list: readonly [Row, ...Row[]];
  /** The parameters by which the calls are told apart. */
  readonly needed: ReadonlySet<PlaceId>;
  /** Whether what the places take is the same in each call. */
  readonly isFixed: boolean;
}

type Facts = ReadonlyMap<PlaceId, string>;
const NO_FACTS: Facts = new Map();
type Reacher = (fn: FunctionId, needed: readonly PlaceId[]) => Reaching<string>;

/**
 * The kinds of calls of each function in which a check hangs on the call, for a plan that picks it by the call: they are
 * numbered from 0, in the order of the first outermost call of each.
 */
export interface CallNumbers {
  readonly kinds: ReadonlyMap<FunctionId, number>;
  /**
   * What each call of such a function hands on, by the expression that it gives: a number, or one for each number of the
   * function that it stands in. A call that never comes hands on the last number, for which no check is named: one that did
   * come would stop the run.
   */
  readonly calls: ReadonlyMap<PlaceId, number | readonly number[]>;
}
const NONE: ReadonlySet<PlaceId> = new Set();
const bySource = (a: SourceSite, b: SourceSite): number => a.file - b.file || a.start - b.start;

export class Views {
  readonly #program: CoreProgram;
  readonly #arrivals: Arrivals;
  readonly #functions: ReadonlyMap<unknown, FunctionSignature>;
  /** By their round: the views of the calls ask what that round says of the script's own variables. */
  readonly #rounds: Takes[];
  readonly #factOf = new Map<string, Value>();

  readonly #ground: Ground;
  /** Where each call enters what it calls, by where its caller goes on. */
  readonly #enters: ReadonlyMap<FlowNode, FlowNode>;

  public constructor(all: Takes) {
    const { ground } = all;
    const { program } = ground;
    this.#ground = ground;
    this.#program = program;
    this.#functions = new Map(program.functions.map((each) => [program.functionRegion(each.id), each]));
    this.#arrivals = arrivalsOf(program);
    this.#rounds = [all];
    this.#enters = new Map(program.flow.sites.map(({ callIn, callOut }) => [callOut, callIn]));
    ground.returned = (value, view) => this.#returned(value, view);
    ground.calls.ownerOf = (place) => this.#ownerOf(place);
  }

  /** For all calls together. */
  public get shared(): Takes {
    return this.#rounds[this.#last]!;
  }

  #settled: number | undefined;
  /** The round that all is asked of: nothing changes after it of what the script's own variables take. */
  get #last(): number {
    return (this.#settled ??= this.#settle());
  }

  #settle(): number {
    const [all] = this.#rounds as [Takes];
    const open = [...this.#ground.into.keys()].filter((place) => {
      const level = this.#program.place(place).kind.kind === "binding" ? all.trailOf(place)?.level : undefined;
      return level !== undefined && (level.nullable || all.levels.isOpen(level));
    });
    let last = 0;
    for (let turn = 0; turn < MOST_ROUNDS && open.length > 0; turn += 1) {
      const [before, at] = [last, this.#rounds.length];
      const view = this.#rounds[before]!;
      const next = new EachStored(this.#ground, view, at, (place) => this.#storedInto(place, before));
      this.#rounds.push(next);
      last = at;
      const changes = open.filter((place) => next.trailOf(place)!.level !== view.trailOf(place)!.level);
      this.#factsAt[at] = this.#factsAfter(before, at, changes);
      if (changes.length === 0) break;
    }
    return last;
  }

  /** For each round the one whose kinds of calls it has: the same as before where nothing changed that a call may bring. */
  readonly #factsAt = [0];

  #factsAfter(before: number, round: number, changes: readonly PlaceId[]): number {
    return changes.some((place) => this.#behindCalls.has(place)) ? round : this.#factsAt[before]!;
  }

  #allBehindCalls: ReadonlySet<PlaceId> | undefined;
  /** The places from which something that a call brings is worked out, however far back. */
  get #behindCalls(): ReadonlySet<PlaceId> {
    if (this.#allBehindCalls !== undefined) return this.#allBehindCalls;
    const program = this.#program;
    const { calls } = this.#ground;
    const values = new Set<PlaceId>();
    for (const { id, parameters } of program.functions) {
      for (const { bound } of this.#arrivals.callsOf(id)) for (const { value } of bound?.values() ?? []) values.add(value);
      for (const parameter of parameters) {
        const given = program.parameterDefaults.get(parameter);
        if (given !== undefined) values.add(given);
      }
    }
    const met = new Set<PlaceId>();
    // (a set gives what is added while it is gone through)
    for (const value of values) {
      program.work.charge("momentSteps");
      const from = new Set(this.#readBy(value));
      for (const part of [...calls.leaves(value), ...calls.cellsOf(value)]) {
        let at = part;
        for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) at = step.owner;
        const site = program.callSites.get(at);
        if (site !== undefined) from.add(program.functionOf(site.call.fn).result);
      }
      for (const place of from) {
        if (met.has(place)) continue;
        met.add(place);
        for (const store of this.#rounds[0]!.storesInto(place)) if (store.value !== undefined) values.add(store.value);
      }
    }
    return (this.#allBehindCalls = met);
  }

  /** Who finds the kinds of calls, by the round that says what their arguments are and by whether only sure ones count. */
  readonly #reachers = new Map<string, Reacher>();

  #reacher(of: number, certain = false): Reacher {
    const round = this.#factsAt[of]!;
    const key = `${round} ${certain}`;
    let made = this.#reachers.get(key);
    if (made === undefined) {
      // (an argument is as the place it is read from holds it, as any other store is)
      const fact = (value: PlaceId): string => runCompileTask(this.#handedOver(value, this.#rounds[round]!));
      made = this.#arrivals.reacher(fact, this.#followsIn(round), MOST_CALLS, certain);
      this.#reachers.set(key, made);
    }
    return made;
  }

  #followsIn(round: number): Follows<string> {
    const program = this.#program;
    const { calls, found } = this.#ground;
    return {
      caller: ({ site }) => (site.node === null ? null : (this.around(site.node)?.id ?? null)),
      passes: (value, caller) => this.#passes(value, caller),
      whole: (value) => {
        const from = calls.seen(value)?.from ?? -1;
        if (from < 0) return null;
        const { parameter, path } = found.values.originOf(from);
        // (one with a written type holds that, whatever the call brings)
        return path.length === 0 && writtenOf(program.place(parameter).kind) === null ? parameter : null;
      },
      through: (value, caller, facts) => {
        const own = new Map(this.#passes(value, caller).map((each) => [each, facts.get(each)!]));
        return runCompileTask(this.#handedOver(value, this.#viewOf(program.functionOf(caller), own, round)));
      },
      before: ({ site: { node } }) => {
        const fn = node === null ? null : this.around(node);
        return fn === null ? [] : [...this.#testedBefore(fn, node!)];
      },
      surely: ({ site: { node } }, caller, facts) => {
        const enters = this.#enters.get(node!) ?? node!;
        return this.#viewOf(program.functionOf(caller), facts, round).surelyComesTo(enters);
      },
    };
  }

  // Which view to ask

  /** The function in which a node stands, also in a block of it. */
  public around(node: FlowNode): FunctionSignature | null {
    const { flow } = this.#program;
    for (let at: number | null = node.region; at !== null && at >= 0; at = flow.regions[at]!.parent) {
      const fn = this.#functions.get(flow.regions[at]);
      if (fn !== undefined) return fn;
    }
    return null;
  }

  /**
   * The node at which what a store brings stands: an argument in the caller, though its store takes effect in the function
   * that is called.
   */
  public standing(d: Definition): FlowNode {
    const site = d.how !== "argument" || d.value === undefined ? null : this.#program.place(d.value).site;
    return (site === null ? null : this.#program.exprAt(site)) ?? d.node;
  }

  /**
   * The views to ask what stands at `node`, of what is worked out from `values` and of what `places` take. The calls stand
   * in the source's order of the first outermost call of each; the view for all calls is among them where not every call
   * was followed.
   */
  public about(node: FlowNode, values: readonly PlaceId[], places: readonly PlaceId[]): Rows {
    return this.#rowsOf(node, values, places, this.#last);
  }

  #rowsOf(node: FlowNode, values: readonly PlaceId[], places: readonly PlaceId[], round: number): Rows {
    const view = this.#rounds[round]!;
    const all: Row = { view, given: null, facts: NO_FACTS, first: null, sites: () => [] };
    const fn = this.around(node);
    const needed = fn === null ? NONE : this.#needed(fn, node, values, places);
    if (needed.size === 0) return { list: [all], needed, isFixed: true };
    const isFixed = places.length > 0 && places.every((place) => this.#hangsOn(place).size === 0);
    const { list, whole } = this.#arriving(false, fn!, needed, round);
    const [first, ...others] = whole ? list : [...list, all];
    return { list: first === undefined ? [all] : [first, ...others], needed, isFixed };
  }

  /** Whether each call has a place of its own. */
  public isOwn(place: PlaceId): boolean {
    return this.#ownerOf(place) !== null;
  }

  /** The calls that surely run, told apart by `needed`. */
  public surely(fn: FunctionSignature, needed: ReadonlySet<PlaceId>): readonly Row[] {
    return needed.size === 0 ? [] : this.#arriving(true, fn, needed, this.#last).list;
  }

  /** For each parameter in `needed` with a default of its own, a call that leaves it out, of which no more is known. */
  public leavingOut(fn: FunctionSignature, needed: ReadonlySet<PlaceId>): readonly Takes[] {
    return [...needed].flatMap((parameter) => {
      const given = this.#program.parameterDefaults.get(parameter);
      if (given === undefined || writtenOf(this.#program.place(parameter).kind) !== null) return [];
      if (this.#passes(given, fn.id).length > 0) return [];
      const { stood, values } = this.#ground.found;
      const isLeftOut = this.#arrivals
        .callsOf(fn.id)
        .some(({ bound, site }) => site.node?.mayRun !== false && bound?.has(parameter) === false);
      if (isLeftOut) {
        const fact = runCompileTask(this.#handedOver(given, this.shared));
        return fact === "" ? [] : [this.#viewOf(fn, new Map([[parameter, fact]]), this.#last)];
      }
      // (no way leads to a default that every call replaces: what the script writes there it is all the same)
      const own = stood.get(given);
      if (own === undefined || !values.closed(own)) return [];
      let made = this.#untried.get(parameter);
      if (made === undefined) this.#untried.set(parameter, (made = this.#leftOut(fn, parameter, values.left(own))));
      return [made];
    });
  }
  readonly #untried = new Map<PlaceId, Takes>();

  /**
   * A call that brings a parameter `value` where none does. The walk never saw it, so no test says what is left of it: only
   * where nothing tests or changes what an expression is read from is it what stands there.
   */
  #leftOut(fn: FunctionSignature, parameter: PlaceId, value: Value): Takes {
    const { calls, found, into } = this.#ground;
    const facts = new Map([[parameter, this.#factFor(value)]]);
    const given = this.#given(facts);
    const untried = (read: PlaceId): Value | undefined => {
      const path: string[] = [];
      let at = read;
      for (;;) {
        this.#program.work.charge("momentSteps");
        const from = pathOf(this.#program, at);
        if (from === null || found.mayBeLess(from.root)) return undefined;
        path.unshift(...from.path);
        const stores = into.get(from.root) ?? [];
        if (from.root === parameter)
          return stores.every(({ how }) => how === "argument" || how === "parameter default")
            ? (path.reduce<Value | null>((part, step) => (part === null ? part : calls.part(part, step)), value) ?? undefined)
            : undefined;
        const [store] = stores;
        const isCopy = stores.length === 1 && store!.how === "initializer" && store!.value !== undefined;
        if (!isCopy || writtenOf(this.#program.place(from.root).kind) !== null) return undefined;
        at = store!.value!;
      }
    };
    return new OneCall(this.#ground, this.shared, {
      given,
      facts,
      holding: () => null,
      around: (place) => [place],
      ways: () => this.#waysOf(fn.id, facts),
      untried,
    });
  }

  readonly #grouped = new Map<string, { readonly list: readonly Row[]; readonly whole: boolean }>();

  #arriving(certain: boolean, fn: FunctionSignature, needed: ReadonlySet<PlaceId>, round: number) {
    const formals = [...needed].sort((a, b) => a - b);
    const key = `${certain} ${fn.id} ${round} ${formals.join(" ")}`;
    let made = this.#grouped.get(key);
    if (made === undefined) {
      const { arrived, incomplete } = this.#reacher(round, certain)(fn.id, formals);
      const list = [...arrived]
        .sort((a, b) => bySource(a.first.call.site, b.first.call.site))
        .map(({ facts, first, calls }) => ({
          view: this.#viewOf(fn, facts, round),
          given: this.#given(facts),
          facts,
          first: first.call.site,
          sites: () => calls().map(({ call }) => call.site),
        }));
      this.#grouped.set(key, (made = { list, whole: incomplete.size === 0 }));
    }
    return made;
  }

  /** The parameters of `fn` on which hangs what is worked out at `node` from `values` and what `places` take. */
  #needed(
    fn: FunctionSignature,
    node: FlowNode,
    values: readonly PlaceId[],
    places: readonly PlaceId[],
  ): ReadonlySet<PlaceId> {
    const needed = new Set<PlaceId>();
    if (!this.#isTypedByCall(fn)) return needed;
    for (const value of values) this.#gather(fn, value, needed);
    for (const place of places) if (this.#ownerOf(place) === fn.id) this.#add(this.#hangsOn(place), needed);
    if (needed.size > 0) this.#add(this.#testedBefore(fn, node), needed);
    return needed;
  }

  #add(from: ReadonlySet<PlaceId>, into: Set<PlaceId>): void {
    for (const each of from) into.add(each);
  }

  /** Adds the parameters of `fn` on which a value hangs: those it copies, and those that type what it is read from. */
  #gather(fn: FunctionSignature, value: PlaceId, into: Set<PlaceId>): void {
    const { copied, read } = this.#restsOn(fn, value);
    this.#include(fn, copied, into);
    for (const place of read) this.#add(this.#hangsOn(place), into);
  }

  /** Adds parameters of `fn`, with those from which a default is worked out that a call leaves one of them to. */
  #include(fn: FunctionSignature, parameters: Iterable<PlaceId>, into: Set<PlaceId>): void {
    const pending = [parameters[Symbol.iterator]()];
    while (pending.length > 0) {
      const next = pending.at(-1)!.next();
      if (next.done) {
        pending.pop();
        continue;
      }
      const parameter = next.value;
      if (into.has(parameter)) continue;
      into.add(parameter);
      const given = this.#program.parameterDefaults.get(parameter);
      if (given === undefined) continue;
      if (this.#arrivals.callsOf(fn.id).some(({ bound }) => bound?.has(parameter) !== true))
        pending.push(this.#restsOn(fn, given).copied.values());
    }
  }

  readonly #rests = new Map<PlaceId, Rest>();

  /** What a value in a body of `fn` is worked out from, the arguments of the calls in it too. */
  #restsOn(fn: FunctionSignature | null, value: PlaceId): Rest {
    const known = this.#rests.get(value);
    if (known !== undefined) return known;
    const { calls } = this.#ground;
    const program = this.#program;
    const copied = new Set<PlaceId>();
    const read = new Set<PlaceId>();
    const every = new Set<PlaceId>();
    const pending = new Set([value]);
    // (a set gives what is added while it is gone through)
    for (const each of pending) {
      program.work.charge("momentSteps");
      for (const from of calls.copied(calls.seen(each), calls.hangsOn(each)))
        if (fn?.parameters.includes(from) === true) copied.add(from);
      for (const place of this.#readBy(each)) {
        every.add(place);
        if (fn !== null && this.#ownerOf(place) === fn.id) read.add(place);
      }
      for (const part of [...calls.leaves(each), ...calls.cellsOf(each)]) {
        if (calls.isWorkedOut(part)) pending.add(part);
        let at = part;
        for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) at = step.owner;
        const fallback = calls.readerDefault(at);
        if (fallback !== undefined) pending.add(fallback);
        const site = program.callSites.get(at);
        if (site !== undefined && this.#typesResult(site.call.fn))
          for (const { formal, value: argument } of site.bindings() ?? [])
            if (writtenOf(program.place(formal).kind) === null) pending.add(argument);
      }
    }
    const made = { copied, read, every };
    this.#rests.set(value, made);
    return made;
  }

  /** Whether a function's result follows its arguments: it has no written type, and a parameter without one. */
  #typesResult(id: FunctionId): boolean {
    const fn = this.#program.functionOf(id);
    return this.#isTypedByCall(fn) && writtenOf(this.#program.place(fn.result).kind) === null;
  }

  readonly #typedByCall = new Map<FunctionSignature, boolean>();

  /** Whether a function has a parameter without a written type, so that each call types it. */
  #isTypedByCall(fn: FunctionSignature): boolean {
    let known = this.#typedByCall.get(fn);
    if (known === undefined) {
      known = fn.parameters.some((each) => writtenOf(this.#program.place(each).kind) === null);
      this.#typedByCall.set(fn, known);
    }
    return known;
  }

  /** The places that say what a value is: those that it is read from, and those that checked it. */
  #readBy(value: PlaceId): ReadonlySet<PlaceId> {
    const read = new Set(this.#rounds[0]!.placesRead(value));
    const seen = this.#ground.calls.seen(value);
    return seen === undefined ? read : this.#ground.found.values.placesIn(seen, read);
  }

  // What hangs on a parameter

  readonly #owners = new Map<PlaceId, FunctionId | null>();

  /** The function of which each call has a place of its own: a parameter, a result, a variable that begins in it. */
  #ownerOf(place: PlaceId): FunctionId | null {
    let owner = this.#owners.get(place);
    if (owner === undefined) {
      const { kind } = this.#program.place(place);
      owner = null;
      if (writtenOf(kind) !== null || this.#program.isHost(place)) owner = null;
      else if (kind.kind === "parameter" || kind.kind === "result") owner = kind.fn;
      else if (kind.kind === "binding")
        for (const { how, node } of this.#rounds[0]!.storesInto(place))
          if (how === "initializer" || how === "loop variable") owner ??= this.around(node)?.id ?? null;
      this.#owners.set(place, owner);
    }
    return owner;
  }

  readonly #hangs = new Map<FunctionId, ReadonlyMap<PlaceId, Hanging>>();

  #hangsOn(place: PlaceId): ReadonlySet<PlaceId> {
    const owner = this.#ownerOf(place);
    return (owner === null ? undefined : this.#hanging(owner).get(place)?.parameters) ?? NONE;
  }

  #owned: ReadonlyMap<FunctionId, ReadonlySet<PlaceId>> | undefined;

  #placesOf(id: FunctionId): ReadonlySet<PlaceId> {
    if (this.#owned === undefined) {
      const owned = new Map<FunctionId, Set<PlaceId>>();
      for (const place of [...this.#ground.into.keys(), ...this.#program.functions.flatMap((each) => each.parameters)]) {
        const owner = this.#ownerOf(place);
        const own = owner === null ? undefined : owned.get(owner);
        if (own !== undefined) own.add(place);
        else if (owner !== null) owned.set(owner, new Set([place]));
      }
      this.#owned = owned;
    }
    return this.#owned.get(id) ?? NONE;
  }

  /** What each own place of a function hangs on: what its stores do, and what the places do that these read. */
  #hanging(id: FunctionId): ReadonlyMap<PlaceId, Hanging> {
    let made = this.#hangs.get(id);
    if (made !== undefined) return made;
    const fn = this.#program.functionOf(id);
    const all = new Map<PlaceId, Hanging>();
    const askers = new Map<PlaceId, PlaceId[]>();
    for (const place of this.#placesOf(id))
      all.set(place, this.#hangingOf(fn, place, this.#rounds[0]!.storesInto(place)));
    for (const [place, { reads }] of all)
      for (const read of reads) {
        const own = askers.get(read);
        if (own === undefined) askers.set(read, [place]);
        else own.push(place);
      }
    const spread = (pending: Set<PlaceId>): void => {
      // (a set gives what is added while it is gone through)
      for (const place of pending) {
        pending.delete(place);
        this.#program.work.charge("momentSteps");
        for (const asker of askers.get(place) ?? []) {
          const { parameters } = all.get(asker)!;
          const { size } = parameters;
          this.#add(all.get(place)!.parameters, parameters);
          if (parameters.size > size) pending.add(asker);
        }
      }
    };
    spread(new Set(all.keys()));
    // (of what hangs on a call anyway, the tests of its arguments say which stores that call comes to)
    for (const { parameters, stores } of all.values())
      if (parameters.size > 0) for (const { node } of stores) this.#add(this.#testedBefore(fn, node), parameters);
    spread(new Set(all.keys()));
    this.#hangs.set(id, (made = all));
    return made;
  }

  #hangingOf(fn: FunctionSignature, place: PlaceId, stores: readonly Definition[]): Hanging {
    const parameters = new Set<PlaceId>(fn.parameters.includes(place) ? [place] : []);
    const reads = new Set<PlaceId>();
    for (const { value } of stores) {
      this.#program.work.charge("momentSteps");
      if (value === undefined) continue;
      const { copied, read } = this.#restsOn(fn, value);
      this.#include(fn, copied, parameters);
      for (const each of read) if (each !== place) reads.add(each);
    }
    return { parameters, reads, stores };
  }

  readonly #tested = new Map<FlowNode, ReadonlySet<PlaceId>>();

  /** The parameters of which the tests before a node leave less than the calls bring. */
  #testedBefore(fn: FunctionSignature, node: FlowNode): ReadonlySet<PlaceId> {
    const { calls } = this.#ground;
    let made = this.#tested.get(node);
    if (made === undefined) {
      const tested = new Set<PlaceId>();
      this.#include(
        fn,
        fn.parameters.filter(
          (each) => writtenOf(this.#program.place(each).kind) === null && calls.testedAt(node, each),
        ),
        tested,
      );
      this.#tested.set(node, (made = tested));
    }
    return made;
  }

  // The views of calls

  readonly #views = new Map<string, OneCall>();

  #given(facts: Facts): Given {
    return (parameter) => {
      const key = facts.get(parameter);
      return key === undefined ? undefined : this.#factOf.get(key);
    };
  }

  #viewOf(fn: FunctionSignature, facts: Facts, round: number): OneCall {
    const key = `${round} ${fn.id} ${factsKey(facts)}`;
    let view = this.#views.get(key);
    if (view === undefined) {
      const given = this.#given(facts);
      view = new OneCall(this.#ground, this.#rounds[round]!, {
        given,
        facts,
        holding: (place) => {
          const hangs = this.#ownerOf(place) === fn.id ? this.#hangsOn(place) : NONE;
          if (hangs.size === 0 || ![...hangs].every((each) => facts.has(each))) return null;
          if (hangs.size === facts.size) return this.#viewOf(fn, facts, round);
          return this.#viewOf(fn, new Map([...facts].filter(([each]) => hangs.has(each))), round);
        },
        around: (place) => this.#behind(fn.id, place),
        ways: () => this.#waysOf(fn.id, facts),
      });
      this.#views.set(key, view);
    }
    return view;
  }

  readonly #ways = new Map<string, Pass | null>();

  /** The ways of the calls that are alike in `facts`, the same in every round. */
  *#waysOf(fn: FunctionId, facts: Facts): CompileTask<Pass | null> {
    const key = `${fn} ${factsKey(facts)}`;
    let made = this.#ways.get(key);
    if (made === undefined) {
      made = yield* this.#ground.calls.waysOf(fn, this.#given(facts));
      this.#ways.set(key, made);
    }
    return made;
  }
  /** A place with all that its stores read, and what the stores of those read. */
  #behind(fn: FunctionId, place: PlaceId): readonly PlaceId[] {
    const all = this.#hanging(fn);
    const behind = new Set([place]);
    for (const each of behind) {
      this.#program.work.charge("momentSteps");
      for (const read of all.get(each)?.reads ?? []) behind.add(read);
    }
    return [...behind];
  }

  // What a call hands on

  readonly #passed = new Map<PlaceId, readonly PlaceId[]>();

  /** The parameters of the function around it on which an argument hangs. */
  #passes(value: PlaceId, caller: FunctionId | null): readonly PlaceId[] {
    if (caller === null) return [];
    let made = this.#passed.get(value);
    if (made === undefined) {
      const into = new Set<PlaceId>();
      this.#gather(this.#program.functionOf(caller), value, into);
      this.#passed.set(value, (made = [...into]));
    }
    return made;
  }

  /** What a call hands to a parameter, as the view of its caller has it; `""` where nothing comes. */
  *#handedOver(value: PlaceId, view: Takes): CompileTask<string> {
    const { values } = this.#ground.found;
    const given = (yield* view.handedOn(value)) ?? values.none("no way leads there");
    if (given === values.nothing) return "";
    // (what a place of the caller's let through, its view alone can say)
    const resolved = yield* view.levels.resolved(given, view.ofRef);
    const own = yield* values.referring(resolved, (ref) => this.#reference(ref, view));
    return this.#factFor(values.left(own));
  }

  #factFor(value: Value): string {
    const key = `v${value.id}`;
    this.#factOf.set(key, value);
    return key;
  }

  *#reference(ref: number, view: Takes): CompileTask<number> {
    const { place } = this.#ground.found.values.refs[ref]!;
    if (place < 0 || this.#ownerOf(place as PlaceId) === null) return ref;
    const level = yield* compileChild(view.ofRef(ref));
    return level.taken.answer === "nothing" && !view.levels.hasParts(level) ? RAW : LOST;
  }

  /** What each call gives in a view; `undefined` while it is worked out. */
  readonly #results = new Map<Takes, Map<PlaceId, Value | null | undefined>>();
  /** How many calls are worked out just now, one for the other, and how often one of them came round to itself. */
  #working = 0;
  #rounded = 0;

  /** What a call gives in a view: what its function returns where its parameters hold what this call brings them. */
  *#returned(value: PlaceId, view: Takes): CompileTask<Value | null> {
    let known = this.#results.get(view);
    if (known === undefined) this.#results.set(view, (known = new Map()));
    const before = known.get(value);
    if (before !== undefined) return before;
    // (a call that comes round to itself gives what the walk says of all of them)
    if (known.has(value)) {
      this.#rounded += 1;
      return null;
    }
    known.set(value, undefined);
    const rounded = this.#rounded;
    this.#working += 1;
    const made = yield* this.#resultOf(value, view);
    this.#working -= 1;
    // (inside such a circle the answer depends on where it was asked first)
    if (this.#working === 0 || this.#rounded === rounded) known.set(value, made);
    else known.delete(value);
    return made;
  }

  *#resultOf(value: PlaceId, view: Takes): CompileTask<Value | null> {
    const { calls, found } = this.#ground;
    const site = this.#program.callSites.get(value)!;
    const raw = found.seen.get(value);
    const callee = this.#program.functionOf(site.call.fn);
    const needed = this.#typesResult(callee.id) ? this.#hangsOn(callee.result) : NONE;
    const bindings = needed.size === 0 || raw === undefined ? null : site.bindings();
    if (bindings === null) return null;
    const bound = new Map(bindings.map(({ formal, value: argument }) => [formal, argument]));
    const all = new Map<PlaceId, string>();
    const facts = new Map<PlaceId, string>();
    for (const parameter of callee.parameters) {
      const own = bound.get(parameter);
      const given = own ?? this.#program.parameterDefaults.get(parameter);
      if (given === undefined) return null;
      const fact = yield* compileChild(
        own === undefined ? this.#byDefault(callee.id, given, all, view.round) : this.#handedOver(given, view),
      );
      // (where no way leads to one of them, the call is never made)
      if (fact === "") return null;
      all.set(parameter, fact);
      if (needed.has(parameter)) facts.set(parameter, fact);
    }
    const own = this.#viewOf(callee, facts, view.round);
    const given = this.#given(facts);
    const made = yield* calls.returned(callee.id, raw!, given, (returned) => this.#resultIn(returned, own));
    return made === raw ? null : made;
  }

  *#resultIn(returned: PlaceId, own: Takes): CompileTask<Value> {
    const fact = yield* this.#handedOver(returned, own);
    return fact === "" ? this.#ground.found.values.none("no way leads there") : this.#factOf.get(fact)!;
  }

  /** What a parameter holds that a call leaves out, worked out from what that call gives those before it. */
  #byDefault(fn: FunctionId, given: PlaceId, before: Facts, round: number): CompileTask<string> {
    const passes = this.#passes(given, fn);
    const own = new Map(passes.flatMap((each) => (before.has(each) ? [[each, before.get(each)!] as const] : [])));
    return this.#handedOver(
      given,
      passes.length === 0 || own.size < passes.length
        ? this.#rounds[round]!
        : this.#viewOf(this.#program.functionOf(fn), own, round),
    );
  }

  // The numbers of calls

  /**
   * The kinds of calls of functions, told apart by what `asked` says of each, and by what their calls hand on into another
   * of them; a function of which not every call was followed has none.
   */
  public numbered(asked: ReadonlyMap<FunctionId, ReadonlySet<PlaceId>>): {
    readonly numbers: CallNumbers;
    readonly rowsOf: (fn: FunctionId) => readonly Row[] | null;
  } {
    const program = this.#program;
    const needed = new Map([...asked].map(([fn, own]) => [fn, new Set(own)]));
    /** The calls of a function that may run, each with the parameters of its caller on which its arguments hang. */
    const into = (fn: FunctionId) =>
      this.#arrivals.callsOf(fn).flatMap((arrival) => {
        program.work.charge("momentSteps");
        if (arrival.site.node?.mayRun === false) return [];
        const { node } = arrival.site;
        const caller = node === null ? null : (this.around(node)?.id ?? null);
        const passed = [...needed.get(fn)!].flatMap((formal) => {
          const value = arrival.bound?.get(formal)?.value;
          return value === undefined ? [] : this.#passes(value, caller);
        });
        return [{ arrival, caller: passed.length === 0 ? null : caller, passed }];
      });
    // (a map gives what is added while it is gone through; one that is added to again is taken up anew)
    for (const [fn] of needed)
      for (const { caller, passed } of into(fn)) {
        if (caller === null) continue;
        const own = needed.get(caller) ?? new Set();
        const { size } = own;
        this.#add(new Set(passed), own);
        if (own.size === size) continue;
        needed.delete(caller);
        needed.set(caller, own);
      }
    const rows = new Map<FunctionId, readonly Row[]>();
    const formalsOf = (fn: FunctionId): readonly PlaceId[] => [...needed.get(fn)!].sort((a, b) => a - b);
    for (const [fn, own] of needed) {
      const { list, whole } = this.#arriving(false, program.functionOf(fn), own, this.#last);
      if (whole && list.length > 0) rows.set(fn, list);
    }
    /**
     * The number that each call of a function hands on, for each kind of call of its caller: read off what finding the kinds
     * wrote down, `null` where such a call never comes. `null` for the function where that does not say it of one of them.
     */
    const handedInto = (fn: FunctionId): readonly Handed[] | null => {
      const at = new Map(rows.get(fn)!.map(({ facts }, number) => [factsKey(facts), number]));
      const { brings } = this.#reacher(this.#last)(fn, formalsOf(fn));
      const handed: Handed[] = [];
      for (const { arrival, caller, passed } of into(fn)) {
        const theirs = brings.get(arrival.site);
        const own: (number | null)[] = [];
        for (const facts of caller === null ? [NO_FACTS] : (rows.get(caller) ?? []).map((row) => row.facts)) {
          const given = new Map(passed.map((each) => [each, facts.get(each)!]));
          const brought = theirs === "as given" ? facts : theirs?.get(factsKey(given));
          const number = brought === null ? null : brought === undefined ? undefined : at.get(factsKey(brought));
          if (number === undefined) return null;
          own.push(number);
        }
        if (own.length === 0) return null;
        handed.push({ call: arrival.site.call.result, fn, caller, own });
      }
      for (const { site } of this.#arrivals.callsOf(fn))
        if (site.node?.mayRun === false) handed.push({ call: site.call.result, fn, caller: null, own: [null] });
      return handed;
    };
    // (without a number of its own, a function has none to hand on)
    let handed: Handed[] = [];
    for (let lost = true; lost; ) {
      lost = false;
      handed = [];
      for (const fn of rows.keys()) {
        const own = handedInto(fn);
        if (own === null) lost = rows.delete(fn);
        else handed.push(...own);
      }
    }
    // (what never comes hands on what never comes)
    const never = new Set(handed.flatMap(({ fn, own }) => (own.includes(null) ? [fn] : [])));
    const from = new Map<FunctionId, FunctionId[]>();
    for (const { fn, caller } of handed) if (caller !== null) from.set(caller, [...(from.get(caller) ?? []), fn]);
    // (a set gives what is added while it is gone through)
    for (const fn of never) for (const callee of from.get(fn) ?? []) never.add(callee);
    const calls = new Map<PlaceId, number | readonly number[]>();
    for (const { call, fn, caller, own } of handed) {
      const last = rows.get(fn)!.length;
      const all = own.map((each) => each ?? last);
      if (caller !== null && never.has(caller)) all.push(last);
      calls.set(call, all.every((each) => each === all[0]) ? all[0]! : all);
    }
    return {
      numbers: {
        kinds: new Map([...rows].map(([fn, list]) => [fn, list.length + (never.has(fn) ? 1 : 0)])),
        calls,
      },
      rowsOf: (fn) => rows.get(fn) ?? null,
    };
  }

  // The variables of the script

  /** What a variable that every call shares takes: its stores in source order, each as often as its function is called. */
  #storedInto(place: PlaceId, round: number): Trail | null {
    if (this.#program.place(place).kind.kind !== "binding" && !this.#ground.calls.fields.has(place)) return null;
    if (this.#hangsOn(place).size > 0) return null;
    // (what is known and only may be `null` a call alone can make more certain)
    const { levels } = this.#ground;
    const { level } = this.#rounds[round]!.trailOf(place)!;
    if (!levels.isOpen(level) && !this.#program.functions.some((each) => this.#isTypedByCall(each))) return null;
    const every = this.#rounds[0]!.storesInto(place);
    const live = every.filter(({ node }) => node.mayRun);
    const stores = live.length > 0 ? live : every;
    const made = this.#broughtBy(stores, round);
    // (what only comes of a value that the variable itself held before)
    const isOwn = ({ node, value }: Definition): boolean =>
      value !== undefined && this.#restsOn(this.around(node), value).every.has(place);
    const others = stores.filter((d) => !isOwn(d));
    if (others.length === stores.length || others.length === 0) return made;
    let supposed = this.#broughtBy(others, round);
    for (let turn = 0; turn < TURNS; turn += 1) {
      if (supposed.level === made.level) break;
      const next = this.#rounds.push(new Supposed(this.#rounds[round]!, this.#rounds.length, place, supposed)) - 1;
      this.#factsAt[next] = this.#factsAfter(round, next, [place]);
      const after = this.#broughtBy(stores, next);
      // (each store brings no more than this, as long as the variable holds no more before it)
      if (after.level === supposed.level) return after;
      supposed = after;
    }
    return made;
  }

  /** What stores of one of the script's variables make it take, by what a round says of the others. */
  #broughtBy(defs: readonly Definition[], round: number): Trail {
    const view = this.#rounds[round]!;
    const { levels } = view;
    const stores: { path: readonly string[]; value: Value; site: SourceSite; call?: CallKind }[] = [];
    let complete = true;
    for (const d of defs) {
      if (d.value === undefined || d.how === "argument" || d.how === "parameter default") continue;
      const path = d.kind === "add" ? [...d.path, "element"] : d.path;
      const fields = this.#ground.calls.fields;
      const receiver = fields.receiver(d);
      const { list } = this.#rowsOf(d.node, receiver === null ? [d.value] : [d.value, receiver], [], round);
      const calls = list.filter(({ given }) => given !== null);
      for (const { view: own, facts, first } of calls.length > 0 ? calls : list) {
        if (receiver !== null && !fields.destinations(d, (id) => own.seen(id)).includes(d)) continue;
        const value = own.comesTo(d.node) ? own.offered(d) : null;
        if (value !== null)
          stores.push({ path, value, site: d.site, ...(first === null ? {} : { call: { facts, first } }) });
      }
      if (calls.length > 0 && calls.length < list.length) {
        complete = false;
        break;
      }
    }
    const trail = view.ofStores(stores);
    // (a call that is not followed may still bring a half)
    if (!complete) {
      if (trail.level.taken.answer === "nothing") return new Trail(levels.unknown);
      trail.level = levels.maybeAny(levels.widened(trail.level));
    }
    return trail;
  }
}

/** What one call hands on: the number of its kind for each kind of its caller, `null` where it then never comes. */
interface Handed {
  readonly call: PlaceId;
  readonly fn: FunctionId;
  readonly caller: FunctionId | null;
  readonly own: readonly (number | null)[];
}

/** What a value is worked out from: the parameters that it copies, and the own places of its function that it reads. */
interface Rest {
  readonly copied: ReadonlySet<PlaceId>;
  readonly read: ReadonlySet<PlaceId>;
  /** All places it reads, whoever has them. */
  readonly every: ReadonlySet<PlaceId>;
}

/** What a place hangs on, and what its stores read. */
interface Hanging {
  readonly parameters: Set<PlaceId>;
  readonly reads: ReadonlySet<PlaceId>;
  readonly stores: readonly Definition[];
}

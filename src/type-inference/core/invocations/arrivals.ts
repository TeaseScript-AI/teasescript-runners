import type { Expression, Statement } from "../../../ast.js";
import { expressionChildren, statementExpressions } from "../../../expression-children.js";
import type { FunctionId, PlaceId, SourceSite } from "../../graph.js";
import { joinParts, keptParts } from "../budget.js";
import { each } from "../charged-iteration.js";
import type { CoreProgram } from "../program.js";
import type { FactKind } from "../region/producers.js";
import { Retained, retainedModule } from "../retained/retained.js";
import type { CallSite } from "./call-site.js";

/*
 * Which arguments arrived together (#7245, ADR 0021 rule 1.5, V30 §11: each call types an unwritten parameter from its
 * argument): every call of an author function with its arguments by parameter, the writers of each variable, and the
 * combinations of facts that reach a function's parameters, kept per call and carried along each call edge through
 * the functions that pass their own parameters on, never joined over the calls.
 */

const STEPS = "arrivals";

/** Why a combination was not followed: each reader answers every one of them, so a new reason is a type error there. */
export type IncompleteReason =
  /** The call runs in a timer, media or button block. */
  | "block"
  /** The chain returns to a function whose combinations it is still working out, for a reader of certain calls. */
  | "cycle"
  /** The call is not made whenever its function runs: dead, or after a statement that may leave, branch or call. */
  | "reach"
  /** A parameter the call passes on is stored into in its function. */
  | "relayed"
  /** A fact an argument or a default should prove is not proved. */
  | "fact"
  /** An argument binds no parameter, or one twice, or a parameter left out has no default. */
  | "binding"
  /** The chains bring more combinations than the reader goes through one by one (`reacher`'s `most`). */
  | "many";

/**
 * How a call binds one of its callee's parameters: the argument's value, and the caller's own parameter without a
 * written type where the argument is a read of it (`null` for any other argument), and the argument as written.
 */
export interface Bound {
  readonly value: PlaceId;
  readonly relay: PlaceId | null;
  /** The argument as written, its parentheses included, where the call's transfer stands; `undefined` without one. */
  readonly written: Expression | undefined;
}

/** One call of an author function. */
export interface Arrival {
  readonly site: CallSite;
  /** The function the call stands in, `null` outside every function. */
  readonly caller: FunctionId | null;
  /** Whether the call runs in a timer, media or button block. */
  readonly block: boolean;
  /** Whether the call's result node is live (`CoreProgram.live`): a call whose callee cannot return is not. */
  readonly live: boolean;
  /** The statement in its function the call is the whole expression of, `null` otherwise or outside every function. */
  readonly statement: Statement | null;
  /** Each parameter the call supplies, by its place; `null` where an argument binds no parameter or one twice. */
  readonly bound: ReadonlyMap<PlaceId, Bound> | null;
}

/** One combination of facts at a function's parameters, and the calls whose arguments made it. */
export interface Arrived<K extends string = FactKind> {
  readonly facts: ReadonlyMap<PlaceId, K>;
  /** The first of these calls in the source. */
  readonly first: CallSite;
  /** All of them, listed anew each time: a function that many others hand on to would keep their calls again and again. */
  readonly calls: () => readonly CallSite[];
}

/** The combinations every certain chain of calls brings, and why any other chain was not followed. */
export interface Reaching<K extends string = FactKind> {
  readonly arrived: readonly Arrived<K>[];
  readonly incomplete: ReadonlySet<IncompleteReason>;
  readonly brings: ReadonlyMap<CallSite, Brings<K>>;
}

/**
 * What one call brings, by the facts that its caller has of what it passes on (`factsKey`): `null` where it then never
 * comes, since an argument gives nothing. `as given`: a call of the function by itself that hands its own parameters on.
 */
export type Brings<K extends string> = ReadonlyMap<string, ReadonlyMap<PlaceId, K> | null> | "as given";

/** The text of facts, by which two are the same. */
export const factsKey = (facts: ReadonlyMap<PlaceId, string>): string =>
  [...facts].map(([place, fact]) => `${place}${fact}`).sort().join(" ");

/** The statements before a certain call or store: none can leave, branch, wait on code or call. */
const STRAIGHT: ReadonlySet<Statement["kind"]> = new Set<Statement["kind"]>([
  "letStatement",
  "assignmentStatement",
  "sayStatement",
  "waitStatement",
]);

/** The expressions those statements may hold: none calls, asks or reads anything but a variable. */
const PLAIN: ReadonlySet<Expression["kind"]> = new Set<Expression["kind"]>([
  "identifier",
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "parenthesizedExpression",
  "unaryExpression",
  "binaryExpression",
]);

/** How a reader follows calls by what it knows of the values that stand there (TRIAL). */
export interface Follows<K extends string> {
  /** The function that a call stands in, also in a block of it; `null` for none. */
  caller(arrival: Pick<Arrival, "site">): FunctionId | null;
  /** The parameters of `caller` on which `value` hangs, each once. */
  passes(value: PlaceId, caller: FunctionId | null): readonly PlaceId[];
  /** The parameter without a written type that `value` is an unchanged copy of, or `null`. */
  whole(value: PlaceId): PlaceId | null;
  /** What `value` is where the parameters it hangs on hold `facts`; `""` where it then brings nothing. */
  through(value: PlaceId, caller: FunctionId, facts: ReadonlyMap<PlaceId, K>): K | "";
  /** The parameters of its caller on which it hangs whether a call is made. */
  before(arrival: Pick<Arrival, "site">): readonly PlaceId[];
  /** Whether a call is made whatever happens, whenever its caller is called with `facts`. */
  surely(arrival: Pick<Arrival, "site">, caller: FunctionId, facts: ReadonlyMap<PlaceId, K>): boolean;
}

/** What a reader's own following needs beside the facts. */
type Relays = Pick<Follows<string>, "caller" | "passes" | "before"> | null;

const MEMOS = retainedModule<CoreProgram, Arrivals>("arrivals.MEMOS", "weakMap");

const earlier = (a: CallSite, b: CallSite): CallSite =>
  (a.call.site.file - b.call.site.file || a.call.site.start - b.call.site.start) <= 0 ? a : b;

/** The program's relation, made once. */
export function arrivalsOf(program: CoreProgram): Arrivals {
  const memos = MEMOS();
  let made = memos.get(program);
  if (made === undefined) memos.set(program, (made = new Arrivals(program)));
  return made;
}

/** Whether two answers of one key bring the same, in whatever order. */
const isSame = (a: Reaching<string>, b: Reaching<string>): boolean => {
  const groups = new Set<object>(b.arrived);
  return (
    a.incomplete.size === b.incomplete.size &&
    a.arrived.length === groups.size &&
    a.arrived.every((group) => groups.has(group))
  );
};

export class Arrivals {
  readonly #into = Retained.map<FunctionId, Arrival[]>("Arrivals.into");
  /** Each function's top-level statements up to the first one a certain call or store may not follow. */
  readonly #straight = Retained.map<FunctionId, ReadonlySet<Statement>>("Arrivals.straight");

  public constructor(private readonly program: CoreProgram) {
    Retained.owner(this, "Arrivals", (made) => ({ into: made.#into, straight: made.#straight }));
    const work = program.work;
    work.charge(STEPS);
    for (const site of each(work, STEPS, program.callSites.values())) {
      if (site.signature === undefined) continue;
      const arrival = this.#arrival(site);
      const list = this.#into.get(site.call.fn);
      if (list === undefined) this.#into.set(site.call.fn, [arrival]);
      else list.push(arrival);
    }
  }

  /** Each call of a function, in the program's order of its calls. */
  public callsOf(fn: FunctionId): readonly Arrival[] {
    this.program.work.charge(STEPS);
    return this.#into.get(fn) ?? [];
  }

  /** The sites of every store into a variable, a part's and a dead one's included: each `=`, `+=`, `-=` and change. */
  public writersOf(binding: PlaceId): readonly SourceSite[] {
    this.program.work.charge(STEPS);
    return this.program.writes.get(binding) ?? [];
  }

  /**
   * Whether `statement` stands at the top level of the function's body after statements of `STRAIGHT` alone, each of
   * `PLAIN` expressions: it runs whenever the function runs and reaches it in order (the statement itself aside).
   */
  public certainIn(fn: FunctionId, statement: Statement): boolean {
    this.program.work.charge(STEPS);
    let straight = this.#straight.get(fn);
    if (straight === undefined) this.#straight.set(fn, (straight = this.#straightOf(fn)));
    return straight.has(statement);
  }

  /**
   * For one reader, at `needed` of `fn`: each combination of facts a certain chain of calls brings (a value's by
   * `fact`, a left-out one's by its default), once, with each chain's outermost call that binds one from a value; any
   * other chain gives only its reason (`IncompleteReason`). The reader's questions share facts and answers; a fact is
   * any kind its reader names (a scalar's `FactKind`, or a list's). Of more than `most` combinations it gives none.
   * One that is not `certain` goes by every call that may run.
   */
  public reacher<K extends string = FactKind>(
    fact: (value: PlaceId) => K | "" | null,
    follows: Follows<K> | null = null,
    most = Infinity,
    certain = follows === null,
  ): (fn: FunctionId, needed: readonly PlaceId[]) => Reaching<K> {
    const work = this.program.work;
    const memo = new Map<string, Reaching<K>>();
    // (each key whose callers are being answered: a caller among them is a cycle, answered by its reason)
    const open = new Set<string>();
    const none = { arrived: [], brings: new Map<CallSite, Brings<K>>() };
    const cycle: Reaching<K> = { ...none, incomplete: new Set<IncompleteReason>(["cycle"]) };
    const nothing: Reaching<K> = { ...none, incomplete: new Set<IncompleteReason>() };
    // (for the calls that may run: who asked for each key. A cycle brings no more than the calls into it, so each key
    // starts with nothing, and those that asked before it was answered are answered again until none says more)
    const askers = new Map<string, Map<string, { at: FunctionId; formals: readonly PlaceId[] }>>();
    const known = new Map<PlaceId, K | "" | null>();
    const factOf = (value: PlaceId): K | "" | null => {
      work.charge(STEPS);
      if (known.has(value)) return known.get(value)!;
      const kind = fact(value);
      known.set(value, kind);
      return kind;
    };
    /** A key's text, to look it up. */
    const lookup = (at: FunctionId, formals: readonly PlaceId[]): string => {
      work.charge(STEPS, formals.length + 1);
      return joinParts(at, formals.map(String));
    };
    return (fn, needed) => {
      work.charge(STEPS, needed.length + 1);
      // (an explicit stack: each function's callers answered first, each key once)
      const pending: { at: FunctionId; formals: readonly PlaceId[]; open: boolean }[] = [
        { at: fn, formals: needed, open: false },
      ];
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        work.charge(STEPS);
        const key = lookup(next.at, next.formals);
        const before = memo.get(key);
        if (before !== undefined && !next.open) continue;
        if (!next.open) {
          const callers: { at: FunctionId; formals: readonly PlaceId[]; open: boolean }[] = [];
          for (const arrival of each(work, STEPS, this.callsOf(next.at))) {
            if (this.#reasonAt(arrival, next.formals, follows, certain) !== null) continue;
            const passed = this.#askedOf(arrival, next.formals, follows, certain);
            const from = this.#callerOf(arrival, follows);
            if (passed === null || from === null) continue;
            const caller = lookup(from, passed);
            if (!memo.has(caller) && !open.has(caller))
              callers.push({ at: from, formals: passed, open: false });
          }
          if (callers.length > 0) {
            open.add(keptParts(work, next.at, next.formals.map(String)));
            pending.push({ ...next, open: true }, ...callers);
            continue;
          }
        }
        const own = keptParts(work, next.at, next.formals.map(String));
        const answer = this.#reachingOf(
          next.at,
          next.formals,
          factOf,
          (at, formals) => {
            const caller = lookup(at, formals);
            const known = memo.get(caller);
            if (certain) return known ?? cycle;
            let asked = askers.get(caller);
            if (asked === undefined)
              askers.set(keptParts(work, at, formals.map(String)), (asked = new Map()));
            asked.set(own, next);
            return known ?? nothing;
          },
          follows,
          certain,
          most,
          before,
        );
        memo.set(own, answer);
        open.delete(key);
        if (!certain && !isSame(answer, before ?? nothing))
          for (const [asker, { at, formals }] of each(work, STEPS, askers.get(key) ?? []))
            if (memo.has(asker)) pending.push({ at, formals, open: true });
      }
      return memo.get(lookup(fn, needed))!;
    };
  }

  /** The answer of one key whose callers' keys are answered (`cycle`'s where a caller's is still being worked out). */
  #reachingOf<K extends string>(
    fn: FunctionId,
    formals: readonly PlaceId[],
    fact: (value: PlaceId) => K | "" | null,
    callerOf: (at: FunctionId, formals: readonly PlaceId[]) => Reaching<K>,
    follows: Follows<K> | null,
    certain: boolean,
    most: number,
    before: Reaching<K> | undefined,
  ): Reaching<K> {
    const work = this.program.work;
    work.charge(STEPS);
    // (once more than are gone through, for good: what a cycle brings back would else come and go)
    if (before?.incomplete.has("many") === true && before.arrived.length === 0) return before;
    const incomplete = new Set<IncompleteReason>();
    const kept = new Map<string, { facts: Map<PlaceId, K>; from: (CallSite | Arrived<K>)[] }>();
    const keyOf = (facts: ReadonlyMap<PlaceId, K>): string => {
      work.charge(STEPS, facts.size + 1);
      return keptParts(
        work,
        formals.map((formal) => facts.get(formal)!),
      );
    };
    const keep = (facts: Map<PlaceId, K>, from: CallSite | Arrived<K>): void => {
      const key = keyOf(facts);
      let entry = kept.get(key);
      if (entry === undefined) kept.set(key, (entry = { facts, from: [] }));
      entry.from.push(from);
    };
    const brings = new Map<CallSite, Brings<K>>();
    for (const arrival of each(work, STEPS, this.callsOf(fn))) {
      // (a call that cannot run brings nothing; one that never comes back does enter its function)
      if (!certain && arrival.site.node?.mayRun === false) continue;
      // (one that hands its own parameters on as they came brings nothing new)
      const caller = this.#callerOf(arrival, follows);
      if (
        !certain &&
        follows !== null &&
        caller === fn &&
        arrival.bound !== null &&
        formals.every((formal) => {
          const bound = arrival.bound!.get(formal);
          return bound !== undefined && follows.whole(bound.value) === formal;
        })
      ) {
        brings.set(arrival.site, "as given");
        continue;
      }
      const reason = this.#reasonAt(arrival, formals, follows, certain);
      if (reason !== null) {
        incomplete.add(reason);
        continue;
      }
      const passed = this.#passed(arrival, formals, follows)!;
      let sources: readonly Arrived<K>[] = [
        { facts: new Map(), first: arrival.site, calls: () => [arrival.site] },
      ];
      if (caller !== null) {
        const reaching = callerOf(caller, this.#askedOf(arrival, formals, follows, certain)!);
        for (const reason of each(work, STEPS, reaching.incomplete)) incomplete.add(reason);
        sources = reaching.arrived;
      }
      const own = new Map<string, ReadonlyMap<PlaceId, K> | null>();
      if (!certain) brings.set(arrival.site, own);
      for (const source of each(work, STEPS, sources)) {
        if (certain && follows !== null && caller !== null && !follows.surely(arrival, caller, source.facts)) {
          incomplete.add("reach");
          continue;
        }
        // A store's trail keeps the facts of the call that decided it.
        const facts = Retained.map<PlaceId, K>("Arrivals.facts");
        let proved = true;
        let comes = true;
        for (const formal of each(work, STEPS, formals)) {
          const bound = arrival.bound!.get(formal);
          const passes = bound === undefined ? [] : this.#passesOf(bound, caller, follows);
          const given = this.program.parameterDefaults.get(formal);
          // (what stands in for an argument that is left out may be worked out from those before it)
          const before = bound === undefined ? (follows?.passes(given!, fn) ?? []) : [];
          const kind =
            bound === undefined
              ? before.length === 0
                ? fact(given!)
                : before.every((each) => facts.has(each))
                  ? follows!.through(given!, fn, facts)
                  : null
              : passes.length === 0
                ? fact(bound.value)
                : caller === null || !passes.every((each) => source.facts.has(each))
                  ? null
                  : follows === null
                    ? source.facts.get(passes[0]!)!
                    : follows.through(bound.value, caller, source.facts);
          if (kind === null) {
            proved = false;
            break;
          }
          if (kind === "") {
            comes = false;
            break;
          }
          facts.set(formal, kind);
        }
        if (!comes) {
          own.set(factsKey(source.facts), null);
          continue;
        }
        if (!proved) {
          incomplete.add("fact");
          continue;
        }
        own.set(factsKey(source.facts), facts);
        keep(facts, passed.length === 0 ? arrival.site : source);
      }
    }
    const arrived: Arrived<K>[] = [];
    if (kept.size > most) return { arrived, incomplete: incomplete.add("many"), brings };
    // (a combination that was there before stays the same group: those that asked for it hold it)
    const groups = new Map((before?.arrived ?? []).map((group) => [keyOf(group.facts), group]));
    for (const [key, { facts, from }] of each(work, STEPS, kept)) {
      const first = from.map((one) => ("first" in one ? one.first : one)).reduce(earlier);
      let group = groups.get(key);
      if (group?.first !== first) {
        const made: Arrived<K> = { facts, first, calls: () => this.#listed(made) };
        group = made;
      }
      this.#from.set(group, from);
      arrived.push(group);
    }
    return { arrived, incomplete, brings };
  }

  /** What each group was made of: its own calls, and the groups of the functions that hand theirs on. */
  readonly #from = new WeakMap<object, readonly (CallSite | object)[]>();

  #listed(group: object): readonly CallSite[] {
    const calls = new Set<CallSite>();
    const met = new Set<object>([group]);
    // (a set gives what is added while it is gone through)
    for (const one of each(this.program.work, STEPS, met)) {
      const from = this.#from.get(one);
      if (from !== undefined) for (const part of from) met.add(part);
      else calls.add(one as CallSite);
    }
    return [...calls];
  }

  /** Why a call brings no combination at `formals`, or `null` where it brings its caller's. */
  #reasonAt(
    arrival: Arrival,
    formals: readonly PlaceId[],
    follows: Relays,
    certain: boolean,
  ): IncompleteReason | null {
    this.program.work.charge(STEPS);
    if (certain && arrival.block) return "block";
    if (arrival.bound === null) return "binding";
    if (certain && !(follows === null ? this.#certain(arrival) : arrival.site.node?.mayRun === true)) return "reach";
    for (const formal of each(this.program.work, STEPS, formals)) {
      const bound = arrival.bound.get(formal);
      if (bound === undefined && !this.program.parameterDefaults.has(formal)) return "binding";
      if (
        follows === null &&
        bound !== undefined &&
        bound.relay !== null &&
        this.writersOf(bound.relay).length > 0
      )
        return "relayed";
    }
    return null;
  }

  /** The caller's parameters on which an argument hangs, as the reader follows them. */
  #passesOf(bound: Bound, caller: FunctionId | null, follows: Relays): readonly PlaceId[] {
    if (follows !== null) return follows.passes(bound.value, caller);
    return bound.relay === null ? [] : [bound.relay];
  }

  #callerOf(arrival: Arrival, follows: Relays): FunctionId | null {
    return follows === null ? arrival.caller : follows.caller(arrival);
  }

  /** The parameters of its caller by which a call is followed: those that it passes on, and those that say whether it is made. */
  #askedOf(
    arrival: Arrival,
    formals: readonly PlaceId[],
    follows: Relays,
    certain: boolean,
  ): readonly PlaceId[] | null {
    const passed = this.#passed(arrival, formals, follows);
    if (!certain || follows === null || passed === null) return passed;
    return [...new Set([...passed, ...follows.before(arrival)])].sort((a, b) => a - b);
  }

  /**
   * The caller's parameters a call passes on into `formals`, each once in order (none where it passes none); `null`
   * where its arguments bind no parameter or one twice.
   */
  #passed(
    arrival: Arrival,
    formals: readonly PlaceId[],
    follows: Relays,
  ): PlaceId[] | null {
    this.program.work.charge(STEPS);
    if (arrival.bound === null) return null;
    const caller = this.#callerOf(arrival, follows);
    const passed: PlaceId[] = [];
    for (const formal of each(this.program.work, STEPS, formals)) {
      const bound = arrival.bound.get(formal);
      for (const relay of bound === undefined ? [] : this.#passesOf(bound, caller, follows))
        if (!passed.includes(relay)) passed.push(relay);
    }
    return passed.sort((a, b) => a - b);
  }

  #arrival(site: CallSite): Arrival {
    const program = this.program;
    const work = program.work;
    work.charge(STEPS);
    const { region } = site.call;
    const caller = region.kind === "function" ? region.fn : null;
    const live = site.node !== null && program.live(site.node);
    const block =
      region.kind === "handler" || (site.node !== null && program.inBlockCode(site.node));
    // (the call's own walk of its arguments; a read of the caller's own unwritten parameter passes it on)
    work.charge(STEPS, site.call.arguments.length + site.call.named.length);
    const bindings = site.bindings();
    let bound: Map<PlaceId, Bound> | null = null;
    if (bindings !== null) {
      bound = Retained.map<PlaceId, Bound>("Arrivals.bound");
      for (const { formal, value, written } of each(work, STEPS, bindings)) {
        const read = program.occurrenceOf.get(value);
        const kind = read === undefined ? undefined : program.place(read).kind;
        const relayed = kind?.kind === "parameter" && kind.fn === caller && kind.written === null;
        bound.set(formal, { value, relay: relayed ? read! : null, written });
      }
    }
    const call = site.node?.expression;
    const statement = site.node?.enclosing?.statement;
    const whole =
      caller !== null && statement?.kind === "expressionStatement" && statement.expression === call;
    return { site, caller, block, live, statement: whole ? statement : null, bound };
  }

  /**
   * Whether the call is made whenever its function runs (outside every function, whenever it can run): asked by the
   * reader alone, so that the chosen check walks no function's prefix.
   */
  #certain(arrival: Arrival): boolean {
    if (!arrival.live || arrival.block) return false;
    if (arrival.caller === null) return true;
    return arrival.statement !== null && this.certainIn(arrival.caller, arrival.statement);
  }

  #straightOf(fn: FunctionId): ReadonlySet<Statement> {
    const work = this.program.work;
    work.charge(STEPS);
    const straight = Retained.set<Statement>("Arrivals.straightOf");
    const statements = this.program.functionRegion(fn)?.declaration.body.statements ?? [];
    for (const statement of each(work, STEPS, statements)) {
      straight.add(statement);
      if (!this.#plain(statement)) break;
    }
    return straight;
  }

  /** Whether `statement` is one of `STRAIGHT` with `PLAIN` expressions alone; a statement of another kind is charged nothing. */
  #plain(statement: Statement): boolean {
    if (!STRAIGHT.has(statement.kind)) return false;
    const work = this.program.work;
    work.charge(STEPS);
    const pending = [...statementExpressions(statement)];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      work.charge(STEPS);
      if (!PLAIN.has(next.kind)) return false;
      pending.push(...expressionChildren(next));
    }
    return true;
  }
}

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
  /** The chain returns to a function whose combinations it is still working out. */
  | "cycle"
  /** The call is not made whenever its function runs: dead, or after a statement that may leave, branch or call. */
  | "reach"
  /** A parameter the call passes on is stored into in its function. */
  | "relayed"
  /** A fact an argument or a default should prove is not proved. */
  | "fact"
  /** An argument binds no parameter, or one twice, or a parameter left out has no default. */
  | "binding";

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
  readonly calls: readonly CallSite[];
}

/** The combinations every certain chain of calls brings, and why any other chain was not followed. */
export interface Reaching<K extends string = FactKind> {
  readonly arrived: readonly Arrived<K>[];
  readonly incomplete: ReadonlySet<IncompleteReason>;
}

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

const MEMOS = retainedModule<CoreProgram, Arrivals>("arrivals.MEMOS", "weakMap");

/** The program's relation, made once. */
export function arrivalsOf(program: CoreProgram): Arrivals {
  const memos = MEMOS();
  let made = memos.get(program);
  if (made === undefined) memos.set(program, (made = new Arrivals(program)));
  return made;
}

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

  /** Whether `statement` is one of `STRAIGHT` with `PLAIN` expressions alone: the one after it runs in order. */
  public straight(statement: Statement): boolean {
    this.program.work.charge(STEPS);
    return this.#plain(statement);
  }

  /**
   * For one reader, at `needed` of `fn`: each combination of facts a certain chain of calls brings (a value's by
   * `fact`, a left-out one's by its default), once, with each chain's outermost call that binds one from a value; any
   * other chain gives only its reason (`IncompleteReason`). The reader's questions share facts and answers; a fact is
   * any kind its reader names (a scalar's `FactKind`, or a list's).
   */
  public reacher<K extends string = FactKind>(
    fact: (value: PlaceId) => K | null,
  ): (fn: FunctionId, needed: readonly PlaceId[]) => Reaching<K> {
    const work = this.program.work;
    const memo = new Map<string, Reaching<K>>();
    // (each key whose callers are being answered: a caller among them is a cycle, answered by its reason)
    const open = new Set<string>();
    const cycle: Reaching<K> = { arrived: [], incomplete: new Set<IncompleteReason>(["cycle"]) };
    const known = new Map<PlaceId, K | null>();
    const factOf = (value: PlaceId): K | null => {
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
        if (memo.has(key)) continue;
        if (!next.open) {
          const callers: { at: FunctionId; formals: readonly PlaceId[]; open: boolean }[] = [];
          for (const arrival of each(work, STEPS, this.callsOf(next.at))) {
            if (this.#reasonAt(arrival, next.formals) !== null) continue;
            const passed = this.#passed(arrival, next.formals);
            if (passed === null || arrival.caller === null) continue;
            const caller = lookup(arrival.caller, passed);
            if (!memo.has(caller) && !open.has(caller))
              callers.push({ at: arrival.caller, formals: passed, open: false });
          }
          if (callers.length > 0) {
            open.add(keptParts(work, next.at, next.formals.map(String)));
            pending.push({ ...next, open: true }, ...callers);
            continue;
          }
        }
        memo.set(
          keptParts(work, next.at, next.formals.map(String)),
          this.#reachingOf(
            next.at,
            next.formals,
            factOf,
            (at, formals) => memo.get(lookup(at, formals)) ?? cycle,
          ),
        );
        open.delete(key);
      }
      return memo.get(lookup(fn, needed))!;
    };
  }

  /** The answer of one key whose callers' keys are answered (`cycle`'s where a caller's is still being worked out). */
  #reachingOf<K extends string>(
    fn: FunctionId,
    formals: readonly PlaceId[],
    fact: (value: PlaceId) => K | null,
    callerOf: (at: FunctionId, formals: readonly PlaceId[]) => Reaching<K>,
  ): Reaching<K> {
    const work = this.program.work;
    work.charge(STEPS);
    const incomplete = new Set<IncompleteReason>();
    const kept = new Map<string, { facts: Map<PlaceId, K>; calls: Set<CallSite> }>();
    const keep = (facts: Map<PlaceId, K>, calls: Iterable<CallSite>): void => {
      work.charge(STEPS, facts.size + 1);
      const key = keptParts(
        work,
        formals.map((formal) => facts.get(formal)!),
      );
      let entry = kept.get(key);
      if (entry === undefined) kept.set(key, (entry = { facts, calls: new Set() }));
      for (const call of each(work, STEPS, calls)) entry.calls.add(call);
    };
    for (const arrival of each(work, STEPS, this.callsOf(fn))) {
      const reason = this.#reasonAt(arrival, formals);
      if (reason !== null) {
        incomplete.add(reason);
        continue;
      }
      const passed = this.#passed(arrival, formals)!;
      let sources: readonly Arrived<K>[] = [{ facts: new Map(), calls: [arrival.site] }];
      if (arrival.caller !== null) {
        const reaching = callerOf(arrival.caller, passed);
        for (const reason of each(work, STEPS, reaching.incomplete)) incomplete.add(reason);
        sources = reaching.arrived;
      }
      for (const source of each(work, STEPS, sources)) {
        const facts = new Map<PlaceId, K>();
        let proved = true;
        for (const formal of each(work, STEPS, formals)) {
          const bound = arrival.bound!.get(formal);
          const kind =
            bound === undefined
              ? fact(this.program.parameterDefaults.get(formal)!)
              : bound.relay !== null
                ? (source.facts.get(bound.relay) ?? null)
                : fact(bound.value);
          if (kind === null) {
            proved = false;
            break;
          }
          facts.set(formal, kind);
        }
        if (!proved) {
          incomplete.add("fact");
          continue;
        }
        keep(facts, passed.length === 0 ? [arrival.site] : source.calls);
      }
    }
    const arrived: Arrived<K>[] = [];
    for (const { facts, calls } of each(work, STEPS, kept.values()))
      arrived.push({ facts, calls: [...calls] });
    return { arrived, incomplete };
  }

  /** Why a call brings no combination at `formals`, or `null` where it brings its caller's. */
  #reasonAt(arrival: Arrival, formals: readonly PlaceId[]): IncompleteReason | null {
    this.program.work.charge(STEPS);
    if (arrival.block) return "block";
    if (arrival.bound === null) return "binding";
    if (!this.#certain(arrival)) return "reach";
    for (const formal of each(this.program.work, STEPS, formals)) {
      const bound = arrival.bound.get(formal);
      if (bound === undefined && !this.program.parameterDefaults.has(formal)) return "binding";
      if (bound !== undefined && bound.relay !== null && this.writersOf(bound.relay).length > 0)
        return "relayed";
    }
    return null;
  }

  /**
   * The caller's parameters a call passes on into `formals`, each once in order (none where it passes none); `null`
   * where its arguments bind no parameter or one twice.
   */
  #passed(arrival: Arrival, formals: readonly PlaceId[]): PlaceId[] | null {
    this.program.work.charge(STEPS);
    if (arrival.bound === null) return null;
    const passed: PlaceId[] = [];
    for (const formal of each(this.program.work, STEPS, formals)) {
      const bound = arrival.bound.get(formal);
      if (bound !== undefined && bound.relay !== null && !passed.includes(bound.relay))
        passed.push(bound.relay);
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

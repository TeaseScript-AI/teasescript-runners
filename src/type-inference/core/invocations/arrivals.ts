import type { Block, Expression, Statement } from "../../../ast.js";
import {
  expressionChildren,
  nestedStatements,
  statementExpressions,
} from "../../../expression-children.js";
import {
  instructionWaits,
  stopsMedia,
  storeMayStartBlock,
  type WaitingParts,
} from "../../../plan/waits.js";
import type { FunctionId, PlaceId, SourceSite } from "../../graph.js";
import { joinParts, keptParts } from "../budget.js";
import { each, passing, some } from "../charged-iteration.js";
import type { CoreProgram } from "../program.js";
import type { Callable, FlowNode } from "../flow-graph/model.js";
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
  /** The path proof has no answer for the call in its function (`ProofOf`), or the flow graph names it twice. */
  | "reach"
  /** A parameter the call passes on is stored into in its function, by a store that may run. */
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
  /** The function the call stands in, `null` outside every function and in a block's handler. */
  readonly caller: FunctionId | null;
  /** Where the call stands, each kind its own value (#7509): outside every function, in a function, or elsewhere. */
  readonly where: CallWhere;
  /** Whether the call runs in a timer, media or button block. */
  readonly block: boolean;
  /** Whether the call's result node is live (`CoreProgram.live`): a call whose callee cannot return is not. */
  readonly live: boolean;
  /** The statement in its function the call is the whole expression of, `null` otherwise or outside every function. */
  readonly statement: Statement | null;
  /** Each parameter the call supplies, by its place; `null` where an argument binds no parameter or one twice. */
  readonly bound: ReadonlyMap<PlaceId, Bound> | null;
}

/** Where a call stands: a file's or the session start's code, a function's, or elsewhere (a block's handler, any other). */
export type CallWhere =
  | { readonly kind: "outside functions" }
  | { readonly kind: "function"; readonly fn: FunctionId }
  | { readonly kind: "elsewhere" };

/** What runs whenever a statement does (`#chosen`): an arm's or a body's statements, nothing, or no answer. */
type Chosen =
  | { readonly kind: "statements"; readonly statements: readonly Statement[] }
  | { readonly kind: "nothing" }
  | { readonly kind: "undecided" };

/**
 * One combination of facts at a function's parameters, and the calls whose arguments made it, each with what holds of a
 * chain of calls that brings it.
 */
export interface Arrived<K extends string = FactKind> {
  readonly facts: ReadonlyMap<PlaceId, K>;
  readonly calls: ReadonlyMap<CallSite, Chain>;
}

/** How a chain of calls, or a store in its function, is reached. */
export interface Chain {
  /** Each is proved to run whenever its function is entered (`Proof`). */
  readonly proved: boolean;
  /** Each stands after straight statements alone (`Arrivals.afterStraight`), a wait among them counted as going on. */
  readonly afterStraight: boolean;
}

/** The combinations every chain of calls with a proof brings, and why any other chain was not followed. */
export interface Reaching<K extends string = FactKind> {
  readonly arrived: readonly Arrived<K>[];
  readonly incomplete: ReadonlySet<IncompleteReason>;
}

/**
 * Why construction B's inventory (#7509, ruling 138187) has no complete answer for a parameter: a reader that meets one
 * adds no error, narrows nothing and removes no gate for the decision it feeds.
 */
export type RowGap =
  /** A call the flow graph's call sites do not name exactly once, or a function a call the program does not name enters. */
  | "join"
  /** A call binds no parameter, or one twice, or leaves out one that has no default. */
  | "binding"
  /** A left-out argument's default reads a value. */
  | "default"
  /** A relay without a path proof in its function (`proofOf`), or one in a block's code. */
  | "path"
  /** A parameter on the road has a written type, or a store into it may run. */
  | "relayed"
  /** The reader has no fact of the value a call brings. */
  | "fact"
  /** The roads come back to a parameter still being answered. */
  | "cycle"
  /** No call that may run brings a value. */
  | "uncalled";

/** A gap and the call it stands at (`null` for the parameter's own). */
export interface RowGapAt {
  readonly reason: RowGap;
  readonly call: CallSite | null;
}

/**
 * One call's row at a parameter: code that may not run, a value's fact, an unchanged copy of the caller's, or a gap. A
 * deciding row carries how its call is reached: outside every function, or by its proof in its function (`proofOf`).
 */
export type Row<K> =
  | { readonly kind: "parked"; readonly call: CallSite }
  | {
      readonly kind: "terminal";
      readonly call: CallSite;
      readonly fact: K;
      readonly reached: Reached;
    }
  | {
      readonly kind: "relay";
      readonly call: CallSite;
      readonly from: PlaceId;
      readonly reached: Proof;
    }
  | { readonly kind: "gap"; readonly call: CallSite; readonly reason: RowGap };

/**
 * The path proof's answer: a statement runs whenever its function is entered, or unless the function is left before it,
 * by the default of an argument left out or where the script waits or makes a block due, which may end the session or
 * jump away (V30 §27). The second gives a check for an error, and where none can stand the base's error (158644).
 */
export type Proof = "proved" | "unless left";

/** How a deciding row's call is reached: in a file's code outside every function, or by its proof in its function. */
export type Reached = "outside functions" | Proof;

/** A parameter's rows, one per call of its function, and the first gap of its own or of a parameter it copies. */
export interface Vertex<K> {
  readonly formal: PlaceId;
  readonly rows: readonly Row<K>[];
  readonly gap: RowGapAt | null;
}

/**
 * What the inventory's reader decides: a value's fact, the caller's own parameter an argument copies unchanged, and the
 * value a condition always has (a boolean literal, or a switch name of ADR 0021 rule 1.11), `null` where none.
 */
export interface InventoryReader<K> {
  fact(value: PlaceId): K | null;
  copy(bound: Bound, arrival: Arrival): PlaceId | null;
  condition(expression: Expression): boolean | null;
}

/**
 * Construction B's inventory for one judgement: each parameter's vertex, and the path proof of a statement at any depth
 * of a function's body (138171 item 2), each made once.
 */
export interface Inventory<K> {
  vertex(formal: PlaceId): Vertex<K>;
  readonly proofOf: ProofOf;
}

/**
 * The statements a call or a store with a proof may follow: none branches, calls or leaves by itself. Each with what it
 * lowers to, by which the plan answers whether the script can wait at it (`instructionWaits`).
 */
const STRAIGHT: ReadonlyMap<Statement["kind"], WaitingParts["kind"]> = new Map<
  Statement["kind"],
  WaitingParts["kind"]
>([
  ["letStatement", "declareBinding"],
  ["assignmentStatement", "assign"],
  ["sayStatement", "say"],
  ["waitStatement", "wait"],
  ["saveStatement", "storageWrite"],
  ["hideImageStatement", "showImage"],
]);

/** The base's own list, after which it gives an error at a store no check can stand at (`Arrivals.afterStraight`). */
const BASE_STRAIGHT: ReadonlySet<Statement["kind"]> = new Set<Statement["kind"]>([
  "letStatement",
  "assignmentStatement",
  "sayStatement",
  "waitStatement",
]);

/** The expressions `BASE_STRAIGHT`'s statements hold there: none reads anything but a variable. */
const BASE_PLAIN: ReadonlySet<Expression["kind"]> = new Set<Expression["kind"]>([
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

/** The expressions those statements may hold: none calls or asks; one that fails ends the script before the store. */
export const PLAIN: ReadonlySet<Expression["kind"]> = new Set<Expression["kind"]>([
  ...BASE_PLAIN,
  "typeTestExpression",
  "listLiteral",
  "setLiteral",
  "dictLiteral",
  "objectLiteral",
  "propertyAccessExpression",
  "indexExpression",
  "loadExpression",
]);

const MEMOS = retainedModule<CoreProgram, Arrivals>("arrivals.MEMOS", "weakMap");

/** The expressions a left-out argument's default may be to be followed (F19): literals and their operators. */
const INDEPENDENT: ReadonlySet<Expression["kind"]> = new Set<Expression["kind"]>([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "parenthesizedExpression",
  "unaryExpression",
  "binaryExpression",
]);

/** The program's relation, made once. */
export function arrivalsOf(program: CoreProgram): Arrivals {
  const memos = MEMOS();
  let made = memos.get(program);
  if (made === undefined) memos.set(program, (made = new Arrivals(program)));
  return made;
}

export class Arrivals {
  readonly #into = Retained.map<FunctionId, Arrival[]>("Arrivals.into");
  /** Each call of an author function, by its call expression. */
  readonly #byCall = Retained.map<Expression, Arrival>("Arrivals.byCall");
  /** Each function call's entry node, by its call expression; `null` where the flow graph names the call twice. */
  readonly #entries = Retained.map<Expression, FlowNode | null>("Arrivals.entries");
  /** The functions a call of the flow graph enters that no call of the program names: their parameters' rows are gaps. */
  readonly #unjoined = Retained.set<Callable>("Arrivals.unjoined");
  /** Whether the join above is made: on the inventory's first question, so that the base's readers charge nothing for it. */
  readonly #joined = Retained.set<true>("Arrivals.joined");
  /** The proof that a call of each function returns (`#straight` of its body), asked once. */
  readonly #wholly = Retained.map<FunctionId, Proof | null>("Arrivals.wholly");
  /** Each function's parameters whose default is not of `PLAIN` kinds alone, asked once. */
  readonly #calling = Retained.map<FunctionId, readonly PlaceId[]>("Arrivals.calling");
  /** Each variable's stores that may run (`runningWritersOf`), asked once. */
  readonly #running = Retained.map<PlaceId, readonly SourceSite[]>("Arrivals.running");
  /** Whether the program holds a timer, media or button block, asked once: without one nothing ends or jumps at a wait. */
  readonly #blocks = Retained.map<true, boolean>("Arrivals.blocks");
  /** Each function's top statements after `BASE_STRAIGHT` ones alone, asked once. */
  readonly #after = Retained.map<FunctionId, ReadonlySet<Statement>>("Arrivals.after");

  public constructor(private readonly program: CoreProgram) {
    Retained.owner(this, "Arrivals", (made) => ({
      into: made.#into,
      byCall: made.#byCall,
      entries: made.#entries,
      unjoined: made.#unjoined,
      joined: made.#joined,
      wholly: made.#wholly,
      calling: made.#calling,
      running: made.#running,
      blocks: made.#blocks,
      after: made.#after,
    }));
    const work = program.work;
    work.charge(STEPS);
    for (const site of each(work, STEPS, program.callSites.values())) {
      if (site.signature === undefined) continue;
      const arrival = this.#arrival(site);
      const expression = site.node?.expression;
      if (expression !== undefined) this.#byCall.set(expression, arrival);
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
   * The sites of the stores into a variable that may run (`mayRun`): one that cannot, decides nothing (ADR 0021 rule
   * 1.11).
   */
  public runningWritersOf(binding: PlaceId): readonly SourceSite[] {
    const { program } = this;
    program.work.charge(STEPS);
    let running = this.#running.get(binding);
    if (running === undefined) {
      running = passing(program.work, STEPS, this.writersOf(binding), (site) => {
        const node = program.exprAt(site) ?? program.flow.statementAt(site);
        return node === null || node === undefined || this.mayRun(node);
      });
      this.#running.set(binding, running);
    }
    return running;
  }

  /**
   * The proof of a statement at any depth of a function's body (`Proof`, 138171 item 2), `null` without one, each
   * function answered once: in a function without labels after `STRAIGHT` statements, an `if` whose arms may not run or
   * run straight and rejoin, or a whole call of a straight function; in an arm a condition's one value (`condition`)
   * chooses.
   */
  public prover(condition: InventoryReader<unknown>["condition"]): ProofOf {
    const proved = new Map<FunctionId, ReadonlyMap<Statement, Proof>>();
    return (fn, statement) => {
      this.program.work.charge(STEPS);
      let found = proved.get(fn);
      if (found === undefined) proved.set(fn, (found = this.#provedOf(fn, condition)));
      return found.get(statement) ?? null;
    };
  }

  /**
   * Whether a statement stands at the top of its function's body after `BASE_STRAIGHT` ones alone, so that it runs
   * unless a block ends or leaves a wait before it: a store no check can stand at keeps its error there (ruling 158644).
   */
  public afterStraight(fn: FunctionId, statement: Statement): boolean {
    const work = this.program.work;
    work.charge(STEPS);
    let after = this.#after.get(fn);
    if (after === undefined) {
      const found = Retained.set<Statement>("Arrivals.afterStraight");
      const body = this.program.functionRegion(fn)?.declaration.body.statements ?? [];
      for (const next of each(work, STEPS, body)) {
        found.add(next);
        if (!this.baseStraight(next)) break;
      }
      this.#after.set(fn, (after = found));
    }
    return after.has(statement);
  }

  /** Whether a statement is of the base's own list (`BASE_STRAIGHT`, `BASE_PLAIN`), which `afterStraight` goes past. */
  public baseStraight(statement: Statement): boolean {
    return BASE_STRAIGHT.has(statement.kind) && this.#plain(statement, BASE_PLAIN) !== null;
  }

  /** The proof that the statement after `statement` runs in order: one of `STRAIGHT` with `PLAIN` expressions alone. */
  public straight(statement: Statement): Proof | null {
    this.program.work.charge(STEPS);
    return this.#plain(statement);
  }

  /**
   * For one reader, at `needed` of `fn`: each combination of facts a chain of calls with a proof brings (a value's by
   * `fact`, a left-out one's by its default), once, with each chain's outermost call that binds one from a value; any
   * other chain gives only its reason (`IncompleteReason`), and a call that cannot run nothing (ADR 0021 rule 1.11). The
   * reader's questions share facts and answers; a fact is any kind its reader names (a scalar's `FactKind`, or a list's).
   */
  public reacher<K extends string = FactKind>(
    fact: (value: PlaceId) => K | null,
    proofOf: ProofOf,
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
            if (this.#reasonAt(arrival, next.formals, proofOf) !== null) continue;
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
            proofOf,
          ),
        );
        open.delete(key);
      }
      return memo.get(lookup(fn, needed))!;
    };
  }

  /** Whether code may run by ADR 0021 rule 1.11, the inventory's one answer (`CoreProgram.mayRun`). */
  public mayRun(node: FlowNode): boolean {
    this.program.work.charge(STEPS);
    return this.program.mayRun(node);
  }

  /** A call's entry node, where the flow graph names the call once: a call that never returns is entered too. */
  public entryOf(site: CallSite): FlowNode | undefined {
    this.program.work.charge(STEPS);
    this.#join();
    const call = site.node?.expression;
    return call === undefined ? undefined : (this.#entries.get(call) ?? undefined);
  }

  /** The join both ways, once: each flow graph call by its expression, and each callee of one the program does not name. */
  #join(): void {
    if (this.#joined.has(true)) return;
    this.#joined.add(true);
    const work = this.program.work;
    for (const flowSite of each(work, STEPS, this.program.flow.sites)) {
      if (flowSite.kind !== "function" || flowSite.call === null) continue;
      const call = flowSite.call;
      this.#entries.set(call, this.#entries.has(call) ? null : flowSite.callIn);
      if (!this.#byCall.has(call))
        for (const callee of each(work, STEPS, flowSite.callees)) this.#unjoined.add(callee);
    }
  }

  /**
   * Construction B's inventory for a reader (#7509, ruling 138187): each parameter's rows, one per call of its function
   * that the flow graph names, and its first gap, its own or a copied parameter's; each parameter answered once.
   */
  public inventory<K>(reader: InventoryReader<K>): Inventory<K> {
    const work = this.program.work;
    const proofOf = this.prover(reader.condition);
    const own = new Map<PlaceId, { readonly rows: Row<K>[]; readonly gap: RowGapAt | null }>();
    const done = new Map<PlaceId, Vertex<K>>();
    const rowsOf = (
      formal: PlaceId,
    ): { readonly rows: Row<K>[]; readonly gap: RowGapAt | null } => {
      let made = own.get(formal);
      if (made === undefined) own.set(formal, (made = this.#rows(formal, reader, proofOf)));
      return made;
    };
    const vertex = (start: PlaceId): Vertex<K> => {
      const found = done.get(start);
      if (found !== undefined) return found;
      // (depth first over the copies, each parameter once: a copy back onto the walk is a cycle)
      const walk: { readonly formal: PlaceId; next: number; gap: RowGapAt | null }[] = [];
      const onWalk = new Set<PlaceId>();
      const enter = (formal: PlaceId): void => {
        walk.push({ formal, next: 0, gap: rowsOf(formal).gap });
        onWalk.add(formal);
      };
      enter(start);
      while (walk.length > 0) {
        work.charge(STEPS);
        const top = walk.at(-1)!;
        const { rows } = rowsOf(top.formal);
        let pushed = false;
        while (top.gap === null && top.next < rows.length && !pushed) {
          const row = rows[top.next++]!;
          if (row.kind !== "relay") continue;
          const answered = done.get(row.from);
          if (answered !== undefined) top.gap = answered.gap;
          else if (onWalk.has(row.from)) top.gap = { reason: "cycle", call: row.call };
          else {
            enter(row.from);
            pushed = true;
          }
        }
        if (pushed) continue;
        walk.pop();
        onWalk.delete(top.formal);
        done.set(top.formal, { formal: top.formal, rows, gap: top.gap });
        const below = walk.at(-1);
        if (below !== undefined && below.gap === null) below.gap = top.gap;
      }
      return done.get(start)!;
    };
    return { vertex, proofOf };
  }

  /** The answer of one key whose callers' keys are answered (`cycle`'s where a caller's is still being worked out). */
  #reachingOf<K extends string>(
    fn: FunctionId,
    formals: readonly PlaceId[],
    fact: (value: PlaceId) => K | null,
    callerOf: (at: FunctionId, formals: readonly PlaceId[]) => Reaching<K>,
    proofOf: ProofOf,
  ): Reaching<K> {
    const work = this.program.work;
    work.charge(STEPS);
    const incomplete = new Set<IncompleteReason>();
    const kept = new Map<string, { facts: Map<PlaceId, K>; calls: Map<CallSite, Chain> }>();
    const keep = (facts: Map<PlaceId, K>, calls: Iterable<readonly [CallSite, Chain]>): void => {
      work.charge(STEPS, facts.size + 1);
      const key = keptParts(
        work,
        formals.map((formal) => facts.get(formal)!),
      );
      let entry = kept.get(key);
      if (entry === undefined) kept.set(key, (entry = { facts, calls: new Map() }));
      // (a call several chains start at: what one of them has)
      for (const [call, chain] of each(work, STEPS, calls)) {
        const held = entry.calls.get(call);
        entry.calls.set(call, {
          proved: chain.proved || held?.proved === true,
          afterStraight: chain.afterStraight || held?.afterStraight === true,
        });
      }
    };
    for (const arrival of each(work, STEPS, this.callsOf(fn))) {
      const reason = this.#reasonAt(arrival, formals, proofOf);
      if (reason === "parked") continue;
      if (reason !== null) {
        incomplete.add(reason);
        continue;
      }
      const passed = this.#passed(arrival, formals)!;
      const own = this.#reachedBy(arrival, formals, proofOf);
      let sources: readonly Arrived<K>[] = [
        { facts: new Map(), calls: new Map([[arrival.site, own]]) },
      ];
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
        const calls: (readonly [CallSite, Chain])[] = [];
        for (const [call, chain] of each(work, STEPS, source.calls))
          calls.push([
            passed.length === 0 ? arrival.site : call,
            {
              proved: chain.proved && own.proved,
              afterStraight: chain.afterStraight && own.afterStraight,
            },
          ]);
        keep(facts, calls);
      }
    }
    const arrived: Arrived<K>[] = [];
    for (const entry of each(work, STEPS, kept.values())) arrived.push(entry);
    return { arrived, incomplete };
  }

  /** How a call `#reasonAt` gives no reason for is reached in its caller, where it brings its own parameters on. */
  #reachedBy(arrival: Arrival, formals: readonly PlaceId[], proofOf: ProofOf): Chain {
    const work = this.program.work;
    work.charge(STEPS);
    const { caller, statement } = arrival;
    // (a store that cannot run, and a call that cannot return, count here as they do for the base's error)
    let afterStraight = arrival.live;
    for (const formal of each(work, STEPS, formals)) {
      const relay = arrival.bound?.get(formal)?.relay ?? null;
      if (relay !== null && this.writersOf(relay).length > 0) afterStraight = false;
    }
    if (caller === null || statement === null) return { proved: caller === null, afterStraight };
    return {
      proved: proofOf(caller, statement) === "proved",
      afterStraight: afterStraight && this.afterStraight(caller, statement),
    };
  }

  /** Why a call brings no combination at `formals`, `parked` where it cannot run; `null` where it brings its caller's. */
  #reasonAt(
    arrival: Arrival,
    formals: readonly PlaceId[],
    proofOf: ProofOf,
  ): IncompleteReason | "parked" | null {
    this.program.work.charge(STEPS);
    const entry = this.entryOf(arrival.site);
    if (entry !== undefined && !this.mayRun(entry)) return "parked";
    if (arrival.block) return "block";
    if (arrival.bound === null) return "binding";
    if (entry === undefined) return "reach";
    if (
      arrival.caller !== null &&
      (arrival.statement === null || proofOf(arrival.caller, arrival.statement) === null)
    )
      return "reach";
    for (const formal of each(this.program.work, STEPS, formals)) {
      const bound = arrival.bound.get(formal);
      if (bound === undefined && !this.program.parameterDefaults.has(formal)) return "binding";
      if (
        bound !== undefined &&
        bound.relay !== null &&
        this.runningWritersOf(bound.relay).length > 0
      )
        return "relayed";
    }
    return null;
  }

  /** A parameter's own rows and their first gap, a parameter that is no road's or that no running call brings included. */
  #rows<K>(
    formal: PlaceId,
    reader: InventoryReader<K>,
    proofOf: ProofOf,
  ): { readonly rows: Row<K>[]; readonly gap: RowGapAt | null } {
    const program = this.program;
    const work = program.work;
    work.charge(STEPS);
    const rows: Row<K>[] = [];
    const kind = program.place(formal).kind;
    if (kind.kind !== "parameter" || kind.written !== null)
      return { rows, gap: { reason: "relayed", call: null } };
    const region = this.program.functionRegion(kind.fn);
    this.#join();
    if (region === undefined || this.#unjoined.has(region))
      return { rows, gap: { reason: "join", call: null } };
    if (this.runningWritersOf(formal).length > 0)
      return { rows, gap: { reason: "relayed", call: null } };
    let gap: RowGapAt | null = null;
    let running = false;
    for (const arrival of each(work, STEPS, this.callsOf(kind.fn))) {
      const row = this.#row(formal, arrival, reader, proofOf);
      rows.push(row);
      if (row.kind !== "parked") running = true;
      if (row.kind === "gap" && gap === null) gap = { reason: row.reason, call: row.call };
    }
    return { rows, gap: gap ?? (running ? null : { reason: "uncalled", call: null }) };
  }

  /** One call's row at `formal` (`Row`): a copy only from a whole call with a proof in its function. */
  #row<K>(formal: PlaceId, arrival: Arrival, reader: InventoryReader<K>, proofOf: ProofOf): Row<K> {
    const program = this.program;
    const call = arrival.site;
    const entry = this.entryOf(call);
    if (entry === undefined) return { kind: "gap", call, reason: "join" };
    if (!this.mayRun(entry)) return { kind: "parked", call };
    // (no binding map: an argument binds no parameter or one twice; no entry in it: the argument is left out)
    if (arrival.bound === null) return { kind: "gap", call, reason: "binding" };
    const bound = arrival.bound.get(formal);
    const value = bound === undefined ? program.parameterDefaults.get(formal) : bound.value;
    if (value === undefined) return { kind: "gap", call, reason: "binding" };
    if (bound === undefined && !this.#independent(value))
      return { kind: "gap", call, reason: "default" };
    // (a call in a function decides only with a path proof, which its row carries, 138171 item 2; a call in a handler or
    // anywhere else never, since nothing proves its block is registered, ruling 138796)
    const where = arrival.where;
    let reached: Reached;
    switch (where.kind) {
      case "outside functions":
        reached = "outside functions";
        break;
      case "function": {
        const proof =
          arrival.block || arrival.statement === null ? null : proofOf(where.fn, arrival.statement);
        if (proof === null) return { kind: "gap", call, reason: "path" };
        reached = proof;
        break;
      }
      default:
        return { kind: "gap", call, reason: "path" };
    }
    const from = bound === undefined ? null : reader.copy(bound, arrival);
    if (from !== null)
      return reached !== "outside functions"
        ? { kind: "relay", call, from, reached }
        : { kind: "gap", call, reason: "path" };
    const fact = reader.fact(value);
    return fact === null
      ? { kind: "gap", call, reason: "fact" }
      : { kind: "terminal", call, fact, reached };
  }

  /** Whether a default's value reads nothing: literals and their operators alone. */
  #independent(value: PlaceId): boolean {
    const program = this.program;
    const site = program.place(value).site;
    const expression = site === null ? undefined : program.exprAt(site)?.expression;
    if (expression === undefined) return false;
    const pending: Expression[] = [expression];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      program.work.charge(STEPS);
      if (!INDEPENDENT.has(next.kind)) return false;
      for (const child of each(program.work, STEPS, expressionChildren(next))) pending.push(child);
    }
    return true;
  }

  #provedOf(
    fn: FunctionId,
    condition: InventoryReader<unknown>["condition"],
  ): ReadonlyMap<Statement, Proof> {
    const work = this.program.work;
    work.charge(STEPS);
    const proved = Retained.map<Statement, Proof>("Arrivals.provedOf");
    const region = this.program.functionRegion(fn);
    if (region === undefined) return proved;
    const file = region.file;
    const body = region.declaration.body.statements;
    // (a label lets a `goto` enter the body past its prefix: nothing is proved there)
    if (this.#labelled(body)) return proved;
    const lists: { readonly statements: readonly Statement[]; readonly proof: Proof }[] = [
      { statements: body, proof: "proved" },
    ];
    for (let list = lists.pop(); list !== undefined; list = lists.pop()) {
      let { proof } = list;
      for (const statement of each(work, STEPS, list.statements)) {
        proved.set(statement, proof);
        const chosen = this.#chosen(statement, condition);
        if (chosen.kind === "statements") lists.push({ statements: chosen.statements, proof });
        const passed = this.#passes(statement, file, condition);
        if (passed === null) break;
        if (passed !== "proved") proof = passed;
      }
    }
    return proved;
  }

  /**
   * What runs whenever `statement` does: the arm a condition's one value chooses, or nothing where it chooses no arm; a
   * repeat's body where its count is a literal from 1; undecided otherwise.
   */
  #chosen(statement: Statement, literal: (condition: Expression) => boolean | null): Chosen {
    if (statement.kind === "repeatStatement")
      return statement.count.kind === "numberLiteral" && statement.count.value >= 1
        ? { kind: "statements", statements: statement.body.statements }
        : { kind: "undecided" };
    if (statement.kind !== "ifStatement") return { kind: "undecided" };
    const value = literal(statement.condition);
    if (value === null) return { kind: "undecided" };
    if (value) return { kind: "statements", statements: statement.thenBlock.statements };
    const other = statement.elseBlock;
    if (other === null) return { kind: "nothing" };
    return { kind: "statements", statements: other.kind === "block" ? other.statements : [other] };
  }

  /** The proof that the statement after `statement` runs whenever it does (`prover`'s forms), `null` without one. */
  #passes(
    statement: Statement,
    file: number,
    literal: (condition: Expression) => boolean | null,
  ): Proof | null {
    const own = this.#plain(statement);
    if (own !== null) return own;
    this.program.work.charge(STEPS);
    switch (statement.kind) {
      case "repeatStatement":
        return this.#chosen(statement, literal).kind === "statements"
          ? this.#straight(statement.body.statements)
          : null;
      case "ifStatement": {
        const arms = [statement.thenBlock.statements, this.#arm(statement.elseBlock)];
        const chosen = this.#chosen(statement, literal);
        if (chosen.kind === "nothing") return "proved";
        if (chosen.kind === "statements") return this.#straight(chosen.statements);
        const plain = this.#plainExpression(statement.condition);
        if (plain && arms.every((arm) => arm.every((inner) => this.#parked(inner, file))))
          return "proved";
        const tested =
          plain ||
          (statement.condition.kind === "typeTestExpression" &&
            statement.condition.value.kind === "identifier");
        // (no `else` arm, or a block; anything else, as an `else if`, is not taken as rejoining)
        const rejoins = statement.elseBlock === null || statement.elseBlock.kind === "block";
        return tested && rejoins ? this.#straight(arms.flat()) : null;
      }
      case "expressionStatement": {
        const call = statement.expression;
        if (call.kind !== "callExpression") return null;
        const arrival = this.#byCall.get(call);
        if (arrival === undefined) return null;
        const fn = arrival.site.call.fn;
        let wholly = this.#wholly.get(fn);
        if (wholly === undefined) {
          const callee = this.program.functionRegion(fn);
          wholly = callee === undefined ? null : this.#straight(callee.declaration.body.statements);
          this.#wholly.set(fn, wholly);
        }
        if (
          wholly === null ||
          !call.arguments.every((actual) => this.#plainExpression(actual.value))
        )
          return null;
        return this.#plainDefaults(arrival) ? wholly : "unless left";
      }
      default:
        return null;
    }
  }

  /** The weakest proof `#plain` gives of `statements`, `null` where it gives one none. */
  #straight(statements: readonly Statement[]): Proof | null {
    let proof: Proof = "proved";
    for (const statement of each(this.program.work, STEPS, statements)) {
      const own = this.#plain(statement);
      if (own === null) return null;
      if (own !== "proved") proof = own;
    }
    return proof;
  }

  /** Whether each default a call runs, of an argument it leaves out, is of `PLAIN` kinds alone. */
  #plainDefaults({ site, bound }: Arrival): boolean {
    const { program } = this;
    program.work.charge(STEPS);
    const { fn } = site.call;
    let calling = this.#calling.get(fn);
    if (calling === undefined) {
      const found = Retained.array<PlaceId>("Arrivals.calling");
      const parameters = program.functionRegion(fn)?.declaration.parameters ?? [];
      for (const { name, defaultValue } of each(program.work, STEPS, parameters)) {
        if (defaultValue === null || this.#plainExpression(defaultValue)) continue;
        // (a parameter with no place is bound by no call: every call then counts as leaving it out)
        found.push(program.parameterPlace(fn, name.name) ?? -1);
      }
      this.#calling.set(fn, (calling = found));
    }
    if (bound === null) return false;
    for (const place of each(program.work, STEPS, calling)) if (!bound.has(place)) return false;
    return true;
  }

  /** An `if`'s other arm as statements: none, its block's, or the `else if` alone. */
  #arm(other: Block | Statement | null): readonly Statement[] {
    return other === null ? [] : other.kind === "block" ? other.statements : [other];
  }

  /** Whether a statement may not run at all, as the flow graph shows its node (`mayRun`). */
  #parked(statement: Statement, file: number): boolean {
    const node = this.program.flow.statementAt({
      file,
      start: statement.span.start.offset,
      end: statement.span.end.offset,
    });
    return node !== undefined && !this.mayRun(node);
  }

  /** Whether an expression is of `PLAIN` kinds alone. */
  #plainExpression(expression: Expression): boolean {
    const work = this.program.work;
    const pending = [expression];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      work.charge(STEPS);
      if (!PLAIN.has(next.kind)) return false;
      for (const child of each(work, STEPS, expressionChildren(next))) pending.push(child);
    }
    return true;
  }

  /** Whether a label stands anywhere among `statements`, in their blocks included. */
  #labelled(statements: readonly Statement[]): boolean {
    const work = this.program.work;
    const pending = [...statements];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      work.charge(STEPS);
      if (next.kind === "labelStatement") return true;
      for (const child of each(work, STEPS, nestedStatements(next))) pending.push(child);
    }
    return false;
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
    // (the regions named here; anything else is elsewhere, which decides nothing)
    let where: CallWhere;
    switch (region.kind) {
      case "start":
      case "file":
        where = { kind: "outside functions" };
        break;
      case "function":
        where = { kind: "function", fn: region.fn };
        break;
      default:
        where = { kind: "elsewhere" };
    }
    return { site, caller, where, block, live, statement: whole ? statement : null, bound };
  }

  /**
   * The proof that the statement after `statement` runs whenever it does, where it is one of `STRAIGHT` with `PLAIN`
   * expressions alone, else `null`; a statement of another kind is charged nothing.
   */
  #plain(statement: Statement, kinds = PLAIN): Proof | null {
    const kind = STRAIGHT.get(statement.kind);
    if (kind === undefined) return null;
    const work = this.program.work;
    work.charge(STEPS);
    const pending = [...statementExpressions(statement)];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      work.charge(STEPS);
      if (!kinds.has(next.kind)) return null;
      for (const child of each(work, STEPS, expressionChildren(next))) pending.push(child);
    }
    // (any pacing but `instant` may wait, a duration as the default one does)
    const pacing =
      statement.kind === "sayStatement" && statement.pacing === "instant" ? "instant" : "smart";
    const interrupted =
      instructionWaits(kind === "say" ? { kind, pacing } : { kind }) ||
      stopsMedia(kind) ||
      (statement.kind === "assignmentStatement" &&
        statement.target.kind === "propertyAccessExpression" &&
        storeMayStartBlock(statement.target.property.name));
    return interrupted && this.#hasBlock() ? "unless left" : "proved";
  }

  /** Whether the program holds a timer, media or button block, in any of its files. */
  #hasBlock(): boolean {
    const { flow, work } = this.program;
    let has = this.#blocks.get(true);
    if (has === undefined) {
      has = some(work, STEPS, flow.regions, (region) => region.kind === "handler");
      this.#blocks.set(true, has);
    }
    return has;
  }
}
/** The path proof (`Arrivals.prover`) of a statement of a function's body; `null` without one. */
type ProofOf = (fn: FunctionId, statement: Statement) => Proof | null;

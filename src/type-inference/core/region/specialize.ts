import type {
  CallExpression,
  Expression,
  FunctionDeclaration,
  Program,
  Statement,
} from "../../../ast.js";
import { DiagnosticSeverity } from "../../../diagnostics.js";
import type { TypeCheckResult } from "../../backend.js";
import type { FunctionSignature, HandlerId, SourceSite } from "../../graph.js";
import type { CoreConstraint } from "../program.js";
import {
  copied as copiedItems,
  each,
  flatMapped,
  holds,
  mapped,
  passing,
  some,
  sorted,
  steps,
} from "../charged-iteration.js";
import type { Debit } from "../budget.js";
import type { FunctionRegion } from "../flow-graph/model.js";
import type { CoreProgram } from "../program.js";
import {
  bindingOf,
  isVector,
  isVectors,
  relevantFormals,
  type Vector,
  vectorFrom,
  vectorKey,
} from "./binder.js";
import { regionalDebit } from "./debit.js";
import { failing, screen, type ScreenReport } from "./eligible.js";
import { bareOf, type Fact, factOf, type FactKind, REPRESENTATIVE } from "./producers.js";
import { type Receiver, receive, type StatementDriver } from "./receiving.js";
import {
  hostName,
  regionalRequest,
  type RegionalRequest,
  type RequestFact,
  type StubbedCallee,
  stubDefaults,
} from "./request.js";
import { identifiersOf } from "./syntax-walks.js";
import { type SourceCall, type SourceInventory, sourceInventory } from "./source-calls.js";
import { widen, widenedFormals } from "./widening.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** What one regional request gave: its checked result with its own refusals listed, as the route would meet them. */
export interface RegionalOutput {
  /** Without `known`, which holds the request's whole analysis: each output is held until all functions' are compared. */
  readonly checked: Required<
    Pick<TypeCheckResult, "diagnostics" | "runtimeChecks" | "coreChecks">
  > & { readonly known?: never };
  /** Its refusals: each sentence and site, in the request's own positions. */
  readonly refusals: readonly {
    readonly what: string;
    readonly start: number;
    readonly end: number;
  }[];
  /** The generated call's type where it is one scalar kind, else `null`. */
  readonly result: StubbedCallee["kind"] | null;
}

/**
 * The route's analysis of a regional request with its refusals listed, its every charge debited to the compile's
 * ledger; `null` where the region itself ends at a refusal the listing cannot pass: the function keeps the base's
 * answer. A stop the debit raises is thrown as the compile's own.
 */
export type RunRegion = (request: RegionalRequest, debit: Debit) => RegionalOutput | null;

/**
 * Where an actual's kind is proved at its own occurrence (#2768, design report §2, `provedKind`): `root`, a root call's
 * actual in its file, by the base's answers; `probe`, a request's analysis alone, its every charge debited, asked at the
 * request's own positions (`unreached` where the actual's own answer there has no value), `null` where that analysis
 * ends.
 */
export interface Proofs {
  readonly root: (actual: Expression, file: number) => FactKind | null;
  readonly probe: (
    request: RegionalRequest,
    debit: Debit,
  ) => ((start: number, end: number) => FactKind | null | "unreached") | null;
}

/** A declaration or root statement a request copies and publishes, where it stands in its file and in each request. */
export interface AnsweredPart {
  readonly declaration: FunctionDeclaration | Statement;
  readonly file: number;
  readonly at: number;
}

/**
 * A function or root statement the driver answered: the parts its requests publish (its own first, at 0) and each
 * request's output.
 */
export interface Specialized {
  readonly parts: readonly AnsweredPart[];
  readonly outputs: readonly RegionalOutput[];
}

/**
 * The driver (`README.md`, "The driver") of liftable refusals' holders and receivers (`receiving.ts`): each holder, else
 * what holds its one call and so on up, with its closure, all screened, then a function's request per distinct vector or
 * obligation (I ≤ C, I + O ≤ C + D) or a statement's one, run by `run`. Keyed by what it answered; one kept, by why.
 */
export function specialize(
  program: CoreProgram,
  functions: readonly FunctionSignature[],
  receivers: readonly Receiver[],
  /** The root statement that answers a site (`receiving.ts`, `receiverIndex`). */
  receiverOf: (site: SourceSite) => Receiver | undefined,
  run: RunRegion,
  proofs: Proofs,
  /**
   * Hears after the second pass, before the build, each holder's and receiver's outcome of that pass and every reason
   * its own attempt gives (`attempt`, `receive`): its screen, applications' actuals, closure's first failure and the
   * screens of the callees it publishes; not the climb, a build's proof or a later closure failure, so an outcome may
   * be none of them.
   */
  census?: Census,
): ReadonlyMap<FunctionSignature | Statement, Specialized | string> {
  program.work.charge(STEPS);
  const work = program.work;
  const source = program.identity.source;
  const inventory: SourceInventory = sourceInventory(
    mapped(work, STEPS, source.files, (file): Program => file.program),
    work,
  );
  // (each unit a region counts is the compile's too: a stop there is the compile's own, rethrown as it was raised)
  const { debit, rethrow } = regionalDebit(work);
  // (the constraints outside every function by file, by site, once a root statement is tried: found by a search)
  let rooted: CoreConstraint[][] | null = null;
  const rootedIn = (file: number): readonly CoreConstraint[] => {
    work.charge(STEPS);
    if (rooted === null) {
      const lists: CoreConstraint[][] = [];
      for (const c of each(work, STEPS, program.constraints))
        if (c.region.kind !== "function") (lists[c.site.file] ??= []).push(c);
      for (const list of each(work, STEPS, lists))
        if (list !== undefined) sorted(work, STEPS, list, (a, b) => a.site.start - b.site.start);
      rooted = lists;
    }
    return rooted[file] ?? [];
  };
  // (each declaration as the source holds it, with its signature: a unit per function)
  const signatureOf = new Map<FunctionDeclaration, FunctionSignature>();
  for (const signature of each(work, STEPS, program.functions)) {
    const region = program.functionRegion(signature.id);
    if (region !== undefined)
      signatureOf.set(program.identity.sourceOf(region.declaration), signature);
  }
  // (one pass, a unit per constraint: each function's own and its blocks', which its screen alone walks, #7958)
  const owned = new Map<FunctionSignature["id"], CoreConstraint[]>();
  const blocks = new Map<HandlerId, CoreConstraint[]>();
  const listed = <K>(lists: Map<K, CoreConstraint[]>, key: K, c: CoreConstraint): void => {
    work.charge(STEPS);
    const list = lists.get(key);
    if (list === undefined) lists.set(key, [c]);
    else list.push(c);
  };
  for (const c of each(work, STEPS, program.constraints))
    if (c.region.kind === "function") listed(owned, c.region.fn, c);
    else if (c.region.kind === "handler") listed(blocks, c.region.handler, c);
  // (a block's code is its creator's, `callableAt`, asked at its first expression: a block without one stores nothing)
  for (const constraints of each(work, STEPS, blocks.values())) {
    let creator: ReturnType<CoreProgram["callableAt"]> = null;
    for (const c of each(work, STEPS, constraints)) {
      const node = program.exprAt(c.site);
      if (node === null) continue;
      creator = program.callableAt(node);
      break;
    }
    if (creator?.kind !== "function") continue;
    const signature = signatureOf.get(program.identity.sourceOf(creator.declaration));
    if (signature === undefined) continue;
    for (const c of each(work, STEPS, constraints)) listed(owned, signature.id, c);
  }
  let answered = new Map<FunctionSignature | Statement, Specialized | string>();
  // (each function tried once, whichever holder reaches it: each climb's end kept for every function it passed)
  let ended = new Map<FunctionSignature, string | null>();
  // (the functions whose own applications passed: a climb ends at one, since its callers copy its closure again with the
  // same facts at its one call)
  let applied = new Set<FunctionSignature>();
  // (each root statement's request once, whichever refusal or climb reaches it)
  let receivedOnce = new Map<Statement, Specialized | string>();
  // (three passes: `discover` tries the owners and gathers each shared callee's demanded vectors; `check` settles each
  // owner by its closure, the predicate on the gathered groups and its screen, skipping a function `discover` gave to
  // another owner; `build` proves the stubs and runs the requests. Neither of the first two builds a request, a proof's
  // aside, `probeOf`)
  let phase: "discover" | "check" | "build" = "discover";
  const demanded = new Map<FunctionSignature, Map<string, Vector>>();
  const apartOnce = new Map<ReadonlyMap<string, Vector>, boolean>();
  // (each published function's first claimant, set in `discover` and kept: later climbs go to it, then to its own
  // owner, so only the last builds a request, design report §2; a claimed first claimant stays on its members' climb,
  // README "The driver")
  const ownerOf = new Map<FunctionSignature, FunctionSignature | Receiver>();
  const claim = (
    members: readonly FunctionSignature[],
    owner: FunctionSignature | Receiver,
  ): void => {
    work.charge(STEPS);
    if (phase !== "discover") return;
    for (const member of each(work, STEPS, members))
      if (!ownerOf.has(member)) ownerOf.set(member, owner);
  };
  // (each walk below charged by the nodes it visits, as the base's own walks are)
  const visit = (): void => {
    work.charge(STEPS);
  };
  // (one host value's name for every request: no identifier of the source's syntax, found by one walk of its files)
  let host: string | null = null;
  const hostOf = (): string => {
    work.charge(STEPS);
    host ??= hostName(
      work,
      identifiersOf(
        flatMapped(work, STEPS, source.files, (file) => file.program.statements),
        visit,
      ),
    );
    return host;
  };
  // (the host globals an identifier of a request's parts spells, each part walked once: a request declares no other)
  const globalsOnce = new Map<Statement, readonly string[]>();
  const globalsOf = (parts: readonly Statement[]): string[] => {
    work.charge(STEPS);
    const read = new Set<string>();
    for (const part of each(work, STEPS, parts)) {
      let known = globalsOnce.get(part);
      if (known === undefined) {
        known = passing(work, STEPS, identifiersOf([part], visit), (name) =>
          program.globals.has(name),
        );
        globalsOnce.set(part, known);
      }
      for (const name of each(work, STEPS, known)) read.add(name);
    }
    return copiedItems(work, STEPS, read);
  };
  const relevantOnce = new Map<FunctionDeclaration, readonly string[]>();
  const relevantOf = (declaration: FunctionDeclaration): readonly string[] => {
    work.charge(STEPS);
    const known = relevantOnce.get(declaration);
    if (known !== undefined) return known;
    // (one walk of the declaration)
    const relevant = relevantFormals(work, declaration);
    relevantOnce.set(declaration, relevant);
    return relevant;
  };
  // (the same names as one set, per declaration, each name charged once, for membership)
  const relevantSetOnce = new Map<FunctionDeclaration, ReadonlySet<string>>();
  const relevantSetOf = (declaration: FunctionDeclaration): ReadonlySet<string> => {
    work.charge(STEPS);
    let known = relevantSetOnce.get(declaration);
    if (known === undefined) {
      const names = new Set<string>();
      for (const name of each(work, STEPS, relevantOf(declaration))) names.add(name);
      known = names;
      relevantSetOnce.set(declaration, known);
    }
    return known;
  };
  const locatedOnce = new Map<FunctionSignature, Located | string>();
  const results = new Map<FunctionSignature, Map<string, StubbedCallee["kind"] | null>>();
  // (each stubbed callee's defaults, normalized once for all its stubs)
  const defaultsOnce = new Map<FunctionSignature, StubbedCallee["defaults"] | null>();
  // (`null` where a default is not of the screen's form)
  const stubOf = (
    signature: FunctionSignature,
    named: ReadonlySet<string>,
    kind: StubbedCallee["kind"],
  ): StubbedCallee | null => {
    work.charge(STEPS);
    const declaration = program.identity.sourceOf(
      program.functionRegion(signature.id)!.declaration,
    );
    let defaults = defaultsOnce.get(signature);
    if (defaults === undefined) {
      defaults = stubDefaults(work, declaration);
      defaultsOnce.set(signature, defaults);
    }
    return defaults === null ? null : { declaration, kind, named, defaults };
  };
  // (each call's binding, once, a unit an argument: what the vectors and the widening read, design report §1)
  const bindings = new Map<CallExpression, ReadonlyMap<string, Expression> | null>();
  // (each actual's literal fact, and each call's named formals, which its stubs keep, once)
  const literals = new Map<Expression, Fact | null>();
  const namedOnce = new Map<CallExpression, ReadonlySet<string>>();
  // (each call's distinct vectors, of the invocations of its function's prover it is not unreached in, and each
  // function's widening and applications, once)
  const callVectors = new Map<CallExpression, readonly Vector[] | Expression | null>();
  const settledOnce = new Map<FunctionDeclaration, Settled>();
  const opening = new Set<FunctionDeclaration>();
  // (each function's request of one vector analysed alone, once a function and vector)
  const probes = new Map<FunctionSignature, Map<string, KindAt | null>>();
  // (each declaration's prover, once for its whole one-call chain)
  const provers = new Map<FunctionDeclaration, FunctionDeclaration>();
  const statements: StatementDriver = {
    program,
    inventory,
    rootedIn,
    closureOf: (calls) => {
      work.charge(STEPS);
      return closureOf(null, calls);
    },
    copiedOf,
    screened,
    calleesOf,
    stubsOf: (closure) => {
      work.charge(STEPS);
      return stubsOf(closure, null, null);
    },
    hostOf,
    globalsOf,
    debit,
    building: () => {
      work.charge(STEPS);
      return phase === "build";
    },
    owns: claim,
    run: (request) => {
      work.charge(STEPS);
      const output = run(request, debit);
      rethrow();
      return output;
    },
  };
  // (each holder's depth in its unique-call chain: 0 where it has no one source call inside a function, else its
  // caller's depth and one; a cycle ends at 0)
  const depthOnce = new Map<FunctionSignature, number>();
  const depthOf = (signature: FunctionSignature): number => {
    work.charge(STEPS);
    const path: FunctionSignature[] = [];
    const onPath = new Set<FunctionSignature>();
    let depth = 0;
    let next: FunctionSignature | undefined = signature;
    for (const _ of steps(work, STEPS, () => next !== undefined)) {
      const at: FunctionSignature = next!;
      const known = depthOnce.get(at);
      if (known !== undefined) {
        depth = known + 1;
        break;
      }
      if (onPath.has(at)) break;
      path.push(at);
      onPath.add(at);
      const region = program.functionRegion(at.id);
      const calls =
        region === undefined
          ? []
          : inventory.callsOf(program.identity.sourceOf(region.declaration));
      next =
        calls.length === 1 && calls[0]!.inside !== null
          ? signatureOf.get(calls[0]!.inside)
          : undefined;
    }
    // (the path's last function at `depth`, each before it one deeper)
    let above = path.length - 1;
    for (const passed of each(work, STEPS, path)) {
      depthOnce.set(passed, depth + above);
      above -= 1;
    }
    return depthOnce.get(signature)!;
  };
  // (by depth, each depth in the holders' order: one pass to bucket, one to read the buckets; a depth is at most the
  // count of functions its one-call chain passes, holders or not, each walked once by `depthOf`)
  const byDepth: FunctionSignature[][] = [];
  for (const signature of each(work, STEPS, functions)) {
    const depth = depthOf(signature);
    for (const _ of steps(work, STEPS, () => byDepth.length <= depth)) byDepth.push([]);
    byDepth[depth]!.push(signature);
  }
  const ordered: FunctionSignature[] = [];
  for (const bucket of each(work, STEPS, byDepth))
    for (const signature of each(work, STEPS, bucket)) ordered.push(signature);
  drive();
  phase = "check";
  restart();
  drive();
  if (census !== undefined) {
    const heard = (key: FunctionSignature | Statement, reasons: CensusReason[]): void => {
      work.charge(STEPS);
      const outcome = answered.get(key);
      census(key, typeof outcome === "string" ? outcome : null, reasons);
    };
    for (const holder of each(work, STEPS, functions)) {
      const reasons: CensusReason[] = [];
      attempt(holder, (why, detail) => {
        work.charge(STEPS);
        reasons.push({ why, detail });
      });
      heard(holder, reasons);
    }
    for (const receiver of each(work, STEPS, receivers)) {
      const reasons: CensusReason[] = [];
      receive(statements, receiver, (why, detail) => {
        work.charge(STEPS);
        reasons.push({ why, detail });
      });
      heard(receiver.statement, reasons);
    }
  }
  // (a refusal in the check stands in the build, which only adds the proofs' own, and any refusal keeps the base's
  // refusal for the compile: no request is built for it)
  for (const [owner, outcome] of each(work, STEPS, answered))
    if (typeof outcome === "string") return new Map([[owner, outcome]]);
  phase = "build";
  restart();
  drive();
  return answered;

  function restart(): void {
    work.charge(STEPS);
    answered = new Map();
    ended = new Map();
    applied = new Set();
    receivedOnce = new Map();
  }

  function drive(): void {
    work.charge(STEPS);
    for (const holder of each(work, STEPS, ordered)) {
      // (the holder itself, as alone; where that keeps the base's answer, what holds its one call, and so on up: a
      // function, or a root statement, where the climb ends)
      const seen = new Set<FunctionSignature>();
      let end: string | null = null;
      let current: FunctionSignature = holder;
      for (const _ of steps(work, STEPS, () => true)) {
        const known = ended.get(current);
        if (known !== undefined) {
          end = known;
          break;
        }
        // (an answer already built, by this pass's earlier climb)
        if (typeof answered.get(current) === "object") break;
        seen.add(current);
        // (a function the first pass gave to an owner is answered there, or where that owner's own owner answers it)
        const owner = ownerOf.get(current);
        if (owner !== undefined && "statement" in owner) {
          const got = received(owner);
          if (typeof got === "string") end = got;
          else answered.set(owner.statement, got);
          break;
        }
        if (owner !== undefined && !seen.has(owner)) {
          current = owner;
          continue;
        }
        const outcome: Specialized | string = attempt(current);
        if (typeof outcome !== "string") {
          answered.set(current, outcome);
          break;
        }
        if (applied.has(current)) {
          end = outcome;
          break;
        }
        const calls = inventory.callsOf(
          program.identity.sourceOf(program.functionRegion(current.id)!.declaration),
        );
        if (calls.length === 1 && calls[0]!.inside === null) {
          const at = calls[0]!.call.span;
          const receiver = receiverOf({
            file: calls[0]!.file,
            start: at.start.offset,
            end: at.end.offset,
          });
          const got = receiver === undefined ? outcome : received(receiver);
          if (typeof got === "string") end = got;
          else answered.set(receiver!.statement, got);
          break;
        }
        const caller: FunctionSignature | undefined =
          calls.length === 1 && calls[0]!.inside !== null
            ? signatureOf.get(calls[0]!.inside)
            : undefined;
        if (caller === undefined || seen.has(caller)) {
          end = outcome;
          break;
        }
        current = caller;
      }
      for (const passed of each(work, STEPS, seen)) ended.set(passed, end);
      if (end !== null) answered.set(holder, end);
    }
    for (const receiver of each(work, STEPS, receivers))
      answered.set(receiver.statement, received(receiver));
  }

  /**
   * The functions a request copies after its first part, from `calls` on, each called once in it: published, the callee
   * of its one source call in a published part; else, `stubbing`, held by a stub of its one call (`stubsOf` of its proven
   * result, its calls widening no formal; `host` of the host's value, `probeOf`); else why not (ruling 47384: no request
   * copies a callee it does not publish).
   */
  // DEPTH: two calls: a probe's closure, the host's, asks for no widening, so it reaches no other probe
  function closureOf(
    first: FunctionSignature | null,
    calls: readonly SourceCall[],
    stubbing: "result" | "host" | "none" = "result",
  ): Closure | string {
    work.charge(STEPS);
    const published: FunctionSignature[] = [];
    const stubs: Closure["stubs"][number][] = [];
    const seen = new Set<FunctionSignature>();
    if (first !== null) seen.add(first);
    const pending = copiedItems(work, STEPS, calls);
    let next = 0;
    for (const _ of steps(work, STEPS, () => next < pending.length)) {
      const call = pending[next]!;
      next += 1;
      const callee = signatureOf.get(call.callee);
      if (callee === undefined) return "a callee without a flow region";
      if (seen.has(callee)) return "a callee called more than once in its request";
      seen.add(callee);
      const all = inventory.callsOf(call.callee);
      if (all.length === 1) {
        published.push(callee);
        for (const inner of each(work, STEPS, inventory.callsIn(call.callee))) pending.push(inner);
        continue;
      }
      if (stubbing !== "host") {
        const why = sharedWidening(call.callee);
        if (why !== null) return why;
      }
      // (a callee of several source calls is held by a stub: the request then copies none of its body)
      if (stubbing === "none") return "a shared callee no stub holds";
      stubs.push({ signature: callee, named: namedOf(call), call });
    }
    return { published, stubs };
  }

  /** The formals a call names, once a call, debited an argument. */
  function namedOf(call: SourceCall): ReadonlySet<string> {
    work.charge(STEPS);
    if (namedOnce.has(call.call)) return namedOnce.get(call.call)!;
    const named = new Set<string>();
    for (const argument of each(work, STEPS, call.call.arguments))
      if (argument.kind === "namedArgument") named.add(argument.name.name);
    namedOnce.set(call.call, named);
    return named;
  }

  /** An actual's literal fact (`factOf`), once, each parenthesis and text part debited before it is read. */
  function literalOf(actual: Expression): Fact | null {
    work.charge(STEPS);
    if (literals.has(actual)) return literals.get(actual)!;
    const fact = factOf(work, actual);
    literals.set(actual, fact);
    return fact;
  }

  /**
   * The stubs of a closure for one request, whose first part is `first` (`null`, a root statement) applied to `under`:
   * each shared callee's vector at its call there (in `first`'s request of `under`, `vectorUnder`; in a statement's, its
   * call's one vector), demanded (`demand`), held by its result's one kind (`resultOf`, in the build); a call whose
   * actual has no value in that request (`unreached`) demands nothing and is held by the host's value; else why not.
   */
  function stubsOf(
    closure: Closure,
    first: FunctionSignature | null,
    under: Vector | null,
  ): StubbedCallee[] | string {
    work.charge(STEPS);
    const stubs: StubbedCallee[] = [];
    for (const { signature, named, call } of each(work, STEPS, closure.stubs)) {
      const made = first === null || under === null ? vectorsOfCall(call) : null;
      const vector =
        first === null || under === null
          ? isVectors(work, made) && made.length === 1
            ? made[0]!
            : null
          : vectorUnder(first, under, call);
      if (vector === UNREACHED) {
        const stub = phase === "build" ? stubOf(signature, named, "host") : null;
        if (phase === "build" && stub === null) return "a shared callee no stub holds";
        if (stub !== null) stubs.push(stub);
        continue;
      }
      if (!isVector(work, vector)) return "a shared callee no stub holds";
      const group = demand(signature, inventory.callsOf(call.callee).length, vector);
      if (group !== null) return group;
      // (the stubs themselves only in the build: they are what its requests hold)
      if (phase !== "build") continue;
      const kind = resultOf(signature, vector);
      const stub = kind === null ? null : stubOf(signature, named, kind);
      if (stub === null) return "a shared callee no stub holds";
      stubs.push(stub);
    }
    return stubs;
  }

  /** A call's binding (`bindingOf`), once, a unit an argument: `null` where an argument binds no formal or one twice. */
  function bindingOnce(call: SourceCall): ReadonlyMap<string, Expression> | null {
    work.charge(STEPS);
    if (bindings.has(call.call)) return bindings.get(call.call)!;
    const binding = bindingOf(work, call.callee, call.call);
    bindings.set(call.call, binding);
    return binding;
  }

  /** A relevant formal's actual of a call that is no literal (`literalOf`), the first; `null` where every one is. */
  function unliteral(call: SourceCall): Expression | null {
    work.charge(STEPS);
    const binding = bindingOnce(call);
    for (const formal of each(work, STEPS, relevantOf(call.callee))) {
      const actual = binding?.get(formal);
      if (actual !== undefined && literalOf(actual) === null) return actual;
    }
    return null;
  }

  /**
   * A call's vector in `prover`'s request of `context` (`null` both at a root call): each literal's fact, each other
   * actual's kind proved at its occurrence (`provedKind`: the base's answers at the root, else that request's), with a
   * value of its kind; else the first actual proved nothing of, `null` where the call's binding is none, or `unreached`
   * where an actual's own answer in that request has no value.
   */
  function vectorUnder(
    prover: FunctionSignature | null,
    context: Vector | null,
    call: SourceCall,
  ): Vector | Expression | null | typeof UNREACHED {
    work.charge(STEPS);
    const binding = bindingOnce(call);
    if (binding === null) return null;
    const relevant = relevantOf(call.callee);
    let kinds: KindAt | null | undefined;
    let reached = true;
    const made = vectorFrom(work, binding, relevant, (actual) => {
      work.charge(STEPS);
      const literal = literalOf(actual);
      if (literal !== null) return literal;
      let kind: FactKind | null | typeof UNREACHED;
      if (prover === null || context === null || call.inside === null)
        kind = call.inside === null ? proofs.root(actual, call.file) : null;
      else {
        kinds ??= probeOf(prover, context);
        kind = kinds === null ? null : kinds(actual, call.inside);
      }
      if (kind === UNREACHED) reached = false;
      return kind === null || kind === UNREACHED ? null : REPRESENTATIVE[kind];
    });
    return reached ? made : UNREACHED;
  }

  /**
   * A call's distinct vectors (design report §3), once a call: at a root call or of literals alone, its one; of a callee
   * with several source calls, its vector in each application of its prover where it is not `unreached`. Else the first
   * actual proved nothing of (the first that is no literal where the call is its callee's one, or the prover has no
   * applications), or `null` where the call's binding is none.
   */
  function vectorsOfCall(call: SourceCall): readonly Vector[] | Expression | null {
    work.charge(STEPS);
    if (callVectors.has(call.call)) return callVectors.get(call.call)!;
    let made: readonly Vector[] | Expression | null;
    const free = call.inside === null ? null : unliteral(call);
    if (call.inside === null || free === null) {
      // (no request is asked here, so nothing is unreached)
      const one = vectorUnder(null, null, call);
      made = isVector(work, one) ? [one] : one === UNREACHED ? null : one;
    } else {
      const prover = expands(call) ? proverOf(call.inside) : null;
      const signature = prover === null ? undefined : signatureOf.get(prover);
      const contexts = signature === undefined ? null : settledOf(prover!).contexts;
      if (contexts === null || typeof contexts === "string") made = free;
      else {
        const distinct = new Map<string, Vector>();
        made = null;
        for (const context of each(work, STEPS, contexts)) {
          const one = vectorUnder(signature!, context, call);
          if (one === UNREACHED) continue;
          if (!isVector(work, one)) {
            made = one;
            break;
          }
          const key = vectorKey(work, one);
          if (!distinct.has(key)) distinct.set(key, one);
        }
        made ??= copiedItems(work, STEPS, distinct.values());
      }
    }
    callVectors.set(call.call, made);
    return made;
  }

  /**
   * Whether a call is proved in each invocation of its function (`vectorsOfCall`): one inside a function, of a callee
   * with several source calls; a callee's one call is answered in its caller's request (the unique-call ownership).
   */
  function expands(call: SourceCall): boolean {
    work.charge(STEPS);
    return call.inside !== null && inventory.callsOf(call.callee).length > 1;
  }

  /**
   * The function whose requests copy a declaration and prove its calls (design report §3): the declaration's, or, where
   * it is the callee of one source call inside a function, that function's prover; a cycle of such calls ends where it
   * closes. Once each declaration of the chain walked, so no walk passes one twice.
   */
  function proverOf(declaration: FunctionDeclaration): FunctionDeclaration {
    work.charge(STEPS);
    const known = provers.get(declaration);
    if (known !== undefined) return known;
    const path: FunctionDeclaration[] = [];
    const seen = new Set<FunctionDeclaration>();
    let at = declaration;
    let found = declaration;
    for (const _ of steps(work, STEPS, () => true)) {
      const before = provers.get(at);
      if (before !== undefined) {
        found = before;
        break;
      }
      seen.add(at);
      path.push(at);
      const calls = inventory.callsOf(at);
      const up = calls.length === 1 ? calls[0]!.inside : null;
      if (up === null || seen.has(up)) {
        found = at;
        break;
      }
      at = up;
    }
    for (const one of each(work, STEPS, path)) provers.set(one, found);
    return found;
  }

  /**
   * A function's widening and applications, settled (design report §3, §4): each prover whose invocations a call of it
   * is proved in (`expands`) settled first, by an explicit stack; a prover already open is a cycle, which proves nothing
   * past the literals.
   */
  // DEPTH: two levels: `settle` reads only provers this settles first, or one still open, which it does not enter
  function settledOf(declaration: FunctionDeclaration): Settled {
    work.charge(STEPS);
    const known = settledOnce.get(declaration);
    if (known !== undefined) return known;
    if (opening.has(declaration)) return CYCLE;
    const stack: { readonly declaration: FunctionDeclaration; next: number }[] = [
      { declaration, next: 0 },
    ];
    opening.add(declaration);
    for (const _ of steps(work, STEPS, () => stack.length > 0)) {
      const top = stack[stack.length - 1]!;
      const calls = inventory.callsOf(top.declaration);
      let prover: FunctionDeclaration | null = null;
      for (const _ of steps(work, STEPS, () => top.next < calls.length && prover === null)) {
        const call = calls[top.next]!;
        top.next += 1;
        if (!expands(call) || unliteral(call) === null) continue;
        const found = proverOf(call.inside!);
        if (!settledOnce.has(found) && !opening.has(found)) prover = found;
      }
      if (prover !== null) {
        opening.add(prover);
        stack.push({ declaration: prover, next: 0 });
        continue;
      }
      settledOnce.set(top.declaration, settle(top.declaration));
      opening.delete(top.declaration);
      stack.pop();
    }
    return settledOnce.get(declaration)!;
  }

  /**
   * A function's widening, from every source call's vectors (a live call's in each application it is not `unreached`
   * in; a call that never runs, by its literals alone, else the base's answer stands, ruling 50673 under #4491), then
   * its applications (`contextsFrom`).
   */
  function settle(declaration: FunctionDeclaration): Settled {
    work.charge(STEPS);
    const signature = signatureOf.get(declaration);
    const own = signature === undefined ? "a callee without a flow region" : locate(signature);
    if (typeof own === "string") return { widened: null, contexts: own };
    const relevant = relevantOf(declaration);
    const contributions: Vector[] = [];
    let settles = true;
    // (a live call whose actual of a relevant formal is no literal, `unliteral`: applications the base refuses)
    let lifted = false;
    for (const call of each(work, STEPS, own.calls)) {
      const free = unliteral(call);
      if (own.live(call) && free !== null) lifted = true;
      const made = own.live(call) || free === null ? vectorsOfCall(call) : null;
      if (!isVectors(work, made)) {
        settles = false;
        break;
      }
      for (const vector of each(work, STEPS, made)) contributions.push(vector);
    }
    const widened = settles ? widenedFormals(work, declaration, contributions, relevant) : null;
    return {
      widened,
      contexts:
        widened === null
          ? "a widening the literals do not settle"
          : contextsFrom(own, relevant, widened, lifted, vectorsOfCall, work),
    };
  }

  /**
   * The kinds a function's request of one vector proves at the actuals of each part it copies (design report §2): the
   * request with its published callees copied and its shared ones held by the host's value, so no actual takes a kind a
   * stub gives, run by `proofs.probe`; `null` where its closure fails or its analysis ends. Once a function and vector.
   */
  function probeOf(signature: FunctionSignature, vector: Vector): KindAt | null {
    work.charge(STEPS);
    const key = vectorKey(work, vector);
    const byVector = probes.get(signature) ?? new Map<string, KindAt | null>();
    probes.set(signature, byVector);
    if (byVector.has(key)) return byVector.get(key)!;
    const made = probeOnce(signature, vector);
    byVector.set(key, made);
    return made;
  }

  function probeOnce(signature: FunctionSignature, vector: Vector): KindAt | null {
    work.charge(STEPS);
    const own = locate(signature);
    if (typeof own === "string") return null;
    const closure = closureOf(signature, inventory.callsIn(own.declaration), "host");
    if (typeof closure === "string") return null;
    const located: Located[] = [];
    for (const member of each(work, STEPS, closure.published)) {
      const one = locate(member);
      if (typeof one === "string") return null;
      located.push(one);
    }
    const stubs: StubbedCallee[] = [];
    for (const { signature: callee, named } of each(work, STEPS, closure.stubs)) {
      const stub = stubOf(callee, named, "host");
      if (stub === null) return null;
      stubs.push(stub);
    }
    const request = requestOf(
      program,
      own,
      hostOf(),
      globalsOf(partsOf(own, located)),
      relevantSetOf(own.declaration),
      located,
      stubs,
      vector,
      debit,
    );
    const kinds = proofs.probe(request, debit);
    rethrow();
    if (kinds === null) return null;
    // (each part's positions moved by its copy's: the declaration's back by its start, each callee's to its copy)
    const shifts = new Map<FunctionDeclaration, number>([
      [own.declaration, own.declaration.span.start.offset],
    ]);
    for (const [i, one] of each(work, STEPS, located.entries()))
      shifts.set(one.declaration, one.declaration.span.start.offset - request.copies[i]!);
    return (actual, inside) => {
      work.charge(STEPS);
      const by = shifts.get(inside);
      if (by === undefined) return null;
      const value = bareOf(work, actual);
      const kind = kinds(value.span.start.offset - by, value.span.end.offset - by);
      rethrow();
      return kind;
    };
  }

  /** A request's parts: its own declaration, then each callee it copies. */
  function partsOf(own: Located, located: readonly Located[]): Statement[] {
    work.charge(STEPS);
    const parts: Statement[] = [own.declaration];
    for (const one of each(work, STEPS, located)) parts.push(one.declaration);
    return parts;
  }

  /**
   * Why a shared callee's demanded vector is refused (ruling 47590), else `null`. The discovery pass gathers each group
   * whole, and the later passes only read it: refused where the vector was never gathered, where its group holds more
   * vectors than the callee's `calls` (its result proofs, design report §3: I ≤ C), or where no one formal tells the
   * group apart (`toldApart`; one vector is told apart).
   */
  function demand(callee: FunctionSignature, calls: number, vector: Vector): string | null {
    work.charge(STEPS);
    const key = vectorKey(work, vector);
    const group = demanded.get(callee) ?? new Map<string, Vector>();
    demanded.set(callee, group);
    if (phase === "discover") {
      group.set(key, vector);
      return null;
    }
    if (group.size > calls) return "past the caps";
    return group.has(key) && toldApart(group) ? null : NO_ONE_FORMAL;
  }

  /**
   * Whether a group of distinct vectors is one, or some formal's kind or omission differs between every two of them;
   * once a group, which no pass after discovery changes.
   */
  function toldApart(group: ReadonlyMap<string, Vector>): boolean {
    work.charge(STEPS);
    if (group.size <= 1) return true;
    let apart = apartOnce.get(group);
    if (apart === undefined) {
      apart = apartNow(group);
      apartOnce.set(group, apart);
    }
    return apart;
  }

  function apartNow(group: ReadonlyMap<string, Vector>): boolean {
    work.charge(STEPS);
    const vectors = copiedItems(work, STEPS, group.values());
    return some(work, STEPS, vectors[0]!.entries(), ([slot]) => {
      const seen = new Set<string>();
      for (const vector of each(work, STEPS, vectors)) {
        const one = vector[slot]!;
        const kind = "omitted" in one ? "omitted" : one.supplied.kind;
        if (seen.has(kind)) return false;
        seen.add(kind);
      }
      return true;
    });
  }

  /**
   * The one scalar kind a function's call returns, by the request of its actuals' vector, with no error and no
   * refusal; once a function and vector, `null` otherwise.
   */
  function resultOf(callee: FunctionSignature, vector: Vector): StubbedCallee["kind"] | null {
    work.charge(STEPS);
    const key = vectorKey(work, vector);
    const byVector = results.get(callee) ?? new Map<string, StubbedCallee["kind"] | null>();
    results.set(callee, byVector);
    const known = byVector.get(key);
    if (known !== undefined) return known;
    const kind = resultOnce(callee, vector);
    byVector.set(key, kind);
    return kind;
  }

  function resultOnce(callee: FunctionSignature, vector: Vector): StubbedCallee["kind"] | null {
    work.charge(STEPS);
    const own = locate(callee);
    if (typeof own === "string") return null;
    // (a stub's request holds no stub: a callee whose own calls reach a shared callee keeps no stub)
    const closure = closureOf(callee, inventory.callsIn(own.declaration), "none");
    if (typeof closure === "string") return null;
    const copied = copiedOf(closure.published, closure, callee);
    // (its source calls are not its applications here: the request's one vector is this call's)
    if (screenOf(callee, own, copied, true) !== null) return null;
    const located = screened(closure.published, copied);
    if (typeof located === "string") return null;
    const outcome = answer(
      program,
      own,
      hostOf(),
      globalsOf(partsOf(own, located)),
      relevantSetOf(own.declaration),
      located,
      [[]],
      [vector],
      run,
      debit,
    );
    rethrow();
    if (typeof outcome === "string") return null;
    const output = outcome.outputs[0]!;
    if (
      output.refusals.length > 0 ||
      some(work, STEPS, output.checked.diagnostics, (file) =>
        some(work, STEPS, file, (d) => d.severity === DiagnosticSeverity.Error),
      )
    )
      return null;
    return output.result;
  }

  /** The functions a request holds a declaration of: its `first`, the members it copies and its stubs. */
  function copiedOf(
    members: readonly FunctionSignature[],
    closure: Closure,
    first: FunctionSignature | null = null,
  ): ReadonlySet<FunctionSignature["id"]> {
    work.charge(STEPS);
    const ids = new Set<FunctionSignature["id"]>();
    if (first !== null) ids.add(first.id);
    for (const member of each(work, STEPS, members)) ids.add(member.id);
    for (const stub of each(work, STEPS, closure.stubs)) ids.add(stub.signature.id);
    return ids;
  }

  /**
   * Why a callee with several source calls cannot be held by a stub (`settledOf`): a widening its calls do not settle,
   * a formal they widen, or a dead call its lifted applications leave unchecked (`contextsFrom`). Its result proofs are
   * bounded where they are demanded (`demand`), not by the caps of its own applications, which bound only its
   * publication.
   */
  function sharedWidening(declaration: FunctionDeclaration): string | null {
    work.charge(STEPS);
    const { widened, contexts } = settledOf(declaration);
    return widened === null
      ? "a widening the literals do not settle"
      : widened.size > 0
        ? "a shared callee whose calls widen a formal"
        : contexts === UNCHECKED_DEAD_CALL
          ? contexts
          : null;
  }

  /** Each member located and screened, the request copying and publishing all of them, in order; else why not. */
  function screened(
    members: readonly FunctionSignature[],
    copied: ReadonlySet<FunctionSignature["id"]>,
    report?: ScreenReport,
  ): Located[] | string {
    work.charge(STEPS);
    const fail = failing(work, report);
    const located: Located[] = [];
    for (const member of each(work, STEPS, members)) {
      const one = locate(member);
      if (typeof one === "string") {
        if (fail.stop(one, "member")) return one;
        continue;
      }
      const why = screenOf(member, one, copied, false, report);
      if (why !== null && fail.told(why)) return why;
      located.push(one);
    }
    return fail.first ?? located;
  }

  /** The functions calls name, by the closure rule's resolution. */
  function calleesOf(calls: readonly SourceCall[]): ReadonlySet<FunctionSignature["id"]> {
    work.charge(STEPS);
    const ids = new Set<FunctionSignature["id"]>();
    for (const call of each(work, STEPS, calls)) {
      const callee = signatureOf.get(call.callee);
      if (callee !== undefined) ids.add(callee.id);
    }
    return ids;
  }

  /** A root statement's request (`receiving.ts`), once, whichever refusal or climb reaches it. */
  function received(receiver: Receiver): Specialized | string {
    work.charge(STEPS);
    const known = receivedOnce.get(receiver.statement);
    if (known !== undefined) return known;
    const outcome = receive(statements, receiver);
    receivedOnce.set(receiver.statement, outcome);
    return outcome;
  }

  /**
   * A function's applications, then its callees, each with its one call inside them, all screened, then its requests:
   * an attempt whose actuals prove no fact costs only its own calls. With `report`, every reason of each step goes to
   * it (of the closure, its first failure alone), the steps going on past each, and no request is built.
   */
  function attempt(found: FunctionSignature, report?: ScreenReport): Specialized | string {
    work.charge(STEPS);
    const fail = failing(work, report);
    const own = locate(found);
    if (typeof own === "string") {
      fail.stop(own, "");
      return own;
    }
    if (report !== undefined) reportActuals(own, report);
    const vectors = settledOf(own.declaration).contexts;
    if (typeof vectors === "string" && fail.stop(vectors, "")) return vectors;
    if (typeof vectors !== "string") applied.add(found);
    const calls = inventory.callsIn(own.declaration);
    const closure = closureOf(found, calls);
    if (typeof closure === "string" && fail.stop(closure, "closure")) return closure;
    // (each application's own stubs: a shared callee's call takes its vector in that invocation, design report §3)
    const stubbed: StubbedCallee[][] = [];
    if (typeof closure !== "string" && typeof vectors !== "string")
      for (const vector of each(work, STEPS, vectors)) {
        const stubs = stubsOf(closure, found, vector);
        if (typeof stubs !== "string") stubbed.push(stubs);
        else if (fail.stop(stubs, "closure")) return stubs;
        else break;
      }
    let copied: ReadonlySet<FunctionSignature["id"]>;
    if (typeof closure === "string") {
      const ids = new Set([found.id]);
      for (const id of each(work, STEPS, calleesOf(calls))) ids.add(id);
      copied = ids;
    } else copied = copiedOf(closure.published, closure, found);
    const why = screenOf(found, own, copied, false, report);
    if (why !== null && fail.told(why)) return why;
    const located = screened(typeof closure === "string" ? [] : closure.published, copied, report);
    if (typeof located === "string" && fail.told(located)) return located;
    if (fail.first !== null || typeof vectors === "string" || typeof closure === "string")
      return fail.first!;
    if (typeof located === "string") return located;
    claim(closure.published, found);
    if (phase !== "build") return DISCOVERED;
    const outcome = answer(
      program,
      own,
      hostOf(),
      globalsOf(partsOf(own, located)),
      relevantSetOf(own.declaration),
      located,
      stubbed,
      vectors,
      run,
      debit,
    );
    rethrow();
    return outcome;
  }

  /** A function's declaration, file and source calls, each checked against the root's flow; once a function. */
  function locate(signature: FunctionSignature): Located | string {
    work.charge(STEPS);
    const known = locatedOnce.get(signature);
    if (known !== undefined) return known;
    const found = locateOnce(signature);
    locatedOnce.set(signature, found);
    return found;
  }

  function locateOnce(signature: FunctionSignature): Located | string {
    work.charge(STEPS);
    const region = program.functionRegion(signature.id);
    if (region === undefined) return "no flow region";
    const declaration = program.identity.sourceOf(region.declaration);
    const file = region.file;
    const calls = inventory.callsOf(declaration);
    const sites = program.flow.sitesOf(region);
    const liveCalls = new Set<(typeof sites)[number]["call"]>();
    for (const site of each(work, STEPS, sites))
      if (program.live(site.callIn)) liveCalls.add(site.call);
    const live = (call: SourceCall): boolean => {
      work.charge(STEPS);
      const viewed = program.identity.viewOf(call.call);
      return viewed.kind === "callExpression" && liveCalls.has(viewed);
    };
    // (a lift only on an inventory that holds every call the root's flow makes of the function: a form one walk takes
    // and the other does not keeps the base's answer)
    const inventoried = new Set<CallExpression>();
    for (const call of each(work, STEPS, calls)) {
      // (an identity call the view reads as its argument is no call of the view, so no site's)
      const viewed = program.identity.viewOf(call.call);
      if (viewed.kind === "callExpression") inventoried.add(viewed);
    }
    if (some(work, STEPS, sites, (site) => site.call === null || !inventoried.has(site.call)))
      return "a call the inventory misses";
    return { region, declaration, file, calls, live };
  }

  function screenOf(
    signature: FunctionSignature,
    { region, declaration, file, calls, live }: Located,
    copied: ReadonlySet<FunctionSignature["id"]>,
    context = false,
    report?: ScreenReport,
  ): string | null {
    work.charge(STEPS);
    return screen(
      {
        signature,
        context,
        declaration,
        file,
        region,
        cyclic: program.flow.recursive.has(region)
          ? "recursion"
          : program.flow.blockCalled.has(region)
            ? "a block's reach"
            : null,
        copied,
        calls,
        live,
        constraints: owned.get(signature.id) ?? [],
        places: program.ownPlaces,
        work,
      },
      report,
    );
  }

  /** Each live call's first actual that proves no fact (`vectorsOfCall`), by its form (`actualForm`), to `report`. */
  function reportActuals(own: Located, report: ScreenReport): void {
    work.charge(STEPS);
    for (const call of each(work, STEPS, own.calls)) {
      if (!own.live(call)) continue;
      const made = vectorsOfCall(call);
      if (made !== null && !isVectors(work, made))
        report("an actual that proves no fact", actualForm(work, made, call.inside));
    }
  }
}

/**
 * What a census hears of a holder or receiver (`specialize`'s `census`): its outcome after the check pass, `null`
 * where that pass found no reason (the build may still refuse it), and its own attempt's reasons.
 */
export type Census = (
  holder: FunctionSignature | Statement,
  outcome: string | null,
  reasons: readonly CensusReason[],
) => void;

/** One reason a census hears, as a screen reports it (`ScreenReport`). */
export interface CensusReason {
  readonly why: string;
  readonly detail: string;
}

/** An actual's form, with no source text: its syntax kind, a read of the caller's own formal told apart. */
function actualForm(
  work: CoreProgram["work"],
  actual: Expression,
  inside: FunctionDeclaration | null,
): string {
  work.charge(STEPS);
  const value = bareOf(work, actual);
  if (value.kind === "identifier")
    return inside !== null &&
      some(work, STEPS, inside.parameters, (parameter) => parameter.name.name === value.name)
      ? "a read of the caller's formal"
      : "a read of another variable";
  if (value.kind === "unaryExpression")
    return `unary ${value.operator} of ${bareOf(work, value.operand).kind}`;
  if (value.kind === "stringLiteral") return "text with interpolation";
  return value.kind;
}

/** The refusal of a shared callee whose demanded vectors no one formal tells apart (ruling 47590, #2768). */
const NO_ONE_FORMAL = "a shared callee's demanded vectors that no one formal tells apart";

/** What the first two passes give an owner that passed its closure and screen: they build no request. */
const DISCOVERED: Specialized = { parts: [], outputs: [] };

/** What a request copies after its first part: the functions it publishes, and those it holds by a stub. */
export interface Closure {
  readonly published: readonly FunctionSignature[];
  /** Each shared callee with its one call in the request and the formals that call names (`stubsOf`). */
  readonly stubs: readonly {
    readonly signature: FunctionSignature;
    readonly named: StubbedCallee["named"];
    readonly call: SourceCall;
  }[];
}

/**
 * The kind a request proves at an actual inside one of its parts, `null` for none or a part it does not copy,
 * `unreached` where the actual's own answer there has no value.
 */
type KindAt = (
  actual: Expression,
  inside: FunctionDeclaration,
) => FactKind | null | typeof UNREACHED;

const UNREACHED = "unreached";

/** A function's widened formals (`null`: unsettled) and its applications, or why it has none (`settledOf`). */
interface Settled {
  readonly widened: ReadonlySet<string> | null;
  readonly contexts: readonly Vector[] | string;
}

/** What a function in a cycle of calls its actuals depend on settles to: nothing past the literals. */
const CYCLE: Settled = { widened: null, contexts: "a cycle of calls an actual depends on" };

/** A dead call no request checks, of a function with a live call whose relevant actual is no literal (`contextsFrom`). */
const UNCHECKED_DEAD_CALL = "a dead call no application checks (#4395)";

/** A function's flow region, its declaration as the source holds it, its file and its source calls. */
export interface Located {
  readonly region: FunctionRegion;
  readonly declaration: FunctionDeclaration;
  readonly file: number;
  readonly calls: readonly SourceCall[];
  readonly live: (call: SourceCall) => boolean;
}

/**
 * Each live call's distinct vectors (`vectorsOf`), widened, and the default's obligations, within I ≤ C and
 * I + O ≤ C + D; else why not. Where the applications are `lifted` (a live call's actual of a relevant formal is no
 * literal), a dead call whose vector none of them holds keeps the base's refusal: no request checks it (#4395, ruling
 * 52417).
 */
function contextsFrom(
  own: Located,
  relevant: readonly string[],
  widened: ReadonlySet<string>,
  lifted: boolean,
  vectorsOf: (call: SourceCall) => readonly Vector[] | Expression | null,
  work: CoreProgram["work"],
): readonly Vector[] | string {
  work.charge(STEPS);
  const { declaration, calls, live } = own;
  const vectors = new Map<string, Vector>();
  const dead: Vector[] = [];
  for (const call of each(work, STEPS, calls)) {
    if (!live(call) && !lifted) continue;
    const made = vectorsOf(call);
    if (!live(call)) {
      // (a dead call reaching here is of literals alone, `settle`: one vector)
      if (isVectors(work, made)) for (const one of each(work, STEPS, made)) dead.push(one);
      continue;
    }
    if (!isVectors(work, made)) return "an actual that proves no fact";
    for (const one of each(work, STEPS, made)) {
      const vector = widen(work, one, widened);
      const key = vectorKey(work, vector);
      if (!vectors.has(key)) vectors.set(key, vector);
    }
  }
  for (const one of each(work, STEPS, dead)) {
    const vector = widen(work, one, widened);
    if (!vectors.has(vectorKey(work, vector))) return UNCHECKED_DEAD_CALL;
  }
  let defaulted: string | null = null;
  for (const parameter of each(work, STEPS, declaration.parameters))
    if (parameter.typeAnnotation === null && parameter.defaultValue !== null) {
      defaulted = parameter.name.name;
      break;
    }
  const obligations = new Map<string, Vector>();
  const omits = defaulted;
  if (omits !== null && holds(work, STEPS, relevant, omits))
    for (const vector of each(work, STEPS, vectors.values())) {
      const omitted: Vector = mapped(work, STEPS, vector, (slot) =>
        slot.formal === omits ? { formal: slot.formal, omitted: true as const } : slot,
      );
      const key = vectorKey(work, omitted);
      if (!vectors.has(key)) obligations.set(key, omitted);
    }
  const sourceCalls = calls.length;
  const defaults = defaulted === null ? 0 : 1;
  if (vectors.size > sourceCalls || vectors.size + obligations.size > sourceCalls + defaults)
    return "past the caps";
  const made = copiedItems(work, STEPS, vectors.values());
  for (const vector of each(work, STEPS, obligations.values())) made.push(vector);
  // (ruling 44418: an application or obligation that omits a widened formal keeps the base's refusal)
  for (const vector of each(work, STEPS, made))
    if (some(work, STEPS, vector, (slot) => "omitted" in slot && widened.has(slot.formal)))
      return "an omitted widened formal";
  return made;
}

function answer(
  program: CoreProgram,
  own: Located,
  host: string,
  globals: readonly string[],
  relevant: ReadonlySet<string>,
  callees: readonly Located[],
  /** Each application's stubs, by its index. */
  stubs: readonly (readonly StubbedCallee[])[],
  applied: readonly Vector[],
  run: RunRegion,
  debit: (units: number) => void,
): Specialized | string {
  program.work.charge(STEPS);
  const work = program.work;
  const { declaration, file } = own;
  const outputs: RegionalOutput[] = [];
  let copies: readonly number[] = [];
  for (const [i, vector] of each(work, STEPS, applied.entries())) {
    const request = requestOf(
      program,
      own,
      host,
      globals,
      relevant,
      callees,
      stubs[i]!,
      vector,
      debit,
    );
    copies = request.copies;
    const output = run(request, debit);
    if (output === null) return "a region that ends";
    outputs.push(output);
  }
  const parts: AnsweredPart[] = [{ declaration, file, at: 0 }];
  for (const [i, callee] of each(work, STEPS, callees.entries()))
    parts.push({ declaration: callee.declaration, file: callee.file, at: copies[i]! });
  return { parts, outputs };
}

/**
 * A function's request of one vector (`regionalRequest`), its copied text, each part and a separator, and its generated
 * text, one unit per generated position, debited before it is built: each supplied slot's fact, and the host read for a
 * written formal or one the body never reads that has no default, which types nothing.
 */
function requestOf(
  program: CoreProgram,
  own: Located,
  host: string,
  globals: readonly string[],
  relevant: ReadonlySet<string>,
  callees: readonly Located[],
  stubs: readonly StubbedCallee[],
  vector: Vector,
  debit: (units: number) => void,
): RegionalRequest {
  program.work.charge(STEPS);
  const work = program.work;
  const { declaration, file } = own;
  debit(declaration.span.end.offset - declaration.span.start.offset + 1);
  for (const callee of each(work, STEPS, callees))
    debit(callee.declaration.span.end.offset - callee.declaration.span.start.offset + 1);
  const facts = new Map<string, RequestFact>();
  for (const slot of each(work, STEPS, vector))
    if ("supplied" in slot) facts.set(slot.formal, slot.supplied);
  for (const parameter of each(work, STEPS, declaration.parameters))
    if (!relevant.has(parameter.name.name) && parameter.defaultValue === null)
      facts.set(parameter.name.name, { kind: "host" });
  return regionalRequest(
    work,
    program.files[file]!.path,
    program.files[file]!.source,
    declaration,
    facts,
    globals,
    host,
    debit,
    mapped(work, STEPS, callees, (callee) => ({
      declaration: callee.declaration,
      text: program.files[callee.file]!.source,
    })),
    stubs,
  );
}

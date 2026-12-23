import type { FunctionSignature, PlaceId } from "../../graph.js";
import { isScalarKind } from "../../../static-types.js";
import { joinParts, keepText } from "../budget.js";
import type { Contract } from "../contract.js";
import type { CorePass } from "../answers.js";
import { keyOf, type Definition, type DefinitionIndex } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowSink } from "../contract/contributions.js";
import type { Callable } from "../flow-graph.js";
import { itemsSignature, type Item } from "../items.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import type { Work } from "../solver.js";

/*
 * A call's result answered in its callee's environment, its effective inputs interned (#2768 step 3a, ADR 0021 rule
 * 1.5; design 92073 rows 1 to 3, ruling 92089): the callee's body read again, by the pass's own rules, with each
 * parameter it reads bound to the call's argument, in a pass of its own (`environmentPass`); every call no environment
 * answers keeps the result over all calls.
 */

/** The items of an argument an environment takes: the fields its key holds and its reads carry, nothing else. */
const BOUND_FIELDS: ReadonlySet<string> = new Set([
  "tag",
  "cert",
  "reasons",
  "writer",
  "context",
  "called",
  "untypedParameter",
  "spelling",
]);

/**
 * The longest chain of calls below a function that environments follow, each a pass run inside its caller's: a
 * function with a longer one is answered over all its calls, so the native stack stays bounded.
 */
const RELAY_DEPTH = 32;

/** The answer of a call that no environment answers: the reader takes the result over all calls. */
export const NOT_APPLIED: readonly Item[] = Object.freeze([]);

/**
 * An environment's effective inputs: each bound parameter's items, or `null` where the call leaves it out and its
 * default answers. Its pass reads the function's body with these in place of its arguments.
 */
export class Binding {
  readonly #state = Retained.record("Binding.state", { declined: false });

  public constructor(
    /** The environment's key: `""` for none. */
    readonly key: string,
    readonly fn: number,
    readonly region: Callable,
    readonly result: PlaceId,
    readonly inputs: ReadonlyMap<PlaceId, readonly Item[] | null>,
  ) {
    Retained.owner(this, "Binding", (made) => ({ state: made.#state }));
  }

  /**
   * Whether the pass read the function's result over all calls, which its inputs narrow to this environment's: its
   * answers then stand for no call.
   */
  public get declined(): boolean {
    return this.#state.declined;
  }

  public decline(): void {
    this.#state.declined = true;
  }

  /** Whether the environment replaces a definition: a bound parameter's argument, or its default where it is given. */
  public replaces(d: Definition): boolean {
    const input = this.inputs.get(d.place);
    return (
      input !== undefined &&
      (d.how === "argument" || (d.how === "parameter default" && input !== null))
    );
  }
}

/** What the program's calls give the environments, found once per pass (`Environments.#facts`). */
interface Facts {
  /** Each function the environments answer: the parameters without a written type that anything reads. */
  readonly formals: ReadonlyMap<number, readonly PlaceId[]>;
  /** The values of each function's calls (`AnalysisInput.callSites`), by function. */
  readonly calls: ReadonlyMap<number, readonly PlaceId[]>;
  readonly functionOf: ReadonlyMap<Callable, number>;
}

/** The environments of one pass of the analysis and of the environments' own passes, which share them. */
export class Environments {
  readonly #facts = Retained.record<{ facts: Facts | null }>("Environments.facts", { facts: null });
  /** Each environment's result by its key, `null` where it declined. */
  readonly #results = Retained.map<string, readonly Item[] | null>("Environments.#results");
  /** Each environment's pass, for the questions after the analysis (`reached`). */
  readonly #passes = Retained.map<string, CorePass>("Environments.#passes");
  /** The environments being answered, the innermost last. */
  readonly #running: string[] = Retained.array("Environments.#running", []);
  /** The environment each call's value was answered in, by the pass's own key and the value; `null` for none. */
  readonly #applied = Retained.map<string, string | null>("Environments.#applied");
  /** Each function's environments, where every call that runs it is answered in one (`reached`), else `null`. */
  readonly #reached = Retained.map<number, readonly string[] | null>("Environments.#reached");

  public constructor(
    private readonly program: AnalysisInput,
    private readonly definitions: DefinitionIndex,
    /** Whether the analysis answers calls in environments at all (`CoreProgram.environments`). */
    readonly on: boolean,
    /** The root pass, and a pass that reads the program in an environment (`environmentPass`). */
    private readonly passes: {
      readonly root: () => CorePass;
      readonly spawn: (binding: Binding) => CorePass;
    },
  ) {
    Retained.owner(this, "Environments", (made) => ({
      facts: made.#facts,
      results: made.#results,
      passes: made.#passes,
      running: made.#running,
      applied: made.#applied,
      reached: made.#reached,
    }));
  }

  /** The parameters an environment of the function binds, or `null` where no environment answers its calls. */
  public formalsOf(fn: number): readonly PlaceId[] | null {
    return this.#found().formals.get(fn) ?? null;
  }

  /** Records the environment a pass answered a call's value in (`application`). */
  public note(pass: string, value: PlaceId, key: string | null): void {
    this.program.work.charge("applications");
    const slot = joinParts(pass, value);
    if (!this.#applied.has(slot)) keepText(this.program.work, slot.length);
    this.#applied.set(slot, key);
  }

  /** Whether the analysis's own pass answers a call's value in an environment. After the analysis. */
  public appliedAt(value: PlaceId): boolean {
    const key = this.#appliedIn("", value);
    return key !== null && (this.#results.get(key) ?? null) !== null;
  }

  /** The function of a callable's region, where the program has one. */
  public functionOf(callable: Callable): number | undefined {
    return this.#found().functionOf.get(callable);
  }

  /**
   * An environment's result: found, or answered by its own pass, run to its end inside the asking one's demand; one
   * that declined, or that its own answer reaches, answers nothing.
   */
  public result(
    key: string,
    callee: FunctionSignature,
    inputs: ReadonlyMap<PlaceId, readonly Item[] | null>,
  ): readonly Item[] {
    const { program } = this;
    program.work.charge("environments", inputs.size + 1);
    const known = this.#results.get(key);
    if (known !== undefined) return known ?? NOT_APPLIED;
    if (this.#running.includes(key)) {
      // (no environment's answer reaches its own: calls in a cycle and calls outside the bound body have none)
      this.#passes.get(key)?.summaries.binding?.decline();
      return NOT_APPLIED;
    }
    const region = program.functionRegion(callee.id)!;
    const binding = new Binding(key, callee.id, region, callee.result, inputs);
    const pass = this.passes.spawn(binding);
    this.#passes.set(key, pass);
    this.#running.push(key);
    let items: readonly Item[];
    try {
      items = pass.solver.run(pass.contract.resultOf(callee.result));
    } finally {
      this.#running.pop();
    }
    const result = binding.declined ? null : items;
    this.#results.set(key, result);
    return result ?? NOT_APPLIED;
  }

  /**
   * The environments that every call of a function is answered in, where each is: each live call, in its file's code
   * or in each environment of a function that is so answered itself; else `null`. After the analysis.
   */
  public reached(fn: number): readonly string[] | null {
    const { program } = this;
    const facts = this.#found();
    // (an explicit stack: callers first, each function's answer once)
    const pending: { fn: number; open: boolean }[] = [{ fn, open: false }];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      program.work.charge("applications");
      if (this.#reached.has(at.fn)) continue;
      const region = program.functionRegion(at.fn);
      const calls = facts.calls.get(at.fn) ?? [];
      if (
        region === undefined ||
        !facts.formals.has(at.fn) ||
        program.flow.blockCalled.has(region)
      ) {
        this.#reached.set(at.fn, null);
        continue;
      }
      const callers: number[] = [];
      let open = false;
      for (const value of calls) {
        const node = program.callSites.get(value)?.node ?? null;
        if (node === null || !program.live(node)) continue;
        const caller = program.callableAt(node);
        const callerFn = caller === null ? undefined : facts.functionOf.get(caller);
        if (callerFn !== undefined && !this.#reached.has(callerFn)) {
          callers.push(callerFn);
          open = true;
        }
      }
      if (open && !at.open) {
        pending.push(
          { fn: at.fn, open: true },
          ...callers.map((caller) => ({ fn: caller, open: false })),
        );
        continue;
      }
      this.#reached.set(at.fn, this.#reachedOf(region, calls));
    }
    return this.#reached.get(fn) ?? null;
  }

  /** `reached` of one function whose callers' are known. */
  #reachedOf(region: Callable, calls: readonly PlaceId[]): readonly string[] | null {
    const { program } = this;
    program.work.charge("applications", calls.length + 1);
    const facts = this.#found();
    const sites = program.flow.sitesOf(region).filter((site) => program.live(site.callIn)).length;
    const keys = new Set<string>();
    let live = 0;
    for (const value of calls) {
      const node = program.callSites.get(value)?.node ?? null;
      if (node === null || !program.live(node)) continue;
      live += 1;
      if (program.inBlockCode(node)) return null;
      const caller = program.callableAt(node);
      if (caller === null) return null;
      const callerFn = facts.functionOf.get(caller);
      const contexts = callerFn === undefined ? [""] : this.#reached.get(callerFn);
      if (contexts === undefined || contexts === null) return null;
      for (const context of contexts) {
        const key = this.#appliedIn(context, value);
        if (key === null || (this.#results.get(key) ?? null) === null) return null;
        keys.add(key);
      }
    }
    // (every call that enters the function is one of these: no other form of call reaches it)
    return live === sites ? [...keys] : null;
  }

  /** The environment a pass, by its key (`""`: the analysis's own), answers a call's value in: asked where not yet. */
  #appliedIn(pass: string, value: PlaceId): string | null {
    const slot = joinParts(pass, value);
    if (!this.#applied.has(slot)) {
      const asking = pass === "" ? this.passes.root() : this.#passes.get(pass);
      if (asking === undefined) return null;
      asking.solver.run(appliedResult(asking.contract, value));
    }
    return this.#applied.get(slot) ?? null;
  }

  #found(): Facts {
    const known = this.#facts.facts;
    if (known !== null) return known;
    const facts = this.#make();
    this.#facts.facts = facts;
    return facts;
  }

  /**
   * The functions environments answer: each with a region, called in no cycle, with no written result type, whose
   * body and callees store into no place but their own variables (a store elsewhere may carry a bound parameter's
   * value to a read the environment does not own), register no block, jump nowhere and call no file, with a chain of
   * calls below it of at most `RELAY_DEPTH`.
   */
  #make(): Facts {
    const { program, definitions } = this;
    const { flow } = program;
    const functionOf = Retained.map<Callable, number>("Environments.facts.functionOf");
    for (const signature of program.functions) {
      const region = program.functionRegion(signature.id);
      if (region !== undefined) functionOf.set(region, signature.id);
    }
    program.work.charge(
      "applications",
      program.functions.length +
        definitions.storeDefs.length +
        flow.sites.length +
        flow.regions.length,
    );
    const impure = new Set<Callable>();
    for (const d of definitions.storeDefs) {
      const callable = program.callableAt(d.node);
      if (
        callable?.kind === "function" &&
        (d.kind !== "whole" ||
          d.path.length > 0 ||
          definitions.declaringCallable(d.place) !== callable)
      )
        impure.add(callable);
    }
    // (a block a function registers runs later, outside it: its stores and calls are not followed)
    for (const region of flow.regions) {
      if (region.kind !== "handler") continue;
      for (let at: typeof region | null = region; at !== null;) {
        const callable = program.callableAt(at.creation);
        if (callable?.kind === "function") impure.add(callable);
        at = callable === null ? program.handlerOf(at.creation) : null;
      }
    }
    for (const jump of flow.jumps) {
      const callable = program.callableAt(jump.node);
      if (callable?.kind === "function") impure.add(callable);
    }
    for (const region of flow.recursive) impure.add(region);
    // (each caller of an impure callee, or of a file, is impure; each function's callees, for its depth)
    const callers = new Map<Callable, Callable[]>();
    const callees = new Map<Callable, Callable[]>();
    for (const site of flow.sites) {
      const caller = flow.callableOf(site.caller);
      if (caller === null || caller.kind !== "function") continue;
      for (const callee of site.callees) {
        if (callee.kind !== "function") impure.add(caller);
        const above = callers.get(callee);
        if (above === undefined) callers.set(callee, [caller]);
        else above.push(caller);
        const below = callees.get(caller);
        if (below === undefined) callees.set(caller, [callee]);
        else below.push(callee);
      }
    }
    const queue = [...impure];
    for (let at = queue.pop(); at !== undefined; at = queue.pop())
      for (const caller of callers.get(at) ?? []) {
        program.work.charge("applications");
        if (impure.has(caller)) continue;
        impure.add(caller);
        queue.push(caller);
      }
    // (each pure function's depth: its callees are pure, so in no cycle)
    const depth = new Map<Callable, number>();
    for (const root of functionOf.keys()) {
      if (impure.has(root) || depth.has(root)) continue;
      const stack: { at: Callable; open: boolean }[] = [{ at: root, open: false }];
      for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
        program.work.charge("applications");
        if (depth.has(next.at)) continue;
        const below = callees.get(next.at) ?? [];
        if (!next.open) {
          stack.push({ at: next.at, open: true });
          for (const callee of below)
            if (!depth.has(callee)) stack.push({ at: callee, open: false });
          continue;
        }
        depth.set(next.at, 1 + Math.max(0, ...below.map((callee) => depth.get(callee) ?? 0)));
      }
    }
    const read = new Set(program.occurrenceOf.values());
    program.work.charge("applications", program.occurrenceOf.size);
    const formals = Retained.map<number, readonly PlaceId[]>("Environments.facts.formals");
    for (const signature of program.functions) {
      const region = program.functionRegion(signature.id);
      if (
        region === undefined ||
        impure.has(region) ||
        (depth.get(region) ?? Infinity) > RELAY_DEPTH ||
        region.declaration.returnTypeAnnotation !== null
      )
        continue;
      const bound = signature.parameters.filter((parameter) => {
        const kind = program.place(parameter).kind;
        return kind.kind === "parameter" && kind.written === null && read.has(parameter);
      });
      if (bound.length > 0) formals.set(signature.id, bound);
    }
    const calls = Retained.map<number, PlaceId[]>("Environments.facts.calls");
    for (const [value, site] of program.callSites) {
      if (site.signature === undefined || !formals.has(site.signature.id)) continue;
      const list = calls.get(site.signature.id);
      if (list === undefined) calls.set(site.signature.id, [value]);
      else list.push(value);
    }
    return { formals, calls, functionOf };
  }
}

/**
 * A call's value in its callee's environment, or `NOT_APPLIED` where none answers it (`application`). Once per call
 * and pass.
 */
export function* appliedResult(
  contract: Contract,
  value: PlaceId,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  if (!contract.pass.environments.on) return NOT_APPLIED;
  const site = contract.pass.program.ownPlaces[value]?.site ?? null;
  const slot = joinParts("ca", value);
  const applied = yield {
    key: slot,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    make: () => application(contract, value),
  };
  if (applied.length > 0) flow?.include(slot, "application");
  return applied;
}

/**
 * The environment of a live call outside block code, its callee one the environments answer: each parameter it binds
 * taken from the call's argument (scalar kinds, its own fields alone, `BOUND_FIELDS`, a read only of one non-null item
 * at the call) or left to its default. In an environment's pass only a call in the bound function's body is
 * answered so; a call of the bound function itself reads its result over all calls, which declines the pass.
 */
function* application(contract: Contract, value: PlaceId): Work<readonly Item[]> {
  const { program, invocations, environments, summaries } = contract.pass;
  // (#1668: this run's flow, where the pass records one)
  const flow = contract.pass.solver.sink();
  program.work.charge("applications");
  const binding = summaries.binding;
  const pass = binding?.key ?? "";
  const site = invocations.site(value);
  const node = site?.node ?? null;
  const callee = site?.signature;
  const formals = callee === undefined ? null : environments.formalsOf(callee.id);
  if (
    site === undefined ||
    callee === undefined ||
    node === null ||
    formals === null ||
    !program.live(node) ||
    program.inBlockCode(node) ||
    (binding !== null && program.callableAt(node) !== binding.region)
  )
    return none(environments, pass, value);
  const actuals = site.actuals();
  const inputs = new Map<PlaceId, readonly Item[] | null>();
  const parts: string[] = [];
  for (const formal of formals) {
    program.work.charge("applications");
    const actual = actuals.get(formal);
    if (actual === undefined) {
      if (summaries.defaultOf(formal) === undefined) return none(environments, pass, value);
      inputs.set(formal, null);
      parts.push("-");
      continue;
    }
    const read = yield* contract.contractOfValueAt(actual, [], flow);
    program.work.charge("applications", read.length);
    // (an element read that finds no element stops the run, before the call: V30 §16, r4-501; its `empty` mark is
    // no input)
    const given = withoutEmpty(read);
    if (
      given.length === 0 ||
      !given.every(
        (item) =>
          item.reasons === 0 &&
          // (`withoutEmpty` took the marks; the tag's test narrows its type for `isScalarKind`)
          (item.tag === "null" ||
            (item.tag !== "unknown" && item.tag !== "empty" && isScalarKind(item.tag))) &&
          Object.keys(item).every((field) => BOUND_FIELDS.has(field)),
      )
    )
      return none(environments, pass, value);
    // (#6142's cut: a read without a proof gives its place's kinds across stores, not what this call reads, so a
    // read whose answer here, a selected proof's where one is, is no one non-null item keeps the result over all calls)
    if (
      (program.occurrenceOf.has(actual) || program.projOf.has(actual)) &&
      (given.length !== 1 || given[0]!.tag === "null")
    )
      return none(environments, pass, value);
    // (the key holds every field a reader reads but the writer, which the parameter's own replaces: `itemsSignature`)
    const bound = yield* widened(
      contract,
      formal,
      given.map((item) => ({ ...item, writer: null })),
    );
    inputs.set(formal, Retained.array("Binding.input", [...bound]));
    parts.push(itemsSignature(bound, program.scope));
  }
  const key = joinParts("ce", callee.id, ...parts);
  environments.note(pass, value, key);
  flow?.include(key, "environment");
  const bound = Retained.map("Binding.inputs", inputs);
  return yield {
    key,
    kind: "contract",
    file: callee.site.file,
    offset: callee.site.start,
    make: () => environment(contract, key, callee, bound),
  };
}

/** A call no environment answers, recorded so. */
function none(environments: Environments, pass: string, value: PlaceId): readonly Item[] {
  environments.note(pass, value, null);
  return NOT_APPLIED;
}

/**
 * V30 §12, ADR 0021 rule 1.2: where any argument of the parameter can be a fraction, an integer argument's input also
 * holds the `number` the parameter's contract holds, a settled input of every environment.
 */
function* widened(
  contract: Contract,
  formal: PlaceId,
  given: readonly Item[],
): Work<readonly Item[]> {
  contract.pass.program.work.charge("applications");
  if (!given.some((item) => item.tag === "integer") || given.some((item) => item.tag === "number"))
    return given;
  const fraction = (yield* contract.contractOf(
    keyOf(formal, []),
    contract.pass.solver.sink(),
  )).find((item) => item.tag === "number");
  // (its word is the parameter's, as the result over all calls gives it: another call's argument brings it)
  return fraction === undefined
    ? given
    : [...given, { ...fraction, context: "deferred-parameter" as const }];
}

function* environment(
  contract: Contract,
  key: string,
  callee: FunctionSignature,
  inputs: ReadonlyMap<PlaceId, readonly Item[] | null>,
): Work<readonly Item[]> {
  return contract.pass.environments.result(key, callee, inputs);
}

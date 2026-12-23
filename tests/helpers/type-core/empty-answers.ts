import type { SourceFile } from "../type-core-analysis.js";
import { coreRequest } from "../type-core-analysis.js";
import type { Expression } from "../../../src/ast.js";
import { compileProject } from "../../../src/compiler.js";
import { handlerBlocks } from "../../../src/expression-children.js";
import {
  analyseCore,
  type Answers,
  type CorePass,
} from "../../../src/type-inference/core/answers.js";
import { BudgetExhausted } from "../../../src/type-inference/core/budget.js";
import { Consumers } from "../../../src/type-inference/core/consumers.js";
import { keyOf, keyPlace, type Definition } from "../../../src/type-inference/core/definitions.js";
import type { FlowNode } from "../../../src/type-inference/core/flow-graph.js";
import type { Item, ItemTag } from "../../../src/type-inference/core/items.js";
import type {
  Narrowing,
  NarrowingForm,
} from "../../../src/type-inference/core/narrowing/narrowings.js";
import type { PlaceId } from "../../../src/type-inference/graph.js";
import type { Demand, Proof, ProofDemand, Work } from "../../../src/type-inference/core/solver.js";
import { narrowingKey } from "../../../src/type-inference/core/values.js";

/*
 * long-comment -- invariant: when an empty answer is right, how a loss is found, and what this cannot see
 * The checker's answers that hold no kind at all, on a line that may run (#8088). Every reader takes an empty answer for
 * "nothing wrong", so it is right in two cases only: no run comes here, shown by a fact the answer was not made of
 * (`noRun`), or the compiler says something in the statement that lost it, or refuses the script. Any other is a value the
 * checker lost without a word, and a wrong one passes there.
 *
 * Where an answer was lost is not guessed: its computation runs again on the solver's finished answers, and each empty
 * answer it read runs again in turn, down to those that read no empty one (`lostBy`). So a new way to lose a value needs
 * no entry here to be seen; only a new way for no run to come here does. An answer on the way there explains those below
 * it: what a call that never returns lost inside is lost to no run. Answers that only read each other (`n = n`) are right
 * to be empty only where a fact shows that one of them gets no value, as a function whose every way calls itself.
 *
 * A value lost beside a known one, or that nothing reads, leaves no empty expression, so `droppedValues` asks of each
 * value a line puts somewhere whether a definition holds it, and whether that value, its place and the check of the
 * store each read it as something there.
 *
 * An excuse that asks the decision a fault broke excuses the fault. So this works out itself whether a function returns,
 * what a loop goes through, which kinds a test lets pass, and which parameter an argument binds. It trusts the core for
 * what the script is and where it goes: the collected program (its places, stores and signatures), the lines and calls
 * reached (`live`, `mayRun`), and which tests stand before a read, with their forms.
 *
 * It does not see:
 * - one kind of several that an operation or a read forgets, or an answer that holds a wrong kind;
 * - an element stored in a function without a definition, where the compiler refuses the script;
 * - another reader that drops a full answer, or what a per-call environment lost inside, which counts at its call;
 * - a loss after a store between two tests, which `testedAway` takes for tested away;
 * - a loss in a statement the compiler says something else about, or anywhere in a script it refuses;
 * - a store that has a definition but was rejected without its message: `droppedValues` asks for the definition alone;
 * - a loss by one of the facts it trusts, such as a line wrongly taken for out of reach.
 */

/** Why no run brings a value to an empty answer. */
export type NoRun =
  /** Nothing returns from the function: every return and its end are out of reach. */
  | "never returns"
  /** No call enters the function whose parameter it is. */
  | "never called"
  /** The loop goes through, or the read into, a collection known to be empty; or the loop, a value that is none. */
  | "nothing to go through"
  /** The tests before the read leave none of the kinds the value had. */
  | "tested away";

/** An empty answer no run explains and the compiler says nothing about: a value lost without a word. */
export interface Unsaid {
  /** Its file and line, `main.tease:2`. */
  readonly at: string;
  /** The answers that lost it, each by its kind and the place or operation it is of. */
  readonly lostBy: readonly string[];
}

export interface EmptyAnswers {
  /** The expressions asked: those with a value on a line that may run. */
  readonly asked: number;
  /** The empty ones a run explains, by why. */
  readonly noRun: ReadonlyMap<NoRun, number>;
  /** The empty ones the compiler says something about. */
  readonly told: number;
  readonly unsaid: readonly Unsaid[];
}

type AnyDemand = Demand | ProofDemand<Proof>;

/**
 * The demands that prove something beside a read's own answer (what a place inherits, what a checked store left, only
 * `null`): empty, they say "no proof", never "no value", and the read that asked them still answers for itself.
 */
const PROOFS: ReadonlySet<string> = new Set(["a4", "a5", "a6", "dn", "vdn"]);

/** A demand's kind, the first part of its key. */
const kindOf = (demand: AnyDemand): string => demand.key.split("|", 1)[0]!;

/** The analysis of `files` with its last pass; `null` where they do not parse or resolve. */
function analysed(
  files: readonly SourceFile[],
  globals: readonly string[],
): { readonly answers: Answers; readonly pass: CorePass } | null {
  const request = coreRequest(files, globals);
  if (request === null) return null;
  const passes: CorePass[] = [];
  const check = Consumers.prototype.check;
  Consumers.prototype.check = function (this: Consumers) {
    passes.push(this.pass);
    check.call(this);
  };
  try {
    const answers = analyseCore(request);
    return { answers, pass: passes.at(-1)! };
  } finally {
    Consumers.prototype.check = check;
  }
}

/** The empty answers `work` reads, run again on the solver's finished ones. */
function emptyReads(pass: CorePass, work: Work<unknown>): AnyDemand[] {
  const empty: AnyDemand[] = [];
  // DEPTH: an inline child's own children, a few levels of the code's own nesting
  const drive = <T>(run: Work<T>): T => {
    let step = run.next();
    while (step.done !== true) {
      const asked = step.value;
      if ("inline" in asked) step = run.next(drive(asked.inline));
      else {
        const items = pass.solver.run(
          (function* (): Work<readonly Item[]> {
            return yield asked;
          })(),
        );
        if (items.length === 0 && !PROOFS.has(kindOf(asked))) empty.push(asked);
        step = run.next(items);
      }
    }
    return step.value;
  };
  drive(work);
  return empty;
}

/** An answer that lost a value, or read one that did, with the empty answer that asked for it (`null`: the read asked). */
interface Lost {
  readonly demand: AnyDemand | null;
  readonly by: Lost | null;
}

/**
 * The answers an empty one was lost by: those below it that are empty and read no empty one, each by one way there.
 * Where there is none, the empty answers only read each other: one of them that no run brings a value to, else the first.
 */
function lostBy(pass: CorePass, work: Work<unknown>): Lost[] {
  const lost: Lost[] = [];
  const ring: Lost[] = [];
  const seen = new Set<string>();
  const pending: { readonly at: Lost; readonly work: Work<unknown> }[] = [
    { at: { demand: null, by: null }, work },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const reads = emptyReads(pass, next.work);
    if (reads.length === 0) lost.push(next.at);
    for (const read of reads)
      if (!seen.has(read.key)) {
        seen.add(read.key);
        const at: Lost = { demand: read, by: next.at };
        ring.push(at);
        pending.push({ at, work: read.make() });
      }
  }
  if (lost.length > 0) return lost;
  return [ring.find(({ demand }) => noRun(pass, demand!) !== null) ?? ring[0]!];
}

/** Why no run brings a value to an empty answer, by facts of the graph and the definitions; else `null`. */
function noRun(pass: CorePass, demand: AnyDemand): NoRun | null {
  const { program, definitions } = pass;
  const [kind, id, rest, node] = demand.key.split("|");
  if (kind === "c") {
    const place = keyPlace(demand.key.slice(2));
    const defined = definitions.byKey.get(keyOf(place, [])) ?? [];
    const returned = program.functions.find((each) => each.result === place);
    if (returned !== undefined) return returns(pass, returned.id) ? null : "never returns";
    if (defined.length > 0)
      return defined.every((d) => overNothing(pass, d)) ? "nothing to go through" : null;
    const owner = program.functions.find((each) => each.parameters.includes(place));
    const region = owner === undefined ? undefined : program.functionRegion(owner.id);
    if (region === undefined) return null;
    // (not `program.live`, which binds the argument itself: a call it wrongly takes for never entered would excuse its loss)
    return program.flow.sitesOf(region).some((site) => site.callIn.mayRun) ? null : "never called";
  }
  if (kind === "gv") return testedAway(pass, demand.key) ? "tested away" : null;
  // (a call answered with its own arguments, #2768: no node goes on past a call nothing returns from)
  if (kind === "ca") {
    const at = program.callSites.get(Number(id))?.node ?? null;
    return at === null || program.live(at) ? null : "never returns";
  }
  if (kind === "def") {
    const d = definitions.storeDefs.find((each) => each.uid === Number(id));
    return d !== undefined && overNothing(pass, d) ? "nothing to go through" : null;
  }
  // (an element of an element of `[]`: the literal holds nothing at the first)
  if (kind === "lit" && rest?.startsWith("element.") === true) {
    const at = node === "-" ? null : (program.flow.nodes[Number(node)] ?? null);
    return holdsNothing(pass, Number(id), at) ? "nothing to go through" : null;
  }
  return null;
}

/** Whether a way through a function reaches its end or a `return`, by its flow and the returns it writes. */
function returns({ program }: CorePass, fn: number): boolean {
  const { flow } = program;
  const region = program.functionRegion(fn);
  if (region === undefined) return true;
  return (
    flow
      .predecessors(region.void)
      .some((exit) => program.live(exit) && !flow.isDeadEdge(exit, region.void)) ||
    program.constraints.some((each) => {
      if (each.kind !== "return" || each.fn !== fn || each.value === null) return false;
      const node = flow.statementAt(each.site) ?? program.exprAt(each.site);
      return node === null || program.live(node);
    })
  );
}

/** Whether a definition is a loop's variable, over a collection that holds nothing or a value a loop stops at. */
function overNothing(pass: CorePass, d: Definition): boolean {
  const owner = d.value === undefined ? undefined : pass.program.projOf.get(d.value)?.owner;
  if (d.how !== "loop variable" || owner === undefined) return false;
  if (holdsNothing(pass, owner, d.node)) return true;
  const kinds = pass.solver.run(pass.values.valueItems(owner, d.node, []));
  return kinds.length > 0 && kinds.every(({ tag }) => !LOOPED.has(tag));
}

/** The kinds a loop goes through (V30 §6), or may: written here, as the core's own table may be what lost one. */
const LOOPED: ReadonlySet<ItemTag> = new Set(["list", "set", "dict", "range", "unknown", "empty"]);

function holdsNothing(pass: CorePass, value: PlaceId, node: FlowNode | null): boolean {
  const elements = pass.solver.run(pass.values.valueItems(value, node, ["element"]));
  return elements.length > 0 && elements.every((item) => item.tag === "empty");
}

/**
 * Whether a test and those around it leave none of the kinds the value had there, each kind held against each test's
 * form by itself. A store between two of the tests ends the earlier one, which this does not ask.
 */
function testedAway(pass: CorePass, key: string): boolean {
  const { narrowing } = pass.guards;
  const g = narrowing.all.find((each) => narrowingKey(each) === key);
  if (g === undefined) return false;
  const had = pass.solver.run(pass.values.keyItems(g.key, g.input));
  const forms: NarrowingForm[] = [];
  for (let at: Narrowing | null = g; at !== null;) {
    forms.push(at.form);
    const prior: Narrowing | null = narrowing.nearest(at.location, at.input);
    at = prior === at ? null : prior;
  }
  return (
    had.length > 0 &&
    had.every(({ tag }) => tag === "empty" || forms.some((form) => !passes(form, tag)))
  );
}

/** Whether a value of kind `tag` may pass a test: a list or an object may fail `is` a type of its own kind. */
function passes(form: NarrowingForm, tag: ItemTag): boolean {
  if (tag === "unknown") return true;
  if (form.kind === "null") return tag === "null";
  if (form.kind === "non-null") return tag !== "null";
  if (["list", "set", "dict", "object"].includes(tag) && form.kind === "is-not") return true;
  const named = form.kinds.some(
    (kind) =>
      kind === tag ||
      (tag === "integer" && kind === "number") ||
      (tag === "number" && kind === "integer" && form.kind === "is"),
  );
  return form.kind === "is" ? named : !named;
}

/** A value a line puts somewhere that is lost there: by the read that gives nothing, or without a definition (`null`). */
interface Dropped {
  readonly node: FlowNode;
  readonly of: string;
  readonly work: Work<readonly Item[]> | null;
}

/**
 * The values a line that is reached puts somewhere, by a store, an add, a return, a default or a call's argument, which
 * no definition holds, or which its own answer, the place's or the check of the store reads as nothing. Where the place
 * holds other values, or nothing reads it afterwards, no expression's answer is empty. `empty`: the values whose
 * expression's answer is empty.
 */
function droppedValues(pass: CorePass, empty: ReadonlySet<PlaceId>): Dropped[] {
  const { program, definitions, values, contract, solver } = pass;
  const dropped: Dropped[] = [];
  const put = (
    node: FlowNode,
    value: PlaceId,
    of: string,
    holds: (d: Definition) => boolean,
  ): void => {
    const held = (definitions.byValue.get(value) ?? []).find(holds);
    if (held === undefined) {
      dropped.push({ node, of, work: null });
      return;
    }
    if (overNothing(pass, held)) return;
    // (asked where the definition stands, as admission asks: an argument's at its parameter)
    const ask = (by: string, read: () => Work<readonly Item[]>): boolean => {
      if (solver.run(read()).length > 0) return true;
      dropped.push({ node, of: `${of}, as ${by} reads it`, work: read() });
      return false;
    };
    // (an expression's empty answer is asked at the expression, and its place and its check only follow it)
    if (empty.has(value)) return;
    if (!ask("its own answer", () => values.valueItems(value, held.node, []))) return;
    ask("its place", () => contract.contractOfValue(value));
    ask("its check", () => values.storedItems(value, held.node, []));
  };
  for (const constraint of program.constraints) {
    if (constraint.kind !== "store" && constraint.kind !== "return") continue;
    const { value } = constraint;
    const node = program.flow.statementAt(constraint.site) ?? program.exprAt(constraint.site);
    if (value === null || node === null || !program.live(node)) continue;
    if (constraint.kind === "return") {
      const { name } = program.functionOf(constraint.fn);
      put(node, value, `return of ${name}`, (d) => d.how === "return");
      continue;
    }
    const { how, into } = constraint;
    const { label } = program.place(program.targetRoot(into).root);
    put(node, value, `${how} of ${label}`, (d) =>
      how === "parameter default" ? d.how === how && d.place === into : d.into === into,
    );
  }
  const entered = new Set(
    program.flow.sites.filter((site) => program.live(site.callIn)).map((site) => site.callOut),
  );
  for (const { node, signature, call } of program.callSites.values()) {
    if (node === null || signature === undefined || !entered.has(node)) continue;
    // (bound here by position and by name, not by `eachArgument`, by which the core binds them)
    const given = [
      ...call.arguments.map((value, index) => ({ formal: signature.parameters[index], value })),
      ...call.named.map(({ name, value }) => ({
        formal: signature.parameters.find((each) => {
          const { kind } = program.place(each);
          return kind.kind === "parameter" && kind.name === name;
        }),
        value,
      })),
    ];
    for (const { formal, value } of given)
      if (formal !== undefined)
        put(node, value, `argument of ${program.place(formal).label}`, (d) => d.place === formal);
  }
  return dropped;
}

/** Every empty answer of `files` on a line that may run; `null` where the core has no answer: it refuses the files. */
export function emptyAnswers(
  files: readonly SourceFile[],
  globals: readonly string[] = ["hostValue"],
): EmptyAnswers | null {
  const made = analysed(files, globals);
  if (made === null) return null;
  try {
    return judged(files, globals, made);
  } catch (error) {
    // (a read too deep or too long for the limits refuses the script where the compiler asks it too)
    if (error instanceof BudgetExhausted) return null;
    throw error;
  }
}

function judged(
  files: readonly SourceFile[],
  globals: readonly string[],
  { answers, pass }: { readonly answers: Answers; readonly pass: CorePass },
): EmptyAnswers {
  const { program } = pass;
  const root = answers.program();
  const why = new Map<NoRun, number>();
  const unsaid: Unsaid[] = [];
  let asked = 0;
  let told = 0;
  let spoken: ((file: number, offset: number) => boolean) | null = null;
  const speaks = (site: { readonly file: number; readonly offset: number }): boolean =>
    (spoken ??= speaksAt(files, globals, answers))(site.file, site.offset);
  // (a place's answer is spoken of where a value it stores is, a call's where its function returns one; a loop's variable
  // is not by its loop's own warning, which is about the value gone through)
  const spokenOf = (demand: AnyDemand): boolean => {
    const [kind, id] = demand.key.split("|", 2);
    const defined =
      kind === "def"
        ? pass.definitions.storeDefs.filter((each) => each.uid === Number(id))
        : (pass.definitions.byKey.get(placeOf(pass, demand)) ?? []);
    const stored = defined.filter((d) => d.how !== "loop variable");
    return (
      (stored.length === defined.length && speaks(demand)) ||
      stored.some((d) => speaks({ file: d.site.file, offset: d.site.start }))
    );
  };
  /** What explains a lost answer, on its way to the read that asked: no run, or the compiler's own words. */
  const explained = (lost: Lost): NoRun | "told" | null => {
    let words: "told" | null = null;
    for (let at: Lost | null = lost; at !== null && at.demand !== null; at = at.by) {
      const reason = noRun(pass, at.demand);
      if (reason !== null) return reason;
      if (words === null && spokenOf(at.demand)) words = "told";
    }
    return words;
  };
  const callees: ReadonlySet<Expression> = new Set(
    answers.graph.nodes.flatMap(({ expression }) =>
      expression?.kind === "callExpression" ? [expression.callee] : [],
    ),
  );
  // (a group's value is its inner expression's; a called name, and the profile, which is read by its fields, have none)
  const hasNoAnswer = (expression: Expression): boolean =>
    expression.kind === "parenthesizedExpression" ||
    callees.has(expression) ||
    (expression.kind === "identifier" && expression.name === "playerProfile");
  /** Counts or flags what is empty at `node`: `work` is its computation, `null` where nothing answers; `of` names it. */
  const settle = (node: FlowNode, work: Work<unknown> | null, of?: string): void => {
    const lost = work === null ? [] : lostBy(pass, work);
    const reasons = lost.map((each) => explained(each));
    const open = lost.filter((_, index) => reasons[index] === null);
    const run = reasons.find((each): each is NoRun => each !== null && each !== "told");
    const settled = work !== null && open.length === 0;
    if (settled && run !== undefined && !reasons.includes("told"))
      why.set(run, (why.get(run) ?? 0) + 1);
    else if (settled || speaks({ file: node.file, offset: node.span!.start.offset })) told += 1;
    else
      unsaid.push({
        at: `${program.pathOf(node.file)}:${node.span!.start.line + 1}`,
        lostBy:
          of === undefined
            ? [...new Set(open.map(({ demand }) => nameOf(pass, demand)))].sort()
            : [of],
      });
  };
  const empty = new Set<PlaceId>();
  for (const node of answers.graph.nodes) {
    if (node.expression === undefined || node.span === null || !root.mayRun(node)) continue;
    const answer = answers.at(node);
    const value = answers.placeAt(node);
    if (hasNoAnswer(node.expression)) continue;
    asked += 1;
    if (answer === null || value === null) settle(node, null, "no answer");
    else if (answer.items.length === 0) {
      empty.add(value);
      settle(node, pass.values.valueItems(value, node, []));
    }
  }
  for (const { node, work, of } of droppedValues(pass, empty)) settle(node, work, of);
  return { asked, noRun: why, told, unsaid };
}

/** The key of the place a demand answers for: its own, or the result of the function it answers a call of; else none. */
function placeOf({ program }: CorePass, demand: AnyDemand): string {
  const [kind, id] = demand.key.split("|", 2);
  if (kind === "c") return demand.key.slice(2);
  const result =
    kind === "ce"
      ? program.functionOf(Number(id)).result
      : kind === "ca"
        ? program.callSites.get(Number(id))?.knownResult()
        : undefined;
  return result === undefined ? "" : keyOf(result, []);
}

/** A demand by its kind and what it is of, without the numbers another script would give it. */
function nameOf(pass: CorePass, demand: AnyDemand | null): string {
  if (demand === null) return "the read itself";
  const [kind, id] = demand.key.split("|", 2);
  if (kind === "c") return `contract of ${pass.program.place(keyPlace(demand.key.slice(2))).label}`;
  const op = pass.program.opOf.get(Number(id));
  if (kind === "op" && op?.kind === "operation") return `result of ${op.contract.name}`;
  return `demand ${kind}`;
}

/** Whether the compiler says something in the statement at an offset; everywhere, where it refuses the project. */
function speaksAt(
  files: readonly SourceFile[],
  globals: readonly string[],
  answers: Answers,
): (file: number, offset: number) => boolean {
  const { diagnostics } = compileProject([...files], { globals: [...globals] });
  if (diagnostics.some((each) => each.code.startsWith("TSC"))) return () => true;
  const { nodes } = answers.graph;
  const paths = answers.program().files.map((file) => file.path);
  const statementOf = (file: number, offset: number): FlowNode | undefined => {
    let found: FlowNode | undefined;
    for (const node of nodes)
      if (
        node.statement !== undefined &&
        node.file === file &&
        node.span !== null &&
        node.span.start.offset <= offset &&
        offset < node.span.end.offset &&
        !handlerBlocks(node.statement).some(
          ({ span }) => span.start.offset <= offset && offset < span.end.offset,
        ) &&
        (found === undefined || node.span.start.offset >= found.span!.start.offset)
      )
        found = node;
    return found;
  };
  // (the head of a `for`, `while` or `switch` has no statement's node: its line stands for it)
  const spot = (file: number, offset: number): FlowNode | string =>
    statementOf(file, offset) ??
    `${file}:${
      files
        .find(({ path }) => path === paths[file])!
        .source.slice(0, offset)
        .split("\n").length
    }`;
  const spoken = new Set(
    diagnostics.map((each) => spot(paths.indexOf(each.path), each.span.start.offset)),
  );
  return (file, offset) => offset >= 0 && file >= 0 && spoken.has(spot(file, offset));
}

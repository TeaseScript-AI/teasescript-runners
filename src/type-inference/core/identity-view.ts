import type {
  CallExpression,
  Expression,
  ForStatement,
  FunctionDeclaration,
  LetStatement,
  LoadExpression,
  ParenthesizedExpression,
  Program,
  Statement,
} from "../../ast.js";
import { unwrap } from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import type { WayFacts } from "../../way-facts.js";
import type { CoreRuntimeChecks, TypeCheckOptions, TypeCheckResult } from "../backend.js";
import { changesCollection } from "../collector.js";
import type { WorkLedger } from "./budget.js";
import type { CoreAnalysisRequest, CoreFile } from "./program.js";
import { programSyntax, ungroupedCall } from "./program-syntax.js";

/*
 * Governed by docs/specifications/type-inference-accepted-record/contract.md#r4-452 and ADR 0021 rule 5.5
 * (docs/decisions/0021-static-types.md): a call drops a check, an identity call runs only its argument.
 *
 * The analysis's view of a project (#2493, r4-452):
 * each call of an identity function is read as its argument in parentheses. An identity function has exactly one
 * parameter, with no type and no default, no result type, and a body that is exactly `return` of that parameter.
 * A call is read so only where its callee is a plain name that the project declares as exactly one function, that
 * declaration is an identity function visible from the call's file (global, or the file's own), no parameter or
 * variable of the enclosing function has that name, the call has one positional argument, and it stands in no place
 * slot; every other call stays a call. A place slot is where a write through parentheses reaches the place they hold
 * (`placeSlots`): there the call stays one. A write through its result reaches a copy of its argument, or, for a value
 * with an identity (a speaker or a handle, `hasIdentity`), which a call shares, that value itself; the view keeps the
 * call in both cases.
 *
 * The analysis reads the view; the front end and the plan read the source, so every syntax node that crosses between
 * them is translated: the request's into the view (`identityView`) and the result's back onto the source
 * (`checkedOnSource`). Each member of those types has its translation in a table below, so a member added to one of
 * them does not compile until it has one.
 */

/** A node of the syntax: what the translation maps. */
interface SyntaxNode {
  readonly kind: string;
  readonly span: SourceSpan;
}

/** The analysis's view of a request (see the module's comment). */
export interface IdentityView {
  /** The request as its author wrote it. */
  readonly source: CoreAnalysisRequest;
  /** The request the analysis reads: the view's files, and the options read through the view. */
  readonly request: CoreAnalysisRequest;
  /** How many calls the view reads as their argument. */
  readonly calls: number;
  /** How many calls the view reads as their ungrouped twin (`ungroupedCall`). */
  readonly grouped: number;
  /**
   * The units of work the view took (`identitySteps`): none without an identity function or a grouped method's call
   * (the program's syntax walk finds one, `programSyntax`, whose nodes the analysis charges as `syntaxNodes`).
   */
  readonly steps: number;
  /** The node of the source that a node of the view stands for: for the parentheses that read a call, the call. */
  sourceOf<T extends Expression>(node: T): T | CallExpression;
  sourceOf<T extends Statement>(node: T): T;
  sourceOf(node: SyntaxNode): SyntaxNode;
  /** The node of the view that stands for a node of the source: for an identity call, the parentheses that read it. */
  viewOf<T extends Expression>(node: T): T | ParenthesizedExpression;
  viewOf<T extends Statement>(node: T): T;
  viewOf(node: SyntaxNode): SyntaxNode;
  /**
   * Whether a node of the source holds a call the view reads: the call, or a node around it up to the arguments of a
   * call the view leaves a call or a `load`'s key or default (r4-520). A test of it tests a call's result: no path.
   */
  substitutes(node: SyntaxNode): boolean;
}

/** One translation of each member of `T` across the view: `on` maps a node to its counterpart on the other side. */
type Translations<T> = { readonly [K in keyof T]-?: (value: T[K], on: Counterpart) => T[K] };
type Counterpart = <N extends SyntaxNode>(node: N) => N;

const kept = <V>(value: V): V => value;
const nodeMap = <K extends SyntaxNode, V>(
  value: ReadonlyMap<K, V>,
  on: Counterpart,
): ReadonlyMap<K, V> => new Map([...value].map(([node, entry]) => [on(node), entry]));
const nodeSet = <K extends SyntaxNode>(value: ReadonlySet<K>, on: Counterpart): ReadonlySet<K> =>
  new Set([...value].map((node) => on(node)));

const OPTIONS_INTO_VIEW: Translations<TypeCheckOptions> = {
  globals: kept,
  builtins: kept,
  typeAnalysisWorkLimit: kept,
  imageCatalog: kept,
  capturesTaggedPhotos: kept,
  scriptCatalog: kept,
  sharedWrites: (value, on) => (value === undefined ? value : nodeMap(value, on)),
  written: (value, on) =>
    value === undefined ? value : { ...value, lets: nodeSet<LetStatement>(value.lets, on) },
  speakers: (value, on) => (value === undefined ? value : nodeMap(value, on)),
};

const CORE_CHECKS_ON_SOURCE: Translations<CoreRuntimeChecks> = {
  cellChecks: (value, on) => (value === undefined ? value : nodeMap(value, on)),
  addChecks: (value, on) => (value === undefined ? value : nodeMap(value, on)),
  chosenChecks: (value, on) => (value === undefined ? value : nodeMap(value, on)),
  constantWrites: (value, on) => (value === undefined ? value : nodeMap(value, on)),
  requireExisting: nodeSet,
  indexChecks: nodeSet,
  fallbackChecks: nodeMap,
  expected: nodeMap,
  repairs: nodeSet,
  partChecks: nodeMap,
};

const waysOnSource = (value: WayFacts, on: Counterpart): WayFacts => ({
  ...value,
  paths: nodeMap(value.paths, on),
});

/** The result's members on the source; `known` asks the view, so it takes the other direction (`viewOf`). */
const RESULT_ON_SOURCE: Translations<Omit<TypeCheckResult, "known">> = {
  diagnostics: kept,
  runtimeChecks: nodeMap,
  formShapes: nodeMap,
  ways: waysOnSource,
  unreachable: nodeSet,
  speakerFlow: kept,
  storageTypes: kept,
  names: ({ held, ways }, on) => ({
    held,
    ways: ways && { told: waysOnSource(ways.told, on), untold: waysOnSource(ways.untold, on) },
  }),
  coreChecks: (value, on) =>
    value === undefined ? value : translated(value, CORE_CHECKS_ON_SOURCE, on),
};

/** `value` with each member it holds translated by its entry in `translations`. */
function translated<T extends object>(value: T, translations: Translations<T>, on: Counterpart): T {
  const out: { -readonly [K in keyof T]: T[K] } = { ...value };
  for (const key in translations)
    if (Object.hasOwn(translations, key) && key in out)
      out[key] = translations[key](value[key], on);
  return out;
}

/**
 * A view's own request names its view, so the program that reads it takes that view, not a view of it; nothing outside
 * the request keeps a view (#1072: no state between runs). Every view has its own request, a shallow copy, so the
 * compiler's request is never written.
 */
const VIEWED: unique symbol = Symbol("the identity view this request is");

/** A request that may name the view it is the own request of. */
type ViewedRequest = CoreAnalysisRequest & { [VIEWED]?: IdentityView };

/**
 * The view `request` is the own request of, or `undefined`: a copy of an own request (an object spread copies the
 * name) is not the view's own request, so it is read as a request of its own.
 */
function viewNamed(request: ViewedRequest): IdentityView | undefined {
  const view = request[VIEWED];
  return view?.request === request ? view : undefined;
}

/** A view of `source`, its own request `source` with `fields` that names the view (written once, before it is returned). */
function madeView(
  source: CoreAnalysisRequest,
  fields: Pick<CoreAnalysisRequest, "files" | "options">,
  rest: Omit<IdentityView, "source" | "request">,
): IdentityView {
  const own: ViewedRequest = { ...source, ...fields };
  const view: IdentityView = { source, request: own, ...rest };
  own[VIEWED] = view;
  return view;
}

/** The analysis's view of a request (see the module's comment), made once per analysis. */
export function identityView(request: CoreAnalysisRequest): IdentityView {
  const named = viewNamed(request);
  if (named !== undefined) return named;
  const names = identityNames(request.files);
  // (a file that holds a grouped method's call, which the view reads as its ungrouped twin, as the program's syntax
  // walk finds it)
  const holds = request.files.map((file) => programSyntax(file.program).grouped);
  if (names === null && !holds.includes(true))
    return madeView(
      request,
      { files: request.files, options: request.options },
      { calls: 0, grouped: 0, steps: 0, sourceOf: kept, viewOf: kept, substitutes: () => false },
    );
  let steps = names?.steps ?? 0;
  const back = new Map<SyntaxNode, SyntaxNode>();
  const forth = new Map<SyntaxNode, SyntaxNode>();
  const held = new Set<object>();
  const sourceOf: Counterpart = (node) => counterpart(back, node);
  const viewOf: Counterpart = (node) => counterpart(forth, node);
  const into: Counterpart = (node) => {
    steps += 1;
    return viewOf(node);
  };
  let calls = 0;
  let grouped = 0;
  const files = request.files.map((file, index): CoreFile => {
    steps += 1;
    // (a file from which no identity function is visible, and with no grouped method's call, holds no call the view
    // reads)
    if (names?.visible(index) !== true && holds[index] !== true) return file;
    const viewed = viewProgram(
      file.program,
      (name) => names?.eligible(name, index) === true,
      back,
      forth,
      held,
    );
    calls += viewed.calls;
    grouped += viewed.grouped;
    steps += viewed.steps;
    return viewed.calls === 0 && viewed.grouped === 0
      ? file
      : { ...file, program: viewed.program, picks: nodeMap(file.picks, into) };
  });
  return madeView(
    request,
    calls === 0 && grouped === 0
      ? { files: request.files, options: request.options }
      : { files, options: translated(request.options, OPTIONS_INTO_VIEW, into) },
    { calls, grouped, steps, sourceOf, viewOf, substitutes: (node) => held.has(node) },
  );
}

/**
 * The analysis's result read back onto the source's nodes (see the module's comment), a unit of `identitySteps` per
 * node translated charged to `work`.
 */
export function checkedOnSource(
  view: IdentityView,
  checked: TypeCheckResult,
  work: WorkLedger,
): TypeCheckResult {
  if (view.calls === 0 && view.grouped === 0) return checked;
  let steps = 0;
  const onSource: Counterpart = (node) => {
    steps += 1;
    // EVIDENCE: invariant: as `counterpart`'s; the call that parentheses read stands where only an expression may.
    return view.sourceOf(node) as typeof node;
  };
  const result = translated<Omit<TypeCheckResult, "known">>(checked, RESULT_ON_SOURCE, onSource);
  if (steps > 0) work.charge("identitySteps", steps);
  return { ...result, known: (expression) => checked.known(view.viewOf(expression)) };
}

/** The other side's node of `node`, or `node` itself where the view keeps it. */
function counterpart<N extends SyntaxNode>(nodes: ReadonlyMap<SyntaxNode, SyntaxNode>, node: N): N {
  // (a copy keeps its node's kind and members; the parentheses that read a call stand where only an expression may)
  // EVIDENCE: invariant: each node's counterpart is its copy, or a call's parentheses in an expression's place.
  return (nodes.get(node) as N | undefined) ?? node;
}

/**
 * Whether a call from a file reads a name as its argument: a name the project declares as exactly one function, an
 * identity function, global or of that file; and whether a file sees any such name. `null` where it declares none,
 * whose scan is charged nothing (so a source without one keeps its work). With the units of its scan: a unit per file,
 * per top-level statement and per function name declared. (A function is declared at a file's top level only: V30 refuses a nested one.)
 */
function identityNames(
  files: readonly CoreFile[],
): {
  readonly eligible: (name: string, file: number) => boolean;
  readonly visible: (file: number) => boolean;
  readonly steps: number;
} | null {
  const declared = new Map<string, { declaration: FunctionDeclaration; file: number }[]>();
  let steps = 0;
  files.forEach(({ program }, file) => {
    steps += 1;
    for (const statement of program.statements) {
      steps += 1;
      if (statement.kind === "functionDeclaration") {
        const same = declared.get(statement.name.name);
        if (same === undefined)
          declared.set(statement.name.name, [{ declaration: statement, file }]);
        else same.push({ declaration: statement, file });
      }
    }
  });
  const identities = new Map<string, { declaration: FunctionDeclaration; file: number }>();
  // (whether one is global, and the files that declare their own: the files that see one)
  let global = false;
  const owned = new Set<number>();
  for (const [name, same] of declared) {
    steps += 1;
    const only = same[0];
    if (same.length === 1 && only !== undefined && isIdentity(only.declaration)) {
      identities.set(name, only);
      if (only.declaration.global) global = true;
      else owned.add(only.file);
    }
  }
  if (identities.size === 0) return null;
  return {
    eligible: (name, file) => {
      const only = identities.get(name);
      return only !== undefined && (only.declaration.global || only.file === file);
    },
    visible: (file) => global || owned.has(file),
    steps,
  };
}

/** An identity function: one parameter without a type or a default, no result type, a body of `return` of it. */
export function isIdentity(declaration: FunctionDeclaration): boolean {
  const parameter = declaration.parameters[0];
  const statement = declaration.body.statements[0];
  return (
    declaration.parameters.length === 1 &&
    parameter !== undefined &&
    parameter.typeAnnotation === null &&
    parameter.defaultValue === null &&
    declaration.returnTypeAnnotation === null &&
    declaration.body.statements.length === 1 &&
    statement !== undefined &&
    statement.kind === "returnStatement" &&
    statement.value?.kind === "identifier" &&
    statement.value.name === parameter.name.name
  );
}

/** Whether the view reads a call as its argument (see the module's comment). */
function readsAsArgument(call: CallExpression, eligible: (name: string) => boolean): boolean {
  const argument = call.arguments[0];
  return (
    call.callee.kind === "identifier" &&
    eligible(call.callee.name) &&
    call.arguments.length === 1 &&
    argument !== undefined &&
    argument.kind === "positionalArgument"
  );
}

/** A function around a value of the walk: the names it declares for its body, complete once its file is walked. */
interface Scope {
  readonly names: Set<string>;
}

/** An object of the tree as the walk meets it, with the functions around it. */
interface Visit {
  readonly value: object;
  readonly holder: object | null;
  /** The functions it stands in: a name of one shadows a callee. */
  readonly scopes: readonly Scope[];
  /** The functions whose body holds it: a variable or a loop variable it declares is a name of each. */
  readonly bodies: readonly Scope[];
}

/** An object the walk met, its first holder, and the holders it met it under after that (a node the source shares). */
interface Met {
  readonly value: object;
  readonly holder: object | null;
  others?: object[];
}

/**
 * The calls of a program the view reads as their argument, and each object the walk met with its first holder:
 * `viewProgram`'s walk, with its units.
 */
function readCalls(
  program: Program,
  eligible: (name: string) => boolean,
): {
  readonly reads: ReadonlySet<CallExpression>;
  readonly grouped: ReadonlySet<CallExpression>;
  readonly met: ReadonlyMap<object, Met>;
  readonly steps: number;
} {
  const met = new Map<object, Met>();
  const places = new Set<unknown>();
  const candidates: { readonly call: CallExpression; readonly scopes: readonly Scope[] }[] = [];
  const grouped = new Set<CallExpression>();
  let steps = 0;
  const stack: Visit[] = [{ value: program, holder: null, scopes: [], bodies: [] }];
  for (let visit = stack.pop(); visit !== undefined; visit = stack.pop()) {
    steps += 1;
    const { value, holder, bodies } = visit;
    const known = met.get(value);
    if (known !== undefined) {
      if (holder !== null) (known.others ??= []).push(holder);
      continue;
    }
    met.set(value, { value, holder });
    let scopes = visit.scopes;
    let own: Scope | null = null;
    if (isFunction(value)) {
      own = { names: new Set(value.parameters.map((parameter) => parameter.name.name)) };
      steps += value.parameters.length;
      scopes = [...scopes, own];
    }
    if (isLet(value)) steps += declare(bodies, value.name.name);
    if (isFor(value)) {
      steps += declare(bodies, value.variable.name);
      if (value.valueVariable !== null) steps += declare(bodies, value.valueVariable.name);
    }
    if (isNode(value)) {
      const slots = placeSlots(value, places.has(value));
      steps += slots.steps;
      for (const slot of slots.slots) places.add(slot);
    }
    if (isCall(value) && !places.has(value) && readsAsArgument(value, eligible))
      candidates.push({ call: value, scopes });
    if (isCall(value) && ungroupedCall(value) !== value) grouped.add(value);
    for (const [key, child] of Object.entries(value))
      if (key !== "span" && child !== null && typeof child === "object")
        stack.push({
          value: child,
          holder: value,
          scopes,
          bodies: own !== null && key === "body" ? [...bodies, own] : bodies,
        });
  }
  const reads = new Set<CallExpression>();
  for (const { call, scopes } of candidates) {
    steps += 1 + scopes.length;
    const callee = call.callee;
    if (callee.kind === "identifier" && !scopes.some((scope) => scope.names.has(callee.name)))
      reads.add(call);
  }
  return { reads, grouped, met, steps };
}

/**
 * Adds to `held` each object of a program that holds a call of `reads` (`IdentityView.substitutes`), going up from each
 * call by every holder the walk met an object under, each object once; its units, one per object and per holder.
 */
function holdersOf(
  reads: ReadonlySet<CallExpression>,
  met: ReadonlyMap<object, Met>,
  held: Set<object>,
): number {
  let steps = 0;
  const pending: object[] = [];
  for (const call of reads) {
    steps += 1;
    held.add(call);
    pending.push(call);
  }
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    steps += 1;
    const at = met.get(value);
    if (at === undefined || at.holder === null) continue;
    for (const holder of [at.holder, ...(at.others ?? [])]) {
      steps += 1;
      if (held.has(holder) || leavesArgument(holder, value, reads)) continue;
      held.add(holder);
      pending.push(holder);
    }
  }
  return steps;
}

/** Whether `value` is the arguments of a call the view leaves a call, or a `load`'s key or default (`holdersOf`). */
function leavesArgument(
  holder: unknown,
  value: unknown,
  reads: ReadonlySet<CallExpression>,
): boolean {
  if (isCall(holder)) return holder.arguments === value && !reads.has(holder);
  return isLoad(holder) && (holder.key === value || holder.defaultValue === value);
}

/**
 * long-comment -- invariant: which objects the view copies, and the units its allowance bounds
 * A program's view: the program itself where it holds no call the view reads, else a copy of each node on the way to
 * one, each identity call a parenthesized expression (#2810), each grouped method's call a call of the method itself
 * (r4-519). One walk of the program's objects records where each is first held, its place slots, each function's names
 * and the calls the view may read; once the walk has every name, a call whose callee a function around it declares
 * (also after the call) stays a call. Only the objects on the way from a call read to the program are copied, each once
 * its members on that way are, so each copy holds their copies.
 * Iterative, so a deep program does not deepen the native stack.
 *
 * Its units of work (`identitySteps`), so the allowance bounds all the work the view does, each linear in what it
 * counts: one for each object the walk meets, each callee parenthesis stripped, each parameter, each variable or loop
 * variable for each function whose body declares it, each call the view may read and each function around it; for
 * each object on the way from a call read three (marked, counted to its holder, copied) and one for each of its
 * members; one for each call read (whether it waits for none); and those of `holdersOf`.
 */
function viewProgram(
  program: Program,
  eligible: (name: string) => boolean,
  back: Map<SyntaxNode, SyntaxNode>,
  forth: Map<SyntaxNode, SyntaxNode>,
  held: Set<object>,
): {
  readonly program: Program;
  readonly calls: number;
  readonly grouped: number;
  readonly steps: number;
} {
  const { reads, grouped, met, steps: walked } = readCalls(program, eligible);
  if (reads.size === 0 && grouped.size === 0)
    return { program, calls: 0, grouped: 0, steps: walked };
  let steps = walked + holdersOf(reads, met, held);
  // the objects on the way from a call read to the program, each once (marked, counted to its holder): how many of each
  // one's members are among them, as it is copied once they are, so each copy holds their copies
  const waiting = new Map<object, number>();
  const marked = new Set<object>();
  const starts = [...reads, ...grouped];
  for (const call of starts)
    for (
      let at = met.get(call);
      at !== undefined && !marked.has(at.value);
      at = at.holder === null ? undefined : met.get(at.holder)
    ) {
      steps += 2;
      marked.add(at.value);
      if (at.holder !== null) waiting.set(at.holder, (waiting.get(at.holder) ?? 0) + 1);
    }
  // (one with none is a call read: the ways up start at the calls)
  const ready: object[] = [];
  for (const call of starts) {
    steps += 1;
    if (!waiting.has(call)) ready.push(call);
  }
  const rebuilt = new Map<unknown, object>();
  for (let value = ready.pop(); value !== undefined; value = ready.pop()) {
    steps += 1;
    const holder = met.get(value)?.holder ?? null;
    if (holder !== null) {
      const left = (waiting.get(holder) ?? 1) - 1;
      if (left === 0) ready.push(holder);
      waiting.set(holder, left);
    }
    if (isCall(value) && reads.has(value)) {
      const parentheses: ParenthesizedExpression = {
        kind: "parenthesizedExpression",
        expression: viewed(rebuilt.get(value.arguments[0]!.value) ?? value.arguments[0]!.value),
        span: value.span,
      };
      back.set(parentheses, value);
      forth.set(value, parentheses);
      rebuilt.set(value, parentheses);
    } else if (isCall(value) && grouped.has(value)) {
      // (its method as its callee, the parentheses around it dropped: `ungroupedCall`, r4-519)
      const members = Object.entries(value);
      steps += members.length;
      const method = unwrap(value.callee);
      const copy = {
        ...Object.fromEntries(members.map(([key, child]) => [key, rebuilt.get(child) ?? child])),
        callee: viewed(rebuilt.get(method) ?? method),
      };
      if (isNode(copy)) {
        back.set(copy, value);
        forth.set(value, copy);
      }
      rebuilt.set(value, copy);
    } else if (Array.isArray(value)) {
      steps += value.length;
      rebuilt.set(
        value,
        value.map((child) => rebuilt.get(child) ?? child),
      );
    } else {
      const members = Object.entries(value);
      steps += members.length;
      const copy = Object.fromEntries(
        members.map(([key, child]) => [key, rebuilt.get(child) ?? child]),
      );
      if (isNode(value) && isNode(copy)) {
        back.set(copy, value);
        forth.set(value, copy);
      }
      rebuilt.set(value, copy);
    }
  }
  return {
    program: viewedProgram(rebuilt.get(program)),
    calls: reads.size,
    grouped: grouped.size,
    steps,
  };
}

/** `name` declared in the body of each of `bodies`; a unit each. */
function declare(bodies: readonly Scope[], name: string): number {
  for (const scope of bodies) scope.names.add(name);
  return bodies.length;
}

/**
 * The place slots directly below `node`, `held` where `node` stands in one (#2493, r4-452): the slots through which a
 * write reaches, a store's target's receiver and the receiver of a method that changes it, its callee read through
 * parentheses, and below a slot, what parentheses hold and a property's or an element's receiver; with the parentheses
 * stripped from a callee, a unit each.
 */
function placeSlots(
  node: SyntaxNode,
  held: boolean,
): { readonly slots: readonly unknown[]; readonly steps: number } {
  const value = syntaxOf(node);
  switch (value.kind) {
    case "parenthesizedExpression":
      return { slots: held ? [value.expression] : [], steps: 0 };
    case "propertyAccessExpression":
    case "indexExpression":
      return { slots: held ? [value.object] : [], steps: 0 };
    case "assignmentStatement":
      return { slots: value.target.kind === "identifier" ? [] : [value.target.object], steps: 0 };
    case "callExpression": {
      const callee = unwrap(value.callee);
      let steps = 0;
      for (
        let at = value.callee;
        at !== callee && at.kind === "parenthesizedExpression";
        at = at.expression
      )
        steps += 1;
      return {
        slots:
          callee.kind === "propertyAccessExpression" && changesReceiver(callee.property.name)
            ? [callee.object]
            : [],
        steps,
      };
    }
    default:
      return { slots: [], steps: 0 };
  }
}

/** Whether a method of `name` changes its receiver: a collection's that does (`changesCollection`), or `copyFrom`. */
function changesReceiver(name: string): boolean {
  return changesCollection(name) || name === "copyFrom";
}

/** The view's copy of an expression. */
function viewed(value: unknown): Expression {
  // EVIDENCE: invariant: an expression's copy keeps its kind and members, or is the parentheses that read a call.
  return value as Expression;
}

/** A node the walk meets, as the syntax it is a node of. */
function syntaxOf(node: SyntaxNode): Expression | Statement {
  // EVIDENCE: invariant: the walk meets only a program's nodes; a kind outside these two unions has no place slot.
  return node as Expression | Statement;
}

/** The view's copy of a program. */
function viewedProgram(value: unknown): Program {
  // EVIDENCE: invariant: a program's copy keeps its kind and members, its calls read as parentheses.
  return value as Program;
}

function isNode(value: unknown): value is SyntaxNode {
  return (
    value !== null && typeof value === "object" && "kind" in value && typeof value.kind === "string"
  );
}

function isCall(value: unknown): value is CallExpression {
  return isNode(value) && value.kind === "callExpression";
}

function isFunction(value: unknown): value is FunctionDeclaration {
  return isNode(value) && value.kind === "functionDeclaration";
}

function isLet(value: unknown): value is LetStatement {
  return isNode(value) && value.kind === "letStatement";
}

function isLoad(value: unknown): value is LoadExpression {
  return isNode(value) && value.kind === "loadExpression";
}

function isFor(value: unknown): value is ForStatement {
  return isNode(value) && value.kind === "forStatement";
}

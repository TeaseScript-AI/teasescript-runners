import type {
  CallArgument,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  Statement,
  TypeAnnotation,
} from "../../../../src/ast.js";
import { nestedStatements } from "../../../../src/expression-children.js";
import type { SerializableRuntimeValue } from "../../../../src/values/value-shapes.js";
import {
  type DerivedContent,
  type DerivedStore,
  type Syntax,
  Underivable,
  declaredIn,
  expressions,
  unwrap,
  writtenOf,
  writtenType,
} from "./type-core-derived.js";
import { copied, fitsType } from "./type-core-derived-values.js";

/*
 * long-comment -- the order in which the derived oracle evaluates, checks and binds a call's arguments and defaults, which its tests compare
 * The derived oracle's author functions (#2667, step 4a-0): what a call of a function the script declares does by the
 * rules, and where the plan checks a value stored into one of its places. A call evaluates its arguments in source
 * order, then checks each one whose store the derivation holds (TSR058 at the argument's value), then binds the
 * parameters, then evaluates in parameter order the default of each one no argument supplies, checking it where the
 * derivation holds its store, then runs the body; a `return` checks its value likewise and ends the call with it, and a
 * body that ends without one gives `null` (V30 §10, §11, §17). A function sees
 * its parameters, its own variables and its file's (V30 §14), which the oracle keeps in one map: a call binds its own
 * names for the call and gives back the caller's after it. Like `evaluate`, it reads the sources and the derived stores,
 * never the plan. The calling file's run reads its own stores and content by offset, so a call of another file's
 * function is underivable where an entry of either file starts inside the function's span.
 *
 * Only a value stored into a place with a written type is a store here (`transferStore`): an obligation into an untyped
 * parameter or result, at an argument, a default, a returned value or a store in the function's body
 * (`storedPlaceName`), is underivable, since the candidate route publishes no check there.
 */

/** A value as `evaluate` reads it: the runtime value, and the host globals it came from. */
export interface EvaluatedValue {
  readonly v: SerializableRuntimeValue;
  readonly from: ReadonlySet<string>;
}

/** The functions a file's calls may name: its own, and every file's `global function`. */
function visibleFunctions(
  own: readonly Statement[],
  project: readonly Syntax[] = [],
): ReadonlyMap<string, FunctionDeclaration> {
  const found = new Map<string, FunctionDeclaration>();
  for (const file of project)
    for (const statement of file.statements)
      if (statement.kind === "functionDeclaration" && statement.global)
        found.set(statement.name.name, statement);
  for (const statement of own)
    if (statement.kind === "functionDeclaration") found.set(statement.name.name, statement);
  return found;
}

/** The function an author call names, or `undefined` for any other call. */
function calleeOf(
  call: CallExpression,
  functions: ReadonlyMap<string, FunctionDeclaration>,
): FunctionDeclaration | undefined {
  const callee = unwrap(call.callee);
  return callee.kind === "identifier" ? functions.get(callee.name) : undefined;
}

/** The parameter an argument fills: by its name, or by its place among the positional ones. */
function parameterOf(
  fn: FunctionDeclaration,
  call: CallExpression,
  argument: CallArgument,
): FunctionParameter {
  const parameter =
    argument.kind === "namedArgument"
      ? fn.parameters.find((candidate) => candidate.name.name === argument.name.name)
      : fn.parameters[
          call.arguments.filter((each) => each.kind === "positionalArgument").indexOf(argument)
        ];
  if (parameter === undefined)
    throw new Underivable(`an argument ${fn.name.name} has no parameter for`);
  return parameter;
}

/** The statements of a function's body, at any depth of its blocks. */
function bodyOf(fn: FunctionDeclaration): Statement[] {
  const found: Statement[] = [];
  const pending: Statement[] = [...fn.body.statements];
  for (let statement = pending.pop(); statement !== undefined; statement = pending.pop()) {
    found.push(statement);
    for (const nested of nestedStatements(statement)) pending.push(nested);
  }
  return found;
}

/** The returns of a function's body, at any depth of its blocks. */
function returnsOf(fn: FunctionDeclaration): Extract<Statement, { kind: "returnStatement" }>[] {
  return bodyOf(fn).filter((statement) => statement.kind === "returnStatement");
}

/** The values a call's function returns, where it has no written result; `null` for any other call. */
export function returnedBy(
  call: CallExpression,
  statements: readonly Statement[],
): Expression[] | null {
  const fn = calleeOf(call, visibleFunctions(statements));
  if (fn === undefined || fn.returnTypeAnnotation !== null) return null;
  return returnsOf(fn).flatMap(({ value }) => (value === null ? [] : [value]));
}

/**
 * The store of a check at `start:end` in an argument, a default or a returned value of the place `target` names
 * (`<function>.<parameter>`, `<function>.result`, or below), the innermost holding the site; its type is the place's
 * written type, checked whole. An untyped place is underivable; a return into a result checked as a variable's gives
 * `null` here, its store left to `resultAsVariable`. `null` too where no function's place holds the check.
 */
export function transferStore(
  check: { readonly start: number; readonly end: number; readonly target: string },
  own: Syntax,
  expressions: readonly Expression[],
  project: readonly Syntax[] = [],
): DerivedStore | null {
  const holding = holdingCandidate(check, own, expressions, project);
  if (holding === undefined || holding.result !== undefined) return null;
  if (holding.written === null)
    throw new Underivable(
      `${holding.label}: a check into a parameter or result without a written type`,
    );
  return transferOf(holding, holding.written);
}

/**
 * The `return` whose value holds a check at `start:end` into its function's result, where that result has no written
 * type and no parameter of the function lacks one: the check is a variable's whose stores are the returns (r4-504).
 */
export function resultAsVariable(
  check: { readonly start: number; readonly end: number; readonly target: string },
  own: Syntax,
  expressions: readonly Expression[],
  project: readonly Syntax[] = [],
): { readonly statement: Statement; readonly label: string; readonly place: string } | null {
  const holding = holdingCandidate(check, own, expressions, project);
  return holding?.result === undefined
    ? null
    : { statement: holding.result, label: holding.label, place: holding.place };
}

/** The innermost function place's store whose value holds the check's site, of the place its target names. */
function holdingCandidate(
  check: { readonly start: number; readonly end: number; readonly target: string },
  own: Syntax,
  expressions: readonly Expression[],
  project: readonly Syntax[],
): TransferCandidate | undefined {
  return transferCandidates(own, expressions, project)
    .filter(
      ({ value, place }) =>
        (check.target === place || check.target.startsWith(`${place}.`)) &&
        value.span.start.offset <= check.start &&
        check.end <= value.span.end.offset,
    )
    .sort(
      (a, b) =>
        a.value.span.end.offset -
        a.value.span.start.offset -
        (b.value.span.end.offset - b.value.span.start.offset),
    )[0];
}

/** A value stored into a function's place: its argument, parameter or `return`, the place and its written type. */
interface TransferCandidate {
  readonly node: { readonly span: Expression["span"] };
  readonly value: Expression;
  readonly place: string;
  readonly label: string;
  readonly written: FunctionParameter["typeAnnotation"];
  /** A `return` into a result without a written type, in a function no parameter of which lacks one (r4-504). */
  readonly result?: Statement;
}

function transferOf(holding: TransferCandidate, written: TypeAnnotation): DerivedStore {
  return {
    target: holding.label,
    so: holding.node.span.start.offset,
    eo: holding.node.span.end.offset,
    valueSo: unwrap(holding.value).span.start.offset,
    valueEo: unwrap(holding.value).span.end.offset,
    type: writtenType(written),
  };
}

/**
 * The stores into a place with a written type whose value depends on a parameter without one (#2806, `readsUntyped`):
 * each keeps its check, as today's plan has it, though no obligation names it (the core answers that value from all the
 * calls together, `FunctionPlaces.keptChecks`).
 */
export function keptStores(
  own: Syntax,
  expressions: readonly Expression[],
  statements: readonly Statement[],
  project: readonly Syntax[] = [],
): DerivedStore[] {
  const kept = transferCandidates(own, expressions, project)
    .filter((each) => each.written !== null && readsUntyped(each.value, statements))
    .map((each) => transferOf(each, each.written!));
  for (const statement of statements) {
    const store =
      statement.kind === "letStatement"
        ? {
            name: statement.name.name,
            value: statement.initializer,
            written: statement.typeAnnotation,
          }
        : statement.kind === "assignmentStatement" &&
            statement.operator === "=" &&
            statement.target.kind === "identifier"
          ? {
              name: statement.target.name,
              value: statement.value,
              written: writtenOf(statements, statement, statement.target.name),
            }
          : null;
    if (store === null || store.written === null || !readsUntyped(store.value, statements))
      continue;
    kept.push({
      target: store.name,
      so: statement.span.start.offset,
      eo: statement.span.end.offset,
      valueSo: unwrap(store.value).span.start.offset,
      valueEo: unwrap(store.value).span.end.offset,
      type: writtenType(store.written),
    });
  }
  return kept;
}

/**
 * Whether a value depends on a parameter without a written type: a read of one, at any path of properties and
 * elements below it, or a literal's element or property value, or an operator's operand, that does. A call's result
 * does where a returned value, followed through its literals along the path read below the call, does (`calledUntyped`):
 * a written result stops the dependence, and a returned parameter itself is #2783's recorded limit.
 */
function readsUntyped(
  value: Expression,
  statements: readonly Statement[],
  seen: ReadonlySet<FunctionDeclaration> = new Set(),
): boolean {
  // (on the heap: a literal's nesting is the source's)
  const pending: Expression[] = [value];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const at = unwrap(next);
    if (calledUntyped(at, statements, seen)) return true;
    if (at.kind === "identifier") {
      const declared = declaredIn(statements, at, at.name);
      if (declared?.kind === "functionParameter" && declared.typeAnnotation === null) return true;
    } else if (at.kind === "propertyAccessExpression" || at.kind === "indexExpression")
      pending.push(at.object);
    else if (at.kind === "listLiteral" || at.kind === "setLiteral")
      for (const element of at.elements) pending.push(element);
    else if (at.kind === "objectLiteral")
      for (const property of at.properties) pending.push(property.value);
    else if (at.kind === "binaryExpression") pending.push(at.left, at.right);
    else if (at.kind === "unaryExpression") pending.push(at.operand);
  }
  return false;
}

/**
 * Whether `at` reads, at a path of names and literal indexes, the result of a call of a declared function without a
 * written result where a returned value along that path depends on an untyped parameter (#3844: a store the core now
 * proves keeps the check today's plan keeps there, `FunctionPlaces.keptChecks`).
 */
function calledUntyped(
  at: Expression,
  statements: readonly Statement[],
  seen: ReadonlySet<FunctionDeclaration>,
): boolean {
  const path: (string | number)[] = [];
  let root = at;
  for (;;) {
    if (root.kind === "propertyAccessExpression") path.unshift(root.property.name);
    else if (root.kind === "indexExpression") {
      const index = unwrap(root.index);
      if (index.kind !== "numberLiteral") return false;
      path.unshift(index.value);
    } else break;
    root = unwrap(root.object);
  }
  if (root.kind !== "callExpression") return false;
  const fn = calleeOf(root, visibleFunctions(statements));
  // (a recursive call is followed once)
  if (fn === undefined || fn.returnTypeAnnotation !== null || seen.has(fn)) return false;
  const inner = new Set([...seen, fn]);
  return returnsOf(fn).some((returned) => {
    if (returned.value === null || unwrap(returned.value).kind === "identifier") return false;
    let along: Expression | undefined = unwrap(returned.value);
    for (const step of path) {
      const from: Expression = along;
      along =
        typeof step === "string" && from.kind === "objectLiteral"
          ? from.properties.find((property) => property.name.name === step)?.value
          : typeof step === "number" && from.kind === "listLiteral"
            ? from.elements[step]
            : undefined;
      if (along === undefined) return false;
      along = unwrap(along);
    }
    return readsUntyped(along, statements, inner);
  });
}

/** Every value stored into one of the functions' places: each call's arguments, and the file's defaults and returns. */
function transferCandidates(
  own: Syntax,
  expressions: readonly Expression[],
  project: readonly Syntax[],
): TransferCandidate[] {
  const functions = visibleFunctions(own.statements, project);
  const candidates: TransferCandidate[] = [];
  const parameterPlace = (fn: FunctionDeclaration, parameter: FunctionParameter) => ({
    place: `${fn.name.name}.${parameter.name.name}`,
    label: `parameter '${parameter.name.name}' of '${fn.name.name}'`,
    written: parameter.typeAnnotation,
  });
  for (const expression of expressions) {
    if (expression.kind !== "callExpression") continue;
    const fn = calleeOf(expression, functions);
    if (fn !== undefined)
      for (const argument of expression.arguments)
        candidates.push({
          node: argument,
          value: argument.value,
          ...parameterPlace(fn, parameterOf(fn, expression, argument)),
        });
  }
  // (a default or a return is a store of the file that declares the function)
  for (const fn of visibleFunctions(own.statements).values()) {
    for (const parameter of fn.parameters)
      if (parameter.defaultValue !== null)
        candidates.push({
          node: parameter,
          value: parameter.defaultValue,
          ...parameterPlace(fn, parameter),
        });
    for (const returned of returnsOf(fn))
      if (returned.value !== null)
        candidates.push({
          node: returned,
          value: returned.value,
          place: `${fn.name.name}.result`,
          label: `the result of '${fn.name.name}'`,
          written: fn.returnTypeAnnotation,
          ...(fn.returnTypeAnnotation === null &&
          fn.parameters.every((parameter) => parameter.typeAnnotation !== null)
            ? { result: returned }
            : {}),
        });
  }
  return candidates;
}

/**
 * The values `statements` store into a place of one of their functions with a written type, with that type: each
 * argument of a call naming the function, each default and each returned value into a written result (an assignment of
 * a parameter in its body is a store statement, `declaredIn`'s). Only the functions among `statements` (a file's, as
 * `allStatements` lists them): a `global function` of another file is not one.
 */
export function functionLandings(
  statements: readonly Statement[],
): { readonly value: Expression; readonly written: TypeAnnotation }[] {
  const found: { value: Expression; written: TypeAnnotation }[] = [];
  const functions = visibleFunctions(statements);
  for (const fn of functions.values()) {
    for (const parameter of fn.parameters)
      if (parameter.typeAnnotation !== null && parameter.defaultValue !== null)
        found.push({ value: parameter.defaultValue, written: parameter.typeAnnotation });
    if (fn.returnTypeAnnotation !== null)
      for (const returned of returnsOf(fn))
        if (returned.value !== null)
          found.push({ value: returned.value, written: fn.returnTypeAnnotation });
  }
  for (const expression of expressions(statements)) {
    if (expression.kind !== "callExpression") continue;
    const fn = calleeOf(expression, functions);
    if (fn !== undefined)
      for (const argument of expression.arguments) {
        const written = parameterOf(fn, expression, argument).typeAnnotation;
        if (written !== null) found.push({ value: argument.value, written });
      }
  }
  return found;
}

/**
 * The name the analysis gives the place a checked store statement writes (`name`, the target's, as `o.a`): one of a
 * parameter (`declaredIn`) is prefixed with its function's, `<function>.<parameter>…`; any other keeps its own. A check
 * into a parameter without a written type is underivable, as at a transfer (`transferStore`).
 */
export function storedPlaceName(
  statement: Statement,
  name: string,
  statements: readonly Statement[],
): string {
  const root = name.split(".")[0]!;
  const declared = declaredIn(statements, statement, root);
  if (declared?.kind !== "functionParameter") return name;
  const fn = statements.find(
    (each): each is FunctionDeclaration =>
      each.kind === "functionDeclaration" && each.parameters.includes(declared),
  )!;
  if (declared.typeAnnotation === null)
    throw new Underivable(
      `parameter '${root}' of '${fn.name.name}': a check into a parameter or result without a written type`,
    );
  return `${fn.name.name}.${name}`;
}

/** A `return` ending a call, with its value. */
class Returned {
  public constructor(readonly value: EvaluatedValue) {}
}

/** The deepest a call nests in the oracle's runs: deeper is underivable (the runtime's own bound is TSR047's). */
const DEPTH = 64;

/** A file of the project as the calls read it: its syntax and what `derive` gives for it. */
export interface ProjectFile {
  readonly syntax: Syntax;
  readonly stores: readonly DerivedStore[];
  readonly content?: DerivedContent;
}

/** What `evaluate` gives the calls: its reader, its statement runner, its checks and its variables. */
export interface CallContext {
  /** The evaluated file's statements, stores and content. */
  readonly own: readonly Statement[];
  readonly stores: readonly DerivedStore[];
  readonly content: DerivedContent;
  readonly project: readonly ProjectFile[];
  readonly env: Map<string, EvaluatedValue>;
  readonly value: (expression: Expression) => EvaluatedValue;
  readonly run: (block: readonly Statement[]) => void;
  /** A check at `start:end` of a value from `from`: it fails with `code` unless `fits`. */
  readonly fail: (
    code: string,
    start: number,
    end: number,
    from: ReadonlySet<string>,
    fits: boolean,
  ) => void;
}

/** The author functions of one evaluation (see the module's comment). */
export interface FunctionCalls {
  /** The value of `call` where it names an author function, else `undefined`. */
  call(call: CallExpression): EvaluatedValue | undefined;
  /** Whether `statement` is a function's own, run here: a declaration (nothing runs) or a `return` (ends the call). */
  statement(statement: Statement): boolean;
  /** Whether a call's run is under way. */
  running(): boolean;
}

export function functionCalls(context: CallContext): FunctionCalls {
  const functions = visibleFunctions(
    context.own,
    context.project.map((file) => file.syntax),
  );
  const { env, stores, fail, value } = context;
  const entries = (
    held: readonly DerivedStore[],
    content: DerivedContent | undefined,
  ): string[] => [
    ...held.map((store) => `${store.so}:${store.eo}`),
    ...(content === undefined
      ? []
      : [
          ...content.requireExisting.map((entry) => entry.site),
          ...content.indexes,
          ...content.fallbacks.flatMap((entry) => [entry.owner, entry.site]),
          ...content.expected.map((entry) => entry.owner),
          ...content.loads.map((entry) => entry.owner),
        ]),
  ];
  // (whether a run of another file's function may read an entry by offset in a table that is not its file's: every read
  // in its run, of its defaults, body and returns, is keyed by a node inside its span, so an entry of either file that
  // starts there may be read, whatever the key's form and whichever child holds it; the calling file's tables are the
  // only ones the run holds)
  const misread = (fn: FunctionDeclaration, declaring: ProjectFile): boolean => {
    const [start, end] = [fn.span.start.offset, fn.span.end.offset];
    const inside = (at: string): boolean => {
      const so = Number(at.split(":")[0]);
      return start <= so && so <= end;
    };
    return (
      entries(declaring.stores, declaring.content).some(inside) ||
      entries(stores, context.content).some(inside)
    );
  };
  // (a store's check at its value, where the derived stores hold one for the node at `node`)
  const checked = (node: { readonly span: Expression["span"] }, stored: EvaluatedValue): void => {
    const store = stores.find(
      (candidate) =>
        candidate.so === node.span.start.offset && candidate.eo === node.span.end.offset,
    );
    if (store !== undefined)
      fail("TSR058", store.valueSo, store.valueEo, stored.from, fitsType(stored.v, store.type));
  };
  let depth = 0;
  return {
    call(call) {
      const fn = calleeOf(call, functions);
      if (fn === undefined) return undefined;
      const declaring = context.own.includes(fn)
        ? undefined
        : context.project.find((file) => file.syntax.statements.includes(fn));
      if (declaring !== undefined && misread(fn, declaring))
        throw new Underivable(
          `a call of ${fn.name.name}, another file's function, whose run would read entries by offset`,
        );
      const supplied = call.arguments.map((argument) => {
        const read = value(argument.value);
        return {
          argument,
          parameter: parameterOf(fn, call, argument),
          value: { v: copied(read.v), from: read.from },
        };
      });
      for (const { argument, value: given } of supplied) checked(argument, given);
      if (depth >= DEPTH) throw new Underivable(`calls nested deeper than ${DEPTH}`);
      // the call's own names: its parameters and every variable its body declares, the caller's given back after it
      const own = new Set(fn.parameters.map((parameter) => parameter.name.name));
      for (const statement of bodyOf(fn)) {
        if (statement.kind === "letStatement") own.add(statement.name.name);
        if (statement.kind === "forStatement") {
          own.add(statement.variable.name);
          if (statement.valueVariable !== null) own.add(statement.valueVariable.name);
        }
      }
      const caller = new Map([...own].map((name) => [name, env.get(name)]));
      for (const name of own) env.delete(name);
      depth += 1;
      try {
        for (const { parameter, value: given } of supplied) env.set(parameter.name.name, given);
        for (const parameter of fn.parameters) {
          if (supplied.some((entry) => entry.parameter === parameter)) continue;
          if (parameter.defaultValue === null)
            throw new Underivable(
              `a call of ${fn.name.name} without its parameter ${parameter.name.name}`,
            );
          const given = value(parameter.defaultValue);
          checked(parameter, given);
          env.set(parameter.name.name, { v: copied(given.v), from: given.from });
        }
        try {
          context.run(fn.body.statements);
        } catch (end) {
          if (end instanceof Returned) return end.value;
          throw end;
        }
        return { v: null, from: new Set() };
      } finally {
        depth -= 1;
        for (const [name, held] of caller)
          if (held === undefined) env.delete(name);
          else env.set(name, held);
      }
    },
    statement(statement) {
      if (statement.kind === "functionDeclaration") return true;
      if (statement.kind !== "returnStatement") return false;
      if (depth === 0) throw new Underivable("a return outside a function");
      if (statement.value === null) throw new Returned({ v: null, from: new Set() });
      const returned = value(statement.value);
      checked(statement, returned);
      throw new Returned({ v: copied(returned.v), from: returned.from });
    },
    running: () => depth > 0,
  };
}

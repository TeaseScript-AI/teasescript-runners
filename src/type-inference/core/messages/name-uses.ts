import type {
  AssignmentStatement,
  BinaryExpression,
  Block,
  Expression,
  ForStatement,
  FunctionParameter,
  GlobalStatement,
  Identifier,
  IfStatement,
  LetStatement,
  LoadExpression,
  Program,
  SaveStatement,
  SayExpression,
  SayStatement,
  StringInterpolation,
  TypeTestExpression,
} from "../../../ast.js";
import { expressionParts, statementExpressions, unwrap } from "../../../expression-children.js";
import { someNode } from "../../../project-globals.js";
import { textOf } from "./stores.js";

// What the rest of the code does with a name or a storage key, which decides whether a written type compiles. The
// route judges a union's reads (`../written-union-reads.ts`) only in a program that writes the union, which the one a
// message speaks of does not yet; the mentions named here are a part of what it takes of a union without a `number`.

/** One file's names and keys. */
export interface NameUses {
  /**
   * The names with a mention that may refuse a written union (TSC014), or with a load in a value, whose key would then
   * be declared with the union. Every mention that stands as a value is one, but a store with `=`, a shown value, a side
   * of `==` or `!=` and a type test. A word such as an object's key or an option's name mentions none.
   */
  readonly refusing: ReadonlySet<string>;
  /** The keys, written as text, of the loads with another default than null: each may declare its key's type. */
  readonly keys: ReadonlySet<string>;
  /** How often each key, written as text, is loaded. */
  readonly loads: ReadonlyMap<string, number>;
  /** What is saved under each key written as text: a variable by its name, any other value as `null`. */
  readonly saves: ReadonlyMap<string, ReadonlySet<string | null>>;
  /** How often each name is declared. */
  readonly declared: ReadonlyMap<string, number>;
  /** The names given a whole value that may be null or that their written type would not decide (`staysCollection`). */
  readonly open: ReadonlySet<string>;
  /** The keys of the loads whose values are read by the type of each name they are given to (`readByType`). */
  readonly reads: ReadonlyMap<string, ReadonlySet<string>>;
}

type Visited =
  | AssignmentStatement
  | BinaryExpression
  | Block
  | ForStatement
  | FunctionParameter
  | GlobalStatement
  | IfStatement
  | LetStatement
  | LoadExpression
  | Program
  | SaveStatement
  | SayExpression
  | SayStatement
  | StringInterpolation
  | TypeTestExpression;

export function nameUses(program: Program): NameUses {
  const refusing = new Set<string>();
  const keys = new Set<string>();
  const taken = new Set<unknown>();
  const mentions: Identifier[] = [];
  const stores: { readonly name: string; readonly start: number; readonly end: number }[] = [];
  const loads: number[] = [];
  const loaded = new Map<string, number>();
  const saves = new Map<string, Set<string | null>>();
  const declared = new Map<string, number>();
  const open = new Set<string>();
  const reads = new Map<string, Set<string>>();
  const count = (counts: Map<string, number>, name: string): void => {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const given = (name: string, value: Expression): void => {
    const key = readByType(value);
    if (typeof key === "string") reads.set(name, (reads.get(name) ?? new Set()).add(key));
    if (!staysCollection(value, name)) open.add(name);
  };
  const stored = (target: Expression, value: Expression): void => {
    taken.add(target);
    if (target.kind !== "identifier") return;
    given(target.name, value);
    stores.push({ name: target.name, start: value.span.start.offset, end: value.span.end.offset });
  };
  // (only what stands as a value; the walk below brings the blocks within one)
  const mentioned = (values: readonly Expression[]): void => {
    const pending = [...values];
    for (let value = pending.pop(); value !== undefined; value = pending.pop())
      if (value.kind === "identifier") mentions.push(value);
      else for (const part of expressionParts(value)) pending.push(part);
  };
  someNode(program, (each) => {
    // EVIDENCE: invariant: a parser-owned node of one of these kinds is its interface; another kind meets no case.
    const node = each as Visited;
    switch (node.kind) {
      case "program":
      case "block":
        for (const statement of node.statements) mentioned(statementExpressions(statement));
        break;
      case "ifStatement":
        // (an `else if` stands in no block)
        if (node.elseBlock?.kind === "ifStatement") mentioned([node.elseBlock.condition]);
        break;
      case "letStatement":
        count(declared, node.name.name);
        stored(node.name, node.initializer);
        break;
      case "globalStatement":
        count(declared, node.name.name);
        given(node.name.name, node.initial);
        // (its start value mentions no variable, only other globals, and no union is advised for those)
        if (node.assignment !== null) {
          given(node.name.name, node.assignment.value);
          mentioned([node.assignment.value]);
        }
        break;
      case "functionParameter":
        count(declared, node.name.name);
        if (node.defaultValue !== null) mentioned([node.defaultValue]);
        break;
      case "forStatement":
        count(declared, node.variable.name);
        if (node.valueVariable !== null) count(declared, node.valueVariable.name);
        break;
      case "saveStatement": {
        const key = textOf(unwrap(node.key));
        const value = unwrap(node.value);
        if (key === null) break;
        const saved = saves.get(key) ?? new Set();
        saves.set(key, saved.add(value.kind === "identifier" ? value.name : null));
        break;
      }
      case "assignmentStatement":
        if (node.operator === "=") stored(node.target, node.value);
        else if (node.target.kind === "identifier") mentions.push(node.target);
        break;
      case "sayStatement":
      case "sayExpression":
        taken.add(node.value);
        break;
      case "stringInterpolation":
        taken.add(node.expression);
        break;
      case "typeTestExpression":
        taken.add(node.value);
        break;
      case "binaryExpression":
        if (node.operator === "==" || node.operator === "!=") taken.add(node.left).add(node.right);
        break;
      case "loadExpression": {
        loads.push(node.span.start.offset);
        const key = textOf(unwrap(node.key));
        if (key !== null) count(loaded, key);
        if (key !== null && !defaultsToNull(node)) keys.add(key);
      }
    }
    return false;
  });
  for (const mention of mentions) if (!taken.has(mention)) refusing.add(mention.name);
  // (the first load from each store's start on, both in source order)
  loads.sort((a, b) => a - b);
  stores.sort((a, b) => a.start - b.start);
  let next = 0;
  for (const { name, start, end } of stores) {
    while (next < loads.length && loads[next]! < start) next += 1;
    if (next < loads.length && loads[next]! < end) refusing.add(name);
  }
  return { refusing, keys, loads: loaded, saves, declared, open, reads };
}

export function defaultsToNull(load: LoadExpression): boolean {
  return load.defaultValue !== null && unwrap(load.defaultValue).kind === "nullLiteral";
}

/**
 * The key, `null` for a `fromJson`, of a call that reads its value by the written type of the variable it is given to,
 * any other value giving its default (V30 §12, §25): a load under a key written as text or a `fromJson`, each with a
 * default other than null. `undefined` for any other expression.
 */
export function readByType(expression: Expression): string | null | undefined {
  const read = unwrap(expression);
  if (read.kind === "loadExpression")
    return read.defaultValue === null || defaultsToNull(read)
      ? undefined
      : (textOf(unwrap(read.key)) ?? undefined);
  if (read.kind !== "callExpression") return undefined;
  const callee = unwrap(read.callee);
  const fallback = read.arguments.find(
    (argument) => argument.kind === "namedArgument" && argument.name.name === "default",
  );
  return callee.kind === "identifier" &&
    callee.name === "fromJson" &&
    fallback !== undefined &&
    unwrap(fallback.value).kind !== "nullLiteral"
    ? null
    : undefined;
}

/** Whether `value`, given whole to the variable `name`, is a collection that the variable's written type decides. */
function staysCollection(value: Expression, name: string): boolean {
  const literal = (each: Expression): boolean =>
    each.kind === "listLiteral" || each.kind === "setLiteral" || each.kind === "dictLiteral";
  const given = unwrap(value);
  if (given.kind === "binaryExpression" && given.operator === "+")
    return [unwrap(given.left), unwrap(given.right)].every(
      (each) => literal(each) || (each.kind === "identifier" && each.name === name),
    );
  return literal(given) || readByType(given) !== undefined;
}

/**
 * Whether the collection type that its other lines give the variable `name` can be written on it, leaving only errors
 * that a list of the script's own would get (#8849): no other whole value than such a collection is given to that name,
 * and each key loaded into it, whose type the load then declares (V30 §25), is loaded nowhere else and saved from this
 * variable only.
 */
export function takesType(files: readonly NameUses[], name: string): boolean {
  if (files.some(({ open }) => open.has(name))) return false;
  const once = files.reduce((sum, { declared }) => sum + (declared.get(name) ?? 0), 0) === 1;
  const ownKey = (key: string): boolean =>
    files.reduce((sum, { loads }) => sum + (loads.get(key) ?? 0), 0) === 1 &&
    files.every(({ saves }) => {
      const saved = saves.get(key);
      return saved === undefined || (once && saved.size === 1 && saved.has(name));
    });
  return files.every(({ reads }) => [...(reads.get(name) ?? [])].every(ownKey));
}

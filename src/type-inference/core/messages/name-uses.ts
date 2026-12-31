import type {
  AssignmentStatement,
  Expression,
  ForStatement,
  FunctionParameter,
  GlobalStatement,
  LetStatement,
  LoadExpression,
  Program,
  SaveStatement,
} from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import { someNode } from "../../../project-globals.js";
import { textOf } from "./stores.js";

// What the rest of the code does with a name or a storage key, which decides whether a collection type can be written on
// a variable (`takesType`) and whether another load may declare a key's type (`keys`).

/** One file's names and keys. */
export interface NameUses {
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
  | ForStatement
  | FunctionParameter
  | GlobalStatement
  | LetStatement
  | LoadExpression
  | SaveStatement;

export function nameUses(program: Program): NameUses {
  const keys = new Set<string>();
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
  someNode(program, (each) => {
    // EVIDENCE: invariant: a parser-owned node of one of these kinds is its interface; another kind meets no case.
    const node = each as Visited;
    switch (node.kind) {
      case "letStatement":
        count(declared, node.name.name);
        given(node.name.name, node.initializer);
        break;
      case "globalStatement":
        count(declared, node.name.name);
        given(node.name.name, node.initial);
        if (node.assignment !== null) given(node.name.name, node.assignment.value);
        break;
      case "functionParameter":
        count(declared, node.name.name);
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
        if (node.operator === "=" && node.target.kind === "identifier")
          given(node.target.name, node.value);
        break;
      case "loadExpression": {
        const key = textOf(unwrap(node.key));
        if (key !== null) count(loaded, key);
        if (key !== null && !defaultsToNull(node)) keys.add(key);
        break;
      }
    }
    return false;
  });
  return { keys, loads: loaded, saves, declared, open, reads };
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

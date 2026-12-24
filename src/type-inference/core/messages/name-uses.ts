import type {
  AssignmentStatement,
  BinaryExpression,
  Expression,
  FunctionParameter,
  Identifier,
  LetStatement,
  LoadExpression,
  Program,
  SayExpression,
  SayStatement,
  StringInterpolation,
  TypeTestExpression,
} from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import { someNode } from "../../../project-globals.js";
import { textOf } from "./stores.js";

// What the rest of the code does with a name or a storage key, which decides whether a wider written type compiles. The
// route judges a union's reads (`../written-union-reads.ts`) only in a program that writes the union, which the one a
// message speaks of does not yet; the mentions named here are a part of what it takes.

/** One file's names and keys. */
export interface NameUses {
  /**
   * The names with a mention that may refuse a written union (TSC014), or with a load as a value, whose key would then
   * be declared with the union. Every mention is one, but a store with `=`, a shown value, a side of `==` or `!=` and a
   * type test.
   */
  readonly refusing: ReadonlySet<string>;
  /** The keys, written as text, of the loads with another default than null: each may declare its key's type. */
  readonly keys: ReadonlySet<string>;
}

type Visited =
  | AssignmentStatement
  | BinaryExpression
  | FunctionParameter
  | Identifier
  | LetStatement
  | LoadExpression
  | SayExpression
  | SayStatement
  | StringInterpolation
  | TypeTestExpression;

export function nameUses(program: Program): NameUses {
  const refusing = new Set<string>();
  const keys = new Set<string>();
  const taken = new Set<unknown>();
  const mentions: Identifier[] = [];
  const stored = (target: Expression, value: Expression): void => {
    taken.add(target);
    if (target.kind === "identifier" && unwrap(value).kind === "loadExpression")
      refusing.add(target.name);
  };
  someNode(program, (each) => {
    // EVIDENCE: invariant: a parser-owned node of one of these kinds is its interface; another kind meets no case.
    const node = each as Visited;
    switch (node.kind) {
      case "letStatement":
        stored(node.name, node.initializer);
        break;
      case "functionParameter":
        taken.add(node.name);
        break;
      case "assignmentStatement":
        if (node.operator === "=") stored(node.target, node.value);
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
        const key = textOf(unwrap(node.key));
        if (key !== null && !defaultsToNull(node)) keys.add(key);
        break;
      }
      case "identifier":
        mentions.push(node);
        break;
    }
    return false;
  });
  for (const mention of mentions) if (!taken.has(mention)) refusing.add(mention.name);
  return { refusing, keys };
}

export function defaultsToNull(load: LoadExpression): boolean {
  return load.defaultValue !== null && unwrap(load.defaultValue).kind === "nullLiteral";
}

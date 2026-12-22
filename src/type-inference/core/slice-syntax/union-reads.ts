// The syntax screen's check of the reads of a written root union (#3965, #4795): which written types are one
// (`rootUnion`), each file's facts for its reads (`unionReads`), and whether a read stands at a position its rule
// admits (`unionReadRefused`).

import type {
  BinaryExpression,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  Program,
  Statement,
  TypeAnnotation,
  UnionType,
} from "../../../ast.js";
import {
  expressionChildren,
  handlerBlocks,
  nestedStatements,
} from "../../../expression-children.js";
import { sessionDeclarations } from "../../../project-globals.js";
import { SLICE_DEPTH } from "../contract-descriptors.js";
import { positionsOf, unwrapped } from "./operand-rules.js";
import { rootTaken, SCALAR_NAMES } from "../written.js";

/**
 * The names a root union takes beside a whole collection or another such name: V30 §13's scalar types (`SCALAR_NAMES`)
 * but `number`, which an assignment of a whole value does not narrow to `integer` (ADR 0021 rules 1.2 and 5.2) where the
 * route's reads take the value's kind (#3965).
 */
const UNION_SCALARS: ReadonlySet<string> = new Set(
  [...SCALAR_NAMES].filter((name) => name !== "number"),
);

/** Whether a name is one a root union takes (`UNION_SCALARS`). */
function unionScalar(name: string): boolean {
  return UNION_SCALARS.has(name);
}

/**
 * The names a written union of several types may hold where the screen takes one beside #4795's root union
 * (`annotationOutside`'s `unions`, #3965): `UNION_SCALARS`; at a `let` and a type test `object` too (`LET_UNION_NAMES`).
 * A program-control type (V30 §13) is held, and so is `number`, as the base holds it (ruling 92040 point 7), but in
 * `numberBesideFamilies`'s forms at a `let` and a result (#6140).
 */
export const UNION_NAMES: ReadonlySet<string> = UNION_SCALARS;
export const LET_UNION_NAMES: ReadonlySet<string> = new Set([...UNION_NAMES, "object"]);

/** The families a `let`'s or a result's union may hold beside `number` where its reads end at a finishing use (#6140). */
const BESIDE_NUMBER: ReadonlySet<string> = new Set(["string", "boolean", "list"]);

/**
 * The written types #6140 takes at a `let`'s own type and a function's result: `number` beside one or more of
 * `BESIDE_NUMBER`, with `null` or without, bare names in any order, each once, whose reads the read gate admits at the
 * uses that finish them (`written-union-reads.ts`, r4-537); every other written type with `number` keeps the base's
 * answer.
 */
export function numberBesideFamilies(annotation: TypeAnnotation): boolean {
  if (annotation.kind !== "unionType") return false;
  const names = new Set<string>();
  for (const member of annotation.members) {
    if (member.kind !== "namedType" || names.has(member.name)) return false;
    names.add(member.name);
  }
  const beside = [...names].filter((name) => name !== "number" && name !== "null");
  return (
    names.has("number") && beside.length > 0 && beside.every((name) => BESIDE_NUMBER.has(name))
  );
}

/**
 * `number | string`, in either order: of `numberBesideFamilies`'s forms the one the base took, whose reads at a text's
 * `${…}` keep the base's answer under the read gate's hold (r4-502).
 */
export function shownNumberUnion(annotation: TypeAnnotation): boolean {
  if (annotation.kind !== "unionType" || annotation.members.length !== 2) return false;
  const names = annotation.members.map((member) =>
    member.kind === "namedType" ? member.name : null,
  );
  return names.includes("number") && names.includes("string");
}

/**
 * A written type's root union (#3965, #4795), its unions and whether `null` is beside them, or `undefined` where it has
 * none: a union, under any `?` and grouping, that `rootTaken` takes with `UNION_SCALARS` as its names (V30 §13, #4183,
 * ADR 0029 decision 1), each `?` and union a level, none at `SLICE_DEPTH`. Its arms are the screen's to judge.
 */
export function rootLevel(
  annotation: TypeAnnotation,
): { readonly unions: readonly UnionType[]; readonly nullable: boolean } | undefined {
  const pending: [TypeAnnotation, number][] = [[annotation, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [type, depth] = next;
    if (depth >= SLICE_DEPTH) return undefined;
    if (type.kind === "optionalType") pending.push([type.value, depth + 1]);
    else if (type.kind === "unionType")
      for (const member of type.members) pending.push([member, depth + 1]);
  }
  return rootTaken(annotation, unionScalar);
}

/** Whether a written type is a root union (`rootLevel`). */
function rootUnion(annotation: TypeAnnotation): boolean {
  return rootLevel(annotation) !== undefined;
}

type Ending = "Statement" | "Declaration";
/** The endings of the statement kinds' names: `never`, failing the build, where a kind of either side breaks the rule. */
type StatementEndings = [
  | Exclude<Statement["kind"], `${string}${Ending}`>
  | Extract<Expression["kind"], `${string}${Ending}`>,
] extends [never]
  ? readonly ["Statement", "Declaration"]
  : never;
const STATEMENT_ENDINGS: StatementEndings = ["Statement", "Declaration"];

/** Whether a node is a statement, by its kind's name (`StatementEndings`). */
export function isStatement(node: Statement | Expression): node is Statement {
  return STATEMENT_ENDINGS.some((ending) => node.kind.endsWith(ending));
}

/** The refusal of a read of a root union outside `unionReadAdmitted`'s positions (#3965). */
export const UNION_READ = "this read of a written union";

/**
 * A file's facts for the reads of root unions (#3965): its `let`s with one; whether each name has a written type
 * at every declaration (`let`, `for`, parameter); the `return`s of functions with a written result; the tests its
 * `while` conditions make (V30 §13's); the statements its walk reaches (`reached`: not a handler's block); its memos
 * (`operandSet`, `argumentParameters`); and the walk's `CalleeFacts`.
 */
interface UnionReads extends CalleeFacts {
  readonly unions: ReadonlySet<string>;
  readonly declared: ReadonlyMap<string, boolean>;
  readonly returns: ReadonlySet<Statement>;
  readonly whileTests: ReadonlySet<Expression>;
  readonly reached: ReadonlySet<Statement>;
  readonly operandSets: Map<Statement | Expression, ReadonlySet<Expression>>;
  readonly argumentSets: Map<CallExpression, ReadonlyMap<Expression, FunctionParameter>>;
}

/**
 * The walk's memos of the functions calls name, shared by every file, since a `global function` is called from any
 * (`unionResult`, `argumentParameters`).
 */
export interface CalleeFacts {
  readonly namedParameters: Map<FunctionDeclaration, ReadonlyMap<string, FunctionParameter>>;
  readonly unionResults: Map<FunctionDeclaration, boolean>;
}

export function unionReads(program: Program, callees: CalleeFacts): UnionReads {
  const unions = new Set<string>();
  const declared = new Map<string, boolean>();
  const note = (name: string, written: boolean): void => {
    declared.set(name, (declared.get(name) ?? true) && written);
  };
  const returns = new Set<Statement>();
  const whileTests = new Set<Expression>();
  const reached = new Set<Statement>();
  const pending: [Statement, boolean][] = program.statements.map((statement) => [statement, false]);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [statement, writtenResult] = next;
    reached.add(statement);
    if (statement.kind === "letStatement") {
      note(statement.name.name, statement.typeAnnotation !== null);
      if (statement.typeAnnotation !== null && rootUnion(statement.typeAnnotation))
        unions.add(statement.name.name);
    } else if (statement.kind === "forStatement") {
      note(statement.variable.name, false);
      if (statement.valueVariable !== null) note(statement.valueVariable.name, false);
    } else if (statement.kind === "functionDeclaration") {
      for (const parameter of statement.parameters)
        note(parameter.name.name, parameter.typeAnnotation !== null);
      for (const inner of statement.body.statements)
        pending.push([inner, statement.returnTypeAnnotation !== null]);
    } else if (statement.kind === "returnStatement" && writtenResult) returns.add(statement);
    else if (statement.kind === "whileStatement") {
      // (every test the route's narrowing reads from the condition, through each operand `expressionChildren` walks from
      // its root: a type test's subject, `== null`'s and `!= null`'s other operand; a test inside an operand the walk
      // does not enter, an ask's or a button's text, is a read at its own position)
      const parts: Expression[] = [statement.condition];
      for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
        if (part.kind === "typeTestExpression") whileTests.add(part.value);
        else if (
          part.kind === "binaryExpression" &&
          (part.operator === "==" || part.operator === "!=")
        )
          for (const [operand, other] of [
            [part.left, part.right],
            [part.right, part.left],
          ] as const)
            if (unwrapped(other).kind === "nullLiteral") whileTests.add(operand);
        for (const child of expressionChildren(part)) parts.push(child);
      }
    }
    for (const nested of nestedStatements(statement)) pending.push([nested, writtenResult]);
    if (statement.kind === "playMediaStatement")
      for (const block of handlerBlocks(statement))
        for (const inner of block.statements) pending.push([inner, false]);
  }
  return {
    unions,
    declared,
    returns,
    whileTests,
    reached,
    operandSets: new Map(),
    argumentSets: new Map(),
    namedParameters: callees.namedParameters,
    unionResults: callees.unionResults,
  };
}

/** The project's `global`s by name, whether every declaration has a written type, in every file (`writtenName`). */
export function writtenGlobals(programs: readonly Program[]): ReadonlyMap<string, boolean> {
  const written = new Map<string, boolean>();
  for (const { declaration } of sessionDeclarations(programs))
    if (declaration.kind === "globalStatement")
      written.set(
        declaration.name.name,
        (written.get(declaration.name.name) ?? true) && declaration.typeAnnotation !== null,
      );
  return written;
}

/**
 * Whether a walked node is a read of a root union, a `let`'s name or a call of a function with one as its
 * result, judged in its outermost parentheses, that stands at no admitted position (`unionReadAdmitted`, #3965).
 */
export function unionReadRefused(
  node: Statement | Expression,
  row: Statement | Expression | null,
  reads: UnionReads,
  globalsWritten: ReadonlyMap<string, boolean>,
  functions: ReadonlyMap<string, FunctionDeclaration>,
): boolean {
  if (isStatement(node) || row?.kind === "parenthesizedExpression") return false;
  const read = unwrapped(node);
  return (
    (read.kind === "identifier"
      ? reads.unions.has(read.name)
      : read.kind === "callExpression" && unionResult(read, functions, reads)) &&
    !unionReadAdmitted(node, row, reads, globalsWritten, functions)
  );
}

/**
 * Whether a name has a written type at every declaration: the file's (`UnionReads.declared`) and the project's
 * `global`s (`globalsWritten`); a name declared in neither is not.
 */
function writtenName(
  name: string,
  reads: UnionReads,
  globalsWritten: ReadonlyMap<string, boolean>,
): boolean {
  const own = reads.declared.get(name);
  const global = globalsWritten.get(name);
  return (own !== undefined || global !== undefined) && own !== false && global !== false;
}

/**
 * Whether a call names a function the script declares with a root union as its result, once per function in
 * the walk, every file's calls of it included.
 */
function unionResult(
  call: CallExpression,
  functions: ReadonlyMap<string, FunctionDeclaration>,
  reads: UnionReads,
): boolean {
  const callee = authorCallee(call, functions);
  if (callee === undefined) return false;
  let union = reads.unionResults.get(callee);
  if (union === undefined) {
    const written = callee.returnTypeAnnotation;
    union = written !== null && rootUnion(written);
    reads.unionResults.set(callee, union);
  }
  return union;
}

/** The binary operators whose result has one kind whatever their operands' (a comparison, `and`, `or`). */
const FIXED_RESULT_OPERATORS: ReadonlySet<BinaryExpression["operator"]> = new Set([
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "and",
  "or",
]);

/**
 * Per parent, the operands of a statement's or a say value's operand-table positions and of a text's `${…}`
 * (`unionReadAdmitted`).
 */
function operandSet(parent: Statement | Expression, reads: UnionReads): ReadonlySet<Expression> {
  let set = reads.operandSets.get(parent);
  if (set === undefined) {
    set = new Set(
      parent.kind === "stringLiteral"
        ? parent.parts.flatMap((part) =>
            part.kind === "stringInterpolation" ? [part.expression] : [],
          )
        : isStatement(parent) || parent.kind === "sayExpression"
          ? positionsOf(parent).map(([, operand]) => operand)
          : [],
    );
    reads.operandSets.set(parent, set);
  }
  return set;
}

/**
 * Per call of an author function, each argument's value with its parameter, positional or named, once per call; the
 * function's parameters by name once per function in the walk, where a call names one.
 */
function argumentParameters(
  call: CallExpression,
  callee: FunctionDeclaration,
  reads: UnionReads,
): ReadonlyMap<Expression, FunctionParameter> {
  let byValue = reads.argumentSets.get(call);
  if (byValue === undefined) {
    const named = (name: string): FunctionParameter | undefined => {
      let byName = reads.namedParameters.get(callee);
      if (byName === undefined) {
        byName = new Map(callee.parameters.map((each) => [each.name.name, each]));
        reads.namedParameters.set(callee, byName);
      }
      return byName.get(name);
    };
    byValue = new Map(
      call.arguments.flatMap((argument, index) => {
        const parameter =
          argument.kind === "namedArgument" ? named(argument.name.name) : callee.parameters[index];
        return parameter === undefined ? [] : [[argument.value, parameter] as const];
      }),
    );
    reads.argumentSets.set(call, byValue);
  }
  return byValue;
}

/**
 * Whether a read of a root union (`read`, in its outermost parentheses) stands where its rule judges the kinds
 * it holds there, as V30 §13 narrows them (#3965): a result of one kind, or a store, argument or return into a written
 * type, which checks it; every other position is refused, an arithmetic operand and either side of `+=` and `-=` among
 * them (V30 §13 asks for a compatible result), and each test the narrowing reads from a `while` condition (#4234).
 */
function unionReadAdmitted(
  read: Expression,
  parent: Statement | Expression | null,
  reads: UnionReads,
  globalsWritten: ReadonlyMap<string, boolean>,
  functions: ReadonlyMap<string, FunctionDeclaration>,
): boolean {
  if (parent === null || reads.whileTests.has(read)) return false;
  if (operandSet(parent, reads).has(read)) return true;
  switch (parent.kind) {
    case "binaryExpression":
      return FIXED_RESULT_OPERATORS.has(parent.operator);
    case "unaryExpression":
      return parent.operator === "not";
    case "indexExpression":
      return parent.index === read;
    case "typeTestExpression":
      return parent.value === read;
    case "switchStatement":
      return parent.subject === read;
    case "ifStatement":
    case "whileStatement":
      return parent.condition === read;
    case "repeatStatement":
      return parent.count === read;
    case "sayStatement":
    case "sayExpression":
    case "saveStatement":
      return parent.value === read;
    case "letStatement":
      return parent.typeAnnotation !== null;
    case "assignmentStatement":
      // (`+=` and `-=` read both sides as arithmetic operands)
      return (
        parent.operator === "=" &&
        (parent.target === read ||
          (parent.target.kind === "identifier" &&
            writtenName(parent.target.name, reads, globalsWritten)))
      );
    case "returnStatement":
      return reads.returns.has(parent);
    case "expressionStatement":
      return parent.expression === read;
    case "callExpression": {
      const callee = authorCallee(parent, functions);
      if (callee === undefined) return false;
      const parameter = argumentParameters(parent, callee, reads).get(read);
      return parameter !== undefined && parameter.typeAnnotation !== null;
    }
    default:
      return false;
  }
}

/** The function a call names by a plain name among `functions`, or `undefined` for any other call. */
export function authorCallee(
  call: CallExpression,
  functions: ReadonlyMap<string, FunctionDeclaration>,
): FunctionDeclaration | undefined {
  return call.callee.kind === "identifier" ? functions.get(call.callee.name) : undefined;
}

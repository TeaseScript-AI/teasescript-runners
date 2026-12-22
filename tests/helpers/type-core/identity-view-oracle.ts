// The identity view as #2493 built it (`src/type-inference/core/identity-view.ts` at 4562700cb8ec, before #2810): the
// oracle that `tests/type-core/type-core-identity-view-family.test.ts` compares #2810's construction with. Its functions
// are that file's, verbatim but for `export`; `oracleView` is that file's `identityView` loop without the translations,
// which the family checks itself. It is the old construction kept as a measure, not a second implementation.
import type {
  CallExpression,
  Expression,
  ForStatement,
  FunctionDeclaration,
  LetStatement,
  ParenthesizedExpression,
  Program,
  Statement,
} from "../../../src/ast.js";
import { changesEntries } from "../../../src/dict-operations.js";
import { unwrap } from "../../../src/expression-children.js";
import { listMethod } from "../../../src/list-methods.js";
import type { SourceSpan } from "../../../src/source.js";
import type { CoreFile } from "../../../src/type-inference/core/program.js";

/** #2493's view of `files`: each file's program and the calls it reads, and the maps between view and source. */
export interface OracleView {
  readonly files: readonly { readonly program: Program; readonly calls: number }[];
  readonly calls: number;
  readonly back: ReadonlyMap<SyntaxNode, SyntaxNode>;
  readonly forth: ReadonlyMap<SyntaxNode, SyntaxNode>;
  /** Its units of work (`identitySteps`) but the translations' (a unit per node translated, alike on both sides). */
  readonly steps: number;
}

/** #2493's `identityView`, its loop over the files and its units, without the request's translations. */
export function oracleView(files: readonly CoreFile[]): OracleView {
  const back = new Map<SyntaxNode, SyntaxNode>();
  const forth = new Map<SyntaxNode, SyntaxNode>();
  const names = identityNames(files);
  if (names === null)
    return {
      files: files.map((file) => ({ program: file.program, calls: 0 })),
      calls: 0,
      back,
      forth,
      steps: 0,
    };
  let calls = 0;
  let steps = names.steps;
  const viewedFiles = files.map((file, index) => {
    steps += 1;
    const viewed = viewProgram(file.program, (name) => names.eligible(name, index), back, forth);
    calls += viewed.calls;
    steps += viewed.steps;
    return { program: viewed.program, calls: viewed.calls };
  });
  return { files: viewedFiles, calls, back, forth, steps };
}

/** A node of the syntax: what the translation maps. */
export interface SyntaxNode {
  readonly kind: string;
  readonly span: SourceSpan;
}

/**
 * Whether a call from a file reads a name as its argument: a name the project declares as exactly one function, an
 * identity function, global or of that file; `null` where it declares none, whose scan is charged nothing (so a source
 * without one keeps its work). With the units of its scan: a unit per file, per top-level statement and per function
 * name declared. (A function is declared at a file's top level only: V30 refuses a nested one.)
 */
function identityNames(
  files: readonly CoreFile[],
): { readonly eligible: (name: string, file: number) => boolean; readonly steps: number } | null {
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
  for (const [name, same] of declared) {
    steps += 1;
    const only = same[0];
    if (same.length === 1 && only !== undefined && isIdentity(only.declaration))
      identities.set(name, only);
  }
  if (identities.size === 0) return null;
  return {
    eligible: (name, file) => {
      const only = identities.get(name);
      return only !== undefined && (only.declaration.global || only.file === file);
    },
    steps,
  };
}

/** An identity function: one parameter without a type or a default, no result type, a body of `return` of it. */
function isIdentity(declaration: FunctionDeclaration): boolean {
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

/** A value of the tree as the walk meets it: a node, a list of them, or a plain member's value. */
interface Visit {
  readonly value: unknown;
  readonly holder: unknown;
  readonly shadowed: ReadonlySet<string>;
}

/**
 * A program's view: the program itself where it holds no call the view reads, else a copy of each node on the way to
 * one, each such call a parenthesized expression. Iterative, so a deep program does not deepen the native stack.
 *
 * Its units of work (`identitySteps`), one for each turn of each loop, so the allowance bounds all the work the view
 * does. Functions do not nest (V30 refuses a nested one), so the names a function inherits are none; their copy is
 * charged all the same.
 */
function viewProgram(
  program: Program,
  eligible: (name: string) => boolean,
  back: Map<SyntaxNode, SyntaxNode>,
  forth: Map<SyntaxNode, SyntaxNode>,
): { readonly program: Program; readonly calls: number; readonly steps: number } {
  const order: unknown[] = [];
  const holders = new Map<unknown, unknown>();
  const places = new Set<unknown>();
  const reads = new Set<CallExpression>();
  let steps = 0;
  const stack: Visit[] = [{ value: program, holder: null, shadowed: new Set() }];
  for (let visit = stack.pop(); visit !== undefined; visit = stack.pop()) {
    steps += 1;
    const { value, holder } = visit;
    if (value === null || typeof value !== "object" || holders.has(value)) continue;
    holders.set(value, holder);
    order.push(value);
    let shadowed = visit.shadowed;
    if (isFunction(value)) {
      const own = ownNames(value);
      steps += own.steps + shadowed.size + own.names.length;
      shadowed = new Set([...shadowed, ...own.names]);
    }
    if (isNode(value)) {
      const slots = placeSlots(value, places.has(value));
      steps += slots.steps;
      for (const slot of slots.slots) places.add(slot);
    }
    if (
      isCall(value) &&
      !places.has(value) &&
      readsAsArgument(value, (name) => eligible(name) && !shadowed.has(name))
    )
      reads.add(value);
    for (const [key, child] of Object.entries(value))
      if (key !== "span") stack.push({ value: child, holder: value, shadowed });
  }
  if (reads.size === 0) return { program, calls: 0, steps };
  const changed = new Set<unknown>();
  for (const call of reads)
    for (let at: unknown = call; at !== null && !changed.has(at); at = holders.get(at) ?? null) {
      steps += 1;
      changed.add(at);
    }
  const rebuilt = new Map<unknown, object>();
  for (let at = order.length - 1; at >= 0; at -= 1) {
    const value = order[at];
    steps += 1;
    if (!changed.has(value)) continue;
    if (isCall(value) && reads.has(value)) {
      const parentheses: ParenthesizedExpression = {
        kind: "parenthesizedExpression",
        expression: viewed(rebuilt.get(value.arguments[0]!.value) ?? value.arguments[0]!.value),
        span: value.span,
      };
      back.set(parentheses, value);
      forth.set(value, parentheses);
      rebuilt.set(value, parentheses);
    } else if (Array.isArray(value)) {
      steps += value.length;
      rebuilt.set(
        value,
        value.map((child) => rebuilt.get(child) ?? child),
      );
    } else if (value !== null && typeof value === "object") {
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
  return { program: viewedProgram(rebuilt.get(program)), calls: reads.size, steps };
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

/** Whether a method of `name` changes its receiver: a list's, a set's or a dict's that changes it, or `copyFrom`. */
function changesReceiver(name: string): boolean {
  return listMethod(name)?.changes !== undefined || changesEntries(name) || name === "copyFrom";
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

/**
 * The names a function declares for its body: its parameters, its variables and its loop variables; with the values
 * walked to find them.
 */
function ownNames(declaration: FunctionDeclaration): {
  readonly names: readonly string[];
  readonly steps: number;
} {
  const names = declaration.parameters.map((parameter) => parameter.name.name);
  const stack: unknown[] = [declaration.body];
  let steps = names.length;
  for (let value = stack.pop(); value !== undefined; value = stack.pop()) {
    steps += 1;
    if (value === null || typeof value !== "object") continue;
    if (isLet(value)) names.push(value.name.name);
    if (isFor(value)) {
      names.push(value.variable.name);
      if (value.valueVariable !== null) names.push(value.valueVariable.name);
    }
    for (const [key, child] of Object.entries(value)) if (key !== "span") stack.push(child);
  }
  return { names, steps };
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

function isFor(value: unknown): value is ForStatement {
  return isNode(value) && value.kind === "forStatement";
}

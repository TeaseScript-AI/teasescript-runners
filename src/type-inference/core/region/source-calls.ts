import type {
  Block,
  CallExpression,
  Expression,
  FunctionDeclaration,
  Program,
  Statement,
} from "../../../ast.js";
import {
  expressionParts,
  handlerBlocks,
  nestedStatements,
  statementExpressions,
} from "../../../expression-children.js";
import type { WorkLedger } from "../budget.js";
import { each, some, sorted, steps } from "../charged-iteration.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** Where a source call stands, among the places a regional answer does not take its applications from. */
export type CallWithin = "default" | "loop head" | "block" | null;

/** A call of an author function, as its author wrote it (before the identity view, #2493). */
export interface SourceCall {
  readonly call: CallExpression;
  readonly file: number;
  /** The declaration the call names, by the flow graph's rule: a function of its own file, else a global one. */
  readonly callee: FunctionDeclaration;
  /** Another function's default, a loop's head or a block it stands in, outermost first; `null` elsewhere. */
  readonly within: CallWithin;
  /** The declaration whose parameters or body hold it, or `null` at a file's top level. */
  readonly inside: FunctionDeclaration | null;
}

/** The source's calls of each author function, live, dead and after `exit` alike, and which declarations hold one. */
export interface SourceInventory {
  /** Each top-level function declaration with its file, in project order. */
  readonly declarations: readonly {
    readonly file: number;
    readonly declaration: FunctionDeclaration;
  }[];
  callsOf(declaration: FunctionDeclaration): readonly SourceCall[];
  /** The calls of author functions a declaration's parameters or body hold, in source order. */
  callsIn(declaration: FunctionDeclaration): readonly SourceCall[];
  /** The calls of author functions at a file's top level, outside every declaration, in source order. */
  rootCalls(file: number): readonly SourceCall[];
}

interface Walk {
  readonly file: number;
  readonly within: CallWithin;
  readonly inside: FunctionDeclaration | null;
}

/**
 * The inventory of the source's calls (#2768): one walk of every file, a unit of `regionSteps` a node, into defaults,
 * blocks, loop heads, code after `exit` and each expression's operands as the root's flow walk takes them
 * (`expressionParts`). A call resolves as the flow graph resolves it (`resolveCalls`): its own file's, else a global.
 */
export function sourceInventory(programs: readonly Program[], work: WorkLedger): SourceInventory {
  work.charge(STEPS);
  const own = new Map<string, FunctionDeclaration>();
  const global = new Map<string, FunctionDeclaration>();
  const declarations: { file: number; declaration: FunctionDeclaration }[] = [];
  for (const [file, program] of each(work, STEPS, programs.entries()))
    for (const statement of each(work, STEPS, program.statements)) {
      if (statement.kind !== "functionDeclaration") continue;
      declarations.push({ file, declaration: statement });
      own.set(`${file}:${statement.name.name}`, statement);
      if (statement.global && !global.has(statement.name.name))
        global.set(statement.name.name, statement);
    }
  const calls = new Map<FunctionDeclaration, SourceCall[]>();
  const holding = new Map<FunctionDeclaration, SourceCall[]>();
  const rooted: SourceCall[][] = [];
  // (a statement or an expression to visit, with where it stands)
  const pending: (
    | { readonly statement: Statement; readonly at: Walk }
    | { readonly expression: Expression; readonly at: Walk }
  )[] = [];
  const statements = (list: readonly Statement[], at: Walk): void => {
    work.charge(STEPS);
    for (const statement of each(work, STEPS, list)) pending.push({ statement, at });
  };
  const blocks = (list: readonly Block[], at: Walk): void => {
    work.charge(STEPS);
    for (const block of each(work, STEPS, list))
      statements(block.statements, { ...at, within: at.within ?? "block" });
  };
  for (const [file, program] of each(work, STEPS, programs.entries()))
    statements(program.statements, { file, within: null, inside: null });
  for (const _ of steps(work, STEPS, () => pending.length > 0)) {
    const next = pending.pop()!;
    const at = next.at;
    if ("statement" in next) {
      const statement = next.statement;
      if (statement.kind === "functionDeclaration") {
        const inside = { ...at, inside: statement };
        for (const parameter of each(work, STEPS, statement.parameters))
          if (parameter.defaultValue !== null)
            pending.push({
              expression: parameter.defaultValue,
              at: { ...inside, within: at.within ?? "default" },
            });
        statements(statement.body.statements, inside);
        continue;
      }
      const head = loopHead(work, statement);
      for (const expression of each(work, STEPS, statementExpressions(statement)))
        pending.push({
          expression,
          at: expression === head ? { ...at, within: at.within ?? "loop head" } : at,
        });
      statements(nestedStatements(statement), at);
      blocks(handlerBlocks(statement), at);
      continue;
    }
    const expression = next.expression;
    if (expression.kind === "callExpression") {
      const name = expression.callee.kind === "identifier" ? expression.callee.name : null;
      const callee =
        name === null ? undefined : (own.get(`${at.file}:${name}`) ?? global.get(name));
      if (callee !== undefined) {
        const call = {
          call: expression,
          file: at.file,
          callee,
          within: at.within,
          inside: at.inside,
        };
        const list = calls.get(callee);
        if (list === undefined) calls.set(callee, [call]);
        else list.push(call);
        if (at.inside !== null) {
          const held = holding.get(at.inside);
          if (held === undefined) holding.set(at.inside, [call]);
          else held.push(call);
        } else (rooted[at.file] ??= []).push(call);
      }
    }
    // (the operands the root's flow walk takes, `flow-graph/expressions.ts`: a say's, a button's and an ask's too)
    for (const child of each(work, STEPS, expressionParts(expression)))
      pending.push({ expression: child, at });
    blocks(handlerBlocks(expression), at);
  }
  for (const byCallee of each(work, STEPS, [calls, holding]))
    for (const list of each(work, STEPS, byCallee.values()))
      sorted(
        work,
        STEPS,
        list,
        (a, b) => a.file - b.file || a.call.span.start.offset - b.call.span.start.offset,
      );
  // (a file's top-level calls in source order: the stack walk meets top-level statements last first, so the list is
  // reversed and checked, and sorted only if it is not yet in order)
  for (const [file, list] of each(work, STEPS, rooted.entries())) {
    if (list === undefined) continue;
    const ordered: SourceCall[] = [];
    let left = list.length;
    for (const _ of steps(work, STEPS, () => left > 0)) {
      left -= 1;
      ordered.push(list[left]!);
    }
    if (
      some(
        work,
        STEPS,
        ordered.entries(),
        ([i, call]) =>
          i > 0 && call.call.span.start.offset < ordered[i - 1]!.call.span.start.offset,
      )
    )
      sorted(work, STEPS, ordered, (a, b) => a.call.span.start.offset - b.call.span.start.offset);
    rooted[file] = ordered;
  }
  return {
    declarations,
    callsOf: (declaration) => {
      work.charge(STEPS);
      return calls.get(declaration) ?? [];
    },
    callsIn: (declaration) => {
      work.charge(STEPS);
      return holding.get(declaration) ?? [];
    },
    rootCalls: (file) => {
      work.charge(STEPS);
      return rooted[file] ?? [];
    },
  };
}

/** The expression a loop evaluates at its head: a `while`'s condition, a `repeat`'s count, a `for`'s iterable. */
function loopHead(work: WorkLedger, statement: Statement): Expression | null {
  work.charge(STEPS);
  if (statement.kind === "whileStatement") return statement.condition;
  if (statement.kind === "repeatStatement") return statement.count;
  if (statement.kind === "forStatement") return statement.iterable;
  return null;
}

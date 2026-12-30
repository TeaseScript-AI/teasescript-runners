// The source warnings that follow from the solved reachability: a `while true` or a `goto` loop with no way out
// (TSV058), and each run of statements that never runs (TSV065, TSV066).

import type { Block, CallExpression, Expression, Program, Statement } from "./ast.js";
import { isAskImageCall, isTakePhotoCall } from "./capture-call.js";
import { compileChild, runCompileTask, type CompileTask } from "./compile-continuation.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import {
  expressionParts,
  handlerBlocks,
  nestedStatements,
  statementExpressions,
  unwrap,
} from "./expression-children.js";
import { CORE_RUNTIME_BUILTINS, PLATFORM_STANDARD_LIBRARY_PRELUDE } from "./language-facts.js";
import { createSourceSpan, type SourceSpan } from "./source.js";
import type { DeadWays } from "./way-facts.js";

/** The advice for a loop with no way out. A `break` is an error in a loop of `label` and `goto` (TSV008). */
function noWayOutMessage(loop: "while" | "goto"): string {
  const fix =
    loop === "while"
      ? "Add a condition with 'break' to leave the loop, or use 'exit' to finish the session."
      : "To leave the loop, add a condition with a 'goto' to a label outside it. To finish the session, add a condition with 'exit'.";
  return `If this loop starts, it has no way to stop. ${fix}`;
}

/**
 * Warns about each loop with no way out once it starts (#578): a `while true`, and a top-level `goto` back to an
 * earlier label of its file. V30 §30 names the ways out; which calls are one, `callMayLeave` says. A timer, media or
 * permanent button block may run during any loop, so one with a way out that can run silences all; a loop that cannot
 * run is not reported. Gives each file's warnings, and the loops.
 */
export function closedLoops(
  programs: readonly Program[],
  runs: (statement: Statement) => boolean | null,
  ways: DeadWays,
): { diagnostics: Diagnostic[][]; closed: ReadonlySet<Statement> } {
  let blockExits = false;
  const loops: { readonly file: number; readonly loop: EndlessLoop }[] = [];
  const closed = programs.map((): Statement[] => []);
  /** Walks a top-level statement and returns whether it has a way out that can run. */
  const walk = (file: number, root: Statement): boolean => {
    let found = false;
    const work: ExitWork[] = [{ statement: root, loop: null, handler: false }];
    const enter = (
      statements: readonly Statement[],
      loop: EndlessLoop | null,
      handler: boolean,
    ): void => {
      for (let index = statements.length - 1; index >= 0; index -= 1)
        work.push({ statement: statements[index]!, loop, handler });
    };
    const wayOut = (loop: EndlessLoop | null, handler: boolean): void => {
      found = true;
      blockExits ||= handler;
      // A way out of an inner loop is one of the loops around it too.
      for (let node = loop; node !== null && !node.exits; node = node.parent) node.exits = true;
    };
    while (work.length > 0) {
      const item = work.pop()!;
      const { loop, handler } = item;
      if ("statement" in item && runs(item.statement) === false) continue;
      // A timer, media, or button block runs later, outside the loop that starts it.
      for (const block of handlerBlocks("expression" in item ? item.expression : item.statement))
        enter(block.statements, null, true);
      if ("expression" in item) {
        const expression = item.expression;
        if (expression.kind === "callExpression" && callMayLeave(expression)) wayOut(loop, handler);
        // The right side of an `and`, `or`, or `otherwise` that never runs has no way out.
        const skipped =
          expression.kind === "binaryExpression" && ways.skipsRight(file, expression.span)
            ? expression.right
            : null;
        for (const part of expressionParts(expression))
          if (part !== skipped) work.push({ expression: part, loop, handler });
        continue;
      }
      const statement = item.statement;
      if (LOOP_EXITS.has(statement.kind)) wayOut(loop, handler);
      if (statement.kind === "functionDeclaration") {
        enter(statement.body.statements, null, false);
        for (const parameter of statement.parameters)
          if (parameter.defaultValue !== null)
            work.push({ expression: parameter.defaultValue, loop: null, handler: false });
        continue;
      }
      let inner = loop;
      if (isWhileTrue(statement)) {
        inner = { statement, parent: loop, exits: false };
        loops.push({ file, loop: inner });
      }
      enter(nestedStatements(statement), inner, handler);
      for (const expression of statementExpressions(statement))
        work.push({ expression, loop, handler });
    }
    return found;
  };
  for (const [file, program] of programs.entries()) {
    // The number of top-level statements with a way out before each label.
    const labels = new Map<string, number>();
    let count = 0;
    for (const statement of program.statements) {
      if (statement.kind === "labelStatement") labels.set(statement.name.name, count);
      else if (
        statement.kind === "gotoStatement" &&
        statement.target.kind === "labelTarget" &&
        labels.get(statement.target.label.name) === count &&
        runs(statement) !== false
      )
        closed[file]!.push(statement);
      // A function runs where it is called, and a call is a way out.
      if (walk(file, statement) && statement.kind !== "functionDeclaration") count += 1;
    }
  }
  if (blockExits) return { diagnostics: programs.map(() => []), closed: new Set() };
  for (const { file, loop } of loops) if (!loop.exits) closed[file]!.push(loop.statement);
  return {
    diagnostics: closed.map((statements) =>
      statements.map((statement) =>
        createDiagnostic(
          DiagnosticSeverity.Warning,
          "TSV058",
          noWayOutMessage(statement.kind === "whileStatement" ? "while" : "goto"),
          statement.kind === "whileStatement"
            ? createSourceSpan(statement.span.start, statement.condition.span.end)
            : statement.span,
        ),
      ),
    ),
    closed: new Set(closed.flat()),
  };
}

/** The statements that leave a loop or the session, or may: one of them is a way out of the loop it stands in. */
const LOOP_EXITS: ReadonlySet<Statement["kind"]> = new Set([
  "breakStatement",
  "returnStatement",
  "endStatement",
  "exitStatement",
  "gotoStatement",
  "callFileStatement",
]);

/** Whether a call of each Standard Library function can end the session (V30 §30). */
const PRELUDE_MAY_LEAVE: Readonly<
  Record<(typeof PLATFORM_STANDARD_LIBRARY_PRELUDE)[number], boolean>
> = { escapeMarkup: false };

/** The engine's own functions and those of the Standard Library that only compute a value. */
const COMPUTING_FUNCTIONS: ReadonlySet<string> = new Set<string>([
  ...CORE_RUNTIME_BUILTINS,
  ...PLATFORM_STANDARD_LIBRARY_PRELUDE.filter((name) => !PRELUDE_MAY_LEAVE[name]),
]);

/**
 * Whether a call may leave the loop it stands in: `askImage(...)`, `takePhoto()` and a function that only computes
 * cannot, nor can a method, which is always the engine's own, since no value holds a function (TSV028). The calls in its
 * receiver and arguments are asked apart.
 */
function callMayLeave(call: CallExpression): boolean {
  if (isAskImageCall(call) || isTakePhotoCall(call)) return false;
  const callee = unwrap(call.callee);
  if (callee.kind === "propertyAccessExpression") return false;
  return !(callee.kind === "identifier" && COMPUTING_FUNCTIONS.has(callee.name));
}

/** A `while true` loop, and whether its body has a way out. */
interface EndlessLoop {
  readonly statement: Extract<Statement, { kind: "whileStatement" }>;
  readonly parent: EndlessLoop | null;
  exits: boolean;
}

/** A node to walk, with the innermost `while true` around it and whether it stands in a handler block. */
type ExitWork = { readonly loop: EndlessLoop | null; readonly handler: boolean } & (
  { readonly statement: Statement } | { readonly expression: Expression }
);

/** Whether a statement is `while true`, with or without parentheses. */
function isWhileTrue(
  statement: Statement,
): statement is Extract<Statement, { kind: "whileStatement" }> {
  if (statement.kind !== "whileStatement") return false;
  const condition = unwrap(statement.condition);
  return condition.kind === "booleanLiteral" && condition.value;
}

type IfStatement = Extract<Statement, { kind: "ifStatement" }>;
type SwitchStatement = Extract<Statement, { kind: "switchStatement" }>;
type LoopStatement = Extract<
  Statement,
  { kind: "whileStatement" | "repeatStatement" | "forStatement" }
>;

/** A list of statements to walk, what runs it, and whether it is of the file's top level. */
interface Work {
  readonly statements: readonly Statement[];
  readonly owner: Owner;
  readonly top: boolean;
}

/** What runs a list of statements: its function, block, or file, or one way through a statement. */
type Owner =
  | { readonly kind: "region" }
  | { readonly kind: "then" | "else"; readonly statement: IfStatement }
  | { readonly kind: "case"; readonly statement: SwitchStatement; readonly index: number }
  | { readonly kind: "default"; readonly statement: SwitchStatement }
  | { readonly kind: "body"; readonly statement: LoopStatement };

/**
 * Why a run of statements never runs, and what to do about it; `after` when it follows a statement that never
 * continues, rather than standing in a way that never runs.
 */
interface Reason {
  readonly because: string;
  readonly fix: string;
  readonly after: boolean;
}

/**
 * Each run of statements that never run in a file, reported once on its first statement (V30 §30): TSV066 for an
 * `exit`, else TSV065. One problem gets one code: no run is reported where TSV046 reports its case or its loop's count
 * or range, after a loop TSV058 reports, in a function no call that can run reaches, or in a block no code that can run
 * creates.
 */
export class UnreachableCode {
  public constructor(
    private readonly runs: (statement: Statement) => boolean | null,
    private readonly regionRuns: (statements: readonly Statement[]) => boolean | null,
    private readonly closed: ReadonlySet<Statement>,
    /** Where the file's TSV046 warnings stand, by start. */
    private readonly constantTests: readonly SourceSpan[],
    /** Whether something starts the file; else a warning on the file already says that its top level never runs. */
    private readonly started: boolean,
    private readonly diagnostics: Diagnostic[],
    /** What each test that a TSV081 warning says never finds its name always answers. */
    private readonly missing: ReadonlyMap<Expression, boolean>,
  ) {}

  public report(program: Program): void {
    const work: Work[] = [{ statements: program.statements, owner: { kind: "region" }, top: true }];
    for (let item = work.pop(); item !== undefined; item = work.pop()) {
      const { statements, owner, top } = item;
      // The last statement before, since the start of the list or a label, that can run, and that label.
      let previous: Statement | null = null;
      let label: Extract<Statement, { kind: "labelStatement" }> | null = null;
      let inRun = false;
      for (const statement of statements) {
        if (statement.kind === "labelStatement") {
          previous = null;
          label = statement;
          inRun = false;
          continue;
        }
        if (statement.kind === "functionDeclaration") {
          this.#region(statement.body, work);
          continue;
        }
        const runs = this.runs(statement);
        if (runs === null) continue;
        if (runs) {
          previous = statement;
          label = null;
          inRun = false;
          for (const [list, way] of ownedLists(statement))
            work.push({ statements: list, owner: way, top });
          for (const block of createdBlocks(statement)) this.#region(block, work);
          continue;
        }
        if (inRun || (top && !this.started)) continue;
        inRun = true;
        const reason =
          previous !== null
            ? this.#afterReason(previous)
            : label !== null
              ? {
                  // A file starts at its top, so only the code before a label or a goto leads to it (V30 §26).
                  because: `no goto leads to label '${label.name.name}' on line ${label.span.start.line + 1}, and the code before it never continues there`,
                  fix: "Remove it, or add a goto to the label.",
                  after: false,
                }
              : this.#branchReason(owner);
        if (reason === null) continue;
        this.diagnostics.push(
          statement.kind === "exitStatement"
            ? createDiagnostic(
                DiagnosticSeverity.Warning,
                "TSV066",
                `This exit never runs, because ${reason.because}. ${reason.after ? "Remove it, or move it to where the session should finish." : reason.fix}`,
                statement.span,
              )
            : createDiagnostic(
                DiagnosticSeverity.Warning,
                "TSV065",
                `This code never runs, because ${reason.because}. ${reason.fix}`,
                statement.span,
              ),
        );
      }
    }
  }

  /** Walks the statements of a function or block, unless nothing that can run reaches it. */
  #region(block: Block, work: Work[]): void {
    if (this.regionRuns(block.statements) !== false)
      work.push({ statements: block.statements, owner: { kind: "region" }, top: false });
  }

  /** Why the statements after `previous`, which can run but never continues, never run. */
  #afterReason(previous: Statement): Reason | null {
    // TSV058 already reports the loop that never ends.
    if (this.closed.has(previous)) return null;
    if (
      previous.kind === "ifStatement" &&
      previous.elseBlock === null &&
      this.#missingDecides(previous.condition) === true
    )
      return null;
    const line = previous.span.start.line + 1;
    const keyword = KEYWORDS[previous.kind];
    const leaving = LEAVES[previous.kind];
    if (keyword !== undefined && leaving !== undefined)
      return {
        because: `the '${keyword}' on line ${line} always ${leaving} first`,
        fix: `Remove it, or move it before the '${keyword}'.`,
        after: true,
      };
    if (keyword === undefined)
      return {
        because: `no way through line ${line} continues after it`,
        fix: "Remove it.",
        after: true,
      };
    return {
      because: `no way through the '${keyword}' on line ${line} continues after it`,
      fix:
        previous.kind === "ifStatement" || previous.kind === "switchStatement"
          ? `Remove it, or move it into the branch of the '${keyword}' that should run it.`
          : "Remove it, or add a 'break' where the loop should end.",
      after: true,
    };
  }

  /**
   * Why the statements of a way through `owner` never run, or `null` when a TSV046 warning, or a TSV081 warning at the
   * test that decides the condition, already says so.
   */
  #branchReason(owner: Owner): Reason | null {
    switch (owner.kind) {
      case "region":
        return null;
      case "then":
      case "else": {
        const condition = owner.statement.condition;
        if (this.#missingDecides(condition) === (owner.kind === "else")) return null;
        return {
          because: `the condition on line ${condition.span.start.line + 1} is ${owner.kind === "then" ? "never true" : "always true"}`,
          fix: "Remove it, or change the condition.",
          after: false,
        };
      }
      case "case": {
        const switchCase = owner.statement.cases[owner.index]!;
        const values =
          switchCase.typeTest?.span ??
          createSourceSpan(switchCase.values[0]!.span.start, switchCase.values.at(-1)!.span.end);
        if (this.#hasConstantTest(values)) return null;
        return {
          because: `no value reaches the case on line ${values.start.line + 1}`,
          fix: "Remove it, or change the case.",
          after: false,
        };
      }
      case "default":
        return {
          because: `the cases of the 'switch' on line ${owner.statement.span.start.line + 1} take every value`,
          fix: "Remove the 'default', or change the cases.",
          after: false,
        };
      case "body": {
        const loop = owner.statement;
        if (
          loop.kind !== "whileStatement" &&
          this.#hasConstantTest((loop.kind === "repeatStatement" ? loop.count : loop.iterable).span)
        )
          return null;
        const line = loop.span.start.line + 1;
        if (loop.kind === "whileStatement" && this.#missingDecides(loop.condition) === false)
          return null;
        if (loop.kind === "whileStatement")
          return {
            because: `the condition on line ${line} is never true`,
            fix: "Remove it, or change the condition.",
            after: false,
          };
        return {
          because: `the '${KEYWORDS[loop.kind]!}' on line ${line} runs its body no time`,
          fix:
            loop.kind === "repeatStatement"
              ? "Remove it, or change the count."
              : "Remove it, or change what the loop goes through.",
          after: false,
        };
      }
    }
  }

  /** What the tests of missing names alone make of a condition, or `null` where another part has a say in it. */
  #missingDecides(condition: Expression): boolean | null {
    return this.missing.size === 0 ? null : runCompileTask(decided(condition, this.missing));
  }

  /** Whether a TSV046 warning stands inside `span`: expressions nest, so the first one that starts in it lies in it. */
  #hasConstantTest(span: SourceSpan): boolean {
    const test = this.constantTests[this.#firstTestFrom(span)];
    return test !== undefined && test.start.offset < span.end.offset;
  }

  /** The index of the first TSV046 warning that starts at `span` or after it. */
  #firstTestFrom(span: SourceSpan): number {
    const tests = this.constantTests;
    let low = 0;
    let high = tests.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (tests[middle]!.start.offset < span.start.offset) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}

/** What `answers` alone make of `condition`, with every other test unknown (`null`). */
function* decided(
  condition: Expression,
  answers: ReadonlyMap<Expression, boolean>,
): CompileTask<boolean | null> {
  const node = unwrap(condition);
  const answer = answers.get(node);
  if (answer !== undefined) return answer;
  if (node.kind === "unaryExpression" && node.operator === "not") {
    const operand = yield* compileChild(decided(node.operand, answers));
    return operand === null ? null : !operand;
  }
  if (node.kind !== "binaryExpression" || (node.operator !== "and" && node.operator !== "or"))
    return null;
  const left = yield* compileChild(decided(node.left, answers));
  const right = yield* compileChild(decided(node.right, answers));
  const either = node.operator === "or";
  if (left === either || right === either) return either;
  return left === null || right === null ? null : !either;
}

/** The keyword that starts a statement, for a message that names it. */
const KEYWORDS: Partial<Record<Statement["kind"], string>> = {
  exitStatement: "exit",
  endStatement: "end",
  gotoStatement: "goto",
  returnStatement: "return",
  breakStatement: "break",
  continueStatement: "continue",
  ifStatement: "if",
  switchStatement: "switch",
  whileStatement: "while",
  repeatStatement: "repeat",
  forStatement: "for",
};

/** What a statement that never continues does instead. */
const LEAVES: Partial<Record<Statement["kind"], string>> = {
  exitStatement: "ends the session",
  endStatement: "ends the file",
  gotoStatement: "jumps away",
  returnStatement: "leaves the function",
  breakStatement: "leaves the loop",
  continueStatement: "starts the next round of the loop",
};

/** The lists of statements that run as part of a statement, each with the way through it that runs it. */
function ownedLists(statement: Statement): readonly (readonly [readonly Statement[], Owner])[] {
  switch (statement.kind) {
    case "ifStatement": {
      const { elseBlock } = statement;
      const lists: (readonly [readonly Statement[], Owner])[] = [
        [statement.thenBlock.statements, { kind: "then", statement }],
      ];
      if (elseBlock !== null)
        lists.push([
          elseBlock.kind === "ifStatement" ? [elseBlock] : elseBlock.statements,
          { kind: "else", statement },
        ]);
      return lists;
    }
    case "switchStatement": {
      const lists: (readonly [readonly Statement[], Owner])[] = statement.cases.map(
        (switchCase, index) => [switchCase.body.statements, { kind: "case", statement, index }],
      );
      if (statement.defaultBlock !== null)
        lists.push([statement.defaultBlock.statements, { kind: "default", statement }]);
      return lists;
    }
    case "whileStatement":
    case "repeatStatement":
    case "forStatement":
      return [[statement.body.statements, { kind: "body", statement }]];
    default: {
      const nested = nestedStatements(statement);
      return nested.length === 0 ? [] : [[nested, { kind: "region" }]];
    }
  }
}

/** The timer, media, and button blocks that a statement creates itself, also in its expressions. */
function createdBlocks(statement: Statement): readonly Block[] {
  const blocks = [...handlerBlocks(statement)];
  const work = [...statementExpressions(statement)];
  for (let expression = work.pop(); expression !== undefined; expression = work.pop()) {
    for (const block of handlerBlocks(expression)) blocks.push(block);
    for (const part of expressionParts(expression)) work.push(part);
  }
  return blocks;
}

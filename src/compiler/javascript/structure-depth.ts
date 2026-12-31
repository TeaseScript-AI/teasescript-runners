import {
  expressionPlanChildren,
  lazyDefaultArgumentIndex,
} from "../../plan/expression-children.js";
import { instructionExpressions } from "../../plan/instruction-expressions.js";
import type {
  BinaryExpressionPlan,
  CompiledFunctionDefinition,
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  PlanFile,
  StorageLoadExpressionPlan,
} from "../../plan/model.js";
import { type Construct, planStructure } from "../../plan/structure.js";

/**
 * The deepest nesting the generated module may hold, in levels: a construct (a chain of `if`s is one `if`) or an
 * expression's block. The compile refuses a plan past it (`depthRefusal`); the emitter only checks that it never writes
 * deeper (`checkWithinBound`). What a level emits and why 64, against the parse depths measured: the generator's README,
 * "Nesting deeper than `STRUCTURE_DEPTH`"; `docs/RESOURCE-LIMITS.md`, `compiler.generator-structure-depth`.
 */
export const STRUCTURE_DEPTH = 64;

/**
 * The deepest nesting of tested paths' own code: a path's block, inside a key of another path, and the `if` past the
 * rest of a path (`TestedPath`), inside another. Counted apart from `STRUCTURE_DEPTH`, so that what a test needs takes
 * no level from the author; the two bounds together stay below the parse depths measured.
 */
const TEST_DEPTH = 64;

export type IfConstruct = Extract<Construct, { kind: "if" }>;

/** The depth each region's code starts at: the generated module writes each region as a function of its own. */
export const REGION_DEPTH = 0;

/** A region's range of instructions, written from `start` at depth 0. */
export interface RegionRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The ranges of a file's root region: from its start and, where the startup ends before it, from its entry, which a
 * session enters after the startup.
 */
export function rootRanges(file: PlanFile): readonly RegionRange[] {
  return ranges(
    [...new Set([file.startInstruction, file.entryInstruction])],
    file.rootEndInstruction,
  );
}

/** The range of an author function's or a block's region, entered at its entry. */
export function functionRanges(definition: CompiledFunctionDefinition): readonly RegionRange[] {
  return ranges([definition.entryInstruction], definition.endInstruction);
}

function ranges(from: readonly number[], end: number): readonly RegionRange[] {
  return from.map((start, index) => ({ start, end: from[index + 1] ?? end }));
}

/**
 * The `if` that is the whole false way of the plan's `if` `construct`, the next link of a chain, or `null`: a source
 * `else if` or a `switch`'s next arm, unless the way holds more, such as its condition's preparation (a call) or the
 * cleanup of `construct`'s. A chain nests as one `if`.
 */
export function chained(construct: IfConstruct): IfConstruct | null {
  const way = construct.whenFalse;
  return way?.length === 1 && way[0]!.kind === "if" ? way[0]! : null;
}

/** The links of the chain that `construct` starts, itself first. */
export function chainOf(construct: IfConstruct): readonly IfConstruct[] {
  const chain = [construct];
  for (let next = chained(construct); next !== null; next = chained(next)) chain.push(next);
  return chain;
}

/** The depths of a construct that stands in `depth` constructs. */
export interface ConstructLevels {
  /** Its own level, which the bound limits: the depth of its ways, head, body or default's instructions. */
  readonly inner: number;
  /**
   * The depth of the expressions of its instruction `at` (each link's condition for a chain): a `while`'s condition
   * is evaluated inside its loop, an `if`'s and a `repeat`'s or `for`'s expression before it.
   */
  readonly condition: number;
  /** Whether it is the `if` past the rest of a tested path, which counts toward `TEST_DEPTH` alone. */
  readonly ofTest: boolean;
}

export function constructLevels(
  construct: Exclude<Construct, { kind: "run" }>,
  instructions: readonly Instruction[],
  depth: number,
): ConstructLevels {
  const start = construct.kind === "loop" ? instructions[construct.at] : undefined;
  const inside = start?.kind === "loopStart" && start.loopKind === "while";
  const ofTest = construct.kind === "if" && leavesTest(instructions, construct.at);
  return { inner: ofTest ? depth : depth + 1, condition: inside ? depth + 1 : depth, ofTest };
}

/** Whether the `jumpIfFalse` at `at` leaves a tested path that so far found nothing. */
function leavesTest(instructions: readonly Instruction[], at: number): boolean {
  const jump = instructions[at];
  const before = instructions[at - 1];
  return (
    jump?.kind === "jumpIfFalse" &&
    before?.kind === "prepareReference" &&
    before.reached !== undefined
  );
}

/**
 * Whether the operand on `side` of an `and`, `or` or `otherwise` shares its block: an operation of the same operator
 * without a fallback check does, unless it is the fallback of a checked `otherwise`, whose check must follow every way
 * out of it. Any other `and`, `or` or `otherwise` operand opens a block of its own.
 */
export function sharesBlock(parent: BinaryExpressionPlan, side: "left" | "right"): boolean {
  const operand = parent[side];
  return (
    operand.kind === "binary" &&
    operand.operator === parent.operator &&
    operand.fallbackCheck === undefined &&
    (side === "left" || parent.fallbackCheck === undefined)
  );
}

/** Whether `expression` is an `and`, `or` or `otherwise`, which is written in a block (`sharesBlock`). */
export function isBlockOperation(expression: BinaryExpressionPlan): boolean {
  return (
    expression.operator === "and" ||
    expression.operator === "or" ||
    expression.operator === "otherwise"
  );
}

/** The default a `load` evaluates only when owed, in a block of its own, or `null`. */
export function loadDefaultBlock(load: StorageLoadExpressionPlan): ExpressionPlan | null {
  return load.default;
}

/**
 * The emitter's check of a level it writes: past the bound, the emitter opened a level the compile's `depthRefusal`
 * did not count, a defect.
 */
export function checkWithinBound(level: number, instruction: number): void {
  if (level > STRUCTURE_DEPTH)
    throw new Error(
      `Instruction ${instruction} stands ${level} levels deep, past STRUCTURE_DEPTH, which the compile's measure did not count.`,
    );
}

type Task =
  | {
      readonly kind: "construct";
      readonly construct: Construct;
      readonly depth: number;
      readonly tests: number;
    }
  | {
      readonly kind: "expressions";
      readonly index: number;
      readonly depth: number;
      readonly tests: number;
    };

/**
 * The first instruction, in plan order of regions (files, author functions, blocks) and then of their code, whose
 * construct or expression block stands deeper than `STRUCTURE_DEPTH`, or a test's code deeper than `TEST_DEPTH`, or
 * `null`. Walked with explicit stacks.
 */
export function depthRefusal(plan: InstructionPlan): number | null {
  const regions = [
    ...plan.files.map(rootRanges),
    ...plan.functions.filter(({ handler }) => handler === null).map(functionRanges),
    ...plan.functions.filter(({ handler }) => handler !== null).map(functionRanges),
  ];
  for (const region of regions)
    for (const range of region) {
      const found = regionRefusal(plan, planStructure(plan.instructions, range));
      if (found !== null) return found;
    }
  return null;
}

function regionRefusal(
  { instructions, fixed }: InstructionPlan,
  constructs: readonly Construct[],
): number | null {
  const tasks: Task[] = [];
  const sequence = (list: readonly Construct[], depth: number, tests: number): void => {
    for (let index = list.length - 1; index >= 0; index -= 1)
      tasks.push({ kind: "construct", construct: list[index]!, depth, tests });
  };
  sequence(constructs, REGION_DEPTH, 0);
  while (tasks.length > 0) {
    const task = tasks.pop()!;
    if (task.kind === "expressions") {
      const roots = instructionExpressions(instructions[task.index]!);
      const tooDeep = roots.some((root) => {
        const most = expressionBlocks(root, fixed);
        return task.depth + most.blocks > STRUCTURE_DEPTH || task.tests + most.tests > TEST_DEPTH;
      });
      if (tooDeep) return task.index;
      continue;
    }
    const { construct, depth } = task;
    if (construct.kind === "run") {
      for (let index = construct.to - 1; index >= construct.from; index -= 1)
        tasks.push({ kind: "expressions", index, depth, tests: task.tests });
      continue;
    }
    const { inner, condition, ofTest } = constructLevels(construct, instructions, depth);
    const tests = ofTest ? task.tests + 1 : task.tests;
    if (inner > STRUCTURE_DEPTH || tests > TEST_DEPTH) return construct.from;
    if (construct.kind === "default" || construct.kind === "scope")
      sequence(construct.body, inner, tests);
    else if (construct.kind === "if") {
      const chain = chainOf(construct);
      const last = chain.at(-1)!;
      if (last.whenFalse !== null) sequence(last.whenFalse, inner, tests);
      for (let link = chain.length - 1; link >= 0; link -= 1) {
        sequence(chain[link]!.whenTrue, inner, tests);
        tasks.push({ kind: "expressions", index: chain[link]!.at, depth: condition, tests });
      }
    } else {
      // A `while`'s head runs before its condition, a `repeat`'s or `for`'s expression before its body.
      sequence(construct.body, inner, tests);
      tasks.push({ kind: "expressions", index: construct.at, depth: condition, tests });
      sequence(construct.head, inner, tests);
    }
  }
  return null;
}

interface Blocks {
  readonly blocks: number;
  readonly tests: number;
}

/** `expressionBlocks` of each fixed value, once however many uses it has. */
const fixedBlocks = new WeakMap<ExpressionPlan, Blocks>();

/**
 * The most blocks the emitter opens on one path of `root`'s tree (`ExpressionWalk.openBlock`), and, apart, the most of
 * tested paths (`ExpressionWalk.openTest`). A fixed value's stand in its own function, and count here as if they stood
 * where it is used, so that a plan is refused at a use, and as the same data written out there would be.
 */
function expressionBlocks(root: ExpressionPlan, fixed: InstructionPlan["fixed"]): Blocks {
  let most = 0;
  let mostTests = 0;
  // `blocks`, `tests`: those open around the expression; `shared`: whether it is written in its parent's
  // (`sharesBlock`).
  const pending: {
    readonly expression: ExpressionPlan;
    readonly blocks: number;
    readonly tests: number;
    readonly shared: boolean;
  }[] = [{ expression: root, blocks: 0, tests: 0, shared: false }];
  while (pending.length > 0) {
    const { expression, blocks, tests, shared } = pending.pop()!;
    switch (expression.kind) {
      case "binary": {
        if (!isBlockOperation(expression)) break;
        const inside = shared ? blocks : blocks + 1;
        most = Math.max(most, inside);
        for (const side of ["left", "right"] as const)
          pending.push({
            expression: expression[side],
            blocks: inside,
            tests,
            shared: sharesBlock(expression, side),
          });
        continue;
      }
      case "call": {
        const lazy = lazyDefaultArgumentIndex(expression);
        if (lazy !== -1) most = Math.max(most, blocks + 1);
        pending.push({ expression: expression.callee, blocks, tests, shared: false });
        for (const [at, argument] of expression.arguments.entries())
          pending.push({
            expression: argument.value,
            blocks: at === lazy ? blocks + 1 : blocks,
            tests,
            shared: false,
          });
        continue;
      }
      case "storageLoad": {
        const loadDefault = loadDefaultBlock(expression);
        if (loadDefault === null) break;
        most = Math.max(most, blocks + 1);
        pending.push(
          { expression: expression.key, blocks, tests, shared: false },
          { expression: loadDefault, blocks: blocks + 1, tests, shared: false },
        );
        continue;
      }
      case "testedPath": {
        const inside = tests + 1;
        mostTests = Math.max(mostTests, inside);
        pending.push({ expression: expression.value, blocks, tests: inside, shared: false });
        continue;
      }
      case "fixed": {
        const { value } = fixed[expression.index]!;
        let inside = fixedBlocks.get(value);
        // (a value refers only to values before it, and an enum's data at most to its entries')
        if (inside === undefined) fixedBlocks.set(value, (inside = expressionBlocks(value, fixed)));
        most = Math.max(most, blocks + inside.blocks);
        mostTests = Math.max(mostTests, tests + inside.tests);
        continue;
      }
      case "typeTest":
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "identifier":
      case "debugMode":
      case "playerProfileField":
      case "temporary":
      case "preparedReference":
      case "list":
      case "set":
      case "object":
      case "dict":
      case "group":
      case "template":
      case "property":
      case "index":
      case "unary":
      case "unit":
      case "angleUnit":
      case "range":
      case "tagQuery":
        break;
      default:
        expression satisfies never;
    }
    for (const child of expressionPlanChildren(expression))
      pending.push({ expression: child, blocks, tests, shared: false });
  }
  return { blocks: most, tests: mostTests };
}

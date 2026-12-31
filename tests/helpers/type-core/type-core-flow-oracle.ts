import assert from "node:assert/strict";

import type { Expression, Identifier, Statement, SwitchStatement } from "../../../src/ast.js";
import { isAskImageCall } from "../../../src/capture-call.js";
import { CORE_RUNTIME_BUILTINS } from "../../../src/compiler.js";
import { compileStableProject, type LoweringTrace } from "../../../src/compiler/compile-program.js";
import type { ControlOrigin } from "../../../src/compiler/lowering/compiler.js";
import { staticText, unwrap } from "../../../src/expression-children.js";
import { parse } from "../../../src/parser.js";
import { type FlowEdge, PlanControlFlow } from "../../../src/plan/control-flow.js";
import { expressionPlanChildren } from "../../../src/plan/expression-children.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { blockStartAfter } from "../../../src/plan/resume-rows.js";
import { planWaits } from "../../../src/plan/waits.js";
import { compareProjectPaths } from "../../../src/project-paths.js";
import { validateProjectSemantics } from "../../../src/semantic.js";
import { dominators } from "../../../src/type-inference/core/flow-graph/dominators.js";
import type { FileRegion, FlowRegion } from "../../../src/type-inference/core/flow-graph/model.js";
import { stopsOf } from "../../../src/type-inference/core/flow-graph/stops.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import {
  buildFlowGraph,
  type FlowGraph,
  type FlowGraphFile,
  type FlowNode,
} from "../../../src/type-inference/core/flow-graph.js";
import { analyzeTypes } from "../../../src/type-inference/index.js";
import { collectGraph } from "../../../src/type-inference/collector.js";
import { DeadWays, placeKey, type WayFacts } from "../../../src/way-facts.js";
import { HOST_GLOBALS, type FlowProgram } from "./type-core-flow-programs.js";

/*
 * The coarse core's flow graph against the lowering (the coarse-core table's proof of the flow graph rests on their agreement).
 * For each program of the corpus, the lowering's control flow is the plan's (`PlanControlFlow`) without the ways the
 * type check rules out (`DeadWays`), with its blocks entered where they are created and a computed target leading to
 * every file's entry; calls are summarized alike, a call entering its callee and its summary edge standing for the
 * return. Which calls can return the test decides on the plan by the rules the graph follows (see `planReturns`).
 *
 * Both are compared on the program's `say` markers (whether each runs, whether one reaches and dominates another, and
 * the loops around it), on every way through an `if`, a `switch`, a loop, a lazy operand and a lazy default that the
 * plan decides, and on the loops a `break` or `goto` may leave (F5a). A difference fails unless the program lists it
 * as a refinement that a literal fact only the graph uses explains.
 */

interface Lowered {
  readonly programs: readonly FlowGraphFile[];
  readonly plan: InstructionPlan;
  readonly flow: PlanControlFlow;
  readonly ways: DeadWays;
  readonly facts: WayFacts;
  readonly trace: LoweringTrace;
  /** The collector's switch reads (ADR 0021 rule 1.11), which the graph's `mayRun` takes as the analysis gives them. */
  readonly switchReads: ReadonlyMap<Identifier, Expression>;
  /** The graph the checker reads: of its own view, where a call that gives its argument back is parentheses. */
  readonly checkers: FlowGraph;
}

export function filesOf(
  program: FlowProgram,
): { readonly path: string; readonly source: string }[] {
  const files =
    typeof program.files === "string"
      ? [{ path: "main.tease", source: program.files }]
      : [...program.files];
  return files.sort((left, right) => compareProjectPaths(left.path, right.path));
}

/** Compiles a program as the compiler does, keeping what the plan's analyses read; it must have no errors. */
function lower(
  name: string,
  files: readonly { readonly path: string; readonly source: string }[],
): Lowered {
  const parsed = files.map((file) => {
    const result = parse(file.source);
    assert.deepEqual(result.diagnostics, [], `${name}: ${file.path} parses`);
    return { path: file.path, program: result.program };
  });
  const options = { builtins: CORE_RUNTIME_BUILTINS, globals: HOST_GLOBALS };
  const names = validateProjectSemantics(parsed, options);
  // The graph takes the name pass's picks of glob targets, as the lowering does.
  const programs = parsed.map((file, index) => ({
    ...file,
    source: files[index]!.source,
    picks: names[index]!.picks,
  }));
  const errors = (
    diagnostics: readonly {
      readonly severity: string;
      readonly code: string;
      readonly message: string;
    }[],
  ) =>
    diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map((d) => `${d.code} ${d.message}`);
  assert.deepEqual(
    names.flatMap((result) => errors(result.diagnostics)),
    [],
    `${name}: names`,
  );
  const request = {
    files: programs,
    options: {
      ...options,
      sharedWrites: new Map(names.flatMap((result) => [...result.sharedWrites])),
      written: {
        lets: new Set(names.flatMap((result) => [...result.writtenLets])),
        globals: new Set(names.flatMap((result) => [...result.writtenGlobals])),
      },
      speakers: new Map(names.flatMap((result) => [...result.speakers])),
    },
    onFile: () => {},
  };
  const types = analyzeTypes(request).checked;
  assert.deepEqual(types.diagnostics.flatMap(errors), [], `${name}: types`);
  const trace: LoweringTrace = { origins: new Map(), statements: new Map() };
  const plan = compileStableProject(
    programs.map((file, index) => ({
      ...file,
      picks: names[index]!.picks,
      captures: names[index]!.captures,
    })),
    types.runtimeChecks,
    () => {},
    [],
    types.formShapes,
    types.storageTypes,
    trace,
  );
  const flow = new PlanControlFlow(plan);
  return {
    programs,
    plan,
    flow,
    ways: new DeadWays(flow, trace.origins, types.ways),
    facts: types.ways,
    trace,
    switchReads: collectGraph(request).switchReads,
    checkers: new CoreProgram(request).flow,
  };
}

// ------------------------------------------------------------------------------------------------- the plan's side

/**
 * long-comment -- invariant: the rules by which a function or a file of the plan returns
 * Which functions and files of the plan can return, by the rules of the graph's `decideReturns`, on instructions: a
 * function returns at a `return`; a file at an `end` of its top level, at an `end` in a function it calls, through a
 * file it starts with `goto` that returns, or at an `end` of a block whose registering instruction the session reaches
 * through the calls found to return so far (never through a return that the block's own `end` would justify);
 * a function may end the running file at an `end`, through a function that may, a `goto` of a file that returns, or a
 * `goto` of a label whose continuation in its file's top level reaches such an ending. A call goes on only once
 * its callee is found to return. Iterated until nothing changes, the registered blocks found afresh each round.
 */
function planReturns(lowered: Lowered): {
  readonly functions: Set<number>;
  readonly files: Set<number>;
} {
  const { plan, flow } = lowered;
  const functions = new Set<number>();
  const files = new Set<number>();
  const ending = new Set<number>();
  let blockEnds = false;
  const labelEnds = new Set<number>();
  const root = (file: number) => (at: number) =>
    at >= plan.files[file]!.entryInstruction && at < plan.files[file]!.rootEndInstruction;
  const units: {
    readonly entry: number;
    readonly unit: (index: number) => boolean;
    readonly kind: "function" | "handler" | "file" | "label";
    readonly id: number;
  }[] = [
    ...plan.functions.map((definition) => ({
      entry: definition.entryInstruction,
      unit: (index: number) => flow.functionOf(index)?.id === definition.id,
      kind: definition.handler === null ? ("function" as const) : ("handler" as const),
      id: definition.id,
    })),
    ...plan.files.map((file, index) => ({
      entry: file.entryInstruction,
      unit: root(index),
      kind: "file" as const,
      id: index,
    })),
    // The continuation of each label that a function or block jumps to, in its file's top level.
    ...plan.instructions.flatMap((instruction, index) =>
      instruction.kind === "goto" && flow.functionOf(index) !== null
        ? [
            {
              entry: instruction.target,
              unit: root(flow.fileOf(instruction.target)),
              kind: "label" as const,
              id: instruction.target,
            },
          ]
        : [],
    ),
  ];
  const targetsOf = (index: number): number[] => {
    const instruction = plan.instructions[index]!;
    if (instruction.kind !== "transfer") return [];
    const destination = instruction.destination;
    if ("missing" in destination) return [];
    return "value" in destination
      ? plan.files.map((_, file) => file)
      : ("pick" in destination ? destination.pick : [destination]).map((option) => option.file);
  };
  let changed = true;
  while (changed) {
    changed = false;
    const registered = new Set<number>();
    for (const index of reachable(
      plan.files[0]!.startInstruction,
      successorsGiven(lowered, { functions, files }),
    ))
      for (const handler of flow.handlersOf(index)) registered.add(handler);
    for (const unit of units) {
      let returns = false;
      let ends = false;
      const seen = new Set<number>([unit.entry]);
      const work = [unit.entry];
      while (work.length > 0) {
        const index = work.pop()!;
        const instruction = plan.instructions[index]!;
        if (
          (instruction.kind === "returnValue" || instruction.kind === "returnVoid") &&
          unit.kind === "function"
        )
          returns = true;
        if (instruction.kind === "end") ends = true;
        if (instruction.kind === "callFunction" && ending.has(instruction.functionId)) ends = true;
        if (
          instruction.kind === "goto" &&
          flow.functionOf(index) !== null &&
          labelEnds.has(instruction.target)
        )
          ends = true;
        if (
          instruction.kind === "transfer" &&
          instruction.mode === "goto" &&
          targetsOf(index).some((file) => files.has(file))
        )
          ends = true;
        for (const { edge, target } of lowered.ways.successors(index)) {
          if (target === null || !unit.unit(target)) continue;
          if (
            edge.kind === "resume" &&
            instruction.kind === "callFunction" &&
            !functions.has(instruction.functionId)
          )
            continue;
          if (
            edge.kind === "resume" &&
            instruction.kind === "transfer" &&
            !targetsOf(index).some((file) => files.has(file))
          )
            continue;
          if (!seen.has(target)) {
            seen.add(target);
            work.push(target);
          }
        }
      }
      if (unit.kind === "function") {
        if (returns && !functions.has(unit.id)) {
          functions.add(unit.id);
          changed = true;
        }
        if (ends && !ending.has(unit.id)) {
          ending.add(unit.id);
          changed = true;
        }
      } else if (unit.kind === "file") {
        if ((ends || blockEnds) && !files.has(unit.id)) {
          files.add(unit.id);
          changed = true;
        }
      } else if (unit.kind === "label") {
        if (ends && !labelEnds.has(unit.id)) {
          labelEnds.add(unit.id);
          changed = true;
        }
      } else if (ends && !blockEnds && registered.has(unit.id)) {
        blockEnds = true;
        changed = true;
      }
    }
  }
  return { functions, files };
}

/** The lowering's control flow, as the graph summarizes calls, from the start of the session. */
function planSuccessors(lowered: Lowered): (index: number) => number[] {
  return successorsGiven(lowered, planReturns(lowered));
}

/**
 * The value of a condition written with literals and switch names alone (ADR 0021 rule 1.11), or `undefined`, also where
 * only the runtime's own operator tells (a join or an order of texts).
 */
function writtenValue(lowered: Lowered, expression: Expression): Scalar | undefined {
  const node = unwrap(expression);
  const value = (part: Expression) => writtenValue(lowered, part);
  if (node.kind === "booleanLiteral" || node.kind === "numberLiteral") return node.value;
  if (node.kind === "stringLiteral") return staticText(node);
  if (node.kind === "identifier") {
    const start = lowered.switchReads.get(node);
    return start === undefined ? undefined : value(start);
  }
  if (node.kind === "unaryExpression") {
    const operand = value(node.operand);
    if (node.operator === "not") return typeof operand === "boolean" ? !operand : undefined;
    if (typeof operand !== "number") return undefined;
    return node.operator === "-" ? -operand : operand;
  }
  if (node.kind !== "binaryExpression") return undefined;
  const [left, right] = [value(node.left), value(node.right)];
  if (left === undefined || right === undefined) return undefined;
  if (node.operator === "==") return left === right;
  if (node.operator === "!=") return left !== right;
  if (typeof left === "boolean" && typeof right === "boolean") {
    if (node.operator === "and") return left && right;
    return node.operator === "or" ? left || right : undefined;
  }
  if (typeof left !== "number" || typeof right !== "number") return undefined;
  return NUMBERS[node.operator]?.(left, right);
}

type Scalar = boolean | number | string;

const NUMBERS: Readonly<Record<string, (left: number, right: number) => Scalar>> = {
  "<": (left, right) => left < right,
  "<=": (left, right) => left <= right,
  ">": (left, right) => left > right,
  ">=": (left, right) => left >= right,
  "+": (left, right) => left + right,
  "-": (left, right) => left - right,
  "*": (left, right) => left * right,
};

/** The one way on that each `if`, `while`, `case`, `and` or `or` takes that a written value decides, by instruction. */
function writtenWays(lowered: Lowered): ReadonlyMap<number, FlowEdge["kind"]> {
  const out = new Map<number, FlowEdge["kind"]>();
  for (const [index, origin] of lowered.trace.origins) {
    const holds = writtenHolds(lowered, origin);
    if (typeof holds !== "boolean") continue;
    if (origin.kind === "loop") out.set(index, holds ? "iterate" : "exhausted");
    else out.set(index, holds ? "true" : "false");
  }
  return out;
}

/** What `origin` tests, where it is written: a condition, a `case`, or the left side of an `and` or `or`. */
function writtenHolds(lowered: Lowered, origin: ControlOrigin): Scalar | undefined {
  if (origin.kind === "default") return undefined;
  if (origin.kind === "operand")
    return origin.expression.operator === "otherwise"
      ? undefined
      : writtenValue(lowered, origin.expression.left);
  if (origin.kind === "case") return writtenCase(lowered, origin.statement, origin.index);
  return "condition" in origin.statement
    ? writtenValue(lowered, origin.statement.condition)
    : undefined;
}

/** Whether a written subject goes into the `case` at `at`, or `undefined` where a range or a type test may take it. */
function writtenCase(
  lowered: Lowered,
  { subject, cases }: SwitchStatement,
  at: number,
): boolean | undefined {
  const value = writtenValue(lowered, subject);
  const { values, typeTest } = cases[at]!;
  if (value === undefined || typeTest !== null) return undefined;
  const taken = values.map((each) => writtenValue(lowered, each));
  if (taken.includes(value)) return true;
  return taken.includes(undefined) ? undefined : false;
}

/**
 * The lowering's control flow, a call going on after it only when its callee is one of `returns`. An instruction of
 * `written` goes that way alone, whatever the type check says of it: its answer can be the graph's own.
 */
function successorsGiven(
  lowered: Lowered,
  returns: { readonly functions: ReadonlySet<number>; readonly files: ReadonlySet<number> },
  written: ReadonlyMap<number, FlowEdge["kind"]> = new Map(),
): (index: number) => number[] {
  const { plan, flow, ways } = lowered;
  return (index) => {
    const instruction = plan.instructions[index];
    if (instruction === undefined) return [];
    const out: number[] = [];
    const only = written.get(index);
    const onward =
      only === undefined
        ? ways.successors(index)
        : flow.successors(index).filter(({ edge }) => edge.kind === only);
    for (const { edge, target } of onward) {
      if (edge.kind === "computed") {
        for (const file of plan.files) out.push(file.entryInstruction);
        continue;
      }
      if (target === null) continue;
      if (
        edge.kind === "resume" &&
        instruction.kind === "callFunction" &&
        !returns.functions.has(instruction.functionId)
      )
        continue;
      if (edge.kind === "resume" && instruction.kind === "transfer") {
        const destination = instruction.destination;
        const files =
          "value" in destination
            ? plan.files.map((_, file) => file)
            : "missing" in destination
              ? null
              : ("pick" in destination ? destination.pick : [destination]).map(
                  (option) => option.file,
                );
        // (the checks read a call of a missing scene as one that comes back)
        if (files !== null && !files.some((file) => returns.files.has(file))) continue;
      }
      out.push(target);
    }
    for (const handler of flow.handlersOf(index)) {
      const definition = flow.functionById(handler);
      if (definition !== undefined) out.push(definition.entryInstruction);
    }
    return out;
  };
}

function reachable(start: number, successors: (index: number) => readonly number[]): Set<number> {
  const seen = new Set([start]);
  const work = [start];
  while (work.length > 0)
    for (const next of successors(work.pop()!))
      if (!seen.has(next)) {
        seen.add(next);
        work.push(next);
      }
  return seen;
}

/** Whether `a` dominates `b` on the plan's side: the iterative algorithm of Cooper, Harvey and Kennedy. */
function planDominance(
  root: number,
  live: ReadonlySet<number>,
  successors: (index: number) => readonly number[],
) {
  const order: number[] = [];
  {
    const seen = new Set([root]);
    const stack: [number, number][] = [[root, 0]];
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const next = successors(top[0]);
      if (top[1] < next.length) {
        const target = next[top[1]]!;
        top[1] += 1;
        if (!seen.has(target)) {
          seen.add(target);
          stack.push([target, 0]);
        }
      } else {
        order.push(top[0]);
        stack.pop();
      }
    }
  }
  order.reverse();
  const rank = new Map(order.map((node, index) => [node, index]));
  const predecessors = new Map<number, number[]>();
  for (const node of live)
    for (const next of successors(node))
      predecessors.set(next, [...(predecessors.get(next) ?? []), node]);
  const idom = new Map([[root, root]]);
  const intersect = (a: number, b: number): number => {
    while (a !== b) {
      while (rank.get(a)! > rank.get(b)!) a = idom.get(a)!;
      while (rank.get(b)! > rank.get(a)!) b = idom.get(b)!;
    }
    return a;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of order) {
      if (node === root) continue;
      let candidate: number | null = null;
      for (const predecessor of predecessors.get(node) ?? [])
        if (idom.has(predecessor))
          candidate = candidate === null ? predecessor : intersect(predecessor, candidate);
      if (candidate !== null && idom.get(node) !== candidate) {
        idom.set(node, candidate);
        changed = true;
      }
    }
  }
  return (a: number, b: number): boolean => {
    if (!idom.has(a) || !idom.has(b)) return false;
    let node = b;
    while (node !== a && node !== root) node = idom.get(node)!;
    return node === a;
  };
}

// ------------------------------------------------------------------------------------------------ the comparison

/** Where an `end` stands: `path:body-end` by offsets, in a function or block, or `path`, the file's own last statement. */
type FileEnd = string;

function endIn(lowered: Lowered, file: number, body: number, end: number): FileEnd {
  return `${lowered.programs[file]!.path}:${body}-${end}`;
}

/** The `end`s in a region's own code, by the graph's `endingsOf`. */
function endsOf(lowered: Lowered, graph: FlowGraph, region: FlowRegion): FileEnd[] {
  const body =
    region.kind === "function"
      ? region.declaration.body
      : region.kind === "handler"
        ? region.block
        : null;
  return graph
    .endingsOf(region)
    .map(({ kind, file, span }) =>
      kind === "file-exit"
        ? lowered.programs[file]!.path
        : endIn(lowered, file, body!.span.start.offset, span!.end.offset),
    );
}

/** Where the plan may end `file` on the instructions of its activation: its own, its calls' and its `goto`s'. */
function planEnds(
  lowered: Lowered,
  file: number,
  live: ReadonlySet<number>,
  successors: (index: number) => readonly number[],
): Set<FileEnd> {
  const { plan, flow } = lowered;
  const found = new Set<FileEnd>();
  const inActivation = (index: number): readonly number[] => {
    const instruction = plan.instructions[index]!;
    const goesOn = new Set(successors(index));
    // (a loop's own way on may end the loop, which is no edge of the plan's: `successorsGiven`)
    if (instruction.kind === "loopControl") return [...goesOn];
    // (the plan's own edges, which hold no block; a file called runs in an activation of its own)
    return flow.successors(index).flatMap(({ edge, target }) => {
      if (edge.kind === "computed")
        return edge.mode === "call" ? [] : plan.files.map((each) => each.entryInstruction);
      const called = instruction.kind === "transfer" && instruction.mode === "call";
      return target === null || !goesOn.has(target) || (called && edge.kind !== "resume")
        ? []
        : [target];
    });
  };
  for (const index of reachable(plan.files[file]!.entryInstruction, inActivation)) {
    const instruction = plan.instructions[index]!;
    if (instruction.kind !== "end" || !live.has(index)) continue;
    const within = flow.fileOf(index);
    const body = flow.functionOf(index)?.bodySpan;
    found.add(
      body === undefined
        ? lowered.programs[within]!.path
        : endIn(lowered, within, body.so, instruction.span.eo),
    );
  }
  return found;
}

/** The same by the graph's `endingsOf`. */
function graphEnds(lowered: Lowered, graph: FlowGraph, file: FileRegion): Set<FileEnd> {
  const found = new Set<FileEnd>();
  const seen = new Set<FlowRegion>([file]);
  for (const region of seen) {
    for (const end of endsOf(lowered, graph, region)) found.add(end);
    for (const { kind, caller, callIn, callees } of graph.sites)
      if (kind === "function" && caller === region.id && !callIn.dead)
        for (const next of callees) seen.add(next);
    for (const { kind, node, files } of graph.jumps)
      if (node.region === region.id && !node.dead && (kind === "file" || region.kind !== "file"))
        for (const next of files) seen.add(next);
  }
  return found;
}

/**
 * Where a `jumpIfFalse` or a `loopStart` first leads, by the construct it was lowered from. A lazy operand's and a lazy
 * default's read a temporary, which has the block's start: they have none.
 */
function waysOf(origin: ControlOrigin, file: number, graph: FlowGraph): readonly FlowNode[] {
  // (by where they stand: the checker's view has nodes of its own)
  const same = (left: Expression | Statement, right: Expression | Statement): boolean =>
    left.span.start.offset === right.span.start.offset &&
    left.span.end.offset === right.span.end.offset;
  const chosenBy = (condition: Expression): readonly FlowNode[] =>
    graph.conditionUses.find((use) => use.file === file && same(use.condition, condition))!
      .branches;
  switch (origin.kind) {
    case "if":
      return chosenBy(origin.statement.condition);
    case "case": {
      const { branches } = graph.switchUses.find(
        ({ file: at, span }) =>
          at === file && span.start.offset === origin.statement.subject.span.start.offset,
      )!;
      const last = origin.index === origin.statement.cases.length - 1;
      return [branches[origin.index]!, ...(last ? [branches.at(-1)!] : [])];
    }
    case "loop": {
      const { statement } = origin;
      if (statement.kind === "whileStatement") return chosenBy(statement.condition);
      const { body, exit } = graph.loops.find(
        (loop) => loop.head.file === file && same(loop.statement, statement),
      )!;
      const { span } = statement.kind === "repeatStatement" ? statement.count : statement.iterable;
      const entry = graph.expressionAt({ file, start: span.start.offset, end: span.end.offset })!;
      return [
        ...(leads(graph, entry, body, exit) ? [body] : []),
        ...(leads(graph, entry, exit, body) ? [exit] : []),
      ];
    }
    case "operand":
    case "default":
      return [];
  }
}

/**
 * The nodes of `own`, those with the span of the plan's instruction `index`, that stand for its effect: every one of
 * them has to say that a block may begin there. An effect without a node is a difference: give it its role here.
 */
function effectOf(
  { plan, flow, trace }: Lowered,
  index: number,
  graph: FlowGraph,
  own: readonly FlowNode[],
): readonly FlowNode[] {
  const instruction = plan.instructions[index]!;
  const file = flow.fileOf(index);
  const { so } = instruction.span;
  const of = (...kinds: readonly FlowNode["kind"][]): readonly FlowNode[] => {
    const kind = kinds.find((each) => own.some((node) => node.kind === each));
    return own.filter((node) => node.kind === kind);
  };
  switch (instruction.kind) {
    case "jumpIfFalse":
    case "loopStart":
      return waysOf(trace.origins.get(index)!, file, graph).filter((node) => !wayDead(graph, node));
    case "callFunction": {
      // (the checker's view has parentheses for a call that gives its argument back)
      const calls = of("call-in");
      const isGivenBack = ({ expression }: FlowNode): boolean =>
        expression?.kind === "parenthesizedExpression";
      return calls.length > 0 ? calls : own.filter(isGivenBack);
    }
    case "bindDefaultParameter":
      return of("parameter");
    case "assign":
      // (a global with a default stores twice: the session's start, then the statement's own)
      return own.filter(({ statement }) => statement?.kind === "assignmentStatement");
    case "showPermanentButton":
      // (its span ends with its text, before the block)
      return graph.nodes.filter(({ file: at, statement, expression }) => {
        const button = statement ?? expression;
        return (
          at === file &&
          (button?.kind === "showPermanentButtonStatement" ||
            button?.kind === "showPermanentButtonExpression") &&
          button.commandSpan.start.offset === so
        );
      });
    case "storeTemporary": {
      const { value, defaultTemporary } = instruction;
      if (defaultTemporary !== undefined) return of("default-probe", "expression");
      const asks = own.some(({ expression }) => {
        const asked = expression && unwrap(expression);
        return asked && (asked.kind === "interactionExpression" || isAskImageCall(asked));
      });
      if (!asks || (value.kind !== "object" && value.kind !== "list"))
        return of("default-accepted", "expression");
      // (what an ask is given, a request or a list of choices, stands nowhere: it is there with the last written part)
      const [last] = expressionPlanChildren(value)
        .map(({ span }) => span)
        .sort((left, right) => right.so - left.so);
      const node = last && graph.expressionAt({ file, start: last.so, end: last.eo });
      return node === undefined ? [] : [node];
    }
    case "prepareReference":
    case "prepareSayText":
      return of("default-accepted", "expression");
    case "declareBinding":
    case "evaluate":
    case "say":
    case "startTimer":
    case "showImage":
    case "playMedia":
    case "stopAudio":
    case "returnValue":
    case "transfer":
      return of("statement", "expression");
    default:
      return [];
  }
}

/** Waits that the plan or the graph's `stopsOf` lacks, and block starts of the plan with no such stop in the graph. */
function stopDifferences(lowered: Lowered, graph: FlowGraph): string[] {
  const { plan, flow } = lowered;
  const waits = planWaits(plan);
  const stops = stopsOf(graph);
  const bySpan = new Map<string, FlowNode[]>();
  for (const node of graph.nodes) {
    if (node.span === null) continue;
    const key = `${node.file}:${node.span.start.offset}:${node.span.end.offset}`;
    bySpan.set(key, [...(bySpan.get(key) ?? []), node]);
  }
  const answered = new Set<FlowNode>();
  const found: string[] = [];
  plan.instructions.forEach((instruction, index) => {
    const waiting = waits.waitsAt(index);
    const start = waiting ? "wait" : blockStartAfter(plan.instructions, index, waits);
    if (start === null) return;
    const file = flow.fileOf(index);
    const { so, eo, sl } = instruction.span;
    const own = bySpan.get(`${file}:${so}:${eo}`) ?? [];
    // (a call waits for its own value, before a `default:` of it)
    const itself = own.some(({ kind }) => kind === "expression") ? "expression" : "statement";
    const right = waiting
      ? own.filter((node) => node.kind === itself && stops.get(node) === "wait")
      : effectOf(lowered, index, graph, own);
    if (waiting) for (const node of right) answered.add(node);
    if (right.length === 0 || right.some((node) => !stops.has(node)))
      found.push(
        `stop ${lowered.programs[file]!.path}:${sl + 1} ${instruction.kind} ${so}-${eo}: lowering=${start} graph=none`,
      );
  });
  for (const [node, stop] of stops)
    if (stop === "wait" && !answered.has(node))
      found.push(
        `stop ${lowered.programs[node.file]!.path}@${node.span?.start.offset}: lowering=none graph=wait`,
      );
  return found;
}

/** Each file, and all functions and blocks together, whose ends differ between the plan and `graph`. */
function endDifferences(
  lowered: Lowered,
  graph: FlowGraph,
  live: ReadonlySet<number>,
  successors: (index: number) => readonly number[],
): string[] {
  const { plan, flow } = lowered;
  const found: string[] = [];
  const compare = (subject: string, lowering: Iterable<FileEnd>, given: Iterable<FileEnd>) => {
    const [left, right] = [[...lowering].sort().join(","), [...given].sort().join(",")];
    if (left !== right) found.push(`ends ${subject}: lowering=[${left}] graph=[${right}]`);
  };
  compare(
    "in functions and blocks",
    plan.instructions.flatMap(({ kind, span }, index) => {
      const within = flow.functionOf(index);
      return kind === "end" && live.has(index) && within !== null
        ? [endIn(lowered, flow.fileOf(index), within.bodySpan.so, span.eo)]
        : [];
    }),
    graph.regions.flatMap((region) =>
      region.kind === "function" || region.kind === "handler" ? endsOf(lowered, graph, region) : [],
    ),
  );
  for (const region of graph.regions)
    if (region.kind === "file" && !region.entry.dead)
      compare(
        region.path,
        planEnds(lowered, region.file, live, successors),
        graphEnds(lowered, graph, region),
      );
  return found;
}

interface Marker {
  readonly text: string;
  readonly node: FlowNode;
  readonly instruction: number;
}

function markersOf(name: string, graph: FlowGraph, lowered: Lowered): Marker[] {
  const sayAt = new Map<string, number>();
  lowered.plan.instructions.forEach((instruction, index) => {
    if (instruction.kind === "say")
      sayAt.set(`${lowered.flow.fileOf(index)}:${instruction.span.so}`, index);
  });
  const markers: Marker[] = [];
  for (const node of graph.nodes) {
    if (node.statement?.kind !== "sayStatement") continue;
    // A marker says a literal text; another `say` is part of the program.
    const text = staticText(node.statement.value);
    if (text === undefined) continue;
    const instruction = sayAt.get(`${node.file}:${node.statement.span.start.offset}`);
    assert.notEqual(instruction, undefined, `${name}: marker ${text} has its say instruction`);
    markers.push({ text, node, instruction: instruction! });
  }
  assert.equal(
    new Set(markers.map((marker) => marker.text)).size,
    markers.length,
    `${name}: markers are unique`,
  );
  return markers;
}

/** Where a construct starts, as `path:line`. */
function at(
  lowered: Lowered,
  file: number,
  node: { readonly span: { readonly start: { readonly line: number } } },
): string {
  return `${lowered.programs[file]!.path}:${node.span.start.line + 1}`;
}

/** Whether every edge into `node` is dead: the way into it is never taken. */
function wayDead(graph: FlowGraph, node: FlowNode): boolean {
  return graph.predecessors(node).every((predecessor) => graph.isDeadEdge(predecessor, node));
}

/** Whether a way over live edges leads from `from` to `to` without passing `avoid`. */
function leads(graph: FlowGraph, from: FlowNode, to: FlowNode, avoid: FlowNode): boolean {
  const seen = new Set<FlowNode>([from]);
  const work = [from];
  while (work.length > 0) {
    const node = work.pop()!;
    if (node === to) return true;
    for (const next of graph.successors(node))
      if (next !== avoid && !seen.has(next) && !graph.isDeadEdge(node, next)) {
        seen.add(next);
        work.push(next);
      }
  }
  return false;
}

/**
 * The differences between the graph and the lowering, each written as `relation subject: lowering=… graph=…`. For a
 * test that a wrong one is found, `plant` names a node to read as one the graph says cannot run, or changes the ways the
 * type check gives the plan.
 */
export function flowDifferences(
  program: FlowProgram,
  plant: (graph: FlowGraph, ways: DeadWays) => FlowNode | null = () => null,
): string[] {
  const files = filesOf(program);
  const lowered = lower(program.name, files);
  const graph = buildFlowGraph(lowered.programs, lowered.switchReads);
  const planted = plant(graph, lowered.ways);
  const dom = dominators(graph);
  const found: string[] = [];
  const note = (subject: string, lowering: unknown, graphValue: unknown): void => {
    const show = (value: unknown) =>
      Array.isArray(value) ? `[${value.join(",")}]` : String(value);
    if (show(lowering) !== show(graphValue))
      found.push(`${subject}: lowering=${show(lowering)} graph=${show(graphValue)}`);
  };

  // Every node hangs in the dominator tree, dead code included.
  for (const node of graph.nodes)
    assert.notEqual(
      dom.dfsIn(node),
      -1,
      `${program.name}: node ${node.id} (${node.kind}) has a dominator`,
    );

  const successors = planSuccessors(lowered);
  const root = lowered.plan.files[0]!.startInstruction;
  const live = reachable(root, successors);
  // What rule 1.11 says cannot run, the plan never reaches where each call returns and a condition or a `switch` of
  // literals and switch names goes its one way (`writtenWays`).
  const everyReturn = {
    functions: new Set(lowered.plan.functions.map((definition) => definition.id)),
    files: new Set(lowered.plan.files.map((_, file) => file)),
  };
  const mayRun = reachable(root, successorsGiven(lowered, everyReturn, writtenWays(lowered)));
  const planDominates = planDominance(root, live, successors);
  const markers = markersOf(program.name, graph, lowered);
  // (each graph by itself, so that neither answers for the other)
  for (const [view, each] of [
    ["", graph],
    ["checker's ", lowered.checkers],
  ] as const)
    for (const difference of [
      ...stopDifferences(lowered, each),
      ...endDifferences(lowered, each, live, successors),
    ])
      found.push(`${view}${difference}`);
  const planReach = new Map<number, Set<number>>();
  const graphReach = (from: FlowNode): Set<FlowNode> => {
    const seen = new Set<FlowNode>([from]);
    const work = [from];
    while (work.length > 0) {
      const node = work.pop()!;
      for (const next of graph.successors(node))
        if (!seen.has(next) && !graph.isDeadEdge(node, next)) {
          seen.add(next);
          work.push(next);
        }
    }
    return seen;
  };

  // The loops around each marker: on the plan, the `loopStart`s whose range holds its instruction.
  const loopStarts = lowered.plan.instructions.flatMap((instruction, index) =>
    instruction.kind === "loopStart" ? [{ index, instruction }] : [],
  );
  for (const marker of markers) {
    const planLoops = loopStarts
      .filter(
        ({ index, instruction }) =>
          index < marker.instruction && marker.instruction < instruction.target,
      )
      .map(({ instruction }) => instruction.span.so);
    note(
      `loops ${marker.text}`,
      planLoops,
      marker.node.loops.map((head) => head.span!.start.offset),
    );
  }
  for (const a of markers) {
    const liveA = live.has(a.instruction);
    note(`live ${a.text}`, liveA, !a.node.dead);
    if (!a.node.mayRun || a.node === planted)
      note(`may run ${a.text}`, mayRun.has(a.instruction), false);
    if (!liveA || a.node.dead) continue;
    const fromA = planReach.get(a.instruction) ?? reachable(a.instruction, successors);
    planReach.set(a.instruction, fromA);
    const graphFromA = graphReach(a.node);
    for (const b of markers) {
      if (a === b) continue;
      note(`reach ${a.text}->${b.text}`, fromA.has(b.instruction), graphFromA.has(b.node));
      if (live.has(b.instruction) && !b.node.dead)
        note(
          `dom ${a.text}->${b.text}`,
          planDominates(a.instruction, b.instruction),
          dom.dominates(a.node, b.node),
        );
    }
  }

  // The loops a `break` or `goto` may leave.
  for (const { index, instruction } of loopStarts) {
    let left = false;
    for (let inner = index + 1; inner < instruction.target; inner += 1) {
      const other = lowered.plan.instructions[inner]!;
      if (
        other.kind === "loopControl" &&
        other.action === "break" &&
        other.loopId === instruction.loopId
      )
        left = true;
      if (other.kind === "goto" || (other.kind === "transfer" && other.mode === "goto"))
        left = true;
    }
    const head = graph.nodes.find(
      (node) =>
        node.kind === "loop-head" &&
        node.span?.start.offset === instruction.span.so &&
        node.file === lowered.flow.fileOf(index),
    );
    assert.notEqual(
      head,
      undefined,
      `${program.name}: the loop at ${instruction.span.so} has its head`,
    );
    note(
      `left ${lowered.programs[head!.file]!.path}:${instruction.span.sl + 1}`,
      left,
      graph.leftBy.has(head!),
    );
  }

  // Every way the plan decides by a `jumpIfFalse` or `loopStart`, and every lazy operand's.
  const conditionAt = new Map(
    graph.conditionUses.map((use) => [`${use.file}:${use.span.start.offset}`, use]),
  );
  const switchAt = new Map(
    graph.switchUses.map((use) => [`${use.file}:${use.span.start.offset}`, use]),
  );
  for (const [index, origin] of lowered.trace.origins) {
    const file = lowered.flow.fileOf(index);
    const possible = (edge: "true" | "false" | "iterate" | "exhausted") =>
      lowered.ways.possible(index, edge);
    switch (origin.kind) {
      case "if": {
        const use = conditionAt.get(`${file}:${origin.statement.condition.span.start.offset}`)!;
        note(
          `way ${at(lowered, file, origin.statement)} if then`,
          possible("true"),
          !wayDead(graph, use.branches[0]!),
        );
        note(
          `way ${at(lowered, file, origin.statement)} if else`,
          possible("false"),
          !wayDead(graph, use.branches[1]!),
        );
        break;
      }
      case "case": {
        const use = switchAt.get(`${file}:${origin.statement.subject.span.start.offset}`)!;
        const where = `way ${at(lowered, file, origin.statement)} case ${origin.index}`;
        note(`${where} taken`, possible("true"), !wayDead(graph, use.branches[origin.index]!));
        if (origin.index === origin.statement.cases.length - 1)
          note(`${where} none`, possible("false"), !wayDead(graph, use.branches.at(-1)!));
        break;
      }
      case "loop": {
        const loop = graph.loops.find((candidate) => candidate.statement === origin.statement)!;
        // The loop's entry: a `while` loop's head, or the value of a `repeat` count or a `for` iterable.
        const counted =
          origin.statement.kind === "whileStatement"
            ? null
            : origin.statement.kind === "repeatStatement"
              ? origin.statement.count
              : origin.statement.iterable;
        const entry =
          counted === null
            ? loop.head
            : graph.expressionAt({
                file,
                start: counted.span.start.offset,
                end: counted.span.end.offset,
              })!;
        const where = `way ${at(lowered, file, origin.statement)} loop`;
        note(`${where} body`, possible("iterate"), leads(graph, entry, loop.body, loop.exit));
        note(`${where} no-run`, possible("exhausted"), leads(graph, entry, loop.exit, loop.body));
        break;
      }
      case "default": {
        const value = graph.expressionAt({
          file,
          start: origin.expression.span.start.offset,
          end: origin.expression.span.end.offset,
        })!;
        // The node the default may run after: a lazy call's own value, or a `load`'s read of its key.
        const before =
          origin.expression.kind === "callExpression"
            ? graph.nodes.find(
                (node) => node.kind === "expression" && node.expression === origin.expression,
              )
            : graph.predecessors(value).find((node) => node.kind === "default-probe");
        const where = `way ${at(lowered, file, origin.expression)} default`;
        note(
          `${where} runs`,
          possible("true"),
          before !== undefined &&
            graph
              .successors(before)
              .some((next) => next !== value && !graph.isDeadEdge(before, next)),
        );
        note(
          `${where} skipped`,
          possible("false"),
          before !== undefined &&
            graph.successors(before).includes(value) &&
            !graph.isDeadEdge(before, value),
        );
        break;
      }
      case "operand":
        break;
    }
  }
  for (const node of graph.nodes) {
    const expression = node.expression;
    if (
      expression?.kind !== "binaryExpression" ||
      !["and", "or", "otherwise"].includes(expression.operator)
    )
      continue;
    const fact = lowered.facts.operands.get(placeKey(node.file, expression.span));
    const left = graph.expressionAt({
      file: node.file,
      start: expression.left.span.start.offset,
      end: expression.left.span.end.offset,
    })!;
    const where = `way ${at(lowered, node.file, expression)} ${expression.operator}`;
    note(
      `${where} right`,
      fact?.[0] ?? true,
      graph.successors(left).some((next) => next !== node && !graph.isDeadEdge(left, next)),
    );
    note(
      `${where} skip`,
      fact?.[1] ?? true,
      graph.successors(left).includes(node) && !graph.isDeadEdge(left, node),
    );
  }
  return found;
}

/** Each marker of a program by its text: whether the graph finds it live, and whether it may run by rule 1.11. */
export function markerLiveness(
  program: FlowProgram,
): ReadonlyMap<string, { readonly live: boolean; readonly mayRun: boolean }> {
  const parsed = filesOf(program).map((file) => ({
    path: file.path,
    program: parse(file.source).program,
  }));
  const options = { builtins: CORE_RUNTIME_BUILTINS, globals: HOST_GLOBALS };
  const names = validateProjectSemantics(parsed, options);
  const files = parsed.map((file, index) => ({ ...file, picks: names[index]!.picks }));
  const switchReads = collectGraph({
    files,
    options: {
      ...options,
      written: {
        lets: new Set(names.flatMap((result) => [...result.writtenLets])),
        globals: new Set(names.flatMap((result) => [...result.writtenGlobals])),
      },
    },
  }).switchReads;
  const graph = buildFlowGraph(files, switchReads);
  const markers = new Map<string, { readonly live: boolean; readonly mayRun: boolean }>();
  for (const node of graph.nodes) {
    if (node.statement?.kind !== "sayStatement") continue;
    const text = staticText(node.statement.value);
    if (text !== undefined) markers.set(text, { live: !node.dead, mayRun: node.mayRun });
  }
  return markers;
}

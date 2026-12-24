import { hasOwnSpeaker } from "../../message-speaker.js";
import type {
  CallFileStatement,
  ForStatement,
  FunctionDeclaration,
  GotoStatement,
  IfStatement,
  RepeatStatement,
  Statement,
  SwitchStatement,
  WhileStatement,
} from "../../../ast.js";
import { compileChild, type CompileTask } from "../../../compile-continuation.js";
import {
  expressionChildren,
  handlerBlocks,
  statementExpressions,
  unwrap,
} from "../../../expression-children.js";
import { createSourceSpan } from "../../../source.js";
import { caseValueKey, scalarKey } from "../../../switch-cases.js";
import type { BuildNode, FlowGraphBuilder, WalkContext } from "../flow-graph.js";
import { expressionTask } from "./expressions.js";
import { siteKey } from "./keys.js";
import { literalCollectionRounds, literalRounds, literalTruth } from "./literals.js";
import type { CallSite, FlowNode, FunctionRegion } from "./model.js";

// The statement walk: blocks, each statement's node after its expressions, and the regions of functions.

/**
 * The statements of a block after `current`; returns where the code after them goes on, or `null` when no way leads
 * past them. Statements that no way reaches are built all the same, joined to the code before them by dead edges.
 */
export function* blockTask(
  builder: FlowGraphBuilder,
  statements: readonly Statement[],
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  let lastLive = current;
  let deadCursor: FlowNode | null = null;
  for (const statement of statements) {
    // (where each statement of the list stands: the node control has reached before it, for `placeOf`)
    builder.places.set(
      siteKey(context.file, statement.span.start.offset, statement.span.end.offset),
      current,
    );
    if (current === null) {
      if (statement.kind === "labelStatement") {
        // A label after code that does not go on is reached only by a `goto`; until then it is dead code.
        const label = yield* compileChild(statementTask(builder, statement, context, null));
        builder.link(lastLive, label, "cannot-run");
        current = label;
        deadCursor = null;
        continue;
      }
      const first = builder.nodes.length;
      const next: FlowNode | null = yield* compileChild(
        statementTask(builder, statement, context, deadCursor),
      );
      if (deadCursor === null) builder.joinDead(first, lastLive, "cannot-run");
      deadCursor = next;
      continue;
    }
    lastLive = current;
    current = yield* compileChild(statementTask(builder, statement, context, current));
  }
  return current;
}

/** A statement's own node after its expressions. */
export function statementNode(
  builder: FlowGraphBuilder,
  statement: Statement,
  context: WalkContext,
  current: FlowNode | null,
  extra: Partial<Pick<BuildNode, "prepared" | "fallthrough">> = {},
  lookup: Map<string, BuildNode> = builder.statementNodes,
): BuildNode {
  const node = builder.node(
    "statement",
    context.region,
    context.file,
    statement.span,
    context.loops,
    { statement, ...extra },
  );
  lookup.set(siteKey(context.file, statement.span.start.offset, statement.span.end.offset), node);
  builder.link(current, node);
  for (const own of context.own) own.enclosing ??= node;
  return node;
}

function* expressionsThenStatement(
  builder: FlowGraphBuilder,
  statement: Statement,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode> {
  let cursor = current;
  for (const expression of statementExpressions(statement))
    cursor = yield* compileChild(expressionTask(builder, expression, context, cursor));
  return statementNode(builder, statement, context, cursor);
}

function* statementTask(
  builder: FlowGraphBuilder,
  statement: Statement,
  outer: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  const context = builder.withOwn(outer);
  const { file } = context;
  switch (statement.kind) {
    case "functionDeclaration":
      yield* compileChild(functionRegion(builder, statement, context));
      return current;
    case "globalStatement":
      // The session-start value is in the startup region; with `default:`, the declaration assigns where it stands.
      return statement.assignment === null
        ? current
        : yield* compileChild(statementTask(builder, statement.assignment, context, current));
    case "speakerDeclaration":
      // A speaker is set up at the start of the session (the startup region).
      return current;
    case "assignmentStatement": {
      let cursor = current;
      let prepared: BuildNode | null = null;
      if (statement.target.kind === "identifier") {
        if (statement.operator !== "=") {
          // A compound assignment reads its variable first.
          cursor = yield* compileChild(expressionTask(builder, statement.target, context, cursor));
        }
      } else {
        if (statement.target.kind === "indexExpression")
          builder.indexUses.push({
            file,
            span: statement.target.span,
            operand: unwrap(statement.target.index),
          });
        let receiver: FlowNode | null = null;
        for (const part of expressionChildren(statement.target)) {
          cursor = yield* compileChild(expressionTask(builder, part, context, cursor));
          receiver ??= cursor;
        }
        prepared = builder.own("target-prepared", context, statement.target.span);
        builder.link(cursor, prepared);
        builder.targetNodes.set(
          siteKey(file, statement.target.span.start.offset, statement.target.span.end.offset),
          prepared,
        );
        builder.pathGoesOn(receiver, prepared);
        cursor = prepared;
      }
      cursor = yield* compileChild(expressionTask(builder, statement.value, context, cursor));
      return statementNode(
        builder,
        statement,
        context,
        cursor,
        prepared === null ? {} : { prepared },
      );
    }
    case "ifStatement":
      return yield* compileChild(ifTask(builder, statement, context, current));
    case "whileStatement":
      return yield* compileChild(whileTask(builder, statement, context, current));
    case "repeatStatement":
    case "forStatement":
      return yield* compileChild(repeatOrForTask(builder, statement, context, current));
    case "switchStatement":
      return yield* compileChild(switchTask(builder, statement, context, current));
    case "returnStatement": {
      const node = yield* compileChild(
        expressionsThenStatement(builder, statement, context, current),
      );
      if (context.function !== null)
        builder.link(
          node,
          statement.value !== null ? context.function.exit : context.function.void,
        );
      else if (context.handler !== null) builder.link(node, context.handler.exit);
      return null;
    }
    case "breakStatement": {
      const node = statementNode(builder, statement, context, current);
      if (context.loop !== null) {
        builder.link(node, context.loop.exit);
        builder.leftBy.add(context.loop.head);
      }
      return null;
    }
    case "continueStatement": {
      const node = statementNode(builder, statement, context, current);
      if (context.loop !== null) builder.link(node, context.loop.head);
      return null;
    }
    case "exitStatement": {
      const node = statementNode(builder, statement, context, current);
      builder.link(node, builder.program.end);
      return null;
    }
    case "endStatement": {
      // `end` ends the running file: at a file's top level that file; in a function or block whichever file runs it,
      // which the returns of calls take into account (see `decideReturns`).
      const node = statementNode(builder, statement, context, current);
      if (context.function === null && context.handler === null)
        builder.link(node, context.fileRegion?.exit ?? null);
      else builder.ends.push(node);
      return null;
    }
    case "labelStatement": {
      const node = statementNode(builder, statement, context, current, { fallthrough: current });
      builder.labels.set(`${file}:${statement.name.name}`, node);
      if (context.fileRegion !== null) builder.labelled.add(context.fileRegion);
      return node;
    }
    case "gotoStatement":
    case "callFileStatement":
      return yield* compileChild(transferTask(builder, statement, context, current));
    case "speakerSetterStatement":
      return statementNode(
        builder,
        statement,
        context,
        yield* compileChild(expressionTask(builder, statement.speaker, context, current)),
      );
    case "letStatement":
    case "expressionStatement":
    case "waitStatement":
    case "sayStatement":
    case "showButtonStatement":
    case "timerStatement":
    case "showImageStatement":
    case "hideImageStatement":
    case "showCameraStatement":
    case "hideCameraStatement":
    case "showPopupStatement":
    case "openUrlStatement":
    case "exportTextStatement":
    case "showPermanentButtonStatement":
    case "playMediaStatement":
    case "stopAudioStatement":
    case "saveStatement":
    case "deleteStatement": {
      const first = builder.nodes.length;
      const node = yield* compileChild(
        expressionsThenStatement(builder, statement, context, current),
      );
      if (hasOwnSpeaker(statement)) builder.messageFrom(first, file, statement.span);
      // (a play's `<count> times` is a whole-number use, as a `repeat`'s count, V30 §12, #3742)
      if (statement.kind === "playMediaStatement" && statement.repeat?.kind === "times")
        builder.countUses.push({
          file: context.file,
          span: statement.repeat.count.span,
          operand: unwrap(statement.repeat.count),
          subject: "play",
        });
      for (const block of handlerBlocks(statement))
        yield* compileChild(builder.handlerRegion(block, node, context, statement.kind));
      return node;
    }
  }
  statement satisfies never;
  return current;
}

function* ifTask(
  builder: FlowGraphBuilder,
  statement: IfStatement,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  const { file, region, loops } = context;
  const condition = yield* compileChild(
    expressionTask(builder, statement.condition, context, current),
  );
  const branches: BuildNode[] = [];
  builder.conditionUses.push({
    file,
    span: statement.condition.span,
    operand: unwrap(statement.condition),
    condition: statement.condition,
    branches,
  });
  const value = literalTruth(statement.condition, builder.truths);
  const listed = builder.listedTruth(statement.condition);
  const join = builder.node("join", region, file, null, loops);
  const thenStart = builder.node("branch", region, file, null, loops);
  branches.push(thenStart);
  builder.choose(condition, thenStart, value === false, listed === false);
  builder.decide(condition, thenStart, true);
  const thenEnd = yield* compileChild(
    blockTask(builder, statement.thenBlock.statements, context, thenStart),
  );
  builder.choose(thenEnd, join, value === false, listed === false);
  if (statement.elseBlock !== null) {
    const elseStart = builder.node("branch", region, file, null, loops);
    branches.push(elseStart);
    builder.choose(condition, elseStart, value === true, listed === true);
    builder.decide(condition, elseStart, false);
    const elseEnd =
      statement.elseBlock.kind === "ifStatement"
        ? yield* compileChild(statementTask(builder, statement.elseBlock, context, elseStart))
        : yield* compileChild(
            blockTask(builder, statement.elseBlock.statements, context, elseStart),
          );
    builder.choose(elseEnd, join, value === true, listed === true);
  } else {
    // the way past an `if` without `else` is a branch of its test too, so the code after a branch that always
    // leaves is under the test's negation (the way past dominates it;
    // docs/specifications/type-inference-accepted-record/contract.md#section-3-2-guarded).
    const skip = builder.node("branch", region, file, null, loops);
    branches.push(skip);
    builder.choose(condition, skip, value === true, listed === true);
    builder.decide(condition, skip, false);
    builder.choose(skip, join, value === true, listed === true);
  }
  return join;
}

function* whileTask(
  builder: FlowGraphBuilder,
  statement: WhileStatement,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  const { file, region, loops } = context;
  const head = builder.node("loop-head", region, file, statement.span, loops);
  builder.link(current, head);
  const exit = builder.node("loop-exit", region, file, null, loops);
  const inner = { ...context, loops: [...loops, head], loop: { head, exit } };
  const condition = yield* compileChild(expressionTask(builder, statement.condition, inner, head));
  const branches: BuildNode[] = [];
  builder.conditionUses.push({
    file,
    span: statement.condition.span,
    operand: unwrap(statement.condition),
    condition: statement.condition,
    branches,
    falseExit: true,
  });
  const value = literalTruth(statement.condition, builder.truths);
  const listed = builder.listedTruth(statement.condition);
  const body = builder.node("loop-body", region, file, null, inner.loops);
  branches.push(body);
  // The way out past a false condition is a branch of its test, where its falsity is defined (V30 §13); a `break`
  // joins the exit beyond it, so the code after a loop a `break` leaves is not under that falsity.
  const past = builder.node("branch", region, file, null, loops);
  branches.push(past);
  builder.choose(condition, body, value === false, listed === false);
  builder.choose(condition, past, value === true, listed === true);
  builder.decide(condition, body, true);
  builder.decide(condition, past, false);
  builder.choose(past, exit, value === true, listed === true);
  builder.loops.push({ statement, head, body, exit });
  const bodyEnd = yield* compileChild(blockTask(builder, statement.body.statements, inner, body));
  builder.link(bodyEnd, head);
  return exit;
}

function* repeatOrForTask(
  builder: FlowGraphBuilder,
  statement: RepeatStatement | ForStatement,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  const { file, region, loops } = context;
  const isRepeat = statement.kind === "repeatStatement";
  const counted = yield* compileChild(
    expressionTask(builder, isRepeat ? statement.count : statement.iterable, context, current),
  );
  if (isRepeat)
    builder.countUses.push({ file, span: statement.span, operand: unwrap(statement.count) });
  else {
    // (V30 §6: a range a loop goes through as written has whole-number bounds, each its own use)
    const range = unwrap(statement.iterable);
    if (range.kind === "rangeExpression")
      for (const bound of [range.start, range.end])
        builder.rangeUses.push({ file, span: bound.span, operand: unwrap(bound) });
  }
  const rounds = isRepeat
    ? literalRounds(statement.count)
    : literalCollectionRounds(statement.iterable);
  // (rule 1.11's list reads the source: where it does not write the count or collection with literals and switch names
  // alone, the list keeps both ways, the body's and the way past the loop)
  const listed = builder.admitted(isRepeat ? statement.count : statement.iterable);
  const head = builder.node("loop-head", region, file, statement.span, loops);
  const exit = builder.node("loop-exit", region, file, null, loops);
  const inner = { ...context, loops: [...loops, head], loop: { head, exit } };
  const body = builder.node("loop-body", region, file, null, inner.loops);
  builder.loops.push({ statement, head, body, exit });
  if (statement.kind === "forStatement") {
    builder.loopBindings.set(
      siteKey(file, statement.span.start.offset, statement.span.end.offset),
      body,
    );
    builder.loopBindings.set(
      siteKey(file, statement.iterable.span.start.offset, statement.iterable.span.end.offset),
      body,
    );
  }
  // The head is where a round ends: the body runs again from it, or the loop is left.
  if (rounds === "none") {
    // P7: the body never runs.
    builder.link(counted, exit);
    builder.choose(counted, head, true, listed);
    builder.link(head, body);
    const bodyEnd = yield* compileChild(blockTask(builder, statement.body.statements, inner, body));
    builder.link(bodyEnd, head);
    return exit;
  }
  if (rounds === "one") {
    // P7: the body runs once; a `continue` ends that round, and with it the loop.
    builder.link(counted, body);
    const bodyEnd = yield* compileChild(blockTask(builder, statement.body.statements, inner, body));
    builder.link(bodyEnd, exit);
    builder.choose(counted, head, true, listed);
    builder.link(head, exit);
    return exit;
  }
  // P7: a literal count of one or more, or a non-empty literal collection, runs the body before the loop can be left.
  builder.link(counted, rounds === "some" ? body : head);
  if (rounds === "some" && !listed) builder.choose(counted, head, true, listed);
  builder.link(head, exit);
  builder.link(head, body);
  const bodyEnd = yield* compileChild(blockTask(builder, statement.body.statements, inner, body));
  builder.link(bodyEnd, head);
  return exit;
}

function* switchTask(
  builder: FlowGraphBuilder,
  statement: SwitchStatement,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  const { file, region, loops } = context;
  let cursor = current;
  for (const expression of statementExpressions(statement))
    cursor = yield* compileChild(expressionTask(builder, expression, context, cursor));
  const branches: BuildNode[] = [];
  builder.switchUses.push({
    file,
    span: statement.subject.span,
    operand: unwrap(statement.subject),
    condition: statement.subject,
    branches,
    cases: statement.cases,
  });
  const join = builder.node("join", region, file, null, loops);
  // P7: a literal subject with literal case values decides the case that runs.
  const subject = caseValueKey(statement.subject);
  // (rule 1.11's list reads a literal subject the source writes, and the value of one of literals and switch names, by
  // the same key)
  const switched = subject === undefined ? builder.listedTruth(statement.subject) : null;
  const listed =
    subject !== undefined
      ? builder.admitted(statement.subject)
        ? subject
        : undefined
      : switched === null
        ? undefined
        : scalarKey(switched).key;
  const live = decidedCases(statement, subject);
  const list = listed === subject ? live : decidedCases(statement, listed);
  for (const [index, switchCase] of statement.cases.entries()) {
    const start = builder.node("branch", region, file, null, loops);
    branches.push(start);
    builder.choose(cursor, start, live.dead[index]!, list.dead[index]!);
    const end = yield* compileChild(blockTask(builder, switchCase.body.statements, context, start));
    builder.choose(end, join, live.dead[index]!, list.dead[index]!);
  }
  const start = builder.node("branch", region, file, null, loops);
  branches.push(start);
  builder.choose(cursor, start, live.noCase, list.noCase);
  const end =
    statement.defaultBlock === null
      ? start
      : yield* compileChild(blockTask(builder, statement.defaultBlock.statements, context, start));
  builder.choose(end, join, live.noCase, list.noCase);
  return join;
}

/**
 * Which cases of a `switch` never run, and whether the way of no case never runs, when `subject` is the subject's key
 * (`caseValueKey`, P7): the first case whose values hold it runs; a case of a type test or of a value without a key
 * decides nothing.
 */
function decidedCases(
  statement: SwitchStatement,
  subject: string | undefined,
): { readonly dead: readonly boolean[]; readonly noCase: boolean } {
  let decided = false;
  let allKnown = subject !== undefined;
  const dead = statement.cases.map((switchCase) => {
    const values = switchCase.values.map(caseValueKey);
    const known =
      subject !== undefined &&
      switchCase.typeTest === null &&
      values.every((value) => value !== undefined);
    if (!known) allKnown = false;
    const never = known && (decided || !values.includes(subject));
    if (known && !decided && values.includes(subject)) decided = true;
    return never;
  });
  return { dead, noCase: allKnown && decided };
}

function* transferTask(
  builder: FlowGraphBuilder,
  statement: GotoStatement | CallFileStatement,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode | null> {
  const { file, region, loops } = context;
  if (statement.kind === "gotoStatement") for (const loop of loops) builder.leftBy.add(loop);
  const node = yield* compileChild(expressionsThenStatement(builder, statement, context, current));
  const callOut =
    statement.kind === "callFileStatement"
      ? builder.node("call-out", region, file, statement.span, loops)
      : null;
  builder.link(node, callOut);
  builder.pendingTransfers.push({ node, callOut, file, caller: region, target: statement.target });
  return callOut;
}

/** A function's region: its parameters' bindings, each after its default, then its body. */
function* functionRegion(
  builder: FlowGraphBuilder,
  declaration: FunctionDeclaration,
  context: WalkContext,
): CompileTask<void> {
  const id = builder.regions.length;
  const file = context.file;
  const sites: CallSite[] = [];
  const entry = builder.node("function-entry", id, file, null, []);
  const exit = builder.node(
    "function-exit",
    id,
    file,
    createSourceSpan(declaration.span.end, declaration.span.end),
    [],
  );
  const end = builder.node("function-void", id, file, null, []);
  const parameters = new Map<string, BuildNode>();
  const region: FunctionRegion = {
    kind: "function",
    id,
    file,
    declaration,
    entry,
    exit,
    void: end,
    parameters,
    parent: context.region,
  };
  builder.addRegion(region, sites);
  builder.link(end, exit);
  const name = declaration.name.name;
  builder.functions.set(`${file}:${name}`, region);
  if (declaration.global && !builder.globalFunctions.has(name))
    builder.globalFunctions.set(name, region);
  const inner = builder.context(id, file, context.fileRegion, region, null);
  let cursor: FlowNode = entry;
  for (const parameter of declaration.parameters) {
    const binding = builder.node("parameter", id, file, parameter.span, []);
    parameters.set(parameter.name.name, binding);
    if (parameter.defaultValue !== null) {
      // F21: an omitted argument takes the default, evaluated in the callee; a supplied one skips it.
      const own = builder.withOwn(inner);
      const value = yield* compileChild(
        expressionTask(builder, parameter.defaultValue, own, cursor),
      );
      builder.link(value, binding);
      builder.defaultChoices.push({
        function: region,
        name: parameter.name.name,
        before: cursor,
        binding,
      });
    }
    builder.link(cursor, binding);
    cursor = binding;
  }
  const last = yield* compileChild(blockTask(builder, declaration.body.statements, inner, cursor));
  builder.link(last, end);
}

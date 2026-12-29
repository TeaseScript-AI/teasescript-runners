import { hasOwnSpeaker } from "../../message-speaker.js";
import type { Expression } from "../../../ast.js";
import { compileChild, type CompileTask } from "../../../compile-continuation.js";
import { expressionParts, handlerBlocks, unwrap } from "../../../expression-children.js";
import { lazyDefaultArgument } from "../../../lazy-defaults.js";
import type { BuildNode, FlowGraphBuilder, WalkContext } from "../flow-graph.js";
import { siteKey } from "./keys.js";
import { literalCell, literalTruth, NON_NULL_LITERALS } from "./literals.js";
import type { FlowNode } from "./model.js";

/** The nodes of `expression` after `current`, in evaluation order; returns the node of its value. */
export function* expressionTask(
  builder: FlowGraphBuilder,
  expression: Expression,
  context: WalkContext,
  current: FlowNode | null,
): CompileTask<FlowNode> {
  const file = context.file;
  const start = builder.nodes.length;
  const remember = (node: BuildNode): BuildNode => {
    if (hasOwnSpeaker(expression)) builder.messageFrom(start, file, expression.span);
    const key = siteKey(file, expression.span.start.offset, expression.span.end.offset);
    builder.expressionNodes.set(key, node);
    builder.expressionSyntax.set(key, expression);
    return node;
  };
  if (expression.kind === "callExpression") {
    const lazy = lazyDefaultArgument(expression)?.argument;
    const called = yield* compileChild(
      expressionTask(builder, expression.callee, context, current),
    );
    let cursor = called;
    if (expression.presentation !== undefined)
      cursor = yield* compileChild(
        expressionTask(builder, expression.presentation, context, cursor),
      );
    for (const argument of expression.arguments)
      if (argument !== lazy)
        cursor = yield* compileChild(expressionTask(builder, argument.value, context, cursor));
    const callee = unwrap(expression.callee);
    const callIn = builder.own("call-in", context, expression.span);
    builder.link(cursor, callIn);
    if (callee.kind === "propertyAccessExpression") builder.pathGoesOn(called, callIn);
    const out = remember(builder.own("expression", context, expression.span, { expression }));
    builder.link(callIn, out);
    if (callee.kind === "identifier")
      builder.pendingCalls.push({
        callIn,
        callOut: out,
        name: callee.name,
        file,
        caller: context.region,
        call: expression,
      });
    // (V30 §6: the bounds of a range `randomInteger` draws from as written are whole-number uses, as a loop's)
    const range = expression.arguments.length === 1 ? unwrap(expression.arguments[0]!.value) : null;
    if (
      callee.kind === "identifier" &&
      callee.name === "randomInteger" &&
      range?.kind === "rangeExpression"
    )
      for (const bound of [range.start, range.end])
        builder.rangeUses.push({
          file,
          span: bound.span,
          operand: unwrap(bound),
          subject: "randomInteger",
        });
    if (lazy === undefined) return out;
    // A `get` on a list literal with a literal index uses its default exactly when the list has no such position
    // (`literalCell`); a dict literal's default stays one of the two (#7439).
    let runs: "never" | "always" | "maybe" = "maybe";
    if (callee.kind === "propertyAccessExpression" && callee.property.name === "get") {
      const index = expression.arguments[0];
      const cell =
        index === undefined || unwrap(callee.object).kind !== "listLiteral"
          ? undefined
          : literalCell(callee.object, index.value);
      if (cell !== undefined) runs = cell === null ? "always" : "never";
    }
    const accepted = remember(builder.own("default-accepted", context, expression.span));
    if (runs !== "never") {
      const first = builder.nodes.length;
      const last = yield* compileChild(expressionTask(builder, lazy.value, context, out));
      builder.link(last, accepted);
      // (a typed parse's default reads the state at the call, which no event separates from it)
      if (callee.kind === "identifier" && callee.name === "fromJson")
        builder.snapshotFrom(first, out);
    } else {
      const first = builder.nodes.length;
      const last = yield* compileChild(expressionTask(builder, lazy.value, context, null));
      builder.skippedInto.set(last, accepted);
      // (a default its literals rule out is not on rule 1.11's list: it may run)
      builder.joinDead(first, out, "may-run");
    }
    if (runs !== "always") builder.link(out, accepted);
    return accepted;
  }
  if (
    expression.kind === "binaryExpression" &&
    (expression.operator === "and" ||
      expression.operator === "or" ||
      expression.operator === "otherwise")
  ) {
    if (expression.operator !== "otherwise") builder.logicals.push({ file, expression });
    const left = yield* compileChild(expressionTask(builder, expression.left, context, current));
    let runs: "never" | "always" | "maybe" = "maybe";
    // (rule 1.11's list: the right side that a left side written with literals and switch names alone rules out, or the
    // way past it; an `otherwise`'s fallback is not on it)
    let listedNever = false;
    let listedAlways = false;
    if (expression.operator === "otherwise") {
      const leftValue = unwrap(expression.left);
      if (leftValue.kind === "nullLiteral") runs = "always";
      else if (NON_NULL_LITERALS.has(leftValue.kind)) runs = "never";
      listedAlways = runs === "always";
    } else {
      const value = literalTruth(expression.left, builder.truths);
      if (value !== null) runs = value === (expression.operator === "and") ? "always" : "never";
      const listed = builder.listedTruth(expression.left);
      listedNever = listed !== null && listed !== (expression.operator === "and");
      listedAlways = listed !== null && !listedNever;
    }
    const node = remember(builder.own("expression", context, expression.span, { expression }));
    if (runs !== "never") {
      const first = builder.nodes.length;
      const right = yield* compileChild(expressionTask(builder, expression.right, context, left));
      builder.link(right, node);
      const entry = builder.nodes[first];
      if (entry?.predecessors.some((node) => node === left) === true) {
        builder.settle(left, entry, false, listedNever);
        if (expression.operator !== "otherwise")
          builder.decide(left, entry, expression.operator === "and");
      }
    } else {
      const first = builder.nodes.length;
      const right = yield* compileChild(expressionTask(builder, expression.right, context, null));
      builder.skippedInto.set(right, node);
      builder.joinDead(first, left, listedNever ? "cannot-run" : "may-run");
    }
    // (the way past the right side, by both decisions; where liveness alone rules it out, a dead edge the list passes)
    if (runs !== "always" || !listedAlways) {
      builder.choose(left, node, runs === "always", listedAlways);
      if (expression.operator !== "otherwise")
        builder.decide(left, node, expression.operator === "or");
    }
    return node;
  }
  if (expression.kind === "loadExpression" && expression.defaultValue !== null) {
    const key = yield* compileChild(expressionTask(builder, expression.key, context, current));
    const probe = builder.own("default-probe", context, expression.span);
    builder.link(key, probe);
    const first = builder.nodes.length;
    const value = yield* compileChild(
      expressionTask(builder, expression.defaultValue, context, probe),
    );
    // (a typed load's default reads the state at the load, which no event separates from it)
    builder.snapshotFrom(first, probe);
    const node = remember(builder.own("expression", context, expression.span, { expression }));
    builder.link(value, node);
    builder.link(probe, node);
    return node;
  }
  if (expression.kind === "indexExpression")
    builder.indexUses.push({ file, span: expression.span, operand: unwrap(expression.index) });
  // (a play's `<count> times` is a whole-number use, as the statement's, V30 §12, #3742)
  if (expression.kind === "playMediaExpression" && expression.repeat?.kind === "times")
    builder.countUses.push({
      file,
      span: expression.repeat.count.span,
      operand: unwrap(expression.repeat.count),
      subject: "play",
    });
  if (expression.kind === "dictLiteral")
    for (const entry of expression.entries)
      builder.keyUses.push({ file, span: entry.key.span, operand: unwrap(entry.key) });
  let cursor = current;
  let first: FlowNode | null = null;
  for (const part of expressionParts(expression)) {
    cursor = yield* compileChild(expressionTask(builder, part, context, cursor));
    first ??= cursor;
  }
  const node = remember(builder.own("expression", context, expression.span, { expression }));
  builder.link(cursor, node);
  if (expression.kind === "identifier") builder.pathRoot(node);
  else if (
    expression.kind === "propertyAccessExpression" ||
    expression.kind === "indexExpression" ||
    expression.kind === "parenthesizedExpression"
  )
    builder.pathGoesOn(first, node);
  for (const block of handlerBlocks(expression))
    yield* compileChild(builder.handlerRegion(block, node, context, expression.kind));
  return node;
}

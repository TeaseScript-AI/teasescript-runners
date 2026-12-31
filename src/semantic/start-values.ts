import type { Expression, GlobalStatement, SpeakerDeclaration } from "../ast.js";
import { expressionChildren } from "../expression-children.js";
import type { SemanticValidator } from "../semantic.js";
import { startValueMessage, startValueOwner } from "../start-value-rules.js";
import { semanticCode } from "./diagnostics.js";
import type { SemanticScope } from "./scope.js";

/**
 * Validates a start value: a global's value at session start, or a speaker property. It runs before the story, so
 * it may use literals, the globals and speakers set up before it, host globals, operators, and `load` (ADR 0022 §6).
 * `contextualSpeaker` is a speaker's own name, which its properties may use.
 */
export function validateStartValue(
  validator: SemanticValidator,
  value: Expression,
  scope: SemanticScope,
  owner: GlobalStatement | SpeakerDeclaration,
  contextualSpeaker: string | null,
): void {
  validator.validateExpression(value, scope, contextualSpeaker);
  const speaker = owner.kind === "speakerDeclaration";
  const subject = startValueOwner(owner);
  const order = validator.project.order(owner);
  const work = [value];
  while (work.length > 0) {
    const expression = work.pop()!;
    const part = startValuePart(expression);
    if (typeof part !== "string") {
      for (const child of part) work.push(child);
      continue;
    }
    // (a use of an enum that is not bound has its own error)
    if (part === "call" && isOfEnum(expression, scope)) continue;
    if (part !== "name" || expression.kind !== "identifier") {
      validator.report(
        semanticCode.invalidStartValue,
        startValueMessage(subject, { kind: part === "effect" ? "effect" : "call" }),
        expression.span,
        true,
      );
      continue;
    }
    if (expression.name === "speaker" && contextualSpeaker !== null) continue;
    const binding = scope.resolve(expression.name);
    // (the name of a function or an enum has its own error)
    if (binding === undefined || ["global", "function", "enum"].includes(binding.kind)) continue;
    const used = binding.project;
    if (used === undefined) {
      validator.report(
        semanticCode.invalidStartValue,
        startValueMessage(subject, {
          kind: "local",
          name: expression.name,
          defaulted: owner.kind === "globalStatement" && owner.assignment !== null,
        }),
        expression.span,
        true,
      );
    } else if (used.order !== null && (used.order > order || (used.order === order && !speaker))) {
      validator.report(
        semanticCode.invalidStartValue,
        startValueMessage(
          subject,
          used.order === order ? { kind: "itself" } : { kind: "later", name: expression.name },
        ),
        expression.span,
        true,
      );
    }
  }
}

/** Whether a call is one of an enum's, or of what such a call gives, as in `Mood.toList().first`. */
function isOfEnum(call: Expression, scope: SemanticScope): boolean {
  let node = call;
  for (;;) {
    if (node.kind === "callExpression") node = node.callee;
    else if (node.kind === "propertyAccessExpression" || node.kind === "indexExpression")
      node = node.object;
    else if (node.kind === "parenthesizedExpression") node = node.expression;
    else return node.kind === "identifier" && scope.lookup(node.name)?.enum !== undefined;
  }
}

/**
 * What `expression` uses by itself in a value that is set before the story runs: an `effect`, a `call`, or the `name` of
 * something else. Otherwise the parts to look into.
 */
export function startValuePart(
  expression: Expression,
): "effect" | "call" | "name" | readonly Expression[] {
  switch (expression.kind) {
    case "interactionExpression":
    case "sayExpression":
    case "showButtonExpression":
    case "showPopupExpression":
    case "importTextExpression":
    case "timerExpression":
    case "playMediaExpression":
    case "showCameraExpression":
    case "showPermanentButtonExpression":
      return "effect";
    case "callExpression":
    case "tagQueryExpression":
      // A script reference is made without effects, like a literal; its arguments follow the same rules.
      return expression.kind === "callExpression" &&
        expression.callee.kind === "identifier" &&
        expression.callee.name === "script"
        ? expression.arguments.map(({ value }) => value)
        : "call";
    case "identifier":
      return "name";
    default:
      return [...expressionChildren(expression)];
  }
}

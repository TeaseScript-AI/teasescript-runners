import { isMessagePresentationOption } from "./message-presentation.js";
import type { Expression, ObjectLiteral, Program, Statement } from "./ast.js";
import { markupColorProblem, messageColorProblem, normalizeColor } from "./color.js";
import { knownVisibleText, staticVisibleText, type KnownValue } from "./static-evaluation.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { rejectedColorTag } from "./message-markup.js";
import { syntaxNodes } from "./parser/syntax-nodes.js";
import { messageText } from "./runtime/values/text-length.js";
import { quotedText } from "./runtime/values/value-text.js";

/** The speaker properties that are presentation options, which `presentationPropertyDiagnostics` checks. */
const SPEAKER_PRESENTATION_PROPERTIES: ReadonlySet<string> = new Set([
  "presentation",
  "color",
  "bubble",
  "prose",
]);

/** The text a check reads from an expression whose value it knows, else `undefined`. */
type Shown = (expression: Expression) => string | undefined;

function presentationPropertyDiagnostics(
  name: string,
  expression: Expression,
  shown: Shown = staticVisibleText,
): readonly Diagnostic[] {
  while (expression.kind === "parenthesizedExpression") expression = expression.expression;
  if ((name === "bubble" || name === "prose") && expression.kind === "objectLiteral") {
    return expression.properties.flatMap((property) =>
      isMessagePresentationOption(name, property.name.name)
        ? presentationPropertyDiagnostics(property.name.name, property.value, shown)
        : [
            createDiagnostic(
              DiagnosticSeverity.Error,
              "TSC008",
              `Unknown ${name} presentation option '${property.name.name}'.`,
              property.name.span,
            ),
          ],
    );
  }
  const text = shown(expression);
  if (text === undefined || expression.kind === "nullLiteral") return [];
  let message: string | null = null;
  // The value is named, as the error may be on a variable whose value is written elsewhere.
  if ((name === "color" || name === "background") && normalizeColor(text) === null)
    message = messageColorProblem(name, text, quotedText(messageText(text)));
  if ((name === "position" || name === "align") && !["left", "center", "right"].includes(text))
    message = `A message's ${name} must be "left", "center", or "right".`;
  if ((name === "presentation" || name === "kind") && text !== "bubble" && text !== "prose")
    message = `A message's presentation must be "bubble" or "prose".`;
  return message === null
    ? []
    : [createDiagnostic(DiagnosticSeverity.Error, "TSC008", message, expression.span)];
}

export function messageColorDiagnostics(
  expression: Expression,
  shown: Shown = staticVisibleText,
): readonly Diagnostic[] {
  const text = shown(expression);
  const rejected = text === undefined ? null : rejectedColorTag(text);
  if (rejected === null) return [];
  const message = markupColorProblem(
    `'${messageText(rejected.written)}'`,
    rejected.name,
    rejected.color,
  );
  return [createDiagnostic(DiagnosticSeverity.Error, "TSC008", message, expression.span)];
}

/**
 * The problems above at every authored place of `program` whose value `known` gives, such as a colour held in a variable
 * or joined from texts (V30 §37): a speaker's presentation properties, the options of a message's or a question's mode,
 * and the text of a `say`, in source order.
 */
export function knownPresentationDiagnostics(
  program: Program,
  known: (expression: Expression) => KnownValue | undefined,
): readonly Diagnostic[] {
  // A known `null` leaves the option at its default, as a written one does.
  const shown = (expression: Expression) => {
    const value = known(expression);
    return value === null ? undefined : knownVisibleText(value);
  };
  const found: Diagnostic[] = [];
  const options = (presentation: ObjectLiteral | null | undefined) => {
    for (const property of presentation?.properties ?? [])
      found.push(...presentationPropertyDiagnostics(property.name.name, property.value, shown));
  };
  for (const node of syntaxNodes(program)) {
    // EVIDENCE: invariant: the parser builds every statement and expression as an object with its `kind`.
    const command = node as Statement | Expression;
    switch (command.kind) {
      case "speakerDeclaration":
        for (const property of command.properties)
          if (SPEAKER_PRESENTATION_PROPERTIES.has(property.name.name))
            found.push(
              ...presentationPropertyDiagnostics(property.name.name, property.value, shown),
            );
        break;
      case "sayStatement":
      case "sayExpression":
        options(command.presentation);
        found.push(...messageColorDiagnostics(command.value, shown));
        break;
      case "interactionExpression":
      case "callExpression":
        options(command.presentation);
        break;
    }
  }
  return found.sort((left, right) => left.span.start.offset - right.span.start.offset);
}

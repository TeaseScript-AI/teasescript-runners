import { isMessagePresentationOption } from "./message-presentation.js";
import type {
  AssignmentStatement,
  Expression,
  ObjectLiteral,
  Program,
  PropertyAccessExpression,
  Statement,
} from "./ast.js";
import { markupColorProblem, messageColorProblem, normalizeColor } from "./color.js";
import { knownVisibleText, staticVisibleText, type KnownValue } from "./static-evaluation.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { rejectedColorTag } from "./message-markup.js";
import { syntaxNodes } from "./parser/syntax-nodes.js";
import { messageText } from "./runtime/values/text-length.js";
import { quotedText } from "./runtime/values/value-text.js";
import { shownChoice } from "./runtime/values/value-types.js";

/** The speaker properties that are presentation options, which `presentationPropertyDiagnostics` checks. */
const SPEAKER_PRESENTATION_PROPERTIES: ReadonlySet<string> = new Set([
  "presentation",
  "color",
  "bubble",
  "prose",
]);

/** The text a check reads from an expression whose value it knows, else `undefined`. */
type Shown = (expression: Expression) => string | undefined;
/** The value a check knows of an expression, else `undefined`. */
type Known = (expression: Expression) => KnownValue | undefined;
/** Whether a store into the property may only reach speakers the type check names. */
type Reaches = (target: PropertyAccessExpression) => boolean;

function presentationPropertyDiagnostics(
  name: string,
  expression: Expression,
  known: Known,
): readonly Diagnostic[] {
  while (expression.kind === "parenthesizedExpression") expression = expression.expression;
  if ((name === "bubble" || name === "prose") && expression.kind === "objectLiteral") {
    return expression.properties.flatMap((property) =>
      isMessagePresentationOption(name, property.name.name)
        ? presentationPropertyDiagnostics(property.name.name, property.value, known)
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
  const value = known(expression);
  // A known `null` leaves the option at its default, as a written one does.
  if (value === undefined || value === null) return [];
  const text = knownVisibleText(value);
  let message: string | null = null;
  // The value is named, as the error may be on a variable whose value is written elsewhere: a scalar by its text, any
  // other value, such as a list, as a message lists it ("Authored colours", V30 §37).
  if ((name === "color" || name === "background") && normalizeColor(text ?? value) === null)
    message = messageColorProblem(
      name,
      text ?? value,
      text === undefined ? shownChoice(value) : quotedText(messageText(text)),
    );
  if (text === undefined) return toDiagnostics(message, expression);
  if ((name === "position" || name === "align") && !["left", "center", "right"].includes(text))
    message = `A message's ${name} must be "left", "center", or "right".`;
  if ((name === "presentation" || name === "kind") && text !== "bubble" && text !== "prose")
    message = `A message's presentation must be "bubble" or "prose".`;
  return toDiagnostics(message, expression);
}

function toDiagnostics(message: string | null, expression: Expression): readonly Diagnostic[] {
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
 * or joined from texts (V30 §37): a speaker's presentation properties, a colour stored into one where `reaches` says
 * that the target is a property of speakers the type check names (`storedColors`), the options of a message's or a
 * question's mode, and the text of a `say`, in source order.
 */
export function knownPresentationDiagnostics(
  program: Program,
  known: Known,
  reaches: Reaches,
): readonly Diagnostic[] {
  // (a message's text: the visible text of a known scalar, where a known `null` shows no markup)
  const shown = (expression: Expression) => {
    const value = known(expression);
    return value === null ? undefined : knownVisibleText(value);
  };
  const found: Diagnostic[] = [];
  const options = (presentation: ObjectLiteral | null | undefined) => {
    for (const property of presentation?.properties ?? [])
      found.push(...presentationPropertyDiagnostics(property.name.name, property.value, known));
  };
  for (const node of syntaxNodes(program)) {
    // EVIDENCE: invariant: the parser builds every statement and expression as an object with its `kind`.
    const command = node as Statement | Expression;
    switch (command.kind) {
      case "speakerDeclaration":
        for (const property of command.properties)
          if (SPEAKER_PRESENTATION_PROPERTIES.has(property.name.name))
            found.push(
              ...presentationPropertyDiagnostics(property.name.name, property.value, known),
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
      case "assignmentStatement":
        found.push(...storedColors(command, reaches, known));
        break;
    }
  }
  return found.sort((left, right) => left.span.start.offset - right.span.start.offset);
}

/**
 * A colour stored into a speaker, judged as its declaration's is ("Authored colours", V30 §37): its `color`,
 * and the `color` and `background` of an option object written into its `bubble` or `prose`. Their other options are
 * checked at each message that uses them (V30 §37), not here.
 */
function storedColors(
  store: AssignmentStatement,
  reaches: Reaches,
  known: Known,
): readonly Diagnostic[] {
  const { target, value } = store;
  if (store.operator !== "=" || target.kind !== "propertyAccessExpression" || !reaches(target))
    return [];
  const field = target.property.name;
  if (field === "color") return presentationPropertyDiagnostics(field, value, known);
  let options = value;
  while (options.kind === "parenthesizedExpression") options = options.expression;
  if ((field !== "bubble" && field !== "prose") || options.kind !== "objectLiteral") return [];
  return options.properties.flatMap((property) =>
    property.name.name === "color" || property.name.name === "background"
      ? presentationPropertyDiagnostics(property.name.name, property.value, known)
      : [],
  );
}

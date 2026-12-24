import { isMessagePresentationOption } from "./message-presentation.js";
import type {
  AssignmentStatement,
  CallExpression,
  Expression,
  InteractionExpression,
  ObjectLiteral,
  Program,
  PropertyAccessExpression,
  Statement,
} from "./ast.js";
import { isAskImageCall } from "./capture-call.js";
import { markupColorProblem, messageColorProblem, normalizeColor } from "./color.js";
import {
  knownVisibleText,
  staticChoiceValue,
  staticVisibleText,
  type KnownValue,
} from "./static-evaluation.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { namedAskArguments, unwrap } from "./expression-children.js";
import { rejectedColorTag } from "./message-markup.js";
import { syntaxNodes } from "./parser/syntax-nodes.js";
import { messageText } from "./runtime/values/text-length.js";
import { quotedText } from "./runtime/values/value-text.js";
import { shownChoice } from "./runtime/values/value-types.js";
import type { SourceSpan } from "./source.js";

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
/** Which places cannot run (`WayFacts.cannotRun`), and an error there as its warning (ADR 0021 rule 1.11). */
interface DeadCode {
  readonly cannotRun: (span: SourceSpan) => boolean;
  readonly parked: (error: Diagnostic) => Diagnostic;
}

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
 * The problems above at every authored place of `program` whose value `known` gives (V30 §37), a colour stored where
 * `reaches` says that the target is a property of speakers the type check names included, and in the text written in
 * what an ask says; in source order. In code that cannot run each is a warning, but for a speaker's declaration (ADR
 * 0021 rule 1.11).
 */
export function knownPresentationDiagnostics(
  program: Program,
  known: Known,
  reaches: Reaches,
  dead: DeadCode,
): readonly Diagnostic[] {
  // (a message's text: the visible text of a known scalar, where a known `null` shows no markup)
  const shown = (expression: Expression) => {
    const value = known(expression);
    return value === null ? undefined : knownVisibleText(value);
  };
  // (the text written in an ask alone, since a test around the ask may keep another known value out, #8081; none where
  // the analysis stopped before it knew any value, which says of no code that it cannot run)
  const written = (expression: Expression) =>
    known(expression) === undefined ? undefined : staticVisibleText(expression);
  const found: Diagnostic[] = [];
  const declared: Diagnostic[] = [];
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
            declared.push(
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
        for (const text of saidByAsk(command))
          found.push(...messageColorDiagnostics(text, written));
        break;
      case "assignmentStatement":
        found.push(...storedColors(command, reaches, known));
        break;
    }
  }
  return [...declared, ...parkedWhereDead(program, found, dead)].sort(
    (left, right) => left.span.start.offset - right.span.start.offset,
  );
}

/** `errors`, each inside a part of `program` that cannot run as its warning. */
function parkedWhereDead(
  program: Program,
  errors: readonly Diagnostic[],
  { cannotRun, parked }: DeadCode,
): readonly Diagnostic[] {
  if (errors.length === 0) return errors;
  const spans = [...syntaxNodes(program)].flatMap((node) => {
    // EVIDENCE: invariant: the parser gives every statement and expression its `span`.
    const { span } = node as Partial<Statement | Expression>;
    return span !== undefined && cannotRun(span) ? [span] : [];
  });
  return errors.map((error) =>
    spans.some(
      ({ start, end }) =>
        start.offset <= error.span.start.offset && error.span.end.offset <= end.offset,
    )
      ? parked(error)
      : error,
  );
}

/**
 * The texts an ask certainly says in the chat as `say` does (V30 §20): its question, a form's `outro:`, and the
 * `description:` of its fields written in place (`literalFields`); none for a call that is no ask.
 */
function saidByAsk(ask: InteractionExpression | CallExpression): readonly Expression[] {
  const named =
    ask.kind === "interactionExpression"
      ? namedAskArguments(ask)
      : isAskImageCall(ask)
        ? ask.arguments.map((argument) => ({
            name: argument.kind === "namedArgument" ? argument.name.name : "message",
            value: argument.value,
          }))
        : [];
  return named.flatMap(({ name, value }) =>
    name === "message" || name === "outro"
      ? [value]
      : name === "fields"
        ? literalFields(value)
            .flatMap(literalProperties)
            .flatMap((part) => (part.name.name === "description" ? [part.value] : []))
        : [],
  );
}

/**
 * The fields a form certainly has, written in place as an object or a dict (V30 §20); none for any other expression. A
 * dict's later equal key replaces an entry (V30 §40), so one before a computed key, or with one, counts only as the last.
 */
function literalFields(fields: Expression): readonly Expression[] {
  const written = unwrap(fields);
  if (written.kind !== "dictLiteral") return literalProperties(written).map((field) => field.value);
  const { entries } = written;
  const computed = entries.findLastIndex((entry) => staticChoiceValue(entry.key) === undefined);
  return entries.slice(Math.min(computed + 1, entries.length - 1)).map((entry) => entry.value);
}

/** The properties of an object written in place, in parentheses or not; none for any other expression. */
function literalProperties(expression: Expression): ObjectLiteral["properties"] {
  const written = unwrap(expression);
  return written.kind === "objectLiteral" ? written.properties : [];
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

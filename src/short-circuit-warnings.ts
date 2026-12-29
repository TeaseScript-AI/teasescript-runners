import type { BinaryExpression, Expression, Program } from "./ast.js";
import { isAskImageCall, isLockCall, isTakePhotoCall } from "./capture-call.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { expressionChildren } from "./expression-children.js";
import { syntaxNodes } from "./parser/syntax-nodes.js";

/** The warning for a right side of `and` or `or` that holds something the player sees or answers (V30 §5). */
const SHORT_CIRCUIT_CODE = "TSV077";
/** The word a form's source starts with, matched where the form starts. */
const FORM_WORD = /[A-Za-z]+/uy;

/**
 * A warning for every `and` and `or` whose right side holds, at any depth, something the player sees or answers, which
 * runs only when the left side lets it (V30 §5): one warning per operator, for the first such form of its own right
 * side, which leaves out a nested `and` or `or`'s right side. The warnings come in source order.
 */
export function shortCircuitWarnings(program: Program, source: string): readonly Diagnostic[] {
  const found: Diagnostic[] = [];
  for (const node of syntaxNodes(program)) {
    if (node.kind === "binaryExpression") {
      // EVIDENCE: invariant: this kind belongs to the binary expression node alone.
      const binary = node as BinaryExpression;
      if (isShortCircuit(binary)) {
        const form = firstSeenForm(binary.right);
        if (form !== null) found.push(warning(binary, form, source));
      }
    }
  }
  return inSourceOrder(found, source.length);
}

/**
 * `found` by where each starts, without a sort, in storage for the k warnings and one pass over the n offsets of the
 * source: two operators' right sides never start at one offset, since a nested one starts after its own left side.
 */
function inSourceOrder(found: Diagnostic[], length: number): readonly Diagnostic[] {
  if (found.length < 2) return found;
  const byStart = new Map(found.map((diagnostic) => [diagnostic.span.start.offset, diagnostic]));
  const ordered: Diagnostic[] = [];
  for (let offset = 0; offset <= length && ordered.length < found.length; offset++) {
    const diagnostic = byStart.get(offset);
    if (diagnostic !== undefined) ordered.push(diagnostic);
  }
  return ordered;
}

function isShortCircuit(
  expression: Expression,
): expression is BinaryExpression & { readonly operator: "and" | "or" } {
  return (
    expression.kind === "binaryExpression" &&
    (expression.operator === "and" || expression.operator === "or")
  );
}

/** The first form of `operand` the player sees or answers, outside a nested `and` or `or`'s right side, or `null`. */
function firstSeenForm(operand: Expression): Expression | null {
  const work = [operand];
  while (work.length > 0) {
    const current = work.pop()!;
    if (seenOrAnswered(current)) return current;
    const children = isShortCircuit(current) ? [current.left] : expressionChildren(current);
    for (let i = children.length - 1; i >= 0; i--) work.push(children[i]!);
  }
  return null;
}

/**
 * Whether `expression` is a form that may show the player something or ask for an answer (V30 §5, #3845): an ask
 * (§20), `askImage` (§20), `importText` (§31), `takePhoto` (§33), a lock call (§13), or a `say`, button, popup,
 * permanent button, camera view, media or timer used as a value, also a hidden timer or a lock call that gives every
 * opener. A call of any other function, and a method, is not, whatever its body does.
 */
function seenOrAnswered(expression: Expression): boolean {
  switch (expression.kind) {
    case "interactionExpression":
    case "sayExpression":
    case "showButtonExpression":
    case "showPopupExpression":
    case "importTextExpression":
    case "showPermanentButtonExpression":
    case "showCameraExpression":
    case "playMediaExpression":
    case "timerExpression":
      return true;
    case "callExpression":
      return isAskImageCall(expression) || isTakePhotoCall(expression) || isLockCall(expression);
    case "identifier":
    case "booleanLiteral":
    case "nullLiteral":
    case "numberLiteral":
    case "durationLiteral":
    case "unitExpression":
    case "angleExpression":
    case "stringLiteral":
    case "regexLiteral":
    case "listLiteral":
    case "objectLiteral":
    case "setLiteral":
    case "dictLiteral":
    case "parenthesizedExpression":
    case "propertyAccessExpression":
    case "indexExpression":
    case "unaryExpression":
    case "binaryExpression":
    case "rangeExpression":
    case "loadExpression":
    case "tagQueryExpression":
    case "typeTestExpression":
      return false;
  }
}

function warning(
  binary: BinaryExpression & { readonly operator: "and" | "or" },
  form: Expression,
  source: string,
): Diagnostic {
  // Every such form's source starts with its word, as `askBoolean`, `say`, `timer` or `takePhoto`.
  FORM_WORD.lastIndex = form.span.start.offset;
  const word = FORM_WORD.exec(source)?.[0] ?? "";
  const operator = binary.operator;
  const outcome = operator === "and" ? "true" : "false";
  const keep =
    operator === "and"
      ? "write the right side inside an 'if' on the left side"
      : "write the right side in the 'else' of an 'if' on the left side";
  return createDiagnostic(
    DiagnosticSeverity.Warning,
    SHORT_CIRCUIT_CODE,
    `'${word}' on the right of '${operator}' runs only when the left side is ${outcome}, so whatever it would show or ` +
      `ask happens only then. If both sides should always run and the right side does not rely on the left one being ` +
      `${outcome}, put each side's value in its own variable first and join the variables with '${operator}'. To keep ` +
      `the skip, ${keep}.`,
    binary.right.span,
  );
}

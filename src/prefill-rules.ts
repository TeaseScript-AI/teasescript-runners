/**
 * An ask's `prefill:` (V30 §20 "Prefilled answers") as both type checkers judge it by its type: the answer the field
 * accepts, and one known to be `null` or blank is an error, but a literal one, which warns (`emptyLiteralPrefill`). The
 * runtime checks any other prefill when the field opens.
 */

import type { ChoiceAsk } from "./ask-options.js";
import type { Expression, InteractionExpression } from "./ast.js";
import { conversionTo } from "./conversions.js";
import { isValidInteractionPrefill, numberAnswerText } from "./interaction-answers.js";
import { staticVisibleText } from "./static-evaluation.js";
import { staticNumber } from "./static-number.js";
import {
  BOOLEAN_TYPE,
  DATE_TYPE,
  DATETIME_TYPE,
  INTEGER_TYPE,
  isAssignable,
  isKnown,
  isNullable,
  isScalar,
  nonNullType,
  NUMBER_TYPE,
  resolved,
  STRING_TYPE,
  TIME_TYPE,
  type StaticType,
} from "./static-types.js";
import { unwrap } from "./expression-children.js";
import { writtenName } from "./operation-check-support.js";
import { describeValue } from "./static-types/type-names.js";

/** A prefill's problem: its code and its sentence. */
interface PrefillProblem {
  readonly code: "TSV039" | "TSV043";
  readonly message: string;
}

/**
 * What takes a `prefill:` checked here: an ask but a choice ask with options, or `importText`, whose prefill is checked
 * as `askText`'s.
 */
export type PrefillKind = Exclude<InteractionExpression["interactionKind"], ChoiceAsk> | "import";

const EMPTY_FIELD_FIX = " Remove 'prefill:' to start with an empty field.";
/** The fix for a number where a whole number is required; nothing truncates silently (ADR 0021 rule 2.2). */
export const ROUND_FIX = " Round it with floor(...), round(...), or ceil(...)";
const TEMPORAL = {
  date: ["askDate", DATE_TYPE],
  time: ["askTime", TIME_TYPE],
  datetime: ["askDateTime", DATETIME_TYPE],
} as const;

/**
 * The problem of a prefill of `type` at an ask of `kind`, or `null`; `widened`, why a `number` prefill of `askInteger`
 * is one, where a widened variable explains it (ADR 0021 rule 1.2), else "".
 */
export function prefillProblem(
  kind: PrefillKind,
  expression: Expression,
  type: StaticType,
  widened: () => string,
): PrefillProblem | null {
  // A password is typed by the person who knows it, never suggested (V30 §20).
  if (kind === "password")
    return {
      code: "TSV043",
      message:
        "askPassword takes no 'prefill:', since a password is never suggested. Remove 'prefill:'.",
    };
  const error = (message: string): PrefillProblem => ({ code: "TSV039", message });
  const name = expression.kind === "identifier" ? writtenName(expression) : null;
  const nonNull = nonNullType(type);
  const value = nonNull.kind === "never" ? resolved(type) : nonNull;
  const holds = !isKnown(type)
    ? ""
    : name === null
      ? `, not ${describeValue(type)}`
      : `, but '${name}' holds ${describeValue(type)}`;
  if (kind === "boolean") {
    if (resolved(type).kind === "null")
      return error(
        "The prefill of the default yes/no buttons must be true or false, not null. Remove 'prefill:' to preselect no button.",
      );
    return isAssignable(BOOLEAN_TYPE, value)
      ? null
      : error(`The prefill of the default yes/no buttons must be true or false${holds}.`);
  }
  if (kind === "date" || kind === "time" || kind === "datetime") {
    // A date or time field shows its prefill as ISO text; text is converted first (V30 §20, §35).
    const [ask, expected] = TEMPORAL[kind];
    return isAssignable(expected, value)
      ? null
      : error(
          `The prefill of ${ask} must be ${describeValue(expected)}${holds}.${
            resolved(type).kind === "null"
              ? EMPTY_FIELD_FIX
              : isScalar(type, "string")
                ? ` Convert the text with ${conversionTo(kind)}(...).`
                : ""
          }`,
        );
  }
  const fix =
    resolved(type).kind === "null"
      ? EMPTY_FIELD_FIX
      : kind === "integer" || kind === "number"
        ? numberPrefillFix(expression)
        : textPrefillFix(expression, name);
  if (kind === "integer") {
    // A non-whole prefill is never rounded; a number variable may be one that widened (rule 1.2).
    if (isScalar(value, "number"))
      return error(
        `The prefill of askInteger must be a whole number (integer)${holds}.${widened()}${ROUND_FIX}.`,
      );
    if (!isAssignable(INTEGER_TYPE, value))
      return error(
        `The prefill of askInteger must be a whole number (integer)${holds}.${resolved(type).kind === "null" || isNullable(type) ? fix : " Use a whole number, such as 'prefill: 10'."}`,
      );
    return Number.isSafeInteger(staticNumber(expression) ?? 0)
      ? null
      : error(
          `The prefill of askInteger must be a whole number from ${-Number.MAX_SAFE_INTEGER} through ${Number.MAX_SAFE_INTEGER}. Use a smaller number, or remove 'prefill:'.`,
        );
  }
  if (kind === "number")
    return isAssignable(NUMBER_TYPE, value)
      ? null
      : error(`The prefill of askNumber must be a number${holds}.${fix}`);
  const asking = kind === "import" ? "importText" : "askText";
  return isAssignable(STRING_TYPE, value)
    ? null
    : error(`The prefill of ${asking} must be text${holds}.${fix}`);
}

/**
 * The sentence for the start of a form field, `field` as messages name it, known to be `null` but not written so;
 * `submits`: its form submits by itself, so an empty field would stop the script.
 */
export function nullStartMessage(field: string, start: Expression, submits: boolean): string {
  const value = start.kind === "identifier" ? `from '${start.name}', which holds null` : "as null";
  return `${field} cannot start ${value}. ${
    submits
      ? `Give the field a start value, because onTimeout: "submit" needs one in every field.`
      : "Remove 'value:' to start with an empty field."
  }`;
}

/** The sentence for a text prefill known to be blank, but a literal one, which warns (`emptyLiteralPrefill`). */
export function blankPrefillMessage(asking: "askText" | "importText"): string {
  return `The prefill of ${asking} must contain a non-whitespace character.${EMPTY_FIELD_FIX}`;
}

/** How to offer a non-text prefill as text: interpolate it explicitly. */
function textPrefillFix(expression: Expression, name: string | null): string {
  if (name !== null) return ` Write it as text: 'prefill: "\${${name}}"'.`;
  const literal = unwrap(expression);
  if (literal.kind === "numberLiteral")
    return ` Write it as text: 'prefill: "${numberAnswerText(literal.value)}"'.`;
  return " Write it as text with interpolation: 'prefill: \"${...}\"'.";
}

/** How to offer a number prefill: write number text as a number. */
function numberPrefillFix(expression: Expression): string {
  const text = staticVisibleText(expression);
  return text !== undefined && isValidInteractionPrefill("number", text)
    ? ` Write it as a number: 'prefill: ${text.trim()}'.`
    : " Use a number, such as 'prefill: 10'.";
}

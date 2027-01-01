import { ASK_NAMES } from "../../../../src/language-facts.js";
import type { Expression, InteractionExpression } from "../../../../src/ast.js";
import { isChoiceAsk } from "../../../../src/ask-options.js";
import { askOperands } from "../../../../src/expression-children.js";
import { isBlankTextAnswer } from "../../../../src/interaction-answers.js";
import { RuntimeFault } from "../../../../src/runtime/errors.js";
import type { SerializableRuntimeValue } from "../../../../src/values/value-shapes.js";
import { expandChoiceOptions } from "../../../../src/runtime/actions/choice-options.js";
import { fieldText } from "../../../../src/runtime/values/value-text.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../../../src/temporal.js";

/*
 * The derived oracle's asks (#2488): an ask's run by V30 §19 and §20, up to the request it opens. It reads the source,
 * never the plan; `fieldText` and `expandChoiceOptions` are the runtime's. The question fails at itself (TSR021), a hint
 * (TSR021), a prefill its field does not take and a choice's buttons (TSR052) at the ask.
 */

/**
 * What an ask's run does up to its request: the question it has said, if any, and then a failure with its code and
 * site, or a wait.
 */
export type AskEnd = {
  readonly said: string | null;
  readonly failure?: { readonly code: string; readonly start: number; readonly end: number };
};

/** A value as `evaluate` reads it; a read that fails ends the run itself. */
type Read = (expression: Expression) => SerializableRuntimeValue;

/** The field text of a value, or the code it fails with (`fieldText`, the runtime's one rule for a shown text). */
function textOf(
  value: SerializableRuntimeValue,
  ask: InteractionExpression,
): { readonly text: string } | { readonly code: string } {
  try {
    return { text: fieldText(value, ask.span, DEFAULT_TEMPORAL_CONTEXT) };
  } catch (error) {
    if (error instanceof RuntimeFault) return { code: error.code };
    throw error;
  }
}

/** Whether a prefill is one the field takes as an answer, or none (`null`, blank text). */
function prefillFits(
  kind: InteractionExpression["interactionKind"],
  value: SerializableRuntimeValue,
): boolean {
  if (value === null) return true;
  if (kind === "choices") return typeof value === "object" && value.kind === "list";
  if (typeof value === "string" && isBlankTextAnswer(value)) return true;
  switch (kind) {
    case "text":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "date":
    case "time":
    case "datetime":
      return typeof value === "object" && value.kind === kind;
    default:
      return true;
  }
}

/** An ask's run up to its request (see the module's comment). */
export function askEnd(ask: InteractionExpression, read: Read): AskEnd {
  const { question, hint, prefill } = ask;
  const values = new Map<Expression, SerializableRuntimeValue>();
  let said: string | null = null;
  // (a failure after the question is said keeps it said)
  const at = (code: string, span = ask.span): AskEnd => ({
    said,
    failure: { code, start: span.start.offset, end: span.end.offset },
  });
  for (const part of askOperands(ask)) {
    values.set(part, read(part));
    // (the question is made a text as it is evaluated, before the operands after it)
    if (part === question) {
      const text = textOf(values.get(part)!, ask);
      if ("code" in text) return at(text.code, part.span);
      said = text.text;
    }
  }
  if (hint !== null) {
    const text = textOf(values.get(hint)!, ask);
    if ("code" in text) return at(text.code);
  }
  const kind = ask.interactionKind;
  if (isChoiceAsk(kind)) {
    // (its buttons as the runtime makes them, `expandChoiceOptions`: a label written before `:` is each one's value)
    try {
      expandChoiceOptions(
        ASK_NAMES[kind],
        ask.options.map((option) => values.get(option.expression)!),
        ask.options.map((option) =>
          option.value === null
            ? null
            : option.value.kind === "identifier"
              ? option.value.name
              : option.value.value,
        ),
        DEFAULT_TEMPORAL_CONTEXT,
        ask.span,
      );
    } catch (error) {
      if (error instanceof RuntimeFault) return at(error.code);
      throw error;
    }
    if (kind === "choice") return { said };
  }
  if (prefill !== null && !prefillFits(kind, values.get(prefill)!)) return at("TSR052");
  return { said };
}

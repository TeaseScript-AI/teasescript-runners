import type { ButtonCommand } from "../../button-features.js";
import { buttonProblem, type ChoiceLabel } from "../../choice-rules.js";
import { normalizeColor } from "../../color.js";
import type { ButtonFace, PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { TemporalContext } from "../../temporal.js";
import { isObject } from "../../values/value-predicates.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { fault } from "../errors.js";
import { getSerializableProperty } from "../values/serializable-values.js";
import { fieldText } from "../values/value-text.js";

type Span = SourceSpan | PlanSourceLocation;

/** A button's parts as the script gives them, its colour one that a button may have (`buttonProblem`). */
export interface ButtonValues {
  readonly text: SerializableRuntimeValue;
  readonly background: SerializableRuntimeValue | undefined;
  /** What a choice's button returns, where its object says so. */
  readonly value: SerializableRuntimeValue | undefined;
}

/**
 * The parts of a button of `command`, given as its text or as a button object, whose own colour wins over the one
 * `beside` it. What is wrong with it stops the script (`TSR052`); `named` begins the message where the button is one of
 * several, and `label` says what gives it its value already.
 */
export function buttonValues(
  command: ButtonCommand,
  button: SerializableRuntimeValue,
  beside: SerializableRuntimeValue | undefined,
  span: Span,
  {
    named = "",
    label = null,
  }: { readonly named?: string; readonly label?: ChoiceLabel | null } = {},
): ButtonValues {
  const object = isObject(button) ? button : null;
  const problem = buttonProblem(
    command,
    object?.properties.map(({ name, value }) => ({ name, part: value })) ?? null,
    beside,
    (value) => value,
    label,
  );
  if (problem !== null) throw fault("TSR052", `${named}${problem.message}`, span);
  if (object === null) return { text: button, background: beside, value: undefined };
  return {
    text: getSerializableProperty(object, "text")!,
    background: getSerializableProperty(object, "background") ?? beside,
    value: getSerializableProperty(object, "value"),
  };
}

/** The face that the player sees of a button's parts: its text as a field shows it, and its colour, opaque. */
export function buttonFace(
  { text, background }: Pick<ButtonValues, "text" | "background">,
  span: Span,
  context: TemporalContext,
): ButtonFace {
  const colour = background === undefined ? null : normalizeColor(background);
  return {
    text: fieldText(text, span, context),
    ...(colour === null ? {} : { background: colour }),
  };
}

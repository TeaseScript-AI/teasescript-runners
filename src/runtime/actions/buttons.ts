import { isButtonProperty } from "../../button-features.js";
import {
  BUTTON_TEXT_MESSAGE,
  buttonBackgroundMessage,
  buttonPropertyMessage,
} from "../../choice-rules.js";
import { normalizeColor } from "../../color.js";
import type { ButtonFace, PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { TemporalContext } from "../../temporal.js";
import { isObject } from "../../values/value-predicates.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { fault } from "../errors.js";
import { getSerializableProperty } from "../values/serializable-values.js";
import { fieldText } from "../values/value-text.js";
import { describeShownValue } from "../values/value-types.js";

type Span = SourceSpan | PlanSourceLocation;

/**
 * The face of every button that any command shows: `text` as a field shows it, and `background`, `undefined` where the
 * script gives none, as an opaque colour (`TSR052`; `named` begins the message where the button is one of several).
 */
export function buttonFace(
  text: SerializableRuntimeValue,
  background: SerializableRuntimeValue | undefined,
  span: Span,
  context: TemporalContext,
  named?: string,
): ButtonFace {
  const shown = fieldText(text, span, context);
  if (background === undefined) return { text: shown };
  const colour = normalizeColor(background);
  if (colour === null)
    throw fault("TSR052", buttonBackgroundMessage(describeShownValue(background), named), span);
  return { text: shown, background: colour };
}

/**
 * The button of `showButton` or `showPermanentButton`: `button` is its text or a button object, whose own colour wins
 * over the command's `background:`, which must be a colour all the same.
 */
export function commandButton(
  command: "showButton" | "showPermanentButton",
  button: SerializableRuntimeValue,
  background: SerializableRuntimeValue | undefined,
  span: Span,
  context: TemporalContext,
): ButtonFace {
  if (!isObject(button)) return buttonFace(button, background, span, context);
  const other = button.properties.find(({ name }) => !isButtonProperty(command, name));
  if (other !== undefined) throw fault("TSR052", buttonPropertyMessage(other.name), span);
  const text = getSerializableProperty(button, "text");
  if (text === undefined) throw fault("TSR052", BUTTON_TEXT_MESSAGE, span);
  const beside = buttonFace(text, background, span, context);
  const own = getSerializableProperty(button, "background");
  return own === undefined ? beside : buttonFace(text, own, span, context);
}

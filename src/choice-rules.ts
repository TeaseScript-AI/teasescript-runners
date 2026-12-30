import { isButtonProperty } from "./button-features.js";
import { normalizeColor } from "./color.js";
import { MAX_INTERACTION_OPTION_ENTRIES } from "./interaction-limits.js";

/**
 * Rules of `askChoice` options and button backgrounds, each with one message: compile error `TSV029` where the compiler
 * sees the problem, and otherwise runtime error `TSR052`.
 */

export function isButtonBackground(value: unknown): boolean {
  return normalizeColor(value) !== null;
}

/**
 * `shown` is the value as the runtime shows it, or its type; `null` when neither is known. `background` is how the
 * message names it: a form names the field or the button that has it.
 */
export function buttonBackgroundMessage(
  shown: string | null,
  background = "A button background",
): string {
  return `${background} must be an opaque CSS colour, such as "#336699"${shown === null ? "" : `, but this is ${shown}`}.`;
}

export const BUTTON_TEXT_MESSAGE = "A button object needs a 'text' property to label its button.";

export function buttonPropertyMessage(name: string): string {
  return `A button object can only have 'text' and 'background', but this one has '${name}'. Remove it.`;
}

/** The buttons of an `askChoice` that writes no option (V30 §20). */
export const DEFAULT_CHOICE_BUTTONS = [
  { text: "Yes", value: true },
  { text: "No", value: false },
] as const;

/** What a button returns (V30 §19): the value of a choice object, or its text without one, or an option itself. */
export const CHOICE_VALUE_RULE =
  "A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value";

/** What an option of `askChoice` is. */
export const CHOICE_OPTION_RULE =
  "A choice option must be a choice value, a choice object { value?, text, background? }, a list, or a set";

/** What an element of a list or set option is. */
export const CHOICE_ELEMENT_RULE =
  "A choice list element must be a choice value or a choice object { value?, text, background? }";

export const EMPTY_CHOICE_MESSAGE =
  "A choice needs at least one button, but its option lists are empty.";

export const TOO_MANY_CHOICES_MESSAGE = `A choice can show at most ${MAX_INTERACTION_OPTION_ENTRIES} buttons.`;

/** An `askChoice` with one button: only the default yes/no buttons come without options (V30 §20). */
export const ONE_BUTTON_MESSAGE = `This askChoice has only one button. To ask a yes or no question, write the question after 'message:', as in 'askChoice message: "Ready?"'. For one button to go on, use showButton.`;

/** The same where the one option may be a list, or its type is not known. */
export const MAYBE_ONE_BUTTON_MESSAGE = `This askChoice has one option, and it is not sure to be a list or set of buttons. If it is the question, write it after 'message:', as in 'askChoice message: question'. If it gives the buttons, give it the type of a list, as in 'let answers: string[] = …'.`;

export const CHOICE_TEXT_MESSAGE = "A choice object needs a 'text' property to label its button.";

export const CHOICE_VALUES_MESSAGE =
  "This choice option has two values, one before ':' and one in its value property. Keep one.";

export function isChoiceObjectProperty(name: string): boolean {
  return name === "value" || isButtonProperty("askChoice", name);
}

export function choicePropertyMessage(name: string): string {
  return `A choice object can only have 'value', 'text', and 'background', but this one has '${name}'. Remove it.`;
}

import { type ButtonCommand, isButtonProperty } from "./button-features.js";
import { normalizeColor } from "./color.js";
import { MAX_INTERACTION_OPTION_ENTRIES } from "./interaction-limits.js";
import { messageText } from "./runtime/values/text-length.js";
import { describeShownValue } from "./runtime/values/value-types.js";
import type { SerializableRuntimeValue } from "./values/value-shapes.js";

/**
 * Rules of `askChoice` options and button backgrounds, each with one message: compile error `TSV029` where the compiler
 * sees the problem, and otherwise runtime error `TSR052`.
 */

/** `shown` is the value as the runtime shows it. */
export function buttonBackgroundMessage(shown: string): string {
  return `A button background must be an opaque CSS colour, such as "#336699", but this is ${shown}.`;
}

/** The buttons of an `askChoice` that writes no option (V30 §20). */
export const DEFAULT_CHOICE_BUTTONS = [
  { text: "Yes", value: true },
  { text: "No", value: false },
] as const;

export const BUTTON_TEXT_MESSAGE = "A button object needs a 'text' property to label its button.";

export function buttonPropertyMessage(name: string): string {
  return `A button object can only have 'text' and 'background', but this one has '${name}'. Remove it.`;
}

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

/**
 * What the only option of an `askChoice` is, but one text literal, `${…}` in it included, without a label or `message:`,
 * which is the question (V30 §20).
 */
export const ONLY_OPTION_RULE = "The only option of askChoice must be a list or set of buttons";

export const CHOICE_TEXT_MESSAGE = "A choice object needs a 'text' property to label its button.";

const CHOICE_VALUES_MESSAGE =
  "This choice option has two values, one before ':' and one in its value property. Keep one.";

/**
 * What is wrong with a button of `command`, for the compiler (`TSV029`) and the runtime (`TSR052`) alike, and the part
 * to blame, `null` for the whole button. `object` holds the properties of an object given as the button, `null` for a
 * text; `known` gives a part's value, `undefined` where the caller does not know it. The colour `beside` a button must
 * be one also where the button's own wins.
 */
export function buttonProblem<Part>(
  command: ButtonCommand,
  object: readonly { readonly name: string; readonly part: Part }[] | null,
  beside: Part | undefined,
  known: (part: Part) => SerializableRuntimeValue | undefined,
  labelled = false,
): { readonly message: string; readonly part: Part | null } | null {
  const choice = command === "askChoice";
  const partOf = (name: string): Part | undefined =>
    object?.find((property) => property.name === name)?.part;
  if (object !== null) {
    const other = object.find(
      ({ name }) => !(choice && name === "value") && !isButtonProperty(command, name),
    );
    if (other !== undefined) {
      const name = messageText(other.name);
      return {
        message: choice ? choicePropertyMessage(name) : buttonPropertyMessage(name),
        part: other.part,
      };
    }
    if (partOf("text") === undefined)
      return { message: choice ? CHOICE_TEXT_MESSAGE : BUTTON_TEXT_MESSAGE, part: null };
    const value = partOf("value");
    if (labelled && value !== undefined) return { message: CHOICE_VALUES_MESSAGE, part: value };
  }
  for (const part of [partOf("background"), beside]) {
    const value = part === undefined ? undefined : known(part);
    if (value !== undefined && normalizeColor(value) === null)
      return { message: buttonBackgroundMessage(describeShownValue(value)), part: part! };
  }
  return null;
}

export function choicePropertyMessage(name: string): string {
  return `A choice object can only have 'value', 'text', and 'background', but this one has '${name}'. Remove it.`;
}

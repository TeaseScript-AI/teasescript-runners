import type { Expression } from "../ast.js";
import { isButtonProperty } from "../button-features.js";
import {
  BUTTON_TEXT_MESSAGE,
  buttonBackgroundMessage,
  buttonPropertyMessage,
  CHOICE_TEXT_MESSAGE,
  choicePropertyMessage,
  isButtonBackground,
  isChoiceObjectProperty,
} from "../choice-rules.js";
import { unwrap } from "../expression-children.js";
import { describeShownValue } from "../runtime/values/value-types.js";
import type { SourceSpan } from "../source.js";
import { staticChoiceValue } from "../static-evaluation.js";

/** The rules of an object written as a button: a choice's may hold its value too. */
const OBJECT_RULES = {
  askChoice: {
    takes: isChoiceObjectProperty,
    other: choicePropertyMessage,
    noText: CHOICE_TEXT_MESSAGE,
  },
  showButton: {
    takes: (name: string) => isButtonProperty("showButton", name),
    other: buttonPropertyMessage,
    noText: BUTTON_TEXT_MESSAGE,
  },
  showPermanentButton: {
    takes: (name: string) => isButtonProperty("showPermanentButton", name),
    other: buttonPropertyMessage,
    noText: BUTTON_TEXT_MESSAGE,
  },
} as const;

/**
 * What the source shows to be wrong with a button of `command` and the `background:` beside it, or `null`. The runtime
 * tells what only a run knows, in the same words (`TSR052`).
 */
export function writtenButtonProblem(
  command: keyof typeof OBJECT_RULES,
  button: Expression,
  background: Expression | null,
): { readonly message: string; readonly span: SourceSpan } | null {
  const written = unwrap(button);
  const colours = background === null ? [] : [background];
  if (written.kind === "objectLiteral") {
    const rules = OBJECT_RULES[command];
    const { properties } = written;
    const other = properties.find(({ name }) => !rules.takes(name.name));
    if (other !== undefined)
      return { message: rules.other(other.name.name), span: other.name.span };
    if (!properties.some(({ name }) => name.name === "text"))
      return { message: rules.noText, span: written.span };
    colours.unshift(
      ...properties.filter(({ name }) => name.name === "background").map(({ value }) => value),
    );
  }
  for (const colour of colours) {
    const known = staticChoiceValue(colour);
    if (known !== undefined && !isButtonBackground(known.value))
      return {
        message: buttonBackgroundMessage(describeShownValue(known.value)),
        span: colour.span,
      };
  }
  return null;
}

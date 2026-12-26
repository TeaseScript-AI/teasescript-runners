import type { InteractionExpression } from "../ast.js";
import { askOptionNames } from "../ask-options.js";

/** What a `=` hears beside the rest where it may be meant as a comparison. */
export const COMPARE_VALUES = "To compare two values, write '=='.";

/**
 * What each place says to a `=` where `:` belongs after a name. It names the place, since a `{` that was meant as a
 * block may be read as an object, and shows a fixed example (#8114, step 2f). The author's own line follows it, with
 * `withLine`, only where a reading of the script proves the `:` (#1147).
 */
const COLON_RULE = "':' stands between a name and its value, not '='";
const colon = (place: string, example: string): string =>
  `${place}, ${COLON_RULE}, as in '${example}'.`;

/** What a `=` hears where the parser read a statement or a comparison, and `:` proves right (see `readPastSlips`). */
export const COLON_FOR_EQUALS = colon("Here", 'name: "Bo"');
export const isColonForEquals = (message: string): boolean => message.includes(COLON_RULE);
/** Whether the command first needs parentheses, so that the line with only the `:` would not do what was meant. */
export const needsParentheses = (message: string): boolean =>
  message.includes(` There, ${COLON_RULE}`);

/** `message` with the creator's own line as it should be. */
export function withLine(message: string, line: string): string {
  const compares = message.endsWith(` ${COMPARE_VALUES}`);
  const rule = compares ? message.slice(0, -COMPARE_VALUES.length - 1) : message;
  return `${rule} Write '${line}'.${compares ? ` ${COMPARE_VALUES}` : ""}`;
}

export const EQUALS_FOR_COLON = {
  object: colon("In an object", "{ size: 1 }"),
  dict: colon("In a dict", 'dict{ "tea": 2 }'),
  speaker: colon("In a speaker's block", 'firstName: "Vera"'),
  message: colon("In the options of a message", 'say prose(align: "center") "Hello"'),
  /** A `=` in a call may also be meant as a comparison. */
  call: `${colon("In a call", 'greet(name: "Bo")')} ${COMPARE_VALUES}`,
  audio: colon("In a call", 'playAudio(file: "sounds/bell.mp3", volume: 0.5)'),
  video: colon("In a call", 'playVideo(file: "videos/intro.mp4", volume: 0.5)'),
  audioCommand: `'playAudio' takes named options only in parentheses. ${colon("There", 'playAudio(file: "sounds/bell.mp3", volume: 0.5)')}`,
  videoCommand: `'playVideo' takes named options only in parentheses. ${colon("There", 'playVideo(file: "videos/intro.mp4", volume: 0.5)')}`,
  popupCommand: `'showPopup' takes options only in parentheses, and its text is called 'message'. ${colon("There", 'showPopup(message: "Ready?", buttonText: "Go")')}`,
  button: colon("In the options of a button", 'showButton "Go on", timeout: 5 s'),
  buttonCall: `'showButton(...)' takes its options inside its parentheses. ${colon("There", 'showButton("Go on", timeout: 5 s)')}`,
  permanentButton: colon(
    "In the options of a button",
    'showPermanentButton "Stop", persist: true { goto stopped }',
  ),
} as const;

/** The options of a question, per ask whose example differs from that of `askText`. */
const ASK_EXAMPLES: ReadonlyMap<InteractionExpression["interactionKind"], string> = new Map<
  InteractionExpression["interactionKind"],
  string
>([
  ["password", 'askPassword "Code?", hint: "Four digits"'],
  ["boolean", 'askBoolean "Ready?", yesText: "Sure!", noText: "No, thanks"'],
  ["booleans", 'askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]'],
  ["form", 'askForm "About you", fields: { age: 30 }'],
]);
const askExample = (kind: InteractionExpression["interactionKind"]): string =>
  ASK_EXAMPLES.get(kind) ?? 'askText "Name?", prefill: "Bo"';

/** What an ask without parentheses says to a `=` after the name of one of its options. */
export const askEquals = (kind: InteractionExpression["interactionKind"]): string =>
  colon("In the options of a question", askExample(kind));
/** The same where the name was read as the question, as in `askText hint = "Bo"`, which may be meant as a comparison. */
export const askEqualsOrCompared = (kind: InteractionExpression["interactionKind"]): string =>
  `${askEquals(kind)} ${COMPARE_VALUES}`;

/** What `command` says to a `=` after a word that is none of its options, which may be meant as another variable. */
export function askOtherEquals(
  command: string,
  kind: InteractionExpression["interactionKind"],
): string {
  // After a question, `message:` is refused.
  const names = askOptionNames(kind).flatMap((name) => (name === "message" ? [] : [`'${name}:'`]));
  const last = names.pop()!;
  const all = names.length === 0 ? last : `${names.join(", ")} and ${last}`;
  return `Besides its question, ${command} takes only ${all}, with ':' and not '=' before the value, as in '${askExample(kind)}'. If this should be another variable, it stands on a line of its own.`;
}

/** `askChoice "Slow": 1`, whose order the parser cannot judge. */
export const CHOICE_VALUE_FIRST = `In an askChoice, the value of a button stands first, then ':' and then its text, as in 'askChoice 1: "Slow", 2: "Fast"'.`;
/** `askChoice -6: "Slower"` (V30 §19 has a name or a numeric literal there). */
export const CHOICE_OTHER_VALUE = `In an askChoice, only a name or a number without a sign can stand before ':'. Write a button with another value as an object, as in 'askChoice { value: -6, text: "Slower" }, 6: "Faster"'.`;

export const WAIT_OPTION =
  "Give 'wait' a duration directly, as in 'wait 5 s'. It takes no named options. Another statement stands on a line of its own.";

/** `{ "tea": 2 }`: an object's names are words, and quoted ones belong to a dict (V30 §15). */
export const QUOTED_OBJECT_NAME = `The names in an object stand without quotes, as in '{ size: 1 }'. A dict takes names in quotes, as in 'dict{ "tea": 2 }'.`;

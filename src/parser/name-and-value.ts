import type { InteractionExpression } from "../ast.js";
import { askOptionNames } from "../ask-options.js";

/** What a place says to a `=` where `:` belongs after a name. The parser keeps it beside its error (`equalsReports`). */
export interface EqualsRule {
  readonly says: string;
  /** Whether the `=` may be meant as a comparison. */
  readonly mayCompare?: boolean;
  /** Whether the command first needs parentheses, so that the line with only the `:` would not do what was meant. */
  readonly needsParentheses?: boolean;
  /** Whether each name here stands on a line of its own, with no comma. */
  readonly onOwnLines?: boolean;
}

/** The message of `rule`, with the author's own `line` as it should be where a reading of the script proves the `:`. */
export const equalsMessage = ({ says, mayCompare }: EqualsRule, line: string | null = null) =>
  `${says}${line === null ? "" : ` Write '${line}'.`}${mayCompare === true ? " To compare two values, write '=='." : ""}`;

/**
 * What each place says to a `=` where `:` belongs after a name. It names the place, since a `{` that was meant as a
 * block may be read as an object, and shows a fixed example (#8114, step 2f).
 */
const colon = (place: string, example: string): EqualsRule => ({
  says: `${place}, ':' stands between a name and its value, not '=', as in '${example}'.`,
});
const inParentheses = (first: string, example: string): EqualsRule => ({
  says: `${first} ${colon("There", example).says}`,
  needsParentheses: true,
});

/** What a `=` hears where the parser read a statement or a comparison, and `:` proves right (see `readPastSlips`). */
export const COLON_FOR_EQUALS = colon("Here", 'name: "Bo"');

export const EQUALS_FOR_COLON = {
  object: colon("In an object", "{ size: 1 }"),
  dict: colon("In a dict", 'dict{ "tea": 2 }'),
  speaker: { ...colon("In a speaker's block", 'firstName: "Vera"'), onOwnLines: true },
  message: colon("In the options of a message", 'say prose(align: "center") "Hello"'),
  /** A `=` in a call may also be meant as a comparison. */
  call: { ...colon("In a call", 'greet(name: "Bo")'), mayCompare: true },
  audio: colon("In a call", 'playAudio(file: "sounds/bell.mp3", volume: 0.5)'),
  video: colon("In a call", 'playVideo(file: "videos/intro.mp4", volume: 0.5)'),
  audioCommand: inParentheses(
    "'playAudio' takes named options only in parentheses.",
    'playAudio(file: "sounds/bell.mp3", volume: 0.5)',
  ),
  videoCommand: inParentheses(
    "'playVideo' takes named options only in parentheses.",
    'playVideo(file: "videos/intro.mp4", volume: 0.5)',
  ),
  popupCommand: inParentheses(
    "'showPopup' takes options only in parentheses, and its text is called 'message'.",
    'showPopup(message: "Ready?", buttonText: "Go")',
  ),
  button: colon("In the options of a button", 'showButton "Go on", timeout: 5 s'),
  buttonCall: inParentheses(
    "'showButton(...)' takes its options inside its parentheses.",
    'showButton("Go on", timeout: 5 s)',
  ),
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
export const askEquals = (kind: InteractionExpression["interactionKind"]): EqualsRule =>
  colon("In the options of a question", askExample(kind));
/** The same where the name was read as the question, as in `askText hint = "Bo"`, which may be meant as a comparison. */
export const askEqualsOrCompared = (
  kind: InteractionExpression["interactionKind"],
): EqualsRule => ({ ...askEquals(kind), mayCompare: true });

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

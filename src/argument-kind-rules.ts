/**
 * What an argument of `takePhoto`, `askBooleans`, `askForm`, `askImage` or a tag query's list takes (V30 §20, §41): the
 * kinds of its value, a list's elements and a button object's `text:`, which the type core's row reads, and the sentence
 * for another kind (`argumentKindMessage`); so does the run's check at the forms' arguments (`materialize.ts`) and a
 * tag list (`tagNames`), not at `askBooleans`' message (#6308).
 */

import { VALUE_KINDS, type ValueKind } from "./values/value-kinds.js";

export interface ArgumentKindRule {
  /** The argument's name, as `'option:'` begins the sentence; a tag list's is the query's option. */
  readonly option: string;
  /** What it takes, in the sentence's words. */
  readonly takes: string;
  readonly kinds: readonly ValueKind[];
  /** A list's elements' kinds, where the rule judges them. */
  readonly elements?: readonly ValueKind[];
  /** A button object's `text:` kinds, where the rule takes one. */
  readonly text?: readonly ValueKind[];
}

const BUTTON = "text or a button object { text, background? }";

/** Each argument's rule, by the call or ask and the argument's position in the type core's operand table. */
export const ARGUMENT_KIND_RULES = {
  "takePhoto.tags": {
    option: "tags",
    takes: 'a list or set of tags, such as ["bedroom", "punishment: 4"]',
    kinds: ["list", "set"],
    elements: ["string"],
  },
  "askBooleans.question": { option: "message", takes: "text", kinds: ["string"] },
  "askBooleans.texts": {
    option: "texts",
    takes: "a list of texts",
    kinds: ["list"],
    elements: ["string"],
  },
  "askBooleans.prefill": {
    option: "prefill",
    takes: "a list of true or false",
    kinds: ["list"],
    elements: ["boolean"],
  },
  "askBooleans.cancel": {
    option: "cancel",
    takes: BUTTON,
    kinds: ["string", "object"],
    text: ["string"],
  },
  "askForm.outro": { option: "outro", takes: "text", kinds: ["string"] },
  "askForm.submit": {
    option: "submit",
    takes: BUTTON,
    kinds: ["string", "object"],
    text: ["string"],
  },
  "askForm.cancel": {
    option: "cancel",
    takes: BUTTON,
    kinds: ["string", "object"],
    text: ["string"],
  },
  "askImage.allowCamera": { option: "allowCamera", takes: "true or false", kinds: ["boolean"] },
  "askImage.allowFile": { option: "allowFile", takes: "true or false", kinds: ["boolean"] },
  "askImage.allowSkip": { option: "allowSkip", takes: "true or false", kinds: ["boolean"] },
  "askImage.types": {
    option: "types",
    takes: 'a list of file extensions, such as [".png"]',
    kinds: ["list"],
    elements: ["string"],
  },
  "askImage.mime": {
    option: "mime",
    takes: 'a list of image MIME types, such as ["image/png"]',
    kinds: ["list"],
    elements: ["string"],
  },
  "tagQuery.list": {
    option: "all",
    takes: "a list or set of tag names",
    kinds: ["list", "set"],
    elements: ["string"],
  },
} as const satisfies Readonly<Record<string, ArgumentKindRule>>;

type ArgumentKindPosition = keyof typeof ARGUMENT_KIND_RULES;

/** Whether `position` (`takePhoto.tags`) is one of `ARGUMENT_KIND_RULES`. */
export function isArgumentKindPosition(position: string): position is ArgumentKindPosition {
  return Object.hasOwn(ARGUMENT_KIND_RULES, position);
}

/** What part of an argument a sentence or a test is of: the value, a list's element, or a button object's `text:`. */
export type ArgumentPart = "this" | "element" | "text";

/** Whether `rule` takes a value of `kind` at `part`; a part it names no kinds for takes none. */
export function argumentKindFits(
  rule: ArgumentKindRule,
  kind: ValueKind,
  part: ArgumentPart = "this",
): boolean {
  const kinds = part === "this" ? rule.kinds : part === "element" ? rule.elements : rule.text;
  return (kinds ?? []).includes(kind);
}

/**
 * The sentence for a value `rule` does not take at `part` of the argument, of the kinds it may be, described as the
 * runtime describes a value (`VALUE_KINDS`' `description`); `option`, a tag list's.
 */
export function argumentKindMessage(
  rule: ArgumentKindRule,
  kinds: readonly ValueKind[],
  part: ArgumentPart = "this",
  option: string = rule.option,
): string {
  const but = part === "this" ? "this is" : part === "element" ? "it holds" : "its text is";
  const description = [...new Set(kinds)].map((kind) => VALUE_KINDS[kind].description).join(" or ");
  return `'${option}:' takes ${rule.takes}, but ${but} ${description}.`;
}

import type {
  DictLiteral,
  Expression,
  InteractionExpression,
  ListLiteral,
  SetLiteral,
} from "./ast.js";
import { staticText, unwrap } from "./expression-children.js";

/** The named arguments of each basic ask and of `askForm`, in the order the message suggests them. */
const ASK_OPTIONS: readonly string[] = ["prefill", "hint"];
export const FORM_OPTIONS = [
  "fields",
  "hint",
  "submit",
  "cancel",
  "outro",
  "timeout",
  "onTimeout",
  "message",
] as const;
/** The asks whose buttons are written as options (V30 §19, §20). */
export type ChoiceAsk = "choice" | "choices";
export function isChoiceAsk(kind: string | undefined): kind is ChoiceAsk {
  return kind === "choice" || kind === "choices";
}
/** The named arguments of a choice ask, each written once: `prefill:` after its options, `message:` on either side. */
export const CHOICE_OPTIONS = ["message", "prefill"] as const;
/** The one named argument of `askPassword`: a password is never suggested, so it has no `prefill:`. */
export const PASSWORD_OPTIONS: readonly string[] = ["hint"];

export function askOptionNames(kind: InteractionExpression["interactionKind"]): readonly string[] {
  if (isChoiceAsk(kind)) return CHOICE_OPTIONS;
  if (kind === "form") return FORM_OPTIONS;
  return kind === "password" ? PASSWORD_OPTIONS : ASK_OPTIONS;
}

export function requiredAskOptionNames(
  kind: InteractionExpression["interactionKind"],
): readonly string[] {
  return kind === "form" ? ["fields"] : [];
}

/** The buttons that an option of a choice ask writes in place, each by what gives it, in source order. */
export type WrittenButtons =
  | {
      readonly kind: "list" | "set";
      readonly literal: ListLiteral | SetLiteral;
      readonly elements: readonly Expression[];
    }
  | {
      readonly kind: "dict";
      readonly literal: DictLiteral;
      readonly elements: readonly Expression[];
      /** Each button's key, `undefined` where it is not written as plain text. */
      readonly keys: readonly (string | undefined)[];
    };

/**
 * The buttons of an option written as a list, a set or a dict, past parentheses, else `null`: one for each element of a
 * list and each distinct member of a set (V30 §19), and one for each entry of a dict, whose key it returns (V30 §20). A
 * dict behind a value and its `:` gives none: it is an error.
 */
export function writtenButtonsOf({
  value,
  expression,
}: InteractionExpression["options"][number]): WrittenButtons | null {
  const literal = unwrap(expression);
  if (literal.kind === "listLiteral") return { kind: "list", literal, elements: literal.elements };
  if (literal.kind === "setLiteral") return { kind: "set", literal, elements: literal.elements };
  if (literal.kind !== "dictLiteral" || value !== null) return null;
  return {
    kind: "dict",
    literal,
    elements: literal.entries.map((entry) => entry.value),
    keys: literal.entries.map((entry) => staticText(entry.key)),
  };
}

/**
 * The fix for a `load` without a `default:` whose key is a compact `askChoice` that took the `default:` as its last
 * button after others (V30 §25), or `undefined` for any other key.
 */
export function choiceTookDefaultFix(key: Expression): string | undefined {
  if (
    key.kind !== "interactionExpression" ||
    key.interactionKind !== "choice" ||
    key.options.length < 2
  )
    return undefined;
  const last = key.options.at(-1)!.value;
  return last?.kind === "identifier" && last.name === "default"
    ? `The askChoice took 'default:' as one more button. Inside 'load(...)', put parentheses around the askChoice, as in '(askChoice a: "One", b: "Two")', and write ', default:' after them.`
    : undefined;
}

/** What a message about a form's own button begins with: `askForm cancel: `. */
export function formButtonPrefix(option: string): string {
  return `askForm ${option}: `;
}

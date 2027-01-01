import type { Expression, InteractionExpression } from "./ast.js";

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
/** The asks whose buttons are written as options, by the command of each (V30 §19, §20). */
export const CHOICE_COMMANDS = { choice: "askChoice", choices: "askChoices" } as const;
export type ChoiceAsk = keyof typeof CHOICE_COMMANDS;
export type ChoiceCommand = (typeof CHOICE_COMMANDS)[ChoiceAsk];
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

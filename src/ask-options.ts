import type { Expression, InteractionExpression } from "./ast.js";
import { ASK_NAMES } from "./language-facts.js";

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
/**
 * The asks that name every argument other than the question, with their names; their question may be `message:`.
 */
export const NAMED_ASK_OPTIONS: ReadonlyMap<
  InteractionExpression["interactionKind"],
  readonly string[]
> = new Map<InteractionExpression["interactionKind"], readonly string[]>([
  ["form", FORM_OPTIONS],
  ["booleans", ["texts", "prefill", "cancel", "message"]],
]);
/** The named arguments of `askChoice`, each written once: `prefill:` after its options, `message:` on either side. */
export const CHOICE_OPTIONS = ["message", "prefill"] as const;
/** The one named argument of `askPassword`: a password is never suggested, so it has no `prefill:`. */
export const PASSWORD_OPTIONS: readonly string[] = ["hint"];

export function askOptionNames(kind: InteractionExpression["interactionKind"]): readonly string[] {
  if (kind === "choice") return CHOICE_OPTIONS;
  return kind === "password" ? PASSWORD_OPTIONS : (NAMED_ASK_OPTIONS.get(kind) ?? ASK_OPTIONS);
}

export function requiredAskOptionNames(
  kind: InteractionExpression["interactionKind"],
): readonly string[] {
  return kind === "form" ? ["fields"] : kind === "booleans" ? ["texts", "prefill"] : [];
}

/** The key a prepared request stores a named argument under: `askBooleans` keeps its earlier name for `prefill:`. */
export function requestKey(kind: InteractionExpression["interactionKind"], name: string): string {
  return kind === "booleans" && name === "prefill" ? "defaults" : name;
}

/**
 * The fix for a `load` without a `default:` whose key is a compact `askChoice` that took the `default:` as its last
 * button after others (V30 §25), or `undefined` for any other key.
 */
export function choiceTookDefaultFix(key: Expression): string | undefined {
  if (key.kind !== "interactionExpression" || key.options.length < 2) return undefined;
  const last = key.options.at(-1)!.value;
  return last?.kind === "identifier" && last.name === "default"
    ? `The askChoice took 'default:' as one more button. Inside 'load(...)', put parentheses around the askChoice, as in '(askChoice a: "One", b: "Two")', and write ', default:' after them.`
    : undefined;
}

/** What a message about a form's own button begins with: `askBooleans cancel: `. */
export function formButtonPrefix(kind: "form" | "booleans", option: string): string {
  return `${ASK_NAMES[kind]} ${option}: `;
}

/** Why a form of no fields is none. */
export const EMPTY_FORM_MESSAGE = "A form needs at least one field.";

/**
 * Why `askBooleans` takes no lists of these lengths (V30 §20: one non-zero length), `undefined` a length not known:
 * lengths that differ, or no field; else `null`.
 */
export function booleansLengthProblem(
  texts: number | undefined,
  prefill: number | undefined,
): { readonly kind: "unequal" | "empty"; readonly message: string } | null {
  if (texts !== undefined && prefill !== undefined && texts !== prefill)
    return {
      kind: "unequal",
      message: `askBooleans has ${texts} ${texts === 1 ? "text" : "texts"} but ${prefill} prefill ${prefill === 1 ? "value" : "values"}. Give one prefill value for each text.`,
    };
  return texts === 0 || prefill === 0 ? { kind: "empty", message: EMPTY_FORM_MESSAGE } : null;
}

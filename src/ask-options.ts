import type { InteractionExpression } from "./ast.js";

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
] as const;
/**
 * The asks that name every argument other than the question, with their names; `askBoolean`'s and `askBooleans`'
 * question may be `message:`.
 */
export const NAMED_ASK_OPTIONS: ReadonlyMap<
  InteractionExpression["interactionKind"],
  readonly string[]
> = new Map<InteractionExpression["interactionKind"], readonly string[]>([
  ["form", FORM_OPTIONS],
  ["boolean", ["yesText", "noText", "prefill", "message"]],
  ["booleans", ["texts", "prefill", "cancel", "message"]],
]);
/** The one named argument of `askChoice`, written once after its options. */
const CHOICE_OPTIONS: readonly string[] = ["prefill"];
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

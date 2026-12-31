import type { PlanSourceLocation } from "../../plan/model.js";
import { type SourceSpan as RichSourceSpan } from "../../source.js";
import { fault, RuntimeFault } from "../errors.js";
import { messageText } from "../values/text-length.js";
import { quotedText } from "../values/value-text.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

export type PreparedReferenceStep =
  | { readonly kind: "property"; readonly name: string }
  | { readonly kind: "index"; readonly index: number }
  | { readonly kind: "key"; readonly key: string };

/** The scope ID by which a prepared reference names the session's globals as its root. */
export const GLOBAL_SCOPE_ID = -1;

/**
 * The last speaker a path reached while it was resolved: its global's name, never rebound, and how many steps of the
 * path led to it. The path goes on from that speaker when it is used (V30 §5, "A path is resolved once and used where
 * it leads").
 */
export interface PathSpeaker {
  readonly name: string;
  readonly depth: number;
}

/**
 * The fault of a saved `step` where the path is used (V30 §5), when the value before it, of kind `holder`, cannot take
 * it: resolving's error on such a value, or for a position or key that is gone, that it no longer exists. A property is
 * asked only for `first`, `last` or `random` on a list or set: such a saved step was a field, which neither has, and no
 * selector is resolved again (`TSR017`).
 */
export function stalePathStepFault(
  step: PreparedReferenceStep,
  holder: "list" | "set" | "dict" | "other",
  span: SourceSpan,
): RuntimeFault {
  const replaced = `this path uses was replaced by ${holder === "other" ? "another value" : `a ${holder}`} while the statement ran. Make that change in a separate statement.`;
  if (step.kind === "property")
    return fault("TSR017", `The value whose '${step.name}' ${replaced}`, span);
  if (holder === "set")
    return fault("TSR004", `The list or dict ${replaced} A set has no positions or keys.`, span);
  if (step.kind === "index") {
    if (holder === "list")
      return fault(
        "TSR025",
        `Position ${step.index} of the list this path uses no longer exists: something in the same statement removed it or replaced the list. Make that change in a separate statement.`,
        span,
      );
    return holder === "dict"
      ? fault(
          "TSR062",
          `The list ${replaced} A dict's key is text, not the position ${step.index}.`,
          span,
        )
      : fault("TSR008", `The list ${replaced}`, span);
  }
  if (holder === "dict")
    return fault(
      "TSR061",
      `The key ${quotedText(messageText(step.key))} of the dict this path uses no longer exists: something in the same statement removed it or replaced the dict. Make that change in a separate statement.`,
      span,
    );
  return holder === "list"
    ? fault(
        "TSR024",
        `The dict ${replaced} A list's position is a whole number, not the key ${quotedText(messageText(step.key))}.`,
        span,
      )
    : fault("TSR008", `The dict ${replaced}`, span);
}

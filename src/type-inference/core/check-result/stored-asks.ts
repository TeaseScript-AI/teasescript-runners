import type { InteractionExpression } from "../../../ast.js";
import type { PlaceId } from "../../graph.js";
import type { Answers } from "../answers.js";
import { type SliceIndex, unwrap } from "./slice-index.js";

/**
 * V30 §19: every `askChoice` stored into a `let` or `const`, also in code that never runs; `null` where anything else is,
 * and for a parameter, a global or a loop's variable, which start with another value. Relies on `wholeDefinitions` for
 * every store of a `let`: it skips one without a flow node, and a refused write to a constant (V30 §12: no new value).
 */
export function storedAsks(
  answers: Answers,
  index: SliceIndex,
  place: PlaceId,
): readonly InteractionExpression[] | null {
  const { kind } = answers.program().place(place);
  if (kind.kind !== "binding" || kind.declared !== "let") return null;
  const asks: InteractionExpression[] = [];
  for (const store of answers.wholeDefinitions(place)) {
    if (store.kind !== "whole" || (store.how !== "initializer" && store.how !== "assignment"))
      return null;
    const stored = index.findExpressionAt(store.site);
    const value = stored === undefined ? undefined : unwrap(stored);
    if (value?.kind !== "interactionExpression" || value.interactionKind !== "choice") return null;
    asks.push(value);
  }
  return asks;
}

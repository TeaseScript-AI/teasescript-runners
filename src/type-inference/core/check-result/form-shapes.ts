import type { InteractionExpression } from "../../../ast.js";
import type { PreparedFormShape } from "../../../plan/model.js";
import type { Answers } from "../answers.js";
import { formDecisions } from "./form-starts.js";
import type { SliceIndex } from "./slice-index.js";
import { kindsPlan } from "./store-contracts.js";

/**
 * Each `askForm`'s shape in the plan (V30 §20), from its field decisions (`formDecisions`): each field's answer and
 * number start's kind; a dict's for all its entries; a dict of toggles a boolean per key. The form checks the answers
 * when it opens (`formAnswerMismatch`); a field given none is not checked; any other form the route refuses (#5775).
 */
export function formShapes(
  answers: Answers,
  index: SliceIndex,
): ReadonlyMap<InteractionExpression, PreparedFormShape> {
  const shapes = new Map<InteractionExpression, PreparedFormShape>();
  for (const ask of index.asks) {
    if (ask.interactionKind !== "form") continue;
    if (answers.asksToggleDict(index.site(ask))) {
      shapes.set(ask, { kind: "dict", numericKind: null, answer: { kind: "boolean" } });
      continue;
    }
    const decided = formDecisions(answers, index, ask);
    if (decided.shape === "object")
      shapes.set(ask, {
        kind: "object",
        numericKinds: decided.fields.flatMap(({ name, decision }) =>
          decision.numeric === null ? [] : [{ name, numericKind: decision.numeric }],
        ),
        answers: decided.fields.flatMap(({ name, decision }) => {
          const type = kindsPlan(decision.answer ?? []);
          return type === null ? [] : [{ name, type }];
        }),
      });
    else if (decided.shape === "dict")
      shapes.set(ask, {
        kind: "dict",
        numericKind: decided.dict!.numeric,
        answer: kindsPlan(decided.dict!.answer ?? []),
      });
  }
  return shapes;
}

import type { InteractionExpression, Program } from "../../../ast.js";
import type { PreparedFormShape, TypePlan } from "../../../plan/model.js";
import type { Answers, FieldAnswerKind } from "../answers.js";
import { toggleDictAsks } from "../../form-dicts.js";
import { formDecisions } from "./form-starts.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * Each `askForm`'s shape in the plan (V30 §20), from its field decisions (`formDecisions`): each field's answer and
 * number start's kind; a dict's for all its entries; a dict of toggles a boolean per key. The form checks the answers
 * when it opens (`formAnswerMismatch`); a field given none is not checked; any other form the route refuses (#5775).
 */
export function formShapes(
  answers: Answers,
  index: SliceIndex,
  programs: readonly Program[],
): ReadonlyMap<InteractionExpression, PreparedFormShape> {
  const shapes = new Map<InteractionExpression, PreparedFormShape>();
  const toggleDicts = new Set(programs.flatMap((program) => [...toggleDictAsks(program)]));
  for (const ask of index.asks) {
    if (ask.interactionKind !== "form") continue;
    if (toggleDicts.has(ask)) {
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
        answers: decided.fields.flatMap(({ name, decision }) =>
          decision.answer === null ? [] : [{ name, type: typePlan(decision.answer) }],
        ),
      });
    else if (decided.shape === "dict")
      shapes.set(ask, {
        kind: "dict",
        numericKind: decided.dict!.numeric,
        answer: decided.dict!.answer === null ? null : typePlan(decided.dict!.answer),
      });
  }
  return shapes;
}

function typePlan(kinds: readonly FieldAnswerKind[]): TypePlan {
  const members: TypePlan[] = kinds.map((kind) => ({ kind }));
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

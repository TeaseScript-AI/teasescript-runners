import type { Expression, InteractionExpression } from "../../../ast.js";
import type { Answers, FieldDecision, FieldRead } from "../answers.js";
import { joinSteps } from "../budget.js";
import { dictEntryNames, formFieldSyntax } from "../../syntax-evidence.js";
import { nodeOf, type SliceIndex, unwrap } from "./slice-index.js";

/**
 * An `askForm`'s field decisions after the analysis (`fieldDecision`, the answer's own, V30 §20): by field for an object
 * written in place, one for a dict's entries (a written dict's joined, `joinedDecision`); `unproved`, the first start or
 * descriptor that may be a number of no proved kind with its field's name (or, with none, a dict's `fields:` or any
 * other form's), which the ask's refusal holds (#5696, #5775).
 */
interface FormDecisions {
  readonly shape: "object" | "dict" | "unknown";
  readonly fields: readonly { readonly name: string; readonly decision: FieldDecision }[];
  readonly dict: FieldDecision | null;
  readonly unproved: { readonly at: Expression; readonly name: string | null } | null;
}

export function formDecisions(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
): FormDecisions {
  const fields = ask.formArguments.find((argument) => argument.name.name === "fields")?.value;
  if (fields === undefined) return { shape: "unknown", fields: [], dict: null, unproved: null };
  // (each read a step of the answers' work after the analysis, as a clear's, `messageWork`)
  const read = (expression: Expression, below: readonly string[], path: readonly string[]) => {
    answers.messageWork(1);
    return answers.valueContract(nodeOf(answers, index, expression), joinSteps(below, path));
  };
  const reader = (expression: Expression, below: readonly string[]): FieldRead =>
    function* (path) {
      return read(expression, below, path);
    };
  const written = unwrap(fields);
  if (written.kind === "objectLiteral") {
    let unproved: FormDecisions["unproved"] = null;
    const decided = written.properties.map((property) => {
      const decision = answers.fieldDecision(
        reader(property.value, []),
        formFieldSyntax(property.name.name, property.value),
      );
      if (decision.unproved) unproved ??= { at: property.value, name: property.name.name };
      return { name: property.name.name, decision };
    });
    return { shape: "object", fields: decided, dict: null, unproved };
  }
  const whole = read(fields, [], []);
  if (whole.length > 0 && whole.every((item) => item.tag === "dict")) {
    const keys = written.kind === "dictLiteral" ? dictEntryNames(written) : null;
    if (written.kind === "dictLiteral" && keys !== null) {
      let unproved: FormDecisions["unproved"] = null;
      const decisions = written.entries.map((entry, at) => {
        const decision = answers.fieldDecision(
          reader(entry.value, []),
          formFieldSyntax(keys[at]!, entry.value),
        );
        if (decision.unproved) unproved ??= { at: entry.value, name: keys[at]! };
        return decision;
      });
      return { shape: "dict", fields: [], dict: answers.joinedDecision(decisions), unproved };
    }
    const dict = answers.fieldDecision(reader(fields, ["element"]), null);
    return {
      shape: "dict",
      fields: [],
      dict,
      unproved: dict.unproved ? { at: fields, name: null } : null,
    };
  }
  return { shape: "unknown", fields: [], dict: null, unproved: { at: fields, name: null } };
}

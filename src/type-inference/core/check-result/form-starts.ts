import type { Expression, InteractionExpression } from "../../../ast.js";
import type { Answers, FieldDecision } from "../answers.js";
import { dictEntryNames } from "../../syntax-evidence.js";
import { nodeOf, type SliceIndex, unwrap } from "./slice-index.js";

/**
 * An `askForm`'s field decisions after the analysis (`fieldDecision`, the answer's own, V30 §20): by field for an object
 * written in place, one for a dict's entries (a written dict's joined, `joinedDecision`); `unproved`, the first start or
 * descriptor that may be a number of no proved kind with its field's name (or, with none, a dict's `fields:` or any
 * other form's), which the ask's refusal holds (#5775).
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
  const decided = answers.formAt(nodeOf(answers, index, ask));
  if (decided.shape === "unknown")
    return { shape: "unknown", fields: [], dict: null, unproved: { at: fields, name: null } };
  const at = decided.unproved;
  const written = unwrap(fields);
  if (decided.shape === "object") {
    const field = written.kind === "objectLiteral" ? written.properties[at] : undefined;
    return {
      shape: "object",
      fields: decided.fields,
      dict: null,
      unproved: field === undefined ? null : { at: field.value, name: field.name.name },
    };
  }
  let unproved: FormDecisions["unproved"] = at < 0 ? null : { at: fields, name: null };
  if (at >= 0 && written.kind === "dictLiteral") {
    const name = dictEntryNames(written)?.[at];
    if (name !== undefined) unproved = { at: written.entries[at]!.value, name };
  }
  return { shape: "dict", fields: [], dict: decided.dict, unproved };
}

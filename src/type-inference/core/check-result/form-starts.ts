import type { Expression, InteractionExpression } from "../../../ast.js";
import { formFieldSubject, formOptionsMessage } from "../../../form-fields.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import type { FormFieldSyntax, SourceSite } from "../../graph.js";
import type { Answers, FieldDecision } from "../answers.js";
import { joinSteps } from "../budget.js";
import { dictEntryNames, formFieldSyntax } from "../../syntax-evidence.js";
import { writtenOptions } from "../slice-syntax/button-operands.js";
import type { WrittenValue } from "./argument-values.js";
import { nodeOf, type SliceIndex, unwrap } from "./slice-index.js";
import { lastingFields } from "./written-buttons.js";

/**
 * An `askForm`'s field decisions after the analysis (`fieldDecision`, the answer's own, V30 §20): by field for an object
 * written in place, one for a dict's entries (a written dict's joined, `joinedDecision`); `unproved`, the first start or
 * descriptor that may be a number of no proved kind, which the ask's refusal holds (#5775): with its field's name or,
 * with none, a dict's `fields:` or any other form's.
 */
interface FormDecisions {
  readonly shape: "object" | "dict" | "unknown";
  readonly fields: readonly DecidedField[];
  readonly dict: FieldDecision | null;
  readonly unproved: { readonly at: Expression; readonly name: string | null } | null;
}

interface DecidedField {
  readonly at: Expression;
  readonly name: string;
  readonly decision: FieldDecision;
}

/** Each field's decision after the analysis, by what gives the field, or its dict's whole `fields:`. */
const DECISIONS = new WeakMap<Answers, Map<Expression, FieldDecision>>();

/** The decision of the field that `at` gives below `below`, written in place as `written` says; worked out once. */
function decisionAt(
  answers: Answers,
  index: SliceIndex,
  at: Expression,
  below: readonly string[],
  written: FormFieldSyntax | null,
): FieldDecision {
  let known = DECISIONS.get(answers);
  if (known === undefined) DECISIONS.set(answers, (known = new Map()));
  let decision = known.get(at);
  if (decision === undefined) {
    const node = nodeOf(answers, index, at);
    decision = answers.fieldDecision(
      function* (path) {
        answers.messageWork(1);
        return answers.valueContract(node, joinSteps(below, path));
      },
      written,
      function* (path) {
        answers.messageWork(1);
        return answers.returnedEdits(node, joinSteps(below, path));
      },
    );
    known.set(at, decision);
  }
  return decision;
}

function fieldsOf(ask: InteractionExpression): Expression | undefined {
  return ask.formArguments.find((argument) => argument.name.name === "fields")?.value;
}

export function formDecisions(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
): FormDecisions {
  const fields = fieldsOf(ask);
  const unknown = { shape: "unknown", fields: [], dict: null } as const;
  if (fields === undefined) return { ...unknown, unproved: null };
  const decide = (name: string, value: Expression): DecidedField => ({
    name,
    at: value,
    decision: decisionAt(answers, index, value, [], formFieldSyntax(name, value)),
  });
  const firstUnproved = (decided: readonly DecidedField[]): DecidedField | null =>
    decided.find(({ decision }) => decision.unproved) ?? null;
  const written = unwrap(fields);
  if (written.kind === "objectLiteral") {
    const decided = written.properties.map(({ name, value }) => decide(name.name, value));
    return { shape: "object", fields: decided, dict: null, unproved: firstUnproved(decided) };
  }
  answers.messageWork(1);
  const whole = answers.valueContract(nodeOf(answers, index, fields), []);
  if (whole.length > 0 && whole.every((item) => item.tag === "dict")) {
    const keys = written.kind === "dictLiteral" ? dictEntryNames(written) : null;
    if (written.kind === "dictLiteral" && keys !== null) {
      const decided = written.entries.map(({ value }, at) => decide(keys[at]!, value));
      const dict = answers.joinedDecision(decided.map(({ decision }) => decision));
      return { shape: "dict", fields: [], dict, unproved: firstUnproved(decided) };
    }
    const dict = decisionAt(answers, index, fields, ["element"], null);
    const unproved = dict.unproved ? { at: fields, name: null } : null;
    return { shape: "dict", fields: [], dict, unproved };
  }
  return { ...unknown, unproved: { at: fields, name: null } };
}

/**
 * The error of each field of a form whose options are a dict (`FieldDecision.dictOptions`, V30 §20), in the run's words:
 * at the options written in place, else at what holds them. Of a dict literal, written in place or held unchanged, each
 * entry that its form is sure to get; of any other dict, the one of all its fields, which has no name.
 */
export function dictOptionErrors(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
  known: WrittenValue,
): readonly {
  readonly message: string;
  readonly operand: Expression;
  readonly site: SourceSite;
}[] {
  const fields = fieldsOf(ask);
  if (fields === undefined) return [];
  const error = (subject: string, operand: Expression) => ({
    message: `${subject}: ${formOptionsMessage(VALUE_KINDS.dict.description, true)}`,
    operand,
    site: index.site(answers.identity.sourceOf(operand)),
  });
  const decided = formDecisions(answers, index, ask);
  if (decided.shape === "object")
    return decided.fields
      .filter(({ decision }) => decision.dictOptions)
      .map(({ name, at }) => error(formFieldSubject(name), writtenOptions(at) ?? at));
  const source = givenTo(answers, index, fields);
  const held = source !== fields;
  const literal = unwrap(source);
  if (literal.kind !== "dictLiteral")
    return decided.dict?.dictOptions === true ? [error("a field of askForm", fields)] : [];
  return lastingFields(answers, index, literal, known)
    .filter(({ value }) => {
      const written = held ? null : formFieldSyntax("", value);
      return decisionAt(answers, index, value, [], written).dictOptions;
    })
    .map(({ subject, value }) => error(subject, held ? fields : (writtenOptions(value) ?? value)));
}

/** What a variable that `value` reads is surely given as it stands, through its copies; `value` itself for another. */
function givenTo(answers: Answers, index: SliceIndex, value: Expression): Expression {
  const seen = new Set<Expression>();
  for (let at = value; !seen.has(at);) {
    seen.add(at);
    answers.messageWork(1);
    const held = answers.exactStore(nodeOf(answers, index, at))?.expression;
    if (held === undefined) return at;
    at = held;
  }
  return value;
}

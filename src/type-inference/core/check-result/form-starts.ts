import type { Expression, InteractionExpression } from "../../../ast.js";
import { formFieldSubject, formOptionsMessage } from "../../../form-fields.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import type { SourceSite } from "../../graph.js";
import type { Answers, FieldDecision, FieldRead } from "../answers.js";
import { joinSteps } from "../budget.js";
import { dictEntryNames, formFieldSyntax } from "../../syntax-evidence.js";
import { nodeOf, type SliceIndex, unwrap } from "./slice-index.js";

/**
 * An `askForm`'s field decisions after the analysis (`fieldDecision`, the answer's own, V30 §20): by field for an object
 * written in place, one for a dict's entries (a written dict's joined, `joinedDecision`); `unproved`, the first start or
 * descriptor that may be a number of no proved kind, which the ask's refusal holds (#5775), and `dictOptions`, each whose
 * options are a dict: with its field's name or, with none, a dict's `fields:` or any other form's.
 */
interface FormDecisions {
  readonly shape: "object" | "dict" | "unknown";
  readonly fields: readonly { readonly name: string; readonly decision: FieldDecision }[];
  readonly dict: FieldDecision | null;
  readonly unproved: DecidedAt | null;
  readonly dictOptions: readonly DecidedAt[];
}

interface DecidedAt {
  readonly at: Expression;
  readonly name: string | null;
}

export function formDecisions(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
): FormDecisions {
  const fields = ask.formArguments.find((argument) => argument.name.name === "fields")?.value;
  const unknown = { shape: "unknown", fields: [], dict: null, dictOptions: [] } as const;
  if (fields === undefined) return { ...unknown, unproved: null };
  // (each read a step of the answers' work after the analysis, as a clear's, `messageWork`)
  const read = (expression: Expression, below: readonly string[], path: readonly string[]) => {
    answers.messageWork(1);
    return answers.valueContract(nodeOf(answers, index, expression), joinSteps(below, path));
  };
  const reader = (expression: Expression, below: readonly string[]): FieldRead =>
    function* (path) {
      return read(expression, below, path);
    };
  const decide = (name: string, value: Expression) => ({
    name,
    at: value,
    decision: answers.fieldDecision(reader(value, []), formFieldSyntax(name, value)),
  });
  const marked = (
    decided: readonly (DecidedAt & { readonly decision: FieldDecision })[],
  ): Pick<FormDecisions, "unproved" | "dictOptions"> => ({
    unproved: decided.find(({ decision }) => decision.unproved) ?? null,
    dictOptions: decided.filter(({ decision }) => decision.dictOptions),
  });
  const written = unwrap(fields);
  if (written.kind === "objectLiteral") {
    const decided = written.properties.map(({ name, value }) => decide(name.name, value));
    return { shape: "object", fields: decided, dict: null, ...marked(decided) };
  }
  const whole = read(fields, [], []);
  if (whole.length > 0 && whole.every((item) => item.tag === "dict")) {
    const keys = written.kind === "dictLiteral" ? dictEntryNames(written) : null;
    if (written.kind === "dictLiteral" && keys !== null) {
      const decided = written.entries.map(({ value }, at) => decide(keys[at]!, value));
      const dict = answers.joinedDecision(decided.map(({ decision }) => decision));
      return { shape: "dict", fields: [], dict, ...marked(decided) };
    }
    const dict = answers.fieldDecision(reader(fields, ["element"]), null);
    return {
      shape: "dict",
      fields: [],
      dict,
      ...marked([{ at: fields, name: null, decision: dict }]),
    };
  }
  return { ...unknown, unproved: { at: fields, name: null } };
}

/**
 * The error of each field of a form whose options are a dict (`FieldDecision.dictOptions`, V30 §20), in the run's words
 * but for the field's name where a held dict brings it: at the options written in place, else at what holds them.
 */
export function dictOptionErrors(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
): readonly {
  readonly message: string;
  readonly operand: Expression;
  readonly site: SourceSite;
}[] {
  return formDecisions(answers, index, ask).dictOptions.map(({ at, name }) => {
    const field = unwrap(at);
    const options =
      field.kind === "objectLiteral"
        ? field.properties.find((property) => property.name.name === "options")?.value
        : undefined;
    const operand = options ?? at;
    const subject = name === null ? "a field of askForm" : formFieldSubject(name);
    const message = `${subject}: ${formOptionsMessage(VALUE_KINDS.dict.description, true)}`;
    return { message, operand, site: index.site(answers.identity.sourceOf(operand)) };
  });
}

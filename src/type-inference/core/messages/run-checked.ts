import type { Expression } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import { expressionLabel } from "../../../operation-check-support.js";
import type { SourceSpan } from "../../../source.js";
import { ASK_NAMES } from "../../../language-facts.js";
import { WHEN_REACHED } from "./words.js";

/**
 * What the run checks at a gate the route plans past (#5691, `TSV078`): a value's type, that a receiver has a member,
 * whether a `case` matches its subject, or whether a conversion's value converts; `value` is the value it checks (the
 * receiver, the subject).
 */
export type RunCheck =
  | { readonly check: "type"; readonly value: Expression }
  /** Outside data at an operand that nothing else warns at (V30 §13, #5754). */
  | { readonly check: "outside"; readonly value: Expression }
  /** A field's start that may be `null` in a form that submits by itself, which needs a value in each (V30 §20). */
  | { readonly check: "unfilled"; readonly value: Expression }
  | { readonly check: "member"; readonly value: Expression; readonly member: string }
  | { readonly check: "case"; readonly value: Expression }
  | { readonly check: "conversion"; readonly value: Expression; readonly call: string }
  /** A store into `place`, a parameter or a result without a written type, which owes no check (ADR 0021 rule 1.5). */
  | { readonly check: "unwritten"; readonly value: Expression; readonly place: string }
  /**
   * An add whose value is compared with the kinds `list`'s earlier items settle (#3706, V30 §11), in the runs `from`
   * names: the registrations and calls they come from, by their lines (empty for a file's code).
   */
  | {
      readonly check: "settled";
      readonly value: Expression;
      readonly list: string | null;
      readonly from: string;
    };

/**
 * `TSV078`'s sentence (V30 "Valid code"): the place and the check when the script runs. Only `outside` and `unwritten`
 * say why the value is open; the core's own warning at the site stands in for it (`withRunChecked`, #5691). Its fixes:
 * a type check, naming no type, which an argument or test beside it may rule out (`outside`, #7983), a `default:`
 * (V30 §13), an `unwritten` store's written type (#2768) and an `otherwise` for a start that may be `null` (`unfilled`).
 */
export function runCheckedWarning(run: RunCheck): string {
  const label = expressionLabel(run.value);
  const name = label === null ? "this value" : `'${label}'`;
  switch (run.check) {
    case "unwritten":
      return `The compiler cannot check the type of ${name} here yet, as ${run.place} has no written type; it is checked where it is used, when the script runs. Give ${run.place} a written type to let the compiler check it now.`;
    case "type":
      return `The compiler cannot check the type of ${name} here yet; it is checked when the script runs.`;
    case "outside": {
      const named = unwrap(run.value).kind === "identifier";
      const fix = named
        ? "Check its type first."
        : `Keep the value in a new variable${WHEN_REACHED} and check its type first.`;
      const may = label === null ? "This value may be" : `${name} may be a value`;
      return `${may} of another type here. If it is, the Tease stops with an error at this line. ${fix} ${named ? name : "The value"} comes from outside the script, so its type is known only when the script runs.`;
    }
    case "member":
      return `The compiler cannot check here yet that ${name} has '${run.member}'; it is checked when the script runs.`;
    case "unfilled":
      return `${label === null ? "This value" : name} may be null here. If it is, the Tease stops with an error at this line, because onTimeout: "submit" needs a value in every field. Give a value for that case with 'otherwise'.`;
    case "case":
      return `The compiler cannot check here yet whether this case can match ${name}; it is compared when the script runs.`;
    case "conversion": {
      const closed = closedQuestion(run.value);
      const question =
        closed === null
          ? ""
          : `, and put the question in parentheses, as in '${run.call}(${closed}, default: ...)'`;
      return `The compiler cannot check here yet that ${run.call}(...) converts ${name}; it is checked when the script runs. Give a fallback with 'default:' if the value may not convert${question}.`;
    }
    case "settled": {
      const list = run.list === null ? "the list" : `'${run.list}'`;
      const from = run.from === "" ? "" : `, for ${run.from}`;
      return `The compiler cannot check here yet that ${name} has the types the earlier items of ${list} give it; it is checked when the script runs${from}.`;
    }
  }
}

/**
 * The question that `value` ends with, written so that a `default:` after it is the call's, or `null` where one after
 * it is so already. An open question takes a `default:` for its own: an error, or at `askChoice` one more button.
 */
function closedQuestion(value: Expression): string | null {
  let last = value;
  for (;;) {
    if (last.kind === "binaryExpression") last = last.right;
    else if (last.kind === "unaryExpression") last = last.operand;
    else if (last.kind === "loadExpression" && endsAt(last, last.defaultValue))
      last = last.defaultValue;
    else break;
  }
  if (last.kind !== "interactionExpression") return null;
  const { interactionKind: kind, presentation, speaker } = last;
  if (kind === "choice") return `(${ASK_NAMES[kind]} "...", "...")`;
  // (a `default:` after `askPassword` is the call's, and no conversion takes the answer of a form or `askChoices`)
  if (kind === "password" || kind === "form" || kind === "choices") return null;
  const texts = last.formArguments.map((argument) => argument.value);
  const parts = [speaker, presentation, last.question, last.hint, last.prefill, ...texts];
  if (!parts.some((part) => endsAt(last, part))) return null;
  const plain = kind === "text" && presentation === null && speaker === null;
  return plain ? `${ASK_NAMES[kind]}("...")` : `(${ASK_NAMES[kind]} "...")`;
}

/** Whether `whole` ends with `part`: past its last part, as in `askText("Age?")`, stand its own parentheses. */
function endsAt<Part extends { readonly span: SourceSpan }>(
  whole: Expression,
  part: Part | null,
): part is Part {
  return part !== null && part.span.end.offset === whole.span.end.offset;
}

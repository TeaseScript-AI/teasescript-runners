import type { Expression, InteractionExpression } from "../../../ast.js";
import { expressionLabel } from "../../../operation-check-support.js";

/**
 * What the run checks at a gate the route plans past (#5691, `TSV078`): a value's type, that a receiver has a member,
 * whether a `case` matches its subject, or whether a conversion's value converts; `value` is the value it checks (the
 * receiver, the subject).
 */
export type RunCheck =
  | { readonly check: "type"; readonly value: Expression }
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
 * `TSV078`'s sentence (V30 "Valid code"): the place and the check when the script runs. It names no cause: a gate does
 * not say why the analysis left the value open; where the core warns at the site, that warning, with its cause and fix,
 * stands in for `TSV078` (`backend.ts`'s `withRunChecked`, #5691). Its fixes: a conversion's `default:`, which V30 §13
 * has the warning suggest, and an `unwritten` store's written type, V30's second half (#2768).
 */
export function runCheckedWarning(run: RunCheck): string {
  const label = expressionLabel(run.value);
  const name = label === null ? "this value" : `'${label}'`;
  switch (run.check) {
    case "unwritten":
      return `The compiler cannot check the type of ${name} here yet, as ${run.place} has no written type; it is checked where it is used, when the script runs. Give ${run.place} a written type to let the compiler check it now.`;
    case "type":
      return `The compiler cannot check the type of ${name} here yet; it is checked when the script runs.`;
    case "member":
      return `The compiler cannot check here yet that ${name} has '${run.member}'; it is checked when the script runs.`;
    case "case":
      return `The compiler cannot check here yet whether this case can match ${name}; it is compared when the script runs.`;
    case "conversion": {
      const asked = lastQuestion(run.value);
      const question =
        asked === null
          ? ""
          : `, and put the question in parentheses, as in '${run.call}((${asked === "choice" ? 'askChoice "...", "..."' : 'askText "..."'}), default: ...)'`;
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
 * The kind of the question that `value` ends with, in no parentheses, or `null`. It takes a `default:` written after it
 * for its own: an error, or at `askChoice` one more button.
 */
function lastQuestion(value: Expression): InteractionExpression["interactionKind"] | null {
  let last = value;
  while (last.kind === "binaryExpression" || last.kind === "unaryExpression")
    last = last.kind === "binaryExpression" ? last.right : last.operand;
  return last.kind === "interactionExpression" ? last.interactionKind : null;
}

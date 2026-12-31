import type { Expression, InteractionExpression, Statement } from "../../../ast.js";
import type { ButtonCommand } from "../../../button-features.js";
import { buttonProblem } from "../../../choice-rules.js";
import { staticText } from "../../../expression-children.js";
import { formFieldSubject } from "../../../form-fields.js";
import { collectionLiteralOf, unwrapped } from "../slice-syntax/operand-rules.js";
import type { WrittenValue } from "./argument-values.js";

/** A button as a command writes it: the operand that gives it, `null` for a form field's own, whose colour is `beside`. */
interface WrittenButton {
  readonly command: ButtonCommand;
  readonly button: Expression | null;
  readonly beside?: Expression | null;
  /** Whether a value stands before the button's `:`. */
  readonly labelled?: boolean;
  /** What begins its message, where it is one of several (`buttonValues`). */
  readonly named?: string;
}

/** What is wrong with a button, by the run's sentence (`TSR052`), and the expression to blame. */
export interface WrittenButtonError {
  readonly message: string;
  readonly at: Expression;
}

/**
 * V30 §19 to §21, §28: what `buttonProblem` finds in each button that `node` shows, of the objects written in place and
 * the colours the source knows. An object that reaches the button in another way is the run's to check.
 */
export function writtenButtonErrors(
  node: Statement | Expression,
  known: WrittenValue,
): readonly WrittenButtonError[] {
  return buttonsOf(node).flatMap(({ command, button, beside, labelled, named = "" }) => {
    const written = button === null ? null : unwrapped(button);
    const problem = buttonProblem(
      command,
      written?.kind === "objectLiteral"
        ? written.properties.map(({ name, value }) => ({ name: name.name, part: value }))
        : null,
      beside ?? undefined,
      known,
      labelled,
    );
    const at = problem?.part ?? button;
    return problem === null || at === null ? [] : [{ message: `${named}${problem.message}`, at }];
  });
}

function buttonsOf(node: Statement | Expression): readonly WrittenButton[] {
  switch (node.kind) {
    case "showButtonStatement":
    case "showButtonExpression":
      return [{ command: "showButton", button: node.label, beside: node.background }];
    case "showPermanentButtonStatement":
    case "showPermanentButtonExpression":
      return [{ command: "showPermanentButton", button: node.text, beside: node.background }];
    case "interactionExpression":
      return askButtons(node);
    default:
      return [];
  }
}

function askButtons(ask: InteractionExpression): readonly WrittenButton[] {
  if (ask.interactionKind === "choice")
    return ask.options.flatMap((option) => optionButtons(option.expression, option.value !== null));
  const asks =
    ask.interactionKind === "form"
      ? "askForm"
      : ask.interactionKind === "booleans"
        ? "askBooleans"
        : null;
  if (asks === null) return [];
  return ask.formArguments.flatMap(({ name: { name }, value }): readonly WrittenButton[] =>
    name === "submit" || name === "cancel"
      ? [{ command: "askForm", button: value, named: `${asks} ${name}: ` }]
      : name === "fields"
        ? fieldsButtons(value)
        : [],
  );
}

/** The buttons of a choice's option, or of a list of them, as `expandChoiceOptions` makes them. */
function optionButtons(
  option: Expression,
  labelled: boolean,
  named = "",
): readonly WrittenButton[] {
  return (collectionLiteralOf(option)?.elements ?? [option]).map((button) => ({
    command: "askChoice",
    button,
    labelled,
    named,
  }));
}

/** The buttons of each field of a `fields:` written in place: its own, and its options'. */
function fieldsButtons(fields: Expression): readonly WrittenButton[] {
  const written = unwrapped(fields);
  const each =
    written.kind === "objectLiteral"
      ? written.properties.map(({ name, value }) => ({ id: name.name, value }))
      : written.kind === "dictLiteral"
        ? written.entries.map(({ key, value }) => ({ id: staticText(key), value }))
        : [];
  return each.flatMap(({ id, value }) => {
    if (id === undefined) return [];
    const named = `${formFieldSubject(id)}: `;
    const field = unwrapped(value);
    if (field.kind === "listLiteral") return optionButtons(field, false, named);
    if (field.kind !== "objectLiteral") return [];
    return field.properties.flatMap(({ name, value: part }): readonly WrittenButton[] =>
      name.name === "background"
        ? [{ command: "askForm", button: null, beside: part, named }]
        : name.name === "options" && unwrapped(part).kind === "listLiteral"
          ? optionButtons(part, false, named)
          : [],
    );
  });
}

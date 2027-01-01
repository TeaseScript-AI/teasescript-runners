import type {
  DictLiteral,
  Expression,
  InteractionExpression,
  ListLiteral,
  ObjectLiteral,
  SetLiteral,
  Statement,
} from "../../../ast.js";
import type { ButtonCommand } from "../../../button-features.js";
import { formButtonPrefix, isChoiceAsk } from "../../../ask-options.js";
import { unwrap } from "../../../expression-children.js";
import { formFieldSubject } from "../../../form-fields.js";

/** An operand at one of the names `P`, as one tuple per name, so that each witnesses its own position (`read`). */
type Pair<P extends string, E extends Expression | null = Expression> = P extends unknown
  ? readonly [P, E]
  : never;

export function pair<P extends string, E extends Expression | null>(name: P, value: E): Pair<P, E>;
export function pair(name: string, value: Expression | null) {
  return [name, value] as const;
}

/**
 * One button as a command or an ask writes it (V30 §19 to §21, §28). It is split into its parts here alone: the checks of
 * its operands (`positionsOf`) and its one error (`writtenButtonErrors`) read the same button.
 */
export interface WrittenButton<
  Operand extends readonly [string, Expression] = readonly [string, Expression],
> {
  readonly command: ButtonCommand;
  /** What gives it; `null` for a form field's own button, whose text and colour stand in the field's descriptor. */
  readonly given: Expression | null;
  /** `given` past its parentheses, where it is an object written in place. */
  readonly object: ObjectLiteral | null;
  /** What the table judges of it, in source order, but `beside`; a cycle's option has none, nor a form's `submit:`. */
  readonly operands: readonly Operand[];
  /** The colour written beside what gives it. */
  readonly beside: Expression | null;
  /** Whether a value stands before its `:`. */
  readonly labelled: boolean;
  /** Whether it stands where an `askChoice` with one option takes a list or a set. */
  readonly only: boolean;
  /** What begins its message, where it is one of several (`buttonValues`). */
  readonly named: string;
}

type ButtonOptions = Partial<Pick<WrittenButton, "beside" | "labelled" | "only" | "named">>;

function button<Operand extends readonly [string, Expression]>(
  command: ButtonCommand,
  given: Expression | null,
  operands: readonly Operand[],
  { beside = null, labelled = false, only = false, named = "" }: ButtonOptions = {},
): WrittenButton<Operand> {
  const object = given === null ? null : objectOf(given);
  return { command, given, object, operands, beside, labelled, only, named };
}

/** The object that `given` is written as, past parentheses, else `null`. */
function objectOf(given: Expression): ObjectLiteral | null {
  const written = unwrap(given);
  return written.kind === "objectLiteral" ? written : null;
}

/** The parts of a button's object that have a position, each at the one `at` gives its property. */
function partsAt<P extends string>(
  object: ObjectLiteral | null,
  at: { readonly text: P; readonly value?: P; readonly background: P },
): readonly Pair<P>[] {
  return (object?.properties ?? []).flatMap(({ name: { name }, value }) => {
    const position =
      name === "text" || name === "value" || name === "background" ? at[name] : undefined;
    return position === undefined ? [] : [pair(position, value)];
  });
}

/** A command's button, at `position`, or the text and the colour of an object written in place. */
export function commandButton<P extends "label" | "text">(
  command: ButtonCommand,
  position: P,
  given: Expression,
  beside: Expression | null,
): WrittenButton<readonly [P, Expression] | Pair<"caption" | "background">> {
  const object = objectOf(given);
  return button<readonly [P, Expression] | Pair<"caption" | "background">>(
    command,
    given,
    object === null
      ? [[position, given]]
      : partsAt(object, { text: "caption", background: "background" }),
    { beside },
  );
}

/**
 * The buttons of a choice ask's option: itself, or each element of a list or set written as it. A choice object's
 * text is returned where it has no `value` and the button does not return the value written before `:` (`labelled`).
 */
export function choiceButtons(option: InteractionExpression["options"][number], sole: boolean) {
  const labelled = option.value !== null;
  const elements = collectionLiteralOf(option.expression)?.elements;
  const only = sole && elements === undefined;
  const position = only
    ? "askChoice.only"
    : elements === undefined
      ? labelled
        ? "askChoice.label"
        : "askChoice.option"
      : labelled
        ? "askChoice.labelledElement"
        : "askChoice.element";
  return (elements ?? [option.expression]).map((given) => {
    const object = objectOf(given);
    const returned =
      !labelled && object?.properties.some(({ name }) => name.name === "value") !== true;
    const parts = partsAt(object, {
      text: returned ? "askChoice.returnedText" : "askChoice.text",
      value: "askChoice.value",
      background: "askChoice.background",
    });
    return button("askChoice", given, [pair(position, given), ...parts], { labelled, only });
  });
}

/** The buttons of a form field's options written in place; only a toggle with its `type:` has positions for the parts. */
export function fieldOptionButtons(
  options: Expression,
  toggle: boolean,
  named = "",
): readonly WrittenButton<Pair<(typeof TOGGLE_PARTS)[keyof typeof TOGGLE_PARTS]>>[] {
  return (collectionLiteralOf(options)?.elements ?? []).map((element) =>
    button("askChoice", element, partsAt(toggle ? objectOf(element) : null, TOGGLE_PARTS), {
      named,
    }),
  );
}

const TOGGLE_PARTS = {
  text: "askForm.optionText",
  value: "askForm.optionValue",
  background: "askForm.optionBackground",
} as const;

/** A form field's own button, by the text and the colour its descriptor writes. */
export function fieldButton(
  descriptor: ObjectLiteral,
  named = "",
): WrittenButton<Pair<"askForm.text">> {
  const part = (name: string): Expression | null =>
    descriptor.properties.find((property) => property.name.name === name)?.value ?? null;
  const text = part("text");
  return button("askForm", null, text === null ? [] : [pair("askForm.text", text)], {
    beside: part("background"),
    named,
  });
}

/** A field of a form, by the subject of its messages. */
export interface WrittenField {
  readonly subject: string;
  readonly value: Expression;
}

/** The buttons that `node` writes; `fieldsOf` says which entries of a dict are its form's fields. */
export function buttonsOf(
  node: Statement | Expression,
  fieldsOf: (dict: DictLiteral) => readonly WrittenField[],
): readonly WrittenButton[] {
  switch (node.kind) {
    case "showButtonStatement":
    case "showButtonExpression":
      return [commandButton("showButton", "label", node.label, node.background)];
    case "showPermanentButtonStatement":
    case "showPermanentButtonExpression":
      return [commandButton("showPermanentButton", "text", node.text, node.background)];
    case "interactionExpression":
      return isChoiceAsk(node.interactionKind)
        ? node.options.flatMap((option): readonly WrittenButton[] =>
            choiceButtons(option, node.options.length === 1),
          )
        : formButtons(node, fieldsOf);
    default:
      return [];
  }
}

/** The buttons of an `askForm`. */
function formButtons(
  ask: InteractionExpression,
  fieldsOf: (dict: DictLiteral) => readonly WrittenField[],
): readonly WrittenButton[] {
  if (ask.interactionKind !== "form") return [];
  return ask.formArguments.flatMap(({ name: { name }, value }): readonly WrittenButton[] => {
    // (the label's own position is the form's, by the argument's name)
    if (name === "submit" || name === "cancel")
      return [button("askForm", value, [], { named: formButtonPrefix(name) })];
    if (name !== "fields") return [];
    const written = unwrap(value);
    const fields =
      written.kind === "objectLiteral"
        ? written.properties.map((field) => ({
            subject: formFieldSubject(field.name.name),
            value: field.value,
          }))
        : written.kind === "dictLiteral"
          ? fieldsOf(written)
          : [];
    return fields.flatMap(fieldButtons);
  });
}

/** A form field's buttons: its own, where a descriptor writes it, and those of its options. */
function fieldButtons({ subject, value }: WrittenField): readonly WrittenButton[] {
  const named = `${subject}: `;
  const field = unwrap(value);
  // (a set is no field, as a list is)
  if (field.kind === "setLiteral") return [];
  if (field.kind !== "objectLiteral") return fieldOptionButtons(field, false, named);
  const options = writtenOptions(field);
  return [
    fieldButton(field, named),
    ...(options === undefined ? [] : fieldOptionButtons(options, false, named)),
  ];
}

/** What a field's value writes its `options:` as, where it is a descriptor written in place. */
export function writtenOptions(value: Expression): Expression | undefined {
  const field = unwrap(value);
  return field.kind === "objectLiteral"
    ? field.properties.find(({ name }) => name.name === "options")?.value
    : undefined;
}

/**
 * The list or set literal a choice's option is written as, past parentheses, else `null`: V30 §19 makes a button of
 * each element of a list and each distinct member of a set.
 */
export function collectionLiteralOf(option: Expression): ListLiteral | SetLiteral | null {
  const written = unwrap(option);
  return written.kind === "listLiteral" || written.kind === "setLiteral" ? written : null;
}

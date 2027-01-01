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
import { type ChoiceLabel, dictButtonPrefix } from "../../../choice-rules.js";
import { unwrap } from "../../../expression-children.js";
import { formFieldSubject, openFieldSubject } from "../../../form-fields.js";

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
 * its operands (`positionsOf`) and its one error (`ButtonJudge`) read the same button.
 */
export interface WrittenButton<
  Operand extends readonly [string, Expression] = readonly [string, Expression],
> {
  readonly command: ButtonCommand;
  /** What gives it; `null` for a form field's own button, whose text and colour stand in the field's descriptor. */
  readonly given: Expression | null;
  /** The object that `given` is written as past its parentheses, or that a dict's entry is known to hold. */
  readonly object: ObjectLiteral | null;
  /** What the table judges of it, in source order, but `beside`; a cycle's option has none, nor a form's `submit:`. */
  readonly operands: readonly Operand[];
  /** The colour written beside what gives it. */
  readonly beside: Expression | null;
  /** What gives a choice's button its value beside itself, `null` for nothing. */
  readonly label: ChoiceLabel | null;
  /** Whether it stands where a choice ask with one option takes a list, a set or a dict. */
  readonly only: boolean;
  /** What begins its message, where it is one of several (`buttonValues`). */
  readonly named: string;
  /** Whether the dict whose entry it is keeps it; `null` for any other button. */
  readonly stays: Staying | null;
}

/** Whether an entry of a dict stays in it: a later one with its key takes its place (V30 §40). */
export type Staying = "surely" | "maybe" | "never";

/** An entry of a dict, and what the source shows of its key. */
export interface JudgedEntry {
  readonly value: Expression;
  /** The object it is known to hold, written there or where an unchanged variable got it, else `null`. */
  readonly object: ObjectLiteral | null;
  /** Its text, or the key as written where its text is not known. */
  readonly key: { readonly text: string } | { readonly source: string };
  readonly stays: Staying;
}

type ButtonOptions = Partial<Pick<WrittenButton, "beside" | "label" | "only" | "named">>;

function button<Operand extends readonly [string, Expression]>(
  command: ButtonCommand,
  given: Expression | null,
  operands: readonly Operand[],
  { beside = null, label = null, only = false, named = "" }: ButtonOptions = {},
): WrittenButton<Operand> {
  const object = given === null ? null : objectOf(given);
  return { command, given, object, operands, beside, label, only, named, stays: null };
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
 * The buttons of a choice ask's option: itself, or what each part of a collection written as it gives
 * (`writtenButtonsOf`). A choice object's text is returned where it has no `value` and the button has no `label`.
 */
export function choiceButtons(option: InteractionExpression["options"][number], sole: boolean) {
  const written = writtenButtonsOf(option);
  const label =
    written?.literal.kind === "dictLiteral" ? "key" : option.value !== null ? "value" : null;
  const only = sole && written === null;
  const position = only
    ? "askChoice.only"
    : written === null
      ? label !== null
        ? "askChoice.label"
        : "askChoice.option"
      : label !== null
        ? "askChoice.labelledElement"
        : "askChoice.element";
  return (written?.given ?? [option.expression]).map((given) =>
    choiceButton(given, objectOf(given), position, label, only),
  );
}

function choiceButton<P extends string>(
  given: Expression,
  object: ObjectLiteral | null,
  position: P,
  label: ChoiceLabel | null,
  only: boolean,
) {
  const returned =
    label === null && object?.properties.some(({ name }) => name.name === "value") !== true;
  const parts = partsAt(object, {
    text: returned ? "askChoice.returnedText" : "askChoice.text",
    value: "askChoice.value",
    background: "askChoice.background",
  });
  return {
    ...button("askChoice", given, [pair(position, given), ...parts], { label, only }),
    object,
  };
}

/** The buttons of a form field's options written as a list; only a toggle with its `type:` has positions for the parts. */
export function fieldOptionButtons(
  options: Expression,
  toggle: boolean,
  named = "",
): readonly WrittenButton<Pair<(typeof TOGGLE_PARTS)[keyof typeof TOGGLE_PARTS]>>[] {
  const list = unwrap(options);
  return (list.kind === "listLiteral" ? list.elements : []).map((element) =>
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
interface WrittenField {
  readonly subject: string;
  readonly value: Expression;
}

/**
 * The buttons that `node` writes, but those of a choice's dict (`dictButtons`); `entriesOf` judges the entries of a dict
 * that gives a form's fields.
 */
export function buttonsOf(
  node: Statement | Expression,
  entriesOf: (dict: DictLiteral) => readonly JudgedEntry[],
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
        ? node.options.flatMap((option) =>
            option.value === null && unwrap(option.expression).kind === "dictLiteral"
              ? []
              : choiceButtons(option, node.options.length === 1),
          )
        : formButtons(node, entriesOf);
    default:
      return [];
  }
}

/** The buttons of a dict that is a choice's option, each of an entry and returning its key (V30 §20). */
export const dictButtons = (entries: readonly JudgedEntry[]): readonly WrittenButton[] =>
  entries.map(({ value, object, key, stays }) => ({
    ...choiceButton(value, object, "askChoice.labelledElement", "key", false),
    named: "text" in key ? dictButtonPrefix(key.text) : "",
    stays,
  }));

/** The buttons of an `askForm`. */
function formButtons(
  ask: InteractionExpression,
  entriesOf: (dict: DictLiteral) => readonly JudgedEntry[],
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
          ? entriesOf(written)
              .filter(({ stays }) => stays === "surely")
              .map(({ key, value }) => ({
                subject: "text" in key ? formFieldSubject(key.text) : openFieldSubject(key.source),
                value,
              }))
          : [];
    return fields.flatMap(fieldButtons);
  });
}

/** A form field's buttons: its own, where a descriptor writes it, and those of its options. */
function fieldButtons({ subject, value }: WrittenField): readonly WrittenButton[] {
  const named = `${subject}: `;
  const field = unwrap(value);
  if (field.kind !== "objectLiteral") return fieldOptionButtons(field, false, named);
  const options = field.properties.find(({ name }) => name.name === "options");
  return [
    fieldButton(field, named),
    ...(options === undefined ? [] : fieldOptionButtons(options.value, false, named)),
  ];
}

/**
 * The buttons of an option written as a collection, past parentheses, by what gives each, else `null`: each element of a
 * list and each distinct member of a set (V30 §19), and each entry of a dict, whose key its button returns (V30 §20); so
 * a dict behind a value and its `:` gives none.
 */
export function writtenButtonsOf({
  value,
  expression,
}: InteractionExpression["options"][number]): {
  readonly literal: ListLiteral | SetLiteral | DictLiteral;
  readonly given: readonly Expression[];
} | null {
  const literal = unwrap(expression);
  if (literal.kind === "listLiteral" || literal.kind === "setLiteral")
    return { literal, given: literal.elements };
  return literal.kind === "dictLiteral" && value === null
    ? { literal, given: literal.entries.map((entry) => entry.value) }
    : null;
}

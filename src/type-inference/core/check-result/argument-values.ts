import type {
  CallExpression,
  Expression,
  ImportTextExpression,
  InteractionExpression,
  TagQueryExpression,
} from "../../../ast.js";
import { booleansLengthProblem } from "../../../ask-options.js";
import { emptyImageFilterMessage, imageFilterTextProblem } from "../../../image-input.js";
import { isBlankTextAnswer } from "../../../interaction-answers.js";
import { blankPrefillMessage } from "../../../prefill-rules.js";
import type { KnownValue } from "../../../static-evaluation.js";
import { tagProblems } from "../../../tags.js";
import { unwrap } from "./slice-index.js";

// The values an argument's own rule refuses where the call shows them, written or folded from what is written there (V30
// §20, §41): `takePhoto`'s tags, `askImage`'s filters, `askBooleans`' lengths and a blank text prefill, in the runtime's
// sentences. One read through a variable keeps the run's check, as a run may never bring it there (#7439).

/** The value an expression is known to have from itself alone, no variable followed. */
export type WrittenValue = (expression: Expression) => KnownValue | undefined;

type ArgumentNode =
  CallExpression | InteractionExpression | TagQueryExpression | ImportTextExpression;

/** A value's error in `argument`, at the element written there, else at the argument itself. */
export interface ValueProblem {
  readonly code: "TSV039" | "TSV043" | "TST004" | "TST005";
  readonly message: string;
  readonly argument: Expression;
  readonly at: Expression;
}

/** An argument's collection: each element's value, `undefined` where not known, and the place its error takes. */
type Elements = readonly { readonly value: KnownValue | undefined; readonly at: Expression }[];

/** The elements of the list or set an argument shows, `null` where it shows none. */
function elementsOf(argument: Expression, written: WrittenValue): Elements | null {
  const node = unwrap(argument);
  if (node.kind === "listLiteral" || node.kind === "setLiteral")
    return node.elements.map((element) => ({ value: written(element), at: element }));
  const value = written(argument);
  if (typeof value !== "object" || value === null) return null;
  if (value.kind !== "list" && value.kind !== "set") return null;
  return value.items.map((item) => ({ value: item, at: argument }));
}

const textOf = (value: KnownValue | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;

function tagsFound(argument: Expression, written: WrittenValue): ValueProblem[] {
  const elements = elementsOf(argument, written) ?? [];
  return tagProblems(elements.map(({ value }) => textOf(value))).map(
    ({ position, code, message }) => ({ code, message, argument, at: elements[position]!.at }),
  );
}

function filterFound(
  option: "types" | "mime",
  argument: Expression,
  written: WrittenValue,
): ValueProblem[] {
  const elements = elementsOf(argument, written);
  if (elements?.length === 0)
    return [{ code: "TSV043", message: emptyImageFilterMessage(option), argument, at: argument }];
  return (elements ?? []).flatMap(({ value, at }): ValueProblem[] => {
    const text = textOf(value);
    const message = text === undefined ? null : imageFilterTextProblem(option, text);
    return message === null ? [] : [{ code: "TSV043", message, argument, at }];
  });
}

/** `askBooleans`' one length error, in its `texts:` where they are empty, else in its `prefill:`. */
function lengthsFound(ask: InteractionExpression, written: WrittenValue): ValueProblem[] {
  const list = (name: string) => {
    const value = ask.formArguments.find((each) => each.name.name === name)?.value;
    return { value, length: value && elementsOf(value, written)?.length };
  };
  const texts = list("texts");
  const prefill = list("prefill");
  const problem = booleansLengthProblem(texts.length, prefill.length);
  const argument = (texts.length === 0 ? texts : prefill).value;
  return problem === null || argument === undefined
    ? []
    : [{ code: "TSV043", message: problem.message, argument, at: argument }];
}

function blankFound(
  asking: "askText" | "importText",
  argument: Expression,
  written: WrittenValue,
): ValueProblem[] {
  const text = textOf(written(argument));
  return text === undefined || !isBlankTextAnswer(text)
    ? []
    : [{ code: "TSV039", message: blankPrefillMessage(asking), argument, at: argument }];
}

/** What breaks the rule that the argument at `position` is under; a rule over two arguments may find it in the other. */
function foundAt(
  node: ArgumentNode,
  position: string,
  argument: Expression,
  written: WrittenValue,
): ValueProblem[] {
  if (node.kind === "importTextExpression")
    return position === "prefill" ? blankFound("importText", argument, written) : [];
  switch (position) {
    case "takePhoto.tags":
      return tagsFound(argument, written);
    case "askImage.types":
      return filterFound("types", argument, written);
    case "askImage.mime":
      return filterFound("mime", argument, written);
    case "askText.prefill":
      return blankFound("askText", argument, written);
    case "askBooleans.texts":
    case "askBooleans.prefill":
      return node.kind === "interactionExpression" ? lengthsFound(node, written) : [];
    default:
      return [];
  }
}

/**
 * The errors of the values an argument shows, by the four rules above alone: every one at an element written in it,
 * one at the argument itself, as the run stops at its first.
 */
export function argumentValueProblems(
  node: ArgumentNode,
  position: string,
  argument: Expression,
  written: WrittenValue,
): readonly ValueProblem[] {
  const problems = foundAt(node, position, argument, written).filter(
    (problem) => problem.argument === argument,
  );
  const whole = problems.find(({ at }) => at === argument);
  return whole === undefined ? problems : [whole];
}

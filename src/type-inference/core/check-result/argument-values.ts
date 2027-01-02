import type {
  CallExpression,
  Expression,
  ImportTextExpression,
  InteractionExpression,
  TagQueryExpression,
} from "../../../ast.js";
import { emptyImageFilterMessage, imageFilterTextProblem } from "../../../image-input.js";
import { isBlankTextAnswer } from "../../../interaction-answers.js";
import { blankPrefillMessage } from "../../../prefill-rules.js";
import type { KnownValue } from "../../../static-evaluation.js";
import { tagInElement } from "../../../tag-query.js";
import { type NamedTag, readPhotoTags, tagNameText } from "../../../tags.js";
import { unwrap } from "./slice-index.js";

// The values an argument's own rule refuses where the call shows them, written or folded from what is written there (V30
// §20, §41): `takePhoto`'s tags, `askImage`'s filters and a blank text prefill, in the runtime's sentences. One read
// through a variable keeps the run's check, as a run may never bring it there (#7439).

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
export function elementsOf(argument: Expression, written: WrittenValue): Elements | null {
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
  const tags = elements.map(({ at }) => tagInElement(at) ?? undefined);
  const names = new Set(tags.map((tag) => tag && tagNameText(tag)));
  const isWritten = (tag: NamedTag) => names.has(tagNameText(tag));
  const { problems } = readPhotoTags(
    elements.map(({ value }, position) => textOf(value) ?? tags[position]),
  );
  return (
    problems
      // (the name pass tells of two tags that are both written in the list: TST008)
      .filter(({ twoIds }) => twoIds === undefined || !twoIds.every(isWritten))
      .map(({ position, code, message }) => ({
        code,
        message,
        argument,
        at: elements[position]!.at,
      }))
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

/** What breaks the rule that the argument at `position` is under. */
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

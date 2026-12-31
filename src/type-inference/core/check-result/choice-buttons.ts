import type { Expression, InteractionExpression, SetLiteral } from "../../../ast.js";
import {
  EMPTY_CHOICE_MESSAGE,
  MAYBE_ONE_BUTTON_MESSAGE,
  ONE_BUTTON_MESSAGE,
  TOO_MANY_CHOICES_MESSAGE,
} from "../../../choice-rules.js";
import { MAX_INTERACTION_OPTION_ENTRIES } from "../../../interaction-limits.js";
import type { Answers } from "../answers.js";
import type { ItemTag } from "../items.js";
import type { StaticDiagnostic } from "../result.js";
import { collectionLiteralOf, OPERAND_POSITIONS } from "../slice-syntax/operand-rules.js";
import { nodeOf, type SliceIndex } from "./slice-index.js";

/**
 * V30 §19: TSV029 at each `askChoice` that the source shows gives no button, each of its options a list or set written
 * empty in place, or more buttons than a choice shows (`choiceButtons`), with the sentence the run stops with (TSR052).
 * A choice the source does not show so stays the run's: an empty variable, a computed collection.
 */
export function choiceButtonErrors(answers: Answers, index: SliceIndex): StaticDiagnostic[] {
  const found: StaticDiagnostic[] = [];
  for (const ask of index.asks) {
    if (ask.interactionKind !== "choice") continue;
    const message = ask.options.every(
      (option) => collectionLiteralOf(option.expression)?.elements.length === 0,
    )
      ? EMPTY_CHOICE_MESSAGE
      : (loneButton(answers, index, ask) ??
        (choiceButtons(answers, index, ask) > MAX_INTERACTION_OPTION_ENTRIES
          ? TOO_MANY_CHOICES_MESSAGE
          : null));
    if (message !== null)
      found.push({
        class: "compile-error",
        kind: "static",
        code: "TSV029",
        site: index.site(ask),
        at: ask,
        rule: { rule: "operand", code: "TSV029", message },
      });
  }
  return found;
}

/**
 * What is wrong with a choice's one option where no run is sure to get a list or set of buttons from it (V30 §20), or
 * `null`; also `null` where no run reaches it.
 */
function loneButton(
  answers: Answers,
  index: SliceIndex,
  ask: InteractionExpression,
): string | null {
  const [option, second] = ask.options;
  if (option === undefined || second !== undefined) return null;
  if (collectionLiteralOf(option.expression) !== null) return null;
  // (a kind that no option may have gets the option's own error alone)
  const { takes } = OPERAND_POSITIONS.interactionExpression["askChoice.option"];
  const kinds = operandKinds(answers, index, option.expression).filter(
    (kind) => kind === "unknown" || takes.includes(kind),
  );
  const collection = (kind: ItemTag) => kind === "list" || kind === "set";
  if (kinds.every(collection)) return null;
  return kinds.some((kind) => kind === "unknown" || collection(kind))
    ? MAYBE_ONE_BUTTON_MESSAGE
    : ONE_BUTTON_MESSAGE;
}

/**
 * The count of a choice's buttons the source shows, never more than a run gives: one for each element of a list written
 * in place, one for each different known scalar member of a set written in place and at least one for a set with
 * members (`setButtons`), and one for each other option of a known kind beside `null` that is no collection (a computed
 * collection's elements, an unknown option and a `null` one are not counted).
 */
function choiceButtons(answers: Answers, index: SliceIndex, ask: InteractionExpression): number {
  let buttons = 0;
  for (const option of ask.options) {
    const written = collectionLiteralOf(option.expression);
    if (written !== null)
      buttons +=
        written.kind === "setLiteral"
          ? setButtons(answers, index, written)
          : written.elements.length;
    else {
      const kinds = operandKinds(answers, index, option.expression).filter(
        (kind) => kind !== "null" && kind !== "empty",
      );
      if (
        kinds.length > 0 &&
        kinds.every((kind) => kind !== "unknown" && kind !== "list" && kind !== "set")
      )
        buttons += 1;
    }
  }
  return buttons;
}

/**
 * The buttons a set written in place surely gives: one per different known text, number, boolean or `null` among its
 * members (V30 §16: a set holds a value once), and one where it has members but none of them is so known.
 */
function setButtons(answers: Answers, index: SliceIndex, set: SetLiteral): number {
  // (a JavaScript set compares as a set holds its members: a text is no number, and 0 is -0)
  const seen = new Set<string | number | boolean | null>();
  for (const member of set.elements) {
    const known = answers.view(nodeOf(answers, index, member)).known;
    if (
      known === null ||
      typeof known === "string" ||
      typeof known === "number" ||
      typeof known === "boolean"
    )
      seen.add(known);
  }
  return Math.max(seen.size, set.elements.length > 0 ? 1 : 0);
}

/**
 * The kinds an operand may hold: the core's, with a read of a place whose type is written or decided holding that type's
 * kinds in place of its unknown.
 */
function operandKinds(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
): readonly ItemTag[] {
  const answer = answers.at(nodeOf(answers, index, operand));
  const read = answer?.place ?? null;
  const admitted = read === null ? null : answers.place(read.id, read.path).admitted;
  return (answer?.items ?? []).flatMap((item): readonly ItemTag[] =>
    item.tag === "unknown" && admitted !== null && admitted.by !== "undecided"
      ? admitted.kinds
      : [item.tag],
  );
}

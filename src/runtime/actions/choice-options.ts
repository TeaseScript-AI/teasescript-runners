import {
  CHOICE_ELEMENT_RULE,
  CHOICE_OPTION_RULE,
  CHOICE_VALUE_RULE,
  EMPTY_CHOICE_MESSAGE,
  onlyOptionRule,
  TOO_MANY_CHOICES_MESSAGE,
} from "../../choice-rules.js";
import type { ChoiceCommand } from "../../ask-options.js";
import { MAX_INTERACTION_OPTION_ENTRIES } from "../../interaction-limits.js";
import type {
  InteractionChoiceOption,
  InteractionChoiceValue,
  PlanSourceLocation,
  PreparedInteractionChoiceValue,
} from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import type { TemporalContext } from "../../temporal.js";
import { fault } from "../errors.js";
import { serializableEquals, valueKey } from "../values/serializable-values.js";
import { describeShownValue } from "../values/value-types.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { isList, isObject, isSet } from "../../values/value-predicates.js";
import { unreturnableChoiceMessage } from "../../choice-values.js";
import { VALUE_KINDS, valueKindOf } from "../../values/value-kinds.js";
import { isVisibleScalar } from "../values/value-text.js";
import { buttonFace, buttonValues } from "./buttons.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/**
 * The buttons of a prepared choice ask, in order: one for each value or choice object, and one for each element of a
 * list option or member of a set option, in insertion order. `options` holds what each authored option evaluated to,
 * and `values` the value written before its `:` (or `null`); every button of a list or set option returns that written
 * value. An only option must be a list or set.
 */
export function expandChoiceOptions(
  command: ChoiceCommand,
  options: readonly SerializableRuntimeValue[],
  values: readonly (PreparedInteractionChoiceValue | null)[],
  context: TemporalContext,
  span: SourceSpan,
): readonly InteractionChoiceOption[] {
  const buttons: InteractionChoiceOption[] = [];
  const [only, second] = options;
  if (only !== undefined && second === undefined && !isList(only) && !isSet(only))
    throw fault(
      "TSR052",
      `${onlyOptionRule(command)}, but this is ${describeShownValue(only)}.`,
      span,
    );
  const add = (option: SerializableRuntimeValue, value: PreparedInteractionChoiceValue | null) => {
    if (buttons.length === MAX_INTERACTION_OPTION_ENTRIES)
      throw fault("TSR052", TOO_MANY_CHOICES_MESSAGE, span);
    buttons.push(choiceButton(option, value, context, span));
  };
  options.forEach((option, index) => {
    const value = values[index] ?? null;
    if (!isList(option) && !isSet(option)) {
      add(option, value);
      return;
    }
    for (const element of option.items) {
      if (isList(element) || isSet(element))
        throw fault("TSR052", `${CHOICE_ELEMENT_RULE}, not a list or set.`, span);
      add(element, value);
    }
  });
  if (buttons.length === 0) throw fault("TSR052", EMPTY_CHOICE_MESSAGE, span);
  return buttons;
}

/**
 * The position of the button that a `prefill:` value preselects (V30 §19): the first whose value equals it. `null`
 * preselects none, and so does a value that no button has, for which the result is `undefined`.
 */
export function preselectedChoice(
  options: readonly InteractionChoiceOption[],
  prefill: SerializableRuntimeValue,
): number | null | undefined {
  if (prefill === null) return null;
  const index = options.findIndex((option) => serializableEquals(option.value, prefill));
  return index === -1 ? undefined : index;
}

/**
 * The buttons that the `prefill:` of `askChoices` checks (V30 §20): for each value, the first button with it that is
 * not checked yet. `unknown` holds the values that no button has.
 */
export function checkedChoices(
  options: readonly InteractionChoiceOption[],
  prefill: readonly SerializableRuntimeValue[],
): { readonly checked: readonly boolean[]; readonly unknown: readonly SerializableRuntimeValue[] } {
  const unchecked = new Map<string, number[]>();
  // (from the last button, so that each `pop` gives the first one left)
  for (let index = options.length - 1; index >= 0; index -= 1) {
    const key = valueKey(options[index]!.value);
    const same = unchecked.get(key);
    if (same === undefined) unchecked.set(key, [index]);
    else same.push(index);
  }
  const checked = options.map(() => false);
  const unknown: SerializableRuntimeValue[] = [];
  for (const value of prefill) {
    const same = unchecked.get(valueKey(value));
    const index = same?.pop();
    if (index !== undefined) checked[index] = true;
    else if (same === undefined) unknown.push(value);
  }
  return { checked, unknown };
}

function choiceButton(
  option: SerializableRuntimeValue,
  value: PreparedInteractionChoiceValue | null,
  context: TemporalContext,
  span: SourceSpan,
): InteractionChoiceOption {
  if (!isObject(option) && !isVisibleScalar(option))
    throw fault("TSR052", `${CHOICE_OPTION_RULE}.`, span);
  const parts = buttonValues("askChoice", option, undefined, span, { labelled: value !== null });
  const face = buttonFace(parts, span, context);
  if (parts.value !== undefined && !isVisibleScalar(parts.value))
    throw fault("TSR052", `${CHOICE_VALUE_RULE}.`, span);
  const own = parts.value === undefined ? parts.text : parts.value;
  return { ...face, value: value ?? choiceValue(own, span) };
}

/**
 * A scalar that `isVisibleScalar` accepted, as a choice value (`choice`); a value that is shown but not returned, such as
 * a script reference or a regex, fails with `TSR052`.
 */
function choiceValue(value: SerializableRuntimeValue, span: SourceSpan): InteractionChoiceValue {
  const kind = valueKindOf(value);
  const unreturnable = unreturnableChoiceMessage(kind);
  if (unreturnable !== undefined) throw fault("TSR052", unreturnable, span);
  if (!VALUE_KINDS[kind].choice) throw new Error("A choice value must be a visible scalar.");
  if (typeof value === "number") return Object.is(value, -0) ? 0 : value;
  // EVIDENCE: invariant: a value of a kind whose `choice` is set is a choice value; a record is copied.
  return (
    typeof value === "object" && value !== null ? { ...value } : value
  ) as InteractionChoiceValue;
}

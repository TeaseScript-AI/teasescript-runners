import { numberFromText } from "../../conversions.js";
import {
  FOR_SOURCE_RULE,
  pairLoopRule,
  repeatCountFix,
  repeatCountMessage,
} from "../../loop-rules.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import { RuntimeFault } from "../errors.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { isList, isSet } from "../../values/value-predicates.js";
import { describeShownValue } from "./value-types.js";

// The checks of what a `repeat` counts and what a `for` loop goes through, from the value and how the source spells it.
// The runtime library uses them (`../entries/loops.ts`); a message is built only when a check fails.

/** What a `for` loop's range check names. */
export const FOR_LOOP_SUBJECT = "A 'for' loop";

/**
 * Whether a `for` loop goes through a value whose `kind` this is (`null` for a value without one): with a value variable
 * (`pair`) only a dict, else a list, set, dict or range.
 */
export function isLoopSource(kind: string | null, pair: boolean): boolean {
  return pair
    ? kind === "dict"
    : kind === "list" || kind === "set" || kind === "dict" || kind === "range";
}

/** A `for` loop as its messages name it: how the source spells what it goes through (`null` where it spells none). */
export interface LoopFacts {
  readonly label: string | null;
  readonly variable: string;
  readonly valueVariable: string | null;
}

/** `TSR044` for `value`, which the loop `loop` does not go through (`isLoopSource`), at `span`. */
export function badLoopSource(
  value: SerializableRuntimeValue,
  loop: LoopFacts,
  span: PlanSourceLocation,
): RuntimeFault {
  const { label, variable, valueVariable } = loop;
  const subject = label === null ? "this" : `'${label}'`;
  if (valueVariable !== null)
    return new RuntimeFault(
      "TSR044",
      `${pairLoopRule(variable, valueVariable)}, but ${subject} is ${describeShownValue(value)}.${isList(value) || isSet(value) ? ` Go through a ${isList(value) ? "list" : "set"} with one variable${label === null ? "" : `, such as 'for ${variable} in ${label}'`}.` : ""}`,
      copySpan(span),
    );
  return new RuntimeFault(
    "TSR044",
    `${FOR_SOURCE_RULE}, but ${subject} is ${describeShownValue(value)}.${value === null ? ` Check that ${label === null ? "the value" : `'${label}'`} is not null first.` : typeof value === "number" && label !== null ? ` To count up to it, write a range, such as '1..=${label}'.` : ""}`,
    copySpan(span),
  );
}

/**
 * `TSR043` for a `repeat` count that is not a whole number of at least 0 (`isRepeatCount`), which the source spells
 * `label`, with the fix for the value it is.
 */
export function badRepeatCount(
  value: SerializableRuntimeValue,
  label: string | null,
  span: PlanSourceLocation,
): RuntimeFault {
  let fix = "";
  if (value === null)
    fix = ` Check that ${label === null ? "the value" : `'${label}'`} is not null first.`;
  else if (typeof value === "number") fix = repeatCountFix(value);
  else if (typeof value === "string" && numberFromText(value) !== undefined) {
    // Converting the text gives the count it holds, which may still be too small or too large.
    const count = Math.trunc(numberFromText(value)!);
    fix =
      count < 0
        ? " Convert the text with the toInteger function, and check that it is at least 0 first."
        : Number.isSafeInteger(count)
          ? " Convert the text with the toInteger function."
          : " Use a smaller count.";
  }
  return new RuntimeFault(
    "TSR043",
    repeatCountMessage(label === null ? "this" : `'${label}'`, describeShownValue(value), fix),
    copySpan(span),
  );
}

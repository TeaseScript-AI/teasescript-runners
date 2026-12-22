import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { describeShownValue } from "../values/value-types.js";

// What the instruction families share besides `fault` (`../expression-rules/support.ts`).

/** How to make a value that is not a duration one: give a number a unit, or use a duration such as `example`. */
export function durationFix(value: SerializableRuntimeValue, example: string): string {
  return typeof value === "number"
    ? `Give the number a unit, such as '${describeShownValue(value)} s'.`
    : `Use a duration such as '${example}'.`;
}

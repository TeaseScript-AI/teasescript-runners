/** Two values that one sign takes together: numbers go with numbers, texts with texts, lists with lists (V30 §5). */
import type { Compare, Step, Sum } from "../graph.js";
import { type Kinds, NUMBERS } from "../kinds.js";

const SETTLED = ["boolean", "string", "null", ...NUMBERS] as const;
/** What a date, a length or anything else gives beside another kind, the sums themselves know. */
const isSettled = (side: Kinds): boolean => side.collections.length > 0 || side.has(...SETTLED);

/** Whether the sign takes these two sides together. */
export function goTogether({ operator }: Sum | Compare, left: Kinds, right: Kinds): boolean {
  if (left.has("null") || right.has("null")) return false;
  if (!isSettled(left) || !isSettled(right)) return true;
  if (left.hasNumber && right.hasNumber) return true;
  const isPlus = operator === "+";
  const takesText = isPlus || operator.startsWith("<") || operator.startsWith(">");
  if (left.has("string") && right.has("string")) return takesText;
  return isPlus && left.collections.length > 0 && right.collections.length > 0;
}
/** The sides of one value that go with no side of the other. */
export const aloneIn = (own: Kinds, goes: (side: Kinds) => boolean): Kinds =>
  own.each.reduce((all, side) => (goes(side) ? all : all.or(side)), own.table.none);

/** What the sign takes, in words. */
export const pairWords = ({ operator }: Sum | Compare): string =>
  operator === "+"
    ? `'+' takes two numbers, two texts or two lists`
    : operator.startsWith("<") || operator.startsWith(">")
      ? `'${operator}' takes two numbers or two texts`
      : `'${operator}' takes two numbers`;
export const isPair = (step: Step): step is Sum | Compare =>
  step.kind === "sum" || step.kind === "compare";

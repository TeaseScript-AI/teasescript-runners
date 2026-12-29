import type { SerializableRuntimeRange } from "../../values/value-shapes.js";

/*
 * The natural samplers of the semantic random operations (V30 §13): each turns primitive `[0, 1)` draws into one
 * outcome, consuming exactly the draws the operation has always consumed. The evaluator, transfers, and timer rounds
 * share them, so a semantic draw is sampled one way wherever it happens.
 */

/** One primitive `[0, 1)` draw from the session's random source. */
export type PrimitiveDraw = () => number;

/** The index of one of `count` equally likely outcomes, with one draw. */
export function sampleIndex(draw: PrimitiveDraw, count: number): number {
  return Math.floor(draw() * count);
}

/** A whole number of a non-empty integer range of `length` numbers, with one draw. */
export function sampleRangeInteger(
  draw: PrimitiveDraw,
  range: Pick<SerializableRuntimeRange, "start">,
  length: number,
): number {
  return range.start + sampleIndex(draw, length);
}

/**
 * A uniform random order of `length` items as their old indexes (Fisher–Yates), drawing `length - 1` numbers, or none
 * for fewer than two items, so replay and checkpoint resume reproduce it.
 */
export function sampleOrder(draw: PrimitiveDraw, length: number): number[] {
  const order = Array.from({ length }, (_, index) => index);
  for (let index = length - 1; index > 0; index -= 1) {
    const other = sampleIndex(draw, index + 1);
    [order[index], order[other]] = [order[other]!, order[index]!];
  }
  return order;
}

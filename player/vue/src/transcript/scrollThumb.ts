/**
 * The conversation's scroll thumb's geometry, as Reka 2.10.4's scroll area drew the thumb the owner chose
 * (`reka-ui/dist/ScrollArea/utils.js`): a track with padding at both ends, a thumb at least 18 px long as the view is to
 * the content, its place linear in the scroll offset.
 */

export interface ThumbSizes {
  /** The scrollable content's height, the view's height and the track's, its padding included. */
  readonly content: number;
  readonly view: number;
  readonly track: number;
  /** The track's padding at each end. */
  readonly padding: number;
}

const SHORTEST_THUMB = 18;

export function thumbLength(sizes: ThumbSizes): number {
  const ratio = sizes.content > 0 ? sizes.view / sizes.content : 0;
  return Math.max((sizes.track - 2 * sizes.padding) * ratio, SHORTEST_THUMB);
}

/** The thumb's offset from the track's first padding at scroll offset `top`. */
export function thumbOffset(top: number, sizes: ThumbSizes): number {
  const range = sizes.content - sizes.view;
  const travel = sizes.track - 2 * sizes.padding - thumbLength(sizes);
  if (range <= 0) return 0;
  return (Math.min(Math.max(top, 0), range) / range) * travel;
}

/**
 * The scroll offset that puts the thumb under a pointer `pointer` px below the track's top, held `grip` px below the
 * thumb's top, or at its middle where `grip` is 0: a press on the track brings the thumb's middle there.
 */
export function offsetFromPointer(pointer: number, grip: number, sizes: ThumbSizes): number {
  const length = thumbLength(sizes);
  const held = grip || length / 2;
  const low = sizes.padding + held;
  const high = sizes.track - sizes.padding - (length - held);
  const range = sizes.content - sizes.view;
  return high === low ? 0 : ((pointer - low) / (high - low)) * range;
}

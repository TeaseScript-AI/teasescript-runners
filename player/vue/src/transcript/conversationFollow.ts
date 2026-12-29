/**
 * Smart follow (docs/ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md "Smart follow and return to latest"): who the
 * reader is after the player's travel, and when Return to latest shows. A follower keeps the end after every update.
 * Offsets are the view's scroll offsets; `end` is the one that shows the end.
 */

/** Following the end, or reading where they moved. */
export type Reader = "following" | "reading";

/** How near the end still counts as at the end: only a scroll back beyond it stops following (owner, 2026-12-24). */
const LATEST_REGION = 24;
/** Less than this between two offsets is the browser's rounding, not travel. */
const STILL = 0.5;

/** Whether the view travelled from `landed` to `observed`. */
export function travelled(landed: number, observed: number): boolean {
  return Math.abs(observed - landed) >= STILL;
}

/**
 * The reader after the view went from `landed`, where the conversation last left it, to `observed`, judged in the range
 * of that landing, which ends at `end`: no travel keeps the reader, travel that ends in the latest region follows, and
 * travel back beyond it reads. The one transition of the player's own moves (#6920); End and Return to latest follow by
 * themselves.
 */
export function readerAfterMove(
  reader: Reader,
  landed: number,
  observed: number,
  end: number,
): Reader {
  const to = Math.min(Math.max(observed, 0), end);
  if (!travelled(landed, to)) return reader;
  if (end - to <= LATEST_REGION) return "following";
  return to < landed ? "reading" : reader;
}

/**
 * Whether Return to latest shows: not during a touch or a scroll, and only away from the end by more than half the view
 * (at least 80 px).
 */
export function showsReturn(distance: number, room: number, moving: boolean): boolean {
  return !moving && distance > Math.max(80, room / 2);
}

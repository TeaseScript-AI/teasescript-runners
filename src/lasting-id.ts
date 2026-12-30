import type { SourceSpan } from "./source.js";

// The form of a lasting ID: the signs behind the `~` that follows a name where it is made, as in `let score~k3x9m = 0`
// (V30 §14). A save finds a thing by its ID, so a creator can rename the thing.

const LASTING_ID = /^[0-9a-hjkmnp-tv-z]{5}$/u;

/** The form in the words of a message. */
export const LASTING_ID_FORM =
  "five signs, each a digit or a small letter other than i, l, o and u";

export function isLastingId(text: unknown): boolean {
  return typeof text === "string" && LASTING_ID.test(text);
}

/** The lasting ID of `named` as a field, for a copy that leaves it out where `named` has none. */
export function lastingIdOf({ lastingId }: { readonly lastingId?: string }): {
  readonly lastingId?: string;
} {
  return lastingId === undefined ? {} : { lastingId };
}

/** A `~` with the signs behind it, right or not, as a source has them behind the word `name`. */
export interface WrittenLastingId {
  readonly name: string;
  readonly nameSpan: SourceSpan;
  readonly id: string;
  /** Of the `~` and the signs. */
  readonly span: SourceSpan;
}

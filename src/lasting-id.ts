import type { SourceSpan } from "./source.js";

// The form of a lasting ID: the signs behind the `~` that follows a name where it is made, as in `let score~k3x9m = 0`
// (V30 §14). It is there so that a creator can rename the thing and a save still finds it, once saves read it (#9512).

const LASTING_ID = /^[0-9a-hjkmnp-tv-z]{5}$/u;

/** The form in the words of a message. */
export const LASTING_ID_FORM =
  "five signs, each a digit or a small letter other than i, l, o and u";

export function isLastingId(text: unknown): boolean {
  return typeof text === "string" && LASTING_ID.test(text);
}

/** The lasting ID of `named` as a field, for a copy that leaves it out where `named` has none. */
export function lastingIdOf<Id>({ lastingId }: { readonly lastingId?: Id }): {
  readonly lastingId?: Id;
} {
  return lastingId === undefined ? {} : { lastingId };
}

/**
 * A `~` with the signs behind it, right or not, as a source has them behind the word `name`. The lexer makes one for each
 * place, which the word's token, the declared name and the program share, so that who made the name is a matter of which
 * record it is, not of where it stands.
 */
export interface WrittenLastingId {
  readonly name: string;
  readonly id: string;
  /** Of the `~` and the signs. */
  readonly span: SourceSpan;
}

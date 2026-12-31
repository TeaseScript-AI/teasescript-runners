// The form of a lasting ID: the signs behind the `~` that follows a name where it is made, as in `let score~k3x9m = 0`
// (V30 §14). It is there so that a creator can rename the thing and a save still finds it, once saves read it (#9512).

/** How many signs a lasting ID has. */
export const LASTING_ID_LENGTH = 5;
/** The same with the `~` before them, as a storage key and its slot have it. */
export const MARKED_ID_LENGTH = 1 + LASTING_ID_LENGTH;

const LASTING_ID = new RegExp(`^[0-9a-hjkmnp-tv-z]{${LASTING_ID_LENGTH}}$`, "u");

/** What an error says to signs of another form. It names no signs to take out: where a damaged ID ends is a guess. */
export const LASTING_ID_FORM_MESSAGE =
  "A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u. Put the original " +
  "ID back to keep the link to a save.";

export function isLastingId(text: unknown): boolean {
  return typeof text === "string" && LASTING_ID.test(text);
}

/** The lasting ID of `named` as a field, for a copy that leaves it out where `named` has none. */
export function lastingIdOf<Id>({ lastingId }: { readonly lastingId?: Id }): {
  readonly lastingId?: Id;
} {
  return lastingId === undefined ? {} : { lastingId };
}

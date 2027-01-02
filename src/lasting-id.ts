// The form of a lasting ID: the signs behind the `~` that follows a name where it is made, as in `let score~k3x9m = 0`
// (V30 §14). It is there so that a creator can rename the thing and a save still finds it, once saves read it (#9512).

export const LASTING_ID_LENGTH = 5;
const LASTING_ID = new RegExp(`^[0-9a-hjkmnp-tv-z]{${LASTING_ID_LENGTH}}$`, "u");

export const LASTING_ID_FORM =
  "A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u.";

/** What an error says to signs of another form. It names no signs to take out: where a damaged ID ends is a guess. */
export const LASTING_ID_FORM_MESSAGE = `${LASTING_ID_FORM} Put the original ID back to keep the link to a save.`;

/** The same behind a tag's name, which also stands without an ID. */
export const TAG_ID_FORM_MESSAGE = `${LASTING_ID_FORM} Put the tag's own ID back, or leave out the '~' and what stands behind it: the tag then goes by its name.`;

/** The error for the ID of `one`, which `other` has too, each in the words of a message. */
export function lastingIdTwiceMessage(id: string, one: string, other: string): string {
  return `'~${id}' stands on ${one} and on ${other}, and it can be of one thing only. What had this ID in your previous version? Leave it there and take it out of the other name.`;
}

export function isLastingId(text: unknown): boolean {
  return typeof text === "string" && LASTING_ID.test(text);
}

/** The lasting ID of `named` as a field, for a copy that leaves it out where `named` has none. */
export function lastingIdOf<Id>({ lastingId }: { readonly lastingId?: Id }): {
  readonly lastingId?: Id;
} {
  return lastingId === undefined ? {} : { lastingId };
}

/** Whether `text` has the form of a release (V30 §41): whole numbers with one dot between, as `2`, `2026.12.30` and `0`. */
export function isRelease(text: string): boolean {
  return /^[0-9]+(?:\.[0-9]+)*$/u.test(text);
}

/** Whether `text` is a release that a Tease may have: above 0, which a save without a release counts as (#9524). */
export function isOwnRelease(text: string): boolean {
  return isRelease(text) && compareReleases(text, "0") > 0;
}

/** The operators that compare two releases, each by `compareReleases`. */
export const RELEASE_COMPARISONS: ReadonlySet<unknown> = new Set([
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
]);

/**
 * Which of two releases comes first: below 0 for `left`, above 0 for `right`, and 0 where they are the same. Part by part
 * from the left, each as a whole number of any length; a part that is not there counts as 0. Both are `isRelease`.
 */
export function compareReleases(left: string, right: string): number {
  const [lefts, rights] = [left.split("."), right.split(".")];
  for (let at = 0; at < Math.max(lefts.length, rights.length); at += 1) {
    const [a, b] = [digits(lefts[at]), digits(rights[at])];
    if (a.length !== b.length) return a.length - b.length;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

/** A part without the zeros in front, so that the longer of two is the larger number. */
function digits(part = ""): string {
  return part.replace(/^0+/u, "");
}

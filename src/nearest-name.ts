/** A name beside the one asked about, with the typing slips between them; none where only capitals differ. */
interface NearName {
  readonly name: string;
  readonly slips: number;
}

interface KnownName {
  readonly name: string;
  readonly lower: string;
  /** Which letters it has, a bit each, so that most names that are not near are passed over without a comparison. */
  readonly letters: number;
}

/** Names that later questions ask about. Each pair of a name asked about and a known name is compared once. */
export class NameIndex {
  readonly #names: KnownName[] = [];

  readonly #known = new Set<string>();

  readonly #asked = new Map<string, { compared: number; readonly near: NearName[] }>();

  readonly #most: (name: string) => number;

  /** `most` says how many slips a name asked about may hold. */
  public constructor(names: Iterable<string> = [], most: (name: string) => number = slipsAllowed) {
    this.#most = most;
    for (const name of names) this.add(name);
  }

  public add(name: string): void {
    if (this.#known.has(name)) return;
    this.#known.add(name);
    this.#names.push(knownName(name));
  }

  /** As `nearestName`, among the names that `stands` accepts. */
  public nearest(name: string, stands: (candidate: string) => boolean): string | null | undefined {
    let asked = this.#asked.get(name);
    if (asked === undefined) this.#asked.set(name, (asked = { compared: 0, near: [] }));
    const written = knownName(name);
    for (; asked.compared < this.#names.length; asked.compared += 1)
      collectNear(written, this.#names[asked.compared]!, this.#most(name), asked.near);
    return chosen(name, asked.near, stands);
  }
}

/**
 * The one name of `known` that `name`, which is none of them, was likely meant as: the one that differs only in its
 * capitals, then the one with the fewest typing slips (a letter left out, added, wrong, or swapped with the next), up to
 * `most`. It is `undefined` when none is near, and `null` when two are equally near or the nearest is another of a series.
 */
export function nearestName(
  name: string,
  known: Iterable<string>,
  most = slipsAllowed(name),
): string | null | undefined {
  const written = knownName(name);
  const near: NearName[] = [];
  for (const candidate of new Set(known)) collectNear(written, knownName(candidate), most, near);
  return chosen(name, near, () => true);
}

/**
 * The name that `nearestName` gives, or `null` for none, whichever way there is none. Only a name with the numbers of
 * `name` can be given (`inSeries`), so where there is none of those, nothing is compared: a Tease may ask for many new
 * names of one long series.
 */
export function likelyName(name: string, known: Iterable<string>): string | null {
  const names = [...known];
  const numbers = numbersOf(name);
  return names.some((candidate) => hasNumbers(candidate, numbers))
    ? (nearestName(name, names) ?? null)
    : null;
}

/** The nearest name of the engine. Its many words are asked about more strictly: `sound` is no slip for `round`. */
export function nearestEngineName(
  name: string,
  known: Iterable<string>,
): string | null | undefined {
  const first = name[0]?.toLowerCase();
  return nearestName(
    name,
    [...known].filter((candidate) => candidate.length > 3 && candidate[0]!.toLowerCase() === first),
  );
}

function chosen(
  name: string,
  near: readonly NearName[],
  stands: (candidate: string) => boolean,
): string | null | undefined {
  let nearest: NearName | null = null;
  let tied = false;
  for (const candidate of near) {
    if (nearest !== null && candidate.slips > nearest.slips) continue;
    if (!stands(candidate.name)) continue;
    tied = nearest !== null && candidate.slips === nearest.slips;
    nearest = candidate;
  }
  if (nearest === null) return undefined;
  // The nearest name is refused rather than passed over: the next nearest is a stranger.
  return tied || (nearest.slips > 0 && inSeries(name, nearest.name)) ? null : nearest.name;
}

/** A short name is near too many others: one slip from four letters, two from seven. */
function slipsAllowed(name: string): number {
  return name.length < 4 ? 0 : name.length < 7 ? 1 : 2;
}

/**
 * Whether `name`, which may be right, looks like a slip for `other`: they differ in capitals or signs alone, or in one
 * word that is near by itself, since a long name would buy slips for a short word, as in `game.max_time` and
 * `game.min_time`. `nearestName` asks which name was meant by one that is wrong already.
 */
export function looksMisspelled(name: string, other: string): boolean {
  const [words, others] = [wordsOf(name), wordsOf(other)];
  if (words.join("") === others.join("")) return true;
  if (words.length !== others.length) return false;
  const differing = words.flatMap((word, at) => (word === others[at] ? [] : [at]));
  if (differing.length !== 1) return false;
  const [word, meant] = [words[differing[0]!]!, others[differing[0]!]!];
  const most = Math.min(slipsAllowed(word), slipsAllowed(meant));
  return typingSlips(word, meant, most) <= most;
}

/** The words of a name in small letters: its parts between signs, and from each capital after a small letter. */
function wordsOf(name: string): string[] {
  return name
    .replace(/(\p{Ll})(?=\p{Lu})/gu, "$1 ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/**
 * Whether two names stand for two things of a series: they differ in a number, or only in one letter that stands alone,
 * as `roomA` and `roomB`, or `teamAScore` and `teamBScore`.
 */
function inSeries(a: string, b: string): boolean {
  if (numbersOf(a) !== numbersOf(b)) return true;
  if (a.length !== b.length) return false;
  const [lowerA, lowerB] = [a.toLowerCase(), b.toLowerCase()];
  let at = 0;
  while (lowerA[at] === lowerB[at]) at += 1;
  return lowerA.slice(at + 1) === lowerB.slice(at + 1) && standsAlone(a, at) && standsAlone(b, at);
}

/** Whether the letter at `at` is a part of `name` by itself, between signs, ends, and the capitals that start a part. */
function standsAlone(name: string, at: number): boolean {
  const before = name[at - 1] ?? "";
  return (
    /[a-z]/iu.test(name[at]!) &&
    (!/[a-z]/iu.test(before) || (/[a-z]/u.test(before) && /[A-Z]/u.test(name[at]!))) &&
    !/[a-z]/u.test(name[at + 1] ?? "")
  );
}

function numbersOf(name: string): string {
  return (name.match(/\d+/gu) ?? []).join(" ");
}

/**
 * Whether `numbersOf(name)` is `numbers`, read no further than the first digit that differs: among thousands of names,
 * collecting the numbers of each can take longer than the search it is asked for.
 */
function hasNumbers(name: string, numbers: string): boolean {
  let at = 0;
  let inNumber = false;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    const digit = code >= 48 && code <= 57;
    if (digit && !inNumber && at > 0 && numbers[at++] !== " ") return false;
    if (digit && numbers.charCodeAt(at++) !== code) return false;
    inNumber = digit;
  }
  return at === numbers.length;
}

function knownName(name: string): KnownName {
  const lower = name.toLowerCase();
  let letters = 0;
  for (let index = 0; index < lower.length; index += 1)
    letters |= 1 << (lower.charCodeAt(index) % 31);
  return { name, lower, letters };
}

function collectNear(asked: KnownName, known: KnownName, most: number, near: NearName[]): void {
  if (known.name === asked.name) return;
  if (Math.abs(asked.lower.length - known.lower.length) > most) return;
  // One slip takes at most one letter away and brings one.
  let differing = asked.letters ^ known.letters;
  for (let allowed = 2 * most; differing !== 0; allowed -= 1) {
    if (allowed === 0) return;
    differing &= differing - 1;
  }
  const slips = typingSlips(asked.lower, known.lower, most);
  if (slips <= most) near.push({ name: known.name, slips });
}

/** The typing slips between two texts, or a number above `most` for any more than that. */
function typingSlips(a: string, b: string, most: number): number {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const rows = endA - start;
  const columns = endB - start;
  if (rows === 0 || columns === 0) return Math.max(rows, columns);
  // Entry `most + j - i` of a row is for the first `i` letters of the one and `j` of the other; others are above `most`.
  const width = 2 * most + 1;
  const above = most + 1;
  let beforeLast: number[] = Array.from({ length: width }, () => above);
  let last = Array.from({ length: width }, (_, entry) => (entry < most ? above : entry - most));
  for (let i = 1; i <= rows; i += 1) {
    const row: number[] = [];
    let least = above;
    for (let entry = 0; entry < width; entry += 1) {
      const j = i + entry - most;
      let slips = above;
      if (j === 0) slips = i;
      else if (j > 0 && j <= columns) {
        const letter = a[start + i - 1];
        const other = b[start + j - 1];
        slips = Math.min(
          (last[entry + 1] ?? above) + 1,
          (row[entry - 1] ?? above) + 1,
          last[entry]! + (letter === other ? 0 : 1),
        );
        if (i > 1 && j > 1 && letter === b[start + j - 2] && a[start + i - 2] === other)
          slips = Math.min(slips, beforeLast[entry]! + 1);
      }
      row.push(slips);
      least = Math.min(least, slips);
    }
    if (least > most) return above;
    beforeLast = last;
    last = row;
  }
  return last[most + columns - rows] ?? above;
}

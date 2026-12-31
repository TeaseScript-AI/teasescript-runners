/** A name beside the one asked about, with the typing slips between them; none where only capitals differ. */
interface NearName {
  readonly name: string;
  readonly slips: number;
}

interface KnownName {
  readonly name: string;
  readonly lower: string;
  /** What `lettersOf` found, once it was asked. */
  letters: number | null;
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
  // The most slips with which a name still changes the answer: as many as the nearest, and after a tie one less.
  let allowed = most;
  for (const candidate of known) {
    const nearest = near.at(-1);
    if (candidate === nearest?.name) continue;
    if (!collectNear(written, knownName(candidate), allowed, near)) continue;
    const { slips } = near.at(-1)!;
    allowed = slips === nearest?.slips ? slips - 1 : slips;
  }
  return chosen(name, near, () => true);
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

function knownName(name: string): KnownName {
  return { name, lower: name.toLowerCase(), letters: null };
}

/** Which letters a name has, a bit each, so that most names that are not near are passed over without a comparison. */
function lettersOf(known: KnownName): number {
  if (known.letters !== null) return known.letters;
  let letters = 0;
  for (let index = 0; index < known.lower.length; index += 1)
    letters |= 1 << (known.lower.charCodeAt(index) % 31);
  return (known.letters = letters);
}

/** Adds `known` to `near`, and says so, where it is another name at most `most` slips from `asked`. */
function collectNear(asked: KnownName, known: KnownName, most: number, near: NearName[]): boolean {
  if (known.name === asked.name) return false;
  if (Math.abs(asked.lower.length - known.lower.length) > most) return false;
  // One slip takes at most one letter away and brings one.
  let differing = lettersOf(asked) ^ lettersOf(known);
  for (let allowed = 2 * most; differing !== 0; allowed -= 1) {
    if (allowed === 0) return false;
    differing &= differing - 1;
  }
  const slips = typingSlips(asked.lower, known.lower, most);
  if (slips > most) return false;
  near.push({ name: known.name, slips });
  return true;
}

/**
 * The typing slips between `a` from `atA` and `b` from `atB`, or a number above `most` for any more than that. Letters
 * that are the same are passed, and only at one that differs is each kind of slip tried, so no more than `most` deep.
 */
function typingSlips(a: string, b: string, most: number, atA = 0, atB = 0): number {
  const longer = Math.abs(a.length - atA - (b.length - atB));
  if (longer > most) return most + 1;
  let [i, j] = [atA, atB];
  while (i < a.length && a[i] === b[j]) {
    i += 1;
    j += 1;
  }
  if (i === a.length || j === b.length) return longer;
  if (most === 0) return 1;
  const swapped = a[i] === b[j + 1] && a[i + 1] === b[j];
  return (
    1 +
    Math.min(
      typingSlips(a, b, most - 1, i + 1, j + 1),
      typingSlips(a, b, most - 1, i + 1, j),
      typingSlips(a, b, most - 1, i, j + 1),
      swapped ? typingSlips(a, b, most - 1, i + 2, j + 2) : most,
    )
  );
}

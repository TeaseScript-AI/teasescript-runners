// Answers that belong together in a row, such as the cells of a grid that a script asks for one by one. GOD guesses that, and
// what comes next, where a script looks each sign of such an answer up in a text that holds the signs in order.
import type { Act } from "./acts.js";
import type { Typed } from "./texts.js";

/** What the player did last and at which question, and what came before it. */
interface Way {
  readonly from: Way | null;
  readonly act: Act;
  readonly place: number;
}

/** The chance that an answer goes on in the row, where the session has a cell to go on from. */
const SHARE = 0.5;
/** How many steps may lie between two answers of a row: a press of a button, or an answer that the script did not take. */
const APART = 10;
/** Put in place of a sign, to see where in an answer that stands. */
const MARK = "\0";

/** Whether `signs` are three letters or digits at least that rise, such as "ABCDEFG": only then the next one means something. */
const isInOrder = (signs: string): boolean =>
  signs.length > 2 &&
  signs
    .split("")
    .every((sign, at, all) => /[\p{L}\p{N}]/u.test(sign) && (at === 0 || all[at - 1]! < sign));

/** Where sign `at` of `text` stands in `signs`, in capitals or not; -1 for nowhere. */
const standsIn = (signs: string, text: string, at: number): number =>
  signs.toLowerCase().indexOf(text[at]!.toLowerCase());

/** `text` with its sign `at` moved on in `signs`, or `null` where none comes next. */
function movedIn(signs: string, text: string, at: number): string | null {
  const next = signs[standsIn(signs, text, at) + 1];
  return next === undefined ? null : text.slice(0, at) + next + text.slice(at + 1);
}

export class Rows {
  /** The first sign that a call looked up in some signs, by where in the answer it is taken to stand. */
  readonly #first = new Map<string, string>();
  /** In which signs the script seems to look a sign of an answer up, by its inferred place there; by question and length. */
  readonly #signs = new Map<string, Map<number, string>>();

  /**
   * The script found `sign` in `signs`, by the call at `call`, and an answer has it at the place inferred by `from`. It may
   * be the script's own, or stand elsewhere in the answer too. So it counts once the call found another that fits as well,
   * and is a guess even then: only what play then meets is a find.
   */
  learn(call: number, from: Typed, sign: string, signs: string): void {
    if (sign.length !== 1) return;
    const { place, text } = from;
    const [marked = ""] = from.answers([MARK]);
    const at = marked.indexOf(MARK);
    if (at < 0 || marked.length !== text.length || !isInOrder(signs)) return;
    const found = sign.toLowerCase();
    // The script may have made another sign of what was typed.
    if (found !== text[at]!.toLowerCase()) return;
    const key = `${call} ${at} ${signs}`;
    const first = this.#first.get(key) ?? found;
    this.#first.set(key, first);
    if (first === found) return;
    const question = `${place} ${text.length}`;
    const known = this.#signs.get(question) ?? new Map<number, string>();
    this.#signs.set(question, known.set(at, signs));
  }

  /**
   * The signs inferred for each place in `text` where that is a cell for the question at `place`: they are known for every
   * place; else none. A cell has two signs at least: in a row one stands still while another moves on.
   */
  #knownOf(place: number, text: string): [number, string][] {
    const known = [...(this.#signs.get(`${place} ${text.length}`) ?? [])];
    const isCell = known.length > 1 && known.length === text.length;
    return isCell && known.every(([at, signs]) => standsIn(signs, text, at) >= 0) ? known : [];
  }

  /**
   * The last two cells typed in the session of `way`, the latest first: cells for the question at `place`, and for the one
   * that got them, since an A1 can be another's code.
   */
  #cellsOf(way: Way, place: number): string[] {
    const cells: string[] = [];
    let at: Way | null = way;
    for (let n = 0; at !== null && at.act.act !== "again" && n < APART; at = at.from, n += 1) {
      if (at.act.act !== "type") continue;
      const { text } = at.act;
      if ([place, at.place].some((each) => this.#knownOf(each, text).length === 0)) continue;
      if (cells.push(text) === 2) break;
      n = 0;
    }
    return cells;
  }

  /** What to answer at `place` after `way`, along the row that the last two cells are in; `null` for any answer. */
  next(way: Way, place: number, draw: () => number): string | null {
    const [last, before] = this.#cellsOf(way, place);
    if (last === undefined || draw() >= SHARE) return null;
    const known = this.#knownOf(place, last);
    const along = known.filter(
      ([at, signs]) => before?.length === last.length && movedIn(signs, before, at) === last,
    );
    const after = (along.length > 0 ? along : known)
      .map(([at, signs]) => movedIn(signs, last, at))
      .filter((text) => text !== null);
    return after.length === 0 ? null : after[Math.floor(draw() * after.length)]!;
  }
}

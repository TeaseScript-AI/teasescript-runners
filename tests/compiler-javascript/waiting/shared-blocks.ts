// The product of where a variable a block shares is declared by what a block does with it (#3044), and the value it
// holds after each of the block's and its creator's writes (V30 §14).

export const indent = (text: string, levels = 1): string =>
  text
    .split("\n")
    .map((line) => `${"    ".repeat(levels)}${line}`)
    .join("\n");

/** A shared `x`: a list of whole numbers, or a `for` loop's number. */
export type Shared = number | readonly number[];

/**
 * One opener of each record a block can share: a function's region (a supplied and a default parameter, a local), a
 * block's region, a scope block, a `for`, `repeat` and `while` round. Each gives its head, call, code around the creator,
 * `x`'s start in each round, each round's own (V30 §14), and its shape: one call, two rounds, or a creator that is a block.
 */
export const OPENERS: Readonly<
  Record<
    string,
    {
      head: string;
      call: string;
      wrap: (body: string) => string;
      rounds: readonly Shared[];
      shape: "call" | "loop" | "block";
    }
  >
> = {
  parameter: {
    head: "function f(x)",
    call: "f([1, 2])",
    wrap: (body) => body,
    rounds: [[1, 2]],
    shape: "call",
  },
  default: {
    head: "function f(x = [1, 2])",
    call: "f()",
    wrap: (body) => body,
    rounds: [[1, 2]],
    shape: "call",
  },
  local: {
    head: "function f",
    call: "f()",
    wrap: (body) => `let x = [1, 2]\n${body}`,
    rounds: [[1, 2]],
    shape: "call",
  },
  block: {
    head: "function f",
    call: "f()",
    wrap: (body) => `timer async 1 ms {\n    let x = [1, 2]\n${indent(body)}\n}\nwait 50 ms`,
    rounds: [[1, 2]],
    shape: "block",
  },
  scope: {
    head: "function f",
    call: "f()",
    wrap: (body) => `if true {\n    let x = [1, 2]\n${indent(body)}\n}`,
    rounds: [[1, 2]],
    shape: "call",
  },
  forVariable: {
    head: "function f",
    call: "f()",
    wrap: (body) => `for x in 1..=2 {\n${indent(body)}\n}`,
    rounds: [1, 2],
    shape: "loop",
  },
  forRound: {
    head: "function f",
    call: "f()",
    wrap: (body) => `for k in 1..=2 {\n    let x = [k, 2]\n${indent(body)}\n}`,
    rounds: [
      [1, 2],
      [2, 2],
    ],
    shape: "loop",
  },
  repeatRound: {
    head: "function f",
    call: "f()",
    wrap: (body) => `repeat 2 {\n    let x = [1, 2]\n${indent(body)}\n}`,
    rounds: [
      [1, 2],
      [1, 2],
    ],
    shape: "loop",
  },
  whileRound: {
    head: "function f",
    call: "f()",
    wrap: (body) => `let i = 0\nwhile i < 2 {\n    let x = [i, 2]\n${indent(body)}\n    i += 1\n}`,
    rounds: [
      [0, 2],
      [1, 2],
    ],
    shape: "loop",
  },
};

/** A use's statement and the value `x` holds after it (V30 §12, §16). */
type Use = readonly [statement: string, after: (x: Shared) => Shared];
const list = (x: Shared): readonly number[] => {
  if (typeof x === "number") throw new Error("a list's use of a number");
  return x;
};
const number = (x: Shared): number => {
  if (typeof x !== "number") throw new Error("a number's use of a list");
  return x;
};

/** What the block does with `x`: a read, a store and a join, and for a list a path's store and join and a method. */
export const NUMBER_USES: Readonly<Record<string, Use>> = {
  read: ["", (x) => x],
  store: ["x = 5", () => 5],
  join: ["x += 2", (x) => number(x) + 2],
};
export const LIST_USES: Readonly<Record<string, Use>> = {
  read: ["", (x) => x],
  store: ["x = [5]", () => [5]],
  join: ["x += [4]", (x) => [...list(x), 4]],
  index: ["x[0] = 7", (x) => [7, ...list(x).slice(1)]],
  indexJoin: ["x[0] += 1", (x) => [list(x)[0]! + 1, ...list(x).slice(1)]],
  method: ["x.add(3)", (x) => [...list(x), 3]],
};

/** The creator's own write after it made the block, where a row has one, and the value it leaves. */
export const creatorWrite = (x: Shared): readonly [statement: string, after: Shared] =>
  typeof x === "number" ? ["x += 10", x + 10] : ["x += [9]", [...x, 9]];

/**
 * How a say shows `x`: a number as it is, a list whole by `join()`, its elements separated by `", "` (V30 §16: "Use
 * `${items.join()}` to show every element where `${items}` selects one").
 */
export const shownIn = (x: Shared): string => (typeof x === "number" ? "${x}" : "${x.join()}");
export const shown = (x: Shared): string => (typeof x === "number" ? String(x) : x.join(", "));

/** A hidden delay's request, a `wait`'s, until `deadlineMs`; its completion; it suspended by a block at `atMs`. */
export const request = (deadlineMs: number) =>
  `request delay deadlineMs=${deadlineMs} display="hidden"`;
export const completed = (deadlineMs: number) =>
  `completed delay completed deadlineMs=${deadlineMs}`;
export const suspended = (deadlineMs: number, atMs: number) =>
  `suspended delay deadlineMs=${deadlineMs} display="hidden" at ${atMs}`;

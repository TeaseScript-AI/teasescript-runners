// #4831's witnesses: for each walk of the per-call region the issue names, a source whose `width` is the length of the
// collection that walk visits.

const many = (count: number, line: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => line(i)).join("");

/** A shared callee `pair` called in `outer` and at the root, so `outer`'s call of it is proved by a probe. */
const relay = (pair: string, inOuter: string, atRoot: string, more = "", body = ""): string =>
  `${pair}${more}function outer(x, p) {\n  say ${inOuter}\n${body}  say p + p\n}\nsay ${atRoot}\nouter(2, 2)\nouter("x", "x")\nexit\n`;

interface Witness {
  readonly source: (width: number) => string;
  /**
   * The region's units (`regionSteps` and the requests' `regionWork`) that 8 more elements add from width 8, as
   * measured with #4831's charging: the walk left uncharged falls below it.
   */
  readonly added: number;
}

export const WITNESSES: Readonly<Record<string, Witness>> = {
  /** A binding's definitions, each a dependency of its source type, combined after it is proved. */
  "a binding's dependencies": {
    source: (width) =>
      `function f(p) {\n  let local = p\n  say local + local\n}\nlet n = 2\n${many(width, () => "n = 2\n")}f(n)\nf("x")\nexit\n`,
    added: 296,
  },
  /** A shared callee's default in its parentheses, peeled by the screen, the widening and the stub. */
  "a default's parentheses": {
    source: (width) =>
      relay(
        `function pair(a, b = ${"(".repeat(width)}2${")".repeat(width)}) {\n  say b\n  return a\n}\n`,
        "pair(x, 2)",
        "pair(3, 3)",
      ),
    added: 336,
  },
  /** A probed stub's formals, each read for the stub before its position. */
  "a stub's formals": {
    source: (width) =>
      relay(
        `function pair(a${many(width, (i) => `, q${i}`)}) {\n  return a\n}\n`,
        `pair(x${many(width, () => ", 2")})`,
        `pair(3${many(width, () => ", 3")})`,
      ),
    added: 6104,
  },
  /** The callees a probe copies, each in its closure and its shift map. */
  "a probe's closure": {
    source: (width) =>
      relay(
        "function pair(a, b) {\n  say b\n  return a\n}\n",
        "pair(x, 2)",
        "pair(3, 3)",
        many(width, (i) => `function g${i}(v) {\n  say v\n}\n`),
        many(width, (i) => `  g${i}(1)\n`),
      ),
    added: 14306,
  },
  /** The dead calls beside a lifted application, each checked against the live vectors. */
  "the dead calls": {
    source: (width) =>
      `function f(p) {\n  say p + p\n}\nlet v: integer = 2\nf(v)\nf("x")\nexit\n${many(width, () => "f(1)\n")}`,
    added: 746,
  },
};

/**
 * #3742: a play's `repeat: <count> times` by the count's form and its static type (`MEMBERS`; each cell a member, or the
 * reason it has none), the forms the shared whole-number rule (`integerOnly`, `consume`, `writtenNumber`) decides by.
 * Each member's answer is stated from V30 §12 and §22 and ADR 0021: a plan, or TSV036 at the count. A form that rule
 * answers otherwise for a `repeat` count too is left out, its emptied cell naming the issue, or `held` names it.
 */

const COUNT_FORMS = [
  "literal",
  "written read",
  "decided read",
  "copy",
  "element read",
  "call result",
  "operation",
  "otherwise left",
  "otherwise right",
  "narrowed read",
  "loop variable",
  "parameter",
  "later store",
] as const;
const COUNT_TYPES = [
  "integer",
  "number",
  "integer?",
  "below one",
  "outside",
  "other kind",
] as const;

export interface Member {
  /** The statements before the play, or around it where they hold `PLAY`, its place. */
  readonly before: string;
  /** The count as written. */
  readonly count: string;
  /** The block the play stands in, `{}` its place; the play alone where absent. */
  readonly around?: string;
  /** The statements after the play, inside `around` where it has one. */
  readonly after?: string;
  /** The answer V30 and ADR 0021 give. */
  readonly expect: "plan" | "TSV036";
  /** A count that may be `null`, not only `null`: its error is the null check's (ADR 0021 rule 1.9), naming the count. */
  readonly mayBeNull?: true;
  /** The issue that holds the form, where the shared rule answers a `repeat` count otherwise too. */
  readonly held?: string;
}

type Cell = readonly [Member, ...Member[]] | string;

/** A place written `T?` that may be `null` when the count is read. */
const MAYBE_NULL = (name: string, type: string, value: string): string =>
  `let ${name}: ${type}? = ${value}\nif hostValue is boolean {\n  ${name} = null\n}`;
/** A function `f` with a written result type returning `value`. */
const RESULT = (type: string, value: string): string =>
  `function f: ${type} {\n  return ${value}\n}`;
const NO_LITERAL = "a literal is a known value of its own kind";
const NO_KNOWN = "the form holds no known value";
const NULL_OPERATION =
  "an operation over a possible null errs at the operation (V30 §13), not at the count";
const OTHER_STORE =
  "a store of a kind other than `null` into a place inferred `integer` errs at the store (V30 §12), not at the count";

const MEMBERS: Readonly<
  Record<(typeof COUNT_FORMS)[number], Readonly<Record<(typeof COUNT_TYPES)[number], Cell>>>
> = {
  literal: {
    integer: [
      { before: "", count: "3", expect: "plan" },
      { before: "", count: "(2)", expect: "plan" },
    ],
    number: [{ before: "", count: "2.5", expect: "TSV036" }],
    "integer?": [{ before: "", count: "null", expect: "TSV036" }],
    "below one": [
      { before: "", count: "0", expect: "TSV036" },
      { before: "", count: "(-1)", expect: "TSV036" },
    ],
    outside: NO_LITERAL,
    "other kind": [{ before: "", count: "true", expect: "TSV036" }],
  },
  "written read": {
    integer: [{ before: "let k: integer = 2", count: "k", expect: "plan" }],
    number: [{ before: "let n: number = 2", count: "n", expect: "TSV036" }],
    "integer?": [
      { before: MAYBE_NULL("m", "integer", "2"), count: "m", expect: "TSV036", mayBeNull: true },
      // (ADR 0021 §5 rule 2: the store narrows `m` to `integer`, or to `null`)
      { before: "let m: integer? = 2", count: "m", expect: "plan" },
      { before: "let m: integer? = null", count: "m", expect: "TSV036" },
      { before: "let n: number? = null", count: "n", expect: "TSV036" },
    ],
    "below one": [{ before: "let k: integer = 0", count: "k", expect: "TSV036" }],
    outside: [{ before: "let h: integer = hostValue", count: "h", expect: "plan" }],
    "other kind": [{ before: 'let t: string = "a"', count: "t", expect: "TSV036" }],
  },
  "decided read": {
    integer: [{ before: "let k = 2", count: "k", expect: "plan" }],
    number: [
      { before: "let x = 2.5", count: "x", expect: "TSV036" },
      { before: "let x = 2\nx = x / 4", count: "x", expect: "TSV036" },
    ],
    // (V30 §12: a later store of `null` makes `m` an `integer?`)
    "integer?": [
      {
        before: "let m = 2\nif hostValue is boolean {\n  m = null\n}",
        count: "m",
        expect: "TSV036",
        mayBeNull: true,
      },
    ],
    "below one": [{ before: "let z = 0", count: "z", expect: "TSV036" }],
    outside: [{ before: "let h = hostValue", count: "h", expect: "plan" }],
    "other kind": [{ before: 'let t = "a"', count: "t", expect: "TSV036" }],
  },
  copy: {
    integer: [{ before: "let k: integer = 2\nlet c = k", count: "c", expect: "plan" }],
    number: [{ before: "let n: number = 2\nlet c = n", count: "c", expect: "TSV036" }],
    "integer?": [
      {
        before: `${MAYBE_NULL("m", "integer", "2")}\nlet c = m`,
        count: "c",
        expect: "TSV036",
        mayBeNull: true,
      },
    ],
    "below one": [{ before: "let k = 0\nlet c = k", count: "c", expect: "TSV036" }],
    outside: [{ before: "let h = hostValue\nlet c = h", count: "c", expect: "plan" }],
    "other kind": [{ before: 'let t = "a"\nlet c = t', count: "c", expect: "TSV036" }],
  },
  "element read": {
    integer: [{ before: "let xs = [1, 2]", count: "xs[0]", expect: "plan" }],
    number: [{ before: "let xs: list[number] = [2]", count: "xs[0]", expect: "TSV036" }],
    "integer?": "held under #3920",
    "below one": NO_KNOWN,
    outside: [{ before: "let xs = [hostValue]", count: "xs[0]", expect: "plan" }],
    "other kind": [{ before: 'let xs = ["a"]', count: "xs[0]", expect: "TSV036" }],
  },
  "call result": {
    integer: [{ before: RESULT("integer", "2"), count: "f()", expect: "plan" }],
    number: [{ before: RESULT("number", "2"), count: "f()", expect: "TSV036" }],
    "integer?": [
      { before: RESULT("integer?", "2"), count: "f()", expect: "TSV036", mayBeNull: true },
    ],
    "below one": NO_KNOWN,
    outside: [{ before: RESULT("integer", "hostValue"), count: "f()", expect: "plan" }],
    "other kind": [{ before: RESULT("string", '"a"'), count: "f()", expect: "TSV036" }],
  },
  operation: {
    integer: [
      { before: "let k: integer = 2", count: "(k + 1)", expect: "plan" },
      { before: "let k = 2", count: "(k * 2)", expect: "plan" },
    ],
    number: [
      { before: "let k = 4", count: "(k / 2)", expect: "TSV036" },
      { before: "let n: number = 2", count: "(-n)", expect: "TSV036" },
    ],
    "integer?": NULL_OPERATION,
    "below one": [{ before: "let k = 1", count: "(k - 1)", expect: "TSV036" }],
    outside: [{ before: "", count: "(hostValue + 1)", expect: "plan" }],
    "other kind": [{ before: 'let t = "a"', count: '(t + "b")', expect: "TSV036" }],
  },
  "otherwise left": {
    integer: [
      { before: MAYBE_NULL("m", "integer", "2"), count: "(m otherwise 1)", expect: "plan" },
    ],
    number: "held under #3719",
    "integer?": [
      {
        before: MAYBE_NULL("m", "integer", "2"),
        count: "(m otherwise null)",
        expect: "TSV036",
        mayBeNull: true,
      },
    ],
    "below one": [{ before: "", count: "(null otherwise 0)", expect: "TSV036" }],
    outside: [{ before: "", count: "(hostValue otherwise 1)", expect: "plan" }],
    "other kind": [
      { before: MAYBE_NULL("s", "string", '"a"'), count: '(s otherwise "b")', expect: "TSV036" },
    ],
  },
  "otherwise right": {
    integer: [{ before: "let k: integer = 2", count: "(null otherwise k)", expect: "plan" }],
    number: "held under #3719",
    "integer?": [
      {
        before: MAYBE_NULL("m", "integer", "2"),
        count: "(null otherwise m)",
        expect: "TSV036",
        mayBeNull: true,
      },
    ],
    "below one": [{ before: "let k = 0", count: "(null otherwise k)", expect: "TSV036" }],
    outside: [{ before: "", count: "(null otherwise hostValue)", expect: "plan" }],
    "other kind": [{ before: "", count: '(null otherwise "a")', expect: "TSV036" }],
  },
  "narrowed read": {
    integer: [
      { before: "let n: number = 2", around: "if n is integer {}", count: "n", expect: "plan" },
    ],
    number: "held under #5001",
    "integer?": [
      {
        before: MAYBE_NULL("m", "integer", "2"),
        around: "if m != null {}",
        count: "m",
        expect: "plan",
      },
    ],
    "below one": [
      { before: "let m: integer? = 0", around: "if m != null {}", count: "m", expect: "TSV036" },
    ],
    outside: [
      { before: "", around: "if hostValue is integer {}", count: "hostValue", expect: "plan" },
    ],
    "other kind": [
      { before: "", around: "if hostValue is string {}", count: "hostValue", expect: "TSV036" },
    ],
  },
  "loop variable": {
    integer: [{ before: "", around: "for i in 1..=2 {}", count: "i", expect: "plan" }],
    number: [
      { before: "let xs = [1.5, 2.5]", around: "for x in xs {}", count: "x", expect: "TSV036" },
    ],
    "integer?": "held under #3920",
    "below one": NO_KNOWN,
    outside: "a host value is no collection the slice iterates as written",
    "other kind": [
      { before: 'let xs = ["a"]', around: "for x in xs {}", count: "x", expect: "TSV036" },
    ],
  },
  parameter: {
    integer: [{ before: "function f(x) {\n  PLAY\n}\nf(2)", count: "x", expect: "plan" }],
    number: [{ before: "function f(x: number) {\n  PLAY\n}\nf(2)", count: "x", expect: "TSV036" }],
    "integer?": [
      {
        before: "function f(x: integer?) {\n  PLAY\n}\nf(2)",
        count: "x",
        expect: "TSV036",
        mayBeNull: true,
      },
    ],
    "below one": NO_KNOWN,
    outside: [
      { before: "function f(x) {\n  PLAY\n}\nf(hostValue)", count: "x", expect: "plan" },
      { before: "function f(x) {\n  PLAY\n}\nf(2)\nf(hostValue)", count: "x", expect: "plan" },
      {
        before: "function f(x = hostValue) {\n  PLAY\n}\nf()",
        count: "x",
        expect: "plan",
        held: "#2768",
      },
    ],
    "other kind": [
      { before: 'function f(x: string) {\n  PLAY\n}\nf("a")', count: "x", expect: "TSV036" },
    ],
  },
  "later store": {
    integer: [
      { before: "let n = 3", around: "repeat 2 {}", after: "n = 4", count: "n", expect: "plan" },
    ],
    number: [
      // (V30 §12: a read of a `number` place is a `number` also before the store that brings it)
      { before: "let n = 2", after: "n = 2.5", count: "n", expect: "TSV036" },
    ],
    "integer?": [
      {
        before: "let n = 3",
        around: "repeat 2 {}",
        after: "n = null",
        count: "n",
        expect: "TSV036",
        mayBeNull: true,
      },
    ],
    "below one": NO_KNOWN,
    outside: [
      {
        before: "let n = 3",
        around: "repeat 2 {}",
        after: "n = hostValue",
        count: "n",
        expect: "plan",
      },
    ],
    "other kind": OTHER_STORE,
  },
};

/** The plays a count stands in, both commands, blocking and not: `{}` its count. */
export const PLAYS = [
  'playAudio(repeat: {} times, file: "a.mp3")',
  'playVideo(repeat: {} times, file: "v.mp4")',
  'playAudio(async: true, repeat: {} times, file: "a.mp3")',
  'playVideo(async: true, repeat: {} times, file: "v.mp4")',
] as const;

/** A `repeat` loop over the count: the play's twin, the other whole-number use V30 §12 names beside it. */
export const LOOP = 'repeat {} {\n  say "pass"\n}';

/** The source of `member` with `statement` (a play or the loop, `{}` its count), then `say "done"` and `exit`. */
export function sourceOf(member: Member, statement: string): string {
  const use = statement.replace("{}", member.count);
  const inner = member.after === undefined ? use : `${use}\n${member.after}`;
  const placed =
    member.around === undefined ? inner : member.around.replace("{}", `{\n${inner}\n}`);
  const body = member.before.includes("PLAY")
    ? member.before.replace("PLAY", placed)
    : `${member.before}\n${placed}`;
  return `${body}\nsay "done"\nexit\n`;
}

/** Every member with its form and type, in table order. */
export function members(): readonly {
  readonly form: (typeof COUNT_FORMS)[number];
  readonly type: (typeof COUNT_TYPES)[number];
  readonly member: Member;
}[] {
  return COUNT_FORMS.flatMap((form) =>
    COUNT_TYPES.flatMap((type) => {
      const cell = MEMBERS[form][type];
      return typeof cell === "string" ? [] : cell.map((member) => ({ form, type, member }));
    }),
  );
}

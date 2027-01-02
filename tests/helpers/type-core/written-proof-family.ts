// #4210's family of a written place's proof guard (`written-proof-manifest.ts` names its tuples): each row's source and
// its expected answer, derived from the tuple by V30 §§4, 7, 11–13, 16 and 18 and ADR 0021 rule 1 before any engine
// runs. Where the route departs from V30 by a known deviation, `held` names its issue and the route's answer.

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

/** One run of a plan: the host values, what it says, and the lines it may fail at (none: it halts). */
export interface Fixture {
  readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly says: readonly string[];
  readonly failsAt: readonly number[];
}

/** A check a plan runs, as `planCheckList` names it: its field, line, checked type and place. */
export interface Check {
  readonly field: string;
  readonly line: number;
  readonly type: string;
  readonly place: string;
}

/** A diagnostic by its severity, code and line. */
export interface Diagnostic {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly line: number;
}

/**
 * A plan's checks: those it must run, those it may run (a silent check: #2806's at an untyped transfer's written place,
 * or of a host global passed to a written parameter), its every diagnostic, and its runs.
 */
export interface Planned {
  readonly checks: readonly Check[];
  readonly allowed: readonly Check[];
  readonly diagnostics: readonly Diagnostic[];
  readonly runs: readonly Fixture[];
}

/**
 * An answer: a plan; a rejection with the lines that must err and those whose error #4238 may drop, or with its every
 * diagnostic; a refusal by its sentence; a plan with a warning at `at` where V30 errs (`warned`); TSC012.
 */
export type Answer =
  | ({ readonly verdict: "plan" } & Planned)
  | {
      readonly verdict: "error";
      readonly sites: readonly number[];
      readonly omissible: readonly number[];
      readonly diagnostics?: readonly Diagnostic[];
    }
  | { readonly verdict: "refused"; readonly what: string }
  | ({ readonly verdict: "warned"; readonly at: number } & Planned)
  | { readonly verdict: "limit" };

export interface WrittenProofRow {
  readonly name: string;
  readonly source: string;
  readonly globals: readonly string[];
  readonly expected: Answer;
  /** A known departure from V30: its issue, and the answer the route gives instead. */
  readonly held?: { readonly issue: string; readonly route: Answer };
  readonly limit?: number;
}

type Kind = "integer" | "number";

/** A tuple's kind value (`KINDS`, `PAIRS`). */
function kindOf(value: string | undefined): Kind {
  if (value === "integer" || value === "number") return value;
  throw new Error(`no kind '${value}'`);
}
/** A tuple's `tested/parameter` pair (`PAIRS`). */
function pairOf(value: string | undefined): [Kind, Kind] {
  const [tested, written] = (value ?? "").split("/");
  return [kindOf(tested), kindOf(written)];
}
type Tuple = Readonly<Record<string, string>>;
type Judged = Pick<WrittenProofRow, "expected" | "held">;

const GLOBALS = ["input", "other", "gate"];
const HOST: Readonly<Record<Kind, number>> = { integer: 1, number: 1.25 };
const BAD = "bad host value";

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const dict = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "dict",
  entries: [{ key: "a", value }],
});
const object = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "object",
  properties: [{ name: "a", value }],
});
const text = (value: number): string => String(value);
const block = (head: string, body: readonly string[]): string[] => [
  `${head} {`,
  ...body.map((line) => `  ${line}`),
  "}",
];
const sourceOf = (lines: readonly string[]): string => [...lines, "exit", ""].join("\n");

/** The one line of `source` that reads `line` (trimmed): a row names its sites by their text. */
export function lineOf(source: string, line: string): number {
  const at = source.split("\n").flatMap((each, index) => (each.trim() === line ? [index + 1] : []));
  if (at.length !== 1) throw new Error(`${at.length} lines read '${line}' in:\n${source}`);
  return at[0]!;
}

/** A `typeCheck` (or `field`) of `type` at `place` on the line of `source` that reads `line`. */
export function checkAt(
  source: string,
  line: string,
  type: string,
  place: string,
  field = "typeCheck",
): Check {
  return { field, line: lineOf(source, line), type, place };
}

/** A diagnostic `code` (a warning, or `severity`) on the line of `source` that reads `line`. */
export function said(
  source: string,
  line: string,
  code: string,
  severity: Diagnostic["severity"] = "warning",
): Diagnostic {
  return { severity, code, line: lineOf(source, line) };
}

/**
 * The runs: the tested value with `other` 2 and `gate` off, then on where the source reads `gate`, `other` of another
 * kind where it reads `other`, and a wrong input.
 */
function fixtures(
  source: string,
  host: SerializableRuntimeValue,
  wrong: SerializableRuntimeValue,
  outcome: (gate: boolean, badOther: boolean, wrongInput: boolean) => Omit<Fixture, "globals">,
): Fixture[] {
  return (
    [
      [host, 2, false],
      [host, 2, true],
      [host, BAD, true],
      [wrong, 2, true],
    ] as const
  )
    .filter(
      ([input, other, gate]) =>
        input === wrong ||
        (other === BAD ? /\bother\b/.test(source) : !gate || /\bgate\b/.test(source)),
    )
    .map(([input, other, gate]) => ({
      globals: { input, other, gate },
      ...outcome(gate, other === BAD, input === wrong),
    }));
}

const rejected = (sites: readonly number[], omissible: readonly number[] = []): Answer => ({
  verdict: "error",
  sites,
  omissible,
});

/**
 * V30's errors at function transfers and at the uses after them. The route gives each transfer's (#4016); a use's
 * error after a rejected transfer into its variable is #4238's, which the route drops.
 */
const atTransfer = (
  transfers: readonly number[],
  uses: readonly number[] = [],
  omissible: readonly number[] = [],
): Judged => ({
  expected: rejected([...transfers, ...uses], omissible),
  ...(uses.length === 0 ? {} : { held: { issue: "#4238", route: rejected(transfers, omissible) } }),
});

interface Use {
  /** The use's lines reading `x`. */
  readonly lines: (x: string) => string[];
  /** Which of them errs for a value of kind `kind` (V30), or `null` where it takes it. */
  readonly errs: (kind: Kind) => number | null;
  /** Which of them errs for `null` (V30 §18), or `null` where it takes it. */
  readonly nullErrs: number | null;
  /** What it says of value `value` as the script runs, or `null` where the run fails at its erring line. */
  readonly says: (value: number) => string[] | null;
  /** The code of the route's warning at its erring line where it only warns. */
  readonly warning: string;
  /** The check that line runs then: its type and place. */
  readonly warnedCheck?: readonly [type: string, place: string];
  /** A warning it always comes with: its line's index and code. */
  readonly warns?: readonly [index: number, code: string];
  /** The line that fails where `other` is of another kind, if it reads it. */
  readonly readsOther?: number;
  /** A declaration it needs. */
  readonly needs?: string;
  /** Whether its error falls at a function place. */
  readonly functionPlace?: true;
}

const whole = (line: number) => (kind: Kind) => (kind === "integer" ? null : line);
const times = (v: number): string[] => Array.from({ length: v }, () => "x");
const USES: Readonly<Record<string, Use>> = {
  say: {
    lines: (x) => [`say ${x}`],
    errs: () => null,
    nullErrs: null,
    says: (v) => [text(v)],
    warning: "",
  },
  integer: {
    lines: (x) => [`let w: integer = ${x}`, "say w"],
    errs: whole(0),
    nullErrs: 0,
    says: (v) => [text(v)],
    warning: "TSV041",
    warnedCheck: ["integer", "'w'"],
  },
  // V30 §13: text and numbers never convert
  string: {
    lines: (x) => [`let w: string = ${x}`, "say w"],
    errs: () => 0,
    nullErrs: 0,
    says: () => null,
    warning: "TSV041",
    warnedCheck: ["string", "'w'"],
  },
  // V30 §7: no truthiness
  condition: {
    lines: (x) => [`if ${x} { say "y" }`],
    errs: () => 0,
    nullErrs: 0,
    says: () => null,
    warning: "TSV043",
  },
  repeat: {
    lines: (x) => [`repeat ${x} { say "x" }`],
    errs: whole(0),
    nullErrs: 0,
    says: times,
    warning: "TSV011",
  },
  compound: {
    lines: (x) => ["let w: integer = 0", `w += ${x}`, "say w"],
    errs: whole(1),
    nullErrs: 1,
    says: (v) => [text(v)],
    warning: "TSV041",
    warnedCheck: ["integer", "'w'"],
  },
  index: {
    lines: (x) => ["let q = [8, 9, 10, 11, 12]", `say q[${x}]`],
    errs: whole(1),
    nullErrs: 1,
    says: (v) => [text(8 + v)],
    warning: "TSV043",
  },
  // a kept narrowing: a whole value of either kind passes the test as the script runs
  narrowed: {
    lines: (x) => [`if ${x} is integer { repeat ${x} { say "x" } }`],
    errs: () => null,
    nullErrs: null,
    says: (v) => (Number.isInteger(v) ? times(v) : []),
    warning: "",
  },
  // a known value and an operand from outside: the quotient is a number; the division checks `other` as it runs
  divide: {
    lines: (x) => [`say ${x} / other`],
    errs: () => null,
    nullErrs: 0,
    says: (v) => [text(v / 2)],
    warning: "",
    readsOther: 0,
    warns: [0, "TSV043"],
  },
  argument: {
    lines: (x) => [`say whole(${x})`],
    errs: whole(0),
    nullErrs: 0,
    says: (v) => [text(v)],
    warning: "TSV041",
    warnedCheck: ["integer", "parameter 'x' of 'whole'"],
    needs: "function whole(x: integer) { return x }",
    functionPlace: true,
  },
};

/** What a source gives at its use, from the kind and value there (`value` per gate; `null` once `null` is stored). */
interface AtUse {
  readonly source: string;
  readonly use: Use;
  readonly x: string;
  readonly kind: Kind;
  /** The issue of the route's warning where a tested value reached the use through a written `number` (#3853). */
  readonly guard?: string;
  /**
   * The value came through an untyped parameter's transfer to an inferred result (rule B): with one call reaching `f`,
   * the answer over all calls is that call's, V30's error (`error`); with more, a misfit only some give is the use's
   * warning and its check, the error per call #4367's (`warned`, #2768).
   */
  readonly derived?: "error" | "warned";
  readonly value: (gate: boolean) => number;
  readonly host: SerializableRuntimeValue;
  readonly wrong: SerializableRuntimeValue;
  /** The checks it must run, those it may run, and the diagnostics of its lines before the use. */
  readonly checks?: readonly Check[];
  readonly allowed?: readonly Check[];
  readonly diagnostics?: readonly Diagnostic[];
  /** The lines a wrong input may fail at, where it reaches a check. */
  readonly wrongFails?: readonly string[];
  /** What runs say after the use, per gate. */
  readonly after?: (gate: boolean) => string[];
}

function atUse(at: AtUse): Judged {
  const lines = at.use.lines(at.x);
  const reads =
    at.use.readsOther === undefined ? null : lineOf(at.source, lines[at.use.readsOther]!);
  const erring = at.use.errs(at.kind);
  const site = erring === null ? null : lineOf(at.source, lines[erring]!);
  // (a warned use's check stops a value whose own kind misfits it, #2768)
  const stops = (value: number): boolean =>
    at.derived === "warned" && at.use.errs(Number.isInteger(value) ? "integer" : "number") !== null;
  const runs = fixtures(at.source, at.host, at.wrong, (gate, badOther, wrongInput) => {
    if (wrongInput)
      return { says: [], failsAt: (at.wrongFails ?? []).map((line) => lineOf(at.source, line)) };
    if (badOther && reads !== null) return { says: [], failsAt: [reads] };
    const says = stops(at.value(gate)) ? null : at.use.says(at.value(gate));
    if (says === null) return { says: [], failsAt: site === null ? [] : [site] };
    return { says: [...says, ...(at.after?.(gate) ?? [])], failsAt: [] };
  });
  const always =
    at.use.warns === undefined ? [] : [said(at.source, lines[at.use.warns[0]]!, at.use.warns[1])];
  const planned = {
    checks: at.checks ?? [],
    allowed: at.allowed ?? [],
    diagnostics: [...(at.diagnostics ?? []), ...always],
    runs,
  };
  if (site === null) return { expected: { verdict: "plan", ...planned } };
  const warnedHeld = (issue: string): Judged => {
    // the erring line's warning, with its check as the script runs where it has one
    const warned = at.use.warnedCheck;
    const line = lines[erring!]!;
    const check = warned === undefined ? [] : [checkAt(at.source, line, warned[0], warned[1])];
    return {
      expected: rejected([site]),
      held: {
        issue,
        route: {
          verdict: "warned",
          at: site,
          ...planned,
          checks: [...planned.checks, ...check],
          diagnostics: [...planned.diagnostics, said(at.source, line, at.use.warning)],
        },
      },
    };
  };
  if (at.guard !== undefined) return warnedHeld(at.guard);
  if (at.derived === "warned") return warnedHeld("#4367");
  if (at.derived === "error") return { expected: rejected([site]) };
  return at.use.functionPlace === true ? atTransfer([site]) : { expected: rejected([site]) };
}

/** The issue owning the route's warning where a tested integer reached a use through a written `number`. */
function guardOf(use: string): string {
  // #3853 covers whole-number uses; a text or condition use is #4254's
  return use === "string" || use === "condition" ? "#4254" : "#3853";
}

interface Source {
  readonly wrap: (kind: Kind, body: readonly string[]) => string[];
  readonly host: (value: number) => SerializableRuntimeValue;
  readonly wrong: SerializableRuntimeValue;
  /** Its lines reading a property of outside data, each with V30's warning that it may be missing (TSV043). */
  readonly reads?: (kind: Kind) => string[];
  /**
   * Whether its value is outside data that owes its ingress check, with its warning, where it enters a written place
   * (r4-403, r4-462; plan addendum 3 names the sources).
   */
  readonly ingress?: true;
}

const SOURCES: Readonly<Record<string, Source>> = {
  scalar: {
    wrap: (k, body) => ["let a = input", ...block(`if a is ${k}`, ["let v = a", ...body])],
    host: (n) => n,
    wrong: "bad input",
  },
  list: {
    wrap: (k, body) => ["let a = input", ...block(`if a is list[${k}]`, ["let v = a[0]", ...body])],
    host: (n) => list(n),
    wrong: list("bad"),
  },
  dict: {
    wrap: (k, body) => [
      "let a = input",
      ...block(`if a is dict[string, ${k}]`, ['let v = a["a"]', ...body]),
    ],
    host: (n) => dict(n),
    wrong: dict("bad"),
  },
  // a tested property copied below a list literal
  property: {
    wrap: (k, body) => [
      "let a = input",
      ...block(`if a.a is ${k}`, ["let box = [a]", "let v = box[0].a", ...body]),
    ],
    host: (n) => object(n),
    wrong: object("bad"),
    reads: (k) => [`if a.a is ${k} {`, "let v = box[0].a"],
    ingress: true,
  },
  loop: {
    wrap: (k, body) => [
      "let a = input",
      ...block(`if a is list[${k}]`, block("for item in a", ["let v = item", ...body])),
    ],
    host: (n) => list(n),
    wrong: list("bad"),
  },
  pairLoop: {
    wrap: (k, body) => [
      "let a = input",
      ...block(
        `if a is dict[string, ${k}]`,
        block("for key, item in a", ["let v = item", ...body]),
      ),
    ],
    host: (n) => dict(n),
    wrong: dict("bad"),
    ingress: true,
  },
  // an optional test filtered by a null test (`non-null`)
  filtered: {
    wrap: (k, body) => [
      "let a = input",
      ...block(
        `if a.a is ${k}?`,
        block("if a.a != null", ["let box = [a]", "let v = box[0].a", ...body]),
      ),
    ],
    host: (n) => object(n),
    wrong: object("bad"),
    reads: (k) => [`if a.a is ${k}? {`, "if a.a != null {", "let v = box[0].a"],
    ingress: true,
  },
  // a negative test that exits (`is-not`)
  negative: {
    wrap: (k, body) => [
      "let a = input",
      ...block(`if a is not dict[string, ${k}]`, ["exit"]),
      'let v = a["a"]',
      ...body,
    ],
    host: (n) => dict(n),
    wrong: "bad input",
  },
  // the `null` test: the value it leaves is `null`
  null: {
    wrap: (_, body) => ["let a = input", ...block("if a == null", ["let v = a", ...body])],
    host: () => null,
    wrong: 1,
  },
  untested: {
    wrap: (_, body) => ["let a = input", "let v = a", ...body],
    host: (n) => n,
    wrong: "bad input",
    ingress: true,
  },
};

const parameter = (written: string): string => (written === "untyped" ? "n" : `n: ${written}`);
/** `f`'s result kind: a written parameter's, or for an untyped one the argument's (ADR 0021 rule 1.5). */
const resultKind = (written: string, kind: Kind): Kind =>
  written === "untyped" ? kind : kindOf(written);
/** A value of `kind` through `f` of `parameter`: its kind, `null` where the argument misfits a written integer. */
function through(written: string, kind: Kind): Kind | null {
  if (written === "integer" && kind === "number") return null;
  return resultKind(written, kind) === "number" ? "number" : kind;
}

function landing(t: Tuple): WrittenProofRow {
  const [kind, written] = pairOf(t.kinds);
  const use = USES[t.use!]!;
  const tested = SOURCES[t.source!]!;
  const feed = "v = f(f(v))";
  const source = sourceOf([
    `function f(${parameter(written)}) { return n + 1 }`,
    ...(use.needs === undefined ? [] : [use.needs]),
    ...tested.wrap(kind, [feed, ...use.lines("v")]),
  ]);
  const row = { name: "", source, globals: GLOBALS };
  // V30 §18: `null` where a written integer is required, at the call and at each use that needs a value. The use's
  // error after the rejected transfer is #4238's to drop, unless the use rejects `f`'s result (`written`) as well: the
  // route then keeps it
  if (t.source === "null") {
    const lines = use.lines("v");
    const uses = use.nullErrs === null ? [] : [lineOf(source, lines[use.nullErrs]!)];
    const transfer = [lineOf(source, feed)];
    return use.errs(written) === null
      ? { ...row, ...atTransfer(transfer, uses) }
      : { ...row, expected: rejected([...transfer, ...uses]) };
  }
  // ADR 0021 1.2: `f`'s result decides `v`, so outside data stored into it is checked there (r4-462)
  const stored = t.source === "untested" ? [checkAt(source, "let v = a", "integer", "'v'")] : [];
  const ingress =
    tested.ingress === true ? [checkAt(source, feed, written, "parameter 'n' of 'f'")] : [];
  const checks = [...stored, ...ingress];
  return {
    ...row,
    ...atUse({
      source,
      use,
      x: "v",
      kind: through(written, kind)!,
      ...(kind === "integer" && written === "number" ? { guard: guardOf(t.use!) } : {}),
      value: () => HOST[kind] + 2,
      host: tested.host(HOST[kind]),
      wrong: tested.wrong,
      checks,
      // each check comes with its warning (V30, "Compile errors, warnings, and checks…")
      diagnostics: [
        ...(tested.reads?.(kind) ?? []).map((line) => said(source, line, "TSV043")),
        ...[...new Set(checks.map((check) => check.line))].map((line) => ({
          severity: "warning" as const,
          code: "TSV041",
          line,
        })),
      ],
      ...(stored.length > 0 ? { wrongFails: ["let v = a"] } : {}),
    }),
  };
}

interface Feedback {
  readonly declare: (p: string, result: string) => string[];
  readonly feed: string[];
  readonly gives?: "list" | "optional";
  /** The line holding `f`'s result, whose written type a store there checks. */
  readonly result: string;
  readonly value: (n: number, gate: boolean) => number;
  /** A condition on outside data in `f`, with V30's warning that it may not be a boolean (TSV043). */
  readonly condition?: string;
}

const FEEDBACKS: Readonly<Record<string, Feedback>> = {
  once: {
    declare: (p, r) => [`function f(${p})${r} { return n + 1 }`],
    feed: ["v = f(v)"],
    result: "",
    value: (n) => n + 1,
  },
  twice: {
    declare: (p, r) => [`function f(${p})${r} { return n + 1 }`],
    feed: ["v = f(f(v))"],
    result: "",
    value: (n) => n + 2,
  },
  selected: {
    declare: (p, r) => [`function f(${p})${r} { return [n + 1] }`],
    feed: ["v = f(v)[0]"],
    gives: "list",
    result: "",
    value: (n) => n + 1,
  },
  copied: {
    declare: (p, r) => [`function f(${p})${r} { return n + 1 }`],
    feed: ["let c = f(v)", "v = c"],
    result: "",
    value: (n) => n + 1,
  },
  optional: {
    declare: (p, r) => block(`function f(${p})${r}`, ["if gate { return null }", "return n + 1"]),
    feed: ["v = f(v) otherwise v"],
    gives: "optional",
    result: "return n + 1",
    value: (n, gate) => (gate ? n : n + 1),
    condition: "if gate { return null }",
  },
  recursive: {
    declare: (p, r) =>
      block(`function f(${p}, depth: integer)${r}`, [
        "if depth > 0 { return f(n, depth - 1) }",
        "return n + 1",
      ]),
    feed: ["v = f(v, 1)"],
    result: "return n + 1",
    value: (n) => n + 1,
  },
};

/** The type a written result of `kind` checks, as `planText` spells it. */
function resultType(kind: Kind, gives: Feedback["gives"]): string {
  return gives === "list" ? `list<${kind}>` : gives === "optional" ? `${kind}|null` : kind;
}

interface After {
  readonly lines: readonly string[];
  readonly says: (gate: boolean) => string[];
  /** A line that misfits `f`'s written integer parameter. */
  readonly misfits?: string;
  /** Whether it passes a non-whole number, which makes an untyped parameter a number in every call (V30 §11). */
  readonly widens?: true;
}

/** A row of the dict copy through `feedback`, then `use`, with lines and says after the use. */
function viaDict(
  t: { kind: Kind; written: string; result: string; feedback: string; use: string },
  after: After = { lines: [], says: () => [] },
): WrittenProofRow {
  const feedback = FEEDBACKS[t.feedback]!;
  const use = USES[t.use]!;
  const declared = resultKind(t.written, t.kind);
  const given = { list: `list[${declared}]`, optional: `${declared}?` };
  const result = feedback.gives === undefined ? declared : given[feedback.gives];
  const written = t.result === "written" ? `: ${result}` : "";
  const declaration = feedback.declare(parameter(t.written), written);
  const source = sourceOf([
    ...declaration,
    ...SOURCES.dict!.wrap(t.kind, [...feedback.feed, ...use.lines("v"), ...after.lines]),
  ]);
  const row = { name: "", source, globals: GLOBALS };
  const argument = feedback.feed.find((line) => line.includes("f(v"))!;
  const misfits = [
    ...(through(t.written, t.kind) === null ? [argument] : []),
    ...(after.misfits === undefined ? [] : [after.misfits]),
  ];
  const kind = after.widens === true && t.written === "untyped" ? "number" : t.kind;
  if (misfits.length > 0) {
    // the rejected call leaves `v` its tested value (ADR 0021 1.1–1.2): a misfit there errs too, but a use of the
    // copy of a rejected result is #4238's to drop
    const erring = use.errs(t.kind);
    const useSite = erring === null ? [] : [lineOf(source, use.lines("v")[erring]!)];
    const copied = t.feedback === "copied";
    return {
      ...row,
      ...atTransfer(
        misfits.map((line) => lineOf(source, line)),
        copied ? [] : useSite,
        copied ? useSite : [],
      ),
    };
  }
  const untypedResult =
    t.written === "untyped" && t.result === "written"
      ? [
          checkAt(
            source,
            feedback.result === "" ? declaration[0]! : feedback.result,
            resultType(declared, feedback.gives),
            "the result of 'f'",
          ),
        ]
      : [];
  // a written place an untyped parameter's value reaches keeps its check, with no warning (#2806, `keptChecks`)
  const untypedUse =
    t.written === "untyped" && t.result === "inferred" && t.use === "integer"
      ? [checkAt(source, "let w: integer = v", "integer", "'w'")]
      : [];
  return {
    ...row,
    ...atUse({
      source,
      use,
      x: "v",
      kind: through(t.written, kind)!,
      ...(t.kind === "integer" && t.written === "number" ? { guard: guardOf(t.use) } : {}),
      // (more than one call reaches `f`: a second feed, a recursion, or a later call after the use)
      ...(t.written === "untyped" && t.result === "inferred"
        ? {
            derived:
              t.feedback === "twice" || t.feedback === "recursive" || after.lines.length > 0
                ? ("warned" as const)
                : ("error" as const),
          }
        : {}),
      value: (gate) => feedback.value(HOST[t.kind], gate),
      host: dict(HOST[t.kind]),
      wrong: dict("bad"),
      allowed: [...untypedResult, ...untypedUse],
      diagnostics:
        feedback.condition === undefined ? [] : [said(source, feedback.condition, "TSV043")],
      after: after.says,
    }),
  };
}

function calls(t: Tuple): WrittenProofRow {
  return viaDict({
    kind: kindOf(t.kind),
    written: t.parameter!,
    result: t.result!,
    feedback: t.feedback!,
    use: t.use!,
  });
}

function sites(t: Tuple): WrittenProofRow {
  const tuple = {
    kind: kindOf(t.kind),
    written: t.parameter!,
    result: "inferred",
    feedback: "once",
    use: t.use!,
  };
  if (t.sites === "surviving") return viaDict(tuple, { lines: ["say f(2)"], says: () => ["3"] });
  return viaDict(tuple, {
    lines: ["say f(0.5)"],
    says: () => ["1.5"],
    widens: true,
    ...(t.parameter === "integer" ? { misfits: "say f(0.5)" } : {}),
  });
}

const LATER: Readonly<Record<string, (kind: Kind) => string | null>> = {
  none: () => null,
  fit: (kind) => `if gate { v = ${kind === "integer" ? "0" : "0.5"} }`,
  wrong: () => 'if gate { v = "text" }',
  null: () => "if gate { v = null }",
};
const LATER_USES: Readonly<Record<string, readonly string[]>> = {
  integer: ["let w: integer = v", "say w"],
  boundary: ["let q: integer = other", "if gate { q = v }", "say q"],
  fallback: ["say (v otherwise 0) + 1"],
};

function later(t: Tuple): WrittenProofRow {
  const kind = kindOf(t.kind);
  const store = LATER[t.later!]!(kind);
  const uses = LATER_USES[t.use!]!;
  const source = sourceOf([
    `function f(n: ${kind})${t.result === "written" ? `: ${kind}` : ""} { return n + 1 }`,
    ...SOURCES.dict!.wrap(kind, ["v = f(f(v))", ...(store === null ? [] : [store]), ...uses]),
  ]);
  const at = (line: string): number => lineOf(source, line);
  const row = (judged: Judged): WrittenProofRow => ({
    name: "",
    source,
    globals: GLOBALS,
    ...judged,
  });
  // the use's own error: a number where an integer is written, or a value that may be null (V30 §18)
  const useSite = t.use === "integer" ? at(uses[0]!) : t.use === "boundary" ? at(uses[1]!) : null;
  // a rejected store is left out (ADR 0021 1.1–1.2): an error at the use after it is #4238's to drop
  if (t.later === "wrong")
    return row({
      expected: rejected([at(store!)], kind === "number" && useSite !== null ? [useSite] : []),
    });
  if ((kind === "number" || t.later === "null") && useSite !== null)
    return row({ expected: rejected([useSite]) });
  const value = (gate: boolean): number | null =>
    !gate
      ? HOST[kind] + 2
      : t.later === "null"
        ? null
        : t.later === "fit"
          ? kind === "integer"
            ? 0
            : 0.5
          : HOST[kind] + 2;
  // a condition on outside data warns that it may not be a boolean (TSV043), and each check comes with its warning
  const conditions = [store, ...uses].filter((line) => line?.startsWith("if gate") === true);
  const plan = (
    checks: readonly Check[],
    outcome: (gate: boolean, badOther: boolean) => Omit<Fixture, "globals">,
  ): WrittenProofRow =>
    row({
      expected: {
        verdict: "plan",
        checks,
        allowed: [],
        diagnostics: [
          ...conditions.map((line) => said(source, line!, "TSV043")),
          ...checks.map((check) => ({
            severity: "warning" as const,
            code: "TSV041",
            line: check.line,
          })),
        ],
        runs: fixtures(source, dict(HOST[kind]), dict("bad"), (gate, badOther, wrongInput) =>
          wrongInput ? { says: [], failsAt: [] } : outcome(gate, badOther),
        ),
      },
    });
  if (t.use === "fallback")
    return plan([], (gate) => ({ says: [text((value(gate) ?? 0) + 1)], failsAt: [] }));
  if (t.use === "integer") return plan([], (gate) => ({ says: [text(value(gate)!)], failsAt: [] }));
  // outside data into a written integer: checked where it is stored
  const boundary = checkAt(source, uses[0]!, "integer", "'q'");
  return plan([boundary], (gate, badOther) =>
    badOther
      ? { says: [], failsAt: [boundary.line] }
      : { says: [text(gate ? value(true)! : 2)], failsAt: [] },
  );
}

interface Target {
  readonly x: string;
  /** The lines that copy the tested `v` into the target's own value. */
  readonly copy: readonly string[];
  /** An element or entry: it may hold the copied integer and `f`'s number, and warns once per kind that misfits. */
  readonly perKind?: true;
}

const TARGETS: Readonly<Record<string, Target>> = {
  property: { x: "b.a", copy: ["let b = { a: v }"] },
  element: { x: "b[0]", copy: ["let b = [v]"], perKind: true },
  entry: { x: 'b["a"]', copy: ['let b = dict{ "a": v }'], perKind: true },
};

function targets(t: Tuple): WrittenProofRow {
  const [kind, written] = pairOf(t.kinds);
  const target = TARGETS[t.target!]!;
  const use = USES[t.use!]!;
  const x = target.x;
  const feed = `${x} = ${t.feedback === "once" ? `f(${x})` : `f(f(${x}))`}`;
  const source = sourceOf([
    `function f(n: ${written}) { return n + 1 }`,
    ...SOURCES.dict!.wrap(kind, [...target.copy, feed, ...use.lines(x)]),
  ]);
  const judged = atUse({
    source,
    use,
    x,
    kind: through(written, kind)!,
    ...(kind === "integer" && written === "number" ? { guard: guardOf(t.use!) } : {}),
    value: () => HOST[kind] + (t.feedback === "once" ? 1 : 2),
    host: dict(HOST[kind]),
    wrong: dict("bad"),
  });
  const row = { name: "", source, globals: GLOBALS, ...judged };
  const route = judged.held?.route;
  // text misfits both kinds an element holds: the warned use warns for each
  if (target.perKind !== true || t.use !== "string" || route?.verdict !== "warned") return row;
  const second = said(source, use.lines(x)[0]!, "TSV041");
  return {
    ...row,
    held: { ...judged.held!, route: { ...route, diagnostics: [...route.diagnostics, second] } },
  };
}

function fallbacks(t: Tuple): WrittenProofRow {
  const kind = kindOf(t.kind);
  const store =
    t.fallback === "other"
      ? 'let u = f(v) otherwise "none"'
      : `let u: ${kind} | string = f(v) otherwise "none"`;
  const source = sourceOf([
    ...block(`function f(n: ${kind})${t.result === "written" ? `: ${kind}?` : ""}`, [
      "if gate { return null }",
      "return n + 1",
    ]),
    ...SOURCES.dict!.wrap(kind, ["v = f(v) otherwise v", store, "say u"]),
  ]);
  const row = { name: "", source, globals: GLOBALS };
  const site = lineOf(source, store);
  // `gate` is outside data: V30 warns that it may not be a boolean (TSV043)
  const condition = said(source, "if gate { return null }", "TSV043");
  // the fallback taken when `f` gives `null`, or `f`'s value two calls on
  const runs = (failsAt: readonly number[]): Fixture[] =>
    fixtures(source, dict(HOST[kind]), dict("bad"), (gate, _, wrongInput) =>
      wrongInput
        ? { says: [], failsAt: [] }
        : gate
          ? failsAt.length > 0
            ? { says: [], failsAt }
            : { says: ["none"], failsAt: [] }
          : { says: [text(HOST[kind] + 2)], failsAt: [] },
    );
  // V30 §18: a fallback of another type is an error unless it lands directly in a written union holding both
  if (t.fallback === "other") return { ...row, expected: rejected([site]) };
  return {
    ...row,
    expected: {
      verdict: "plan",
      checks: [],
      allowed: [],
      diagnostics: [condition],
      runs: runs([]),
    },
  };
}

function defaults(t: Tuple): WrittenProofRow {
  const kind = kindOf(t.kind);
  const lines = [
    `function f(n: ${kind}) { return n + 1 }`,
    ...block(`function make${t.result === "inferred" ? "" : `: ${t.result}`}`, [
      ...SOURCES.dict!.wrap(kind, ["v = f(f(v))", "return v"]),
      "return 0",
    ]),
    "function g(n: integer = make()) { return n }",
    "say g()",
  ];
  const source = sourceOf(lines);
  const row = { name: "", source, globals: GLOBALS };
  const fallback = lines.at(-2)!;
  // make's value: `f`'s twice over the tested value, or 0 where the test fails
  const runs = (failsAt: readonly number[]): Fixture[] =>
    fixtures(source, dict(HOST[kind]), dict("bad"), (_, __, wrongInput) =>
      wrongInput
        ? { says: ["0"], failsAt: [] }
        : failsAt.length > 0
          ? { says: [], failsAt }
          : { says: [text(HOST[kind] + 2)], failsAt: [] },
    );
  // make's result: its written type, else its returns' kinds; a number misfits an integer (V30 §§11–12)
  if (t.result === "integer" && kind === "number")
    return { ...row, ...atTransfer([lineOf(source, "return v")]) };
  if (t.result === "number") return { ...row, ...atTransfer([lineOf(source, fallback)]) };
  if (kind === "number")
    return {
      ...row,
      expected: rejected([lineOf(source, fallback)]),
      held: {
        issue: "#3853",
        route: {
          verdict: "warned",
          at: lineOf(source, fallback),
          checks: [checkAt(source, fallback, "integer", "parameter 'n' of 'g'")],
          allowed: [],
          diagnostics: [said(source, fallback, "TSV041")],
          runs: runs([lineOf(source, fallback)]),
        },
      },
    };
  return {
    ...row,
    expected: { verdict: "plan", checks: [], allowed: [], diagnostics: [], runs: runs([]) },
  };
}

const PAIRS = ["integer/integer", "integer/number", "number/number"];
const KINDS = ["integer", "number"];
const PARAMETERS = ["integer", "number", "untyped"];
const GROUPS: Readonly<
  Record<
    string,
    readonly [axes: Readonly<Record<string, readonly string[]>>, row: (t: Tuple) => WrittenProofRow]
  >
> = {
  landing: [{ source: Object.keys(SOURCES), kinds: PAIRS, use: Object.keys(USES) }, landing],
  calls: [
    {
      feedback: Object.keys(FEEDBACKS),
      parameter: PARAMETERS,
      result: ["inferred", "written"],
      kind: KINDS,
      use: ["say", "integer"],
    },
    calls,
  ],
  sites: [
    {
      sites: ["surviving", "widening"],
      parameter: PARAMETERS,
      kind: KINDS,
      use: ["say", "integer"],
    },
    sites,
  ],
  later: [
    {
      later: Object.keys(LATER),
      kind: KINDS,
      result: ["inferred", "written"],
      use: Object.keys(LATER_USES),
    },
    later,
  ],
  targets: [
    {
      target: Object.keys(TARGETS),
      kinds: PAIRS,
      feedback: ["once", "twice"],
      use: ["say", "integer", "string"],
    },
    targets,
  ],
  fallbacks: [
    { fallback: ["other", "union"], kind: KINDS, result: ["inferred", "written"] },
    fallbacks,
  ],
  defaults: [{ kind: KINDS, result: ["inferred", "integer", "number"] }, defaults],
};

/** Whether the generator has a row for `tuple` of `group`. */
function admitted(group: string, t: Tuple): boolean {
  if (group === "landing")
    return !["untested", "null"].includes(t.source!) || t.kinds === "integer/integer";
  if (group === "later") return t.use !== "fallback" || t.later === "null";
  return true;
}

/** Every generated row, named `group/value/…`. */
export function generatedRows(): WrittenProofRow[] {
  const rows: WrittenProofRow[] = [];
  for (const [group, [axes, make]] of Object.entries(GROUPS)) {
    let tuples: Record<string, string>[] = [{}];
    for (const [axis, values] of Object.entries(axes))
      tuples = tuples.flatMap((tuple) => values.map((value) => ({ ...tuple, [axis]: value })));
    for (const tuple of tuples)
      if (admitted(group, tuple))
        rows.push({ ...make(tuple), name: [group, ...Object.values(tuple)].join("/") });
  }
  return rows;
}

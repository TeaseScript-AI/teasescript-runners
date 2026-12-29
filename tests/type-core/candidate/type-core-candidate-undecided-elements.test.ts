// A list literal's element whose value holds no definite kind (#2266, r4-485): an `otherwise` and a variable a host
// store follows. V30 §12 asks the mixed-list error where the compiler knows the kinds; what it cannot know is checked
// when the script runs (ruling 63965 on #4217). Each row states that answer before any run; four modes, each plan run once per host value.

import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { checksOf } from "../../helpers/type-core/type-core-candidate-setup.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";

/**
 * The compile errors, each as `code line:column offending text`, every sentence naming `names` where given; or per
 * host value (and `hostNumber`'s, `null` where not given) what the run says or where it stops, and the plan's checked
 * stores (`checksOf`) where given.
 */
type Answer =
  | { readonly errors: readonly string[]; readonly names?: string }
  | { readonly runs: readonly Run[]; readonly checks?: readonly string[] };
type Run =
  | readonly [SerializableRuntimeValue, string]
  | readonly [SerializableRuntimeValue, string, SerializableRuntimeValue];
interface Row {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
}
/** What the route gives for a row: its answer's form where it matches, else what it gave instead. */
type Got = Answer | { readonly refused: string } | string;

const fails = (...errors: string[]): Answer => ({ errors });
const runs = (...each: Run[]): Answer => ({ runs: each });
const row = (name: string, lines: string, answer: Answer): Row => ({
  name,
  source: `${lines.replaceAll(" ; ", "\n")}\nexit\n`,
  answer,
});
/** A row's line that says its list's length, which a row that plays asserts. */
const LENGTH = ' ; say "${xs.length}"';
/** A compile error at `text`'s first occurrence in a row's lines: `code line:column text`. */
const errorAt = (lines: string, text: string, code = "TSV044"): string => {
  const before = lines
    .replaceAll(" ; ", "\n")
    .slice(0, lines.replaceAll(" ; ", "\n").indexOf(text));
  return `${code} ${before.split("\n").length}:${before.length - before.lastIndexOf("\n")} ${text}`;
};
/** Report 68171's two checked optionals: `a` text from `hostValue`, `b` a whole number from `hostNumber`. */
const OPTIONALS = "let a: string? = hostValue ; let b: integer? = hostNumber ; ";
/** A literal of both optionals, whole number first, beside text. */
const NESTED = `${OPTIONALS}let xs = [[b otherwise null, a otherwise null], ["w"]]`;
/** A non-null object whose field is null before a reached object, both optionals agreeing. */
const OBJECT_FIELD = `${OPTIONALS}let xs = [null otherwise {trail: a otherwise "fir"}, {trail: null} otherwise {trail: b otherwise 9}]${LENGTH}`;
/** Their agreeing rows' inputs: both null and both valid; with `WRONG`, each wrong at its own store. */
const VALID: readonly Run[] = [
  [null, "2", null],
  ["larch", "2", 7],
];
const WRONG: readonly Run[] = [
  [17, "TSR058@1", null],
  [null, "TSR058@2", "larch"],
];
/** An agreeing row's answer: its runs, and the two optionals' stores as the plan's only checks. */
const agrees = (lines: string, each: readonly Run[] = VALID): Answer => {
  const source = lines.replaceAll(" ; ", "\n");
  const at = (store: string, type: string): string =>
    `${source.indexOf(store)}:${source.indexOf(store) + store.length} ${type}`;
  return {
    runs: each,
    checks: [
      at("let a: string? = hostValue", "string|null"),
      at("let b: integer? = hostNumber", "integer|null"),
    ],
  };
};

const ROWS: readonly Row[] = [
  // the issue's rows, both orders: each element's type is known
  row(
    "an otherwise of a written optional, later",
    'let atom: string? = hostValue ; let xs = [1, atom otherwise "y"]',
    fails('TSV044 2:14 atom otherwise "y"'),
  ),
  row(
    "an otherwise of a written optional, earlier",
    'let atom: string? = hostValue ; let xs = [atom otherwise "y", 1]',
    fails("TSV044 2:31 1"),
  ),
  row(
    "a variable a host store follows, later",
    'let copy = 1 ; copy = hostValue ; let xs = ["text", copy]',
    { errors: ["TSV044 3:19 copy"], names: "text (string) and a whole number (integer)" },
  ),
  row(
    "a variable a host store follows, earlier",
    'let copy = 1 ; copy = hostValue ; let xs = [copy, "text"]',
    fails('TSV044 3:17 "text"'),
  ),
  // a narrowed read is compared by its narrowed kinds, not by what decides its variable
  row(
    "a narrowed read beside text",
    'let v = hostValue ; if v is integer { let ys = [v, "a"] }',
    fails('TSV044 2:32 "a"'),
  ),
  // a whole-null left reaches its fallback, whose kinds count at the path below it, list or object
  row(
    "a null left's checked list fallback, later",
    'let a = null ; let b = [1] ; b = hostValue ; let xs = [["x"], a otherwise b]',
    fails("TSV044 4:18 a otherwise b"),
  ),
  row(
    "a null left's checked list fallback, earlier",
    'let a = null ; let b = [1] ; b = hostValue ; let xs = [a otherwise b, ["x"]]',
    fails('TSV044 4:27 "x"'),
  ),
  row(
    "a null left's checked object fallback",
    'let a = null ; let b = {p: 1} ; b = hostValue ; let xs = [{p: "x"}, a otherwise b]',
    fails("TSV044 4:21 a otherwise b"),
  ),
  // a left that cannot be null ends the arms: its fallback is never reached, so its open host value does not count
  row(
    "a non-null left's unreached open fallback beside text",
    'let a = 1 ; a = hostValue ; let xs = [a otherwise hostValue, "z"]',
    fails('TSV044 3:34 "z"'),
  ),
  // an otherwise below the element, at a field or a nested element: compared at its own path
  row(
    "an otherwise at a field",
    'let a: string? = hostValue ; let xs = [{p: a otherwise "x"}, {p: 1}]',
    fails("TSV044 2:37 1"),
  ),
  row(
    "an otherwise in a nested list",
    'let a: string? = hostValue ; let xs = [[a otherwise "x"], [1]]',
    fails("TSV044 2:31 1"),
  ),
  // a cell already in conflict: the element of no definite kind counts by its evidence, earliest where it stands first
  row(
    "a checked boolean first beside a whole number and text",
    'let h = false ; h = hostValue ; let xs = [h, 1, "x"]',
    fails("TSV044 3:14 1", 'TSV044 3:17 "x"'),
  ),
  row(
    "a checked boolean between a whole number and text",
    'let h = false ; h = hostValue ; let xs = [1, h, "x"]',
    fails("TSV044 3:14 h", 'TSV044 3:17 "x"'),
  ),
  row(
    "an otherwise of a written optional between a whole number and a boolean",
    'let a: string? = hostValue ; let xs = [1, a otherwise "y", false]',
    fails('TSV044 2:14 a otherwise "y"', "TSV044 2:31 false"),
  ),
  // a read's own null or emptiness ends the search: no later store decides it (r4-485)
  row(
    "an otherwise of a variable null at the read, a later store text",
    `let a = null ; let xs = [a otherwise null, 8] ; a = "later"${LENGTH}`,
    runs([null, "2"]),
  ),
  row(
    "a join of an empty copy beside text, a later add whole numbers",
    `let x = [] ; let joined = x + [] ; x.add(1) ; let xs = [joined, ["cedar"]]${LENGTH}`,
    runs([null, "2"]),
  ),
  // the same forms where the kinds agree: a plan, a host value checked where it is stored
  row(
    "a variable a host store follows, beside whole numbers",
    `let copy = 1 ; copy = hostValue ; let xs = [2, copy]${LENGTH}`,
    runs([5, "2"], ["s", "TSR058@2"]),
  ),
  row(
    "an otherwise of a written optional beside text",
    `let atom: string? = hostValue ; let xs = [atom otherwise "y", "z"]${LENGTH}`,
    runs(["s", "2"], [null, "2"], [5, "TSR058@1"]),
  ),
  // the check builder reads the literal's same verdict: a cell its value's comparison loses is owed `number`, not refused
  row(
    "a checked number beside a whole number, compared where it is built",
    'let n = 2.5 ; n = hostValue ; if [n, 1] == [2.5, 1] { say "same" }',
    runs([2.5, "same"]),
  ),
  // an open left arm beside text: its value, the fallback's whole number included, checked where it meets the text
  // (ruling 65607), bare or through a variable, in both orders
  ...[
    ["", "hostValue", 1],
    ["let h = hostValue ; ", "h", 2],
  ].flatMap(([before, left, line]) =>
    [`[${left} otherwise 3, "x"]`, `["x", ${left} otherwise 3]`].map((literal) =>
      row(
        `an otherwise of ${left === "h" ? "a variable holding a host value" : "a host value"}: ${literal}`,
        `${before}let xs = ${literal}${LENGTH}`,
        runs([null, `TSR058@${line}`], ["s", "2"], [5, `TSR058@${line}`]),
      ),
    ),
  ),
  // a reached arm that is itself a literal, its remaining path read through it in either order of arms and literals
  // (report 68171): a list, a set, a dict, an object's field, and their alternation two levels down
  ...(
    [
      ["a list", (x: string) => `[${x}]`],
      ["a set", (x: string) => `set[${x}]`],
      ["a dict", (x: string) => `dict{key: ${x}}`],
      ["a field", (x: string) => `{trail: ${x}}`],
      [
        "alternating levels",
        (x: string) => `{trail: null otherwise [null otherwise dict{key: ${x}}]}`,
      ],
    ] as const
  ).flatMap(([form, of]) => {
    const text = 'a otherwise "cedar"';
    const number = "b otherwise 9";
    const right = `null otherwise ${of(text)}`;
    const left = (x: string): string => `${of(x)} otherwise hostNumber`;
    const mixed = `${OPTIONALS}let xs = [${right}, ${left(number)}]`;
    const reversed = `${OPTIONALS}let xs = [${left(number)}, ${right}]`;
    const agreeing = `${OPTIONALS}let xs = [${right}, ${left(text)}]${LENGTH}`;
    return [
      row(
        `${form} in a reached right arm, then in a non-null left`,
        mixed,
        fails(errorAt(mixed, number)),
      ),
      row(
        `${form} in a non-null left, then in a reached right arm`,
        reversed,
        fails(errorAt(reversed, text)),
      ),
      row(
        `${form} of text in both reached arms`,
        agreeing,
        // (the wrong inputs stop at the stores before any literal: played on one form)
        agrees(agreeing, form === "a list" ? [...VALID, ...WRONG] : VALID),
      ),
    ];
  }),
  // a non-null whole object ends the selection though its field is null
  row("a non-null object's null field before a reached object", OBJECT_FIELD, agrees(OBJECT_FIELD)),
  // the evidence decides the conflict's earliest kind and names each misfit at its innermost expression
  row(
    "a reached arm's text before a whole number and a boolean, two levels down",
    'let a: string? = hostValue ; let xs = [null otherwise [{trail: a otherwise "fir"}], [{trail: 1}], [{trail: false}]]',
    fails("TSV044 2:65 1", "TSV044 2:79 false"),
  ),
  row(
    "an otherwise two levels down after a whole number",
    'let a: string? = hostValue ; let xs = [[{trail: 0}], [{trail: a otherwise "fir"}]]',
    fails('TSV044 2:34 a otherwise "fir"'),
  ),
  // an otherwise whose left is an otherwise of a checked read: the read's decision selects through both
  row(
    "a chain of otherwise ending in a checked whole number, beside text",
    'let c = 1 ; c = hostValue ; let xs = [null otherwise c otherwise "oak", "ash"]',
    fails('TSV044 3:45 "ash"'),
  ),
  // a reached literal of several elements answers by its own cell: its earliest kind, not each element's
  row(
    "a literal of a whole number and text through otherwise, then text",
    NESTED,
    fails(errorAt(NESTED, "a otherwise null"), errorAt(NESTED, '"w"')),
  ),
];

/** What the route gives for a row, alike in the four modes, in the row's answer's form; each plan run once per value. */
function answerIn(row: Row): Got {
  const files = [{ path: "main.tease", source: row.source }];
  const each = MODES.map((mode) =>
    inMode(mode, () => publishedRoute(files, ["hostValue", "hostNumber"])),
  );
  if (each.some((one) => one.text !== each[0]!.text)) return "the four modes publish apart";
  const { plan, diagnostics, outside } = each[0]!;
  if (plan === "outside") return { refused: outside! };
  const { answer } = row;
  if (plan === null) {
    const errors = diagnostics.filter((d) => d.severity === "error");
    const got = errors
      .map(
        ({ code, span: { start, end } }) =>
          `${code} ${start.line + 1}:${start.column + 1} ${row.source.slice(start.offset, end.offset)}`,
      )
      .sort();
    return "errors" in answer &&
      got.join("\n") === [...answer.errors].sort().join("\n") &&
      errors.every((d) => answer.names === undefined || d.message.includes(answer.names))
      ? answer
      : `errors ${got.join(" | ")}`;
  }
  if (!("runs" in answer)) return "a plan";
  return {
    runs: answer.runs.map((run): Run => {
      const [value, , number] = run;
      const { status, events } = firstStop(plan, {
        globals: { hostValue: value, hostNumber: number ?? null },
      });
      const failures = events.flatMap((event) => (event.kind === "runtimeFailure" ? [event] : []));
      const said =
        status === "halted" && failures.length === 0
          ? saidTexts(events).join(" | ")
          : status === "failed" && failures.length === 1
            ? `${failures[0]!.code}@${failures[0]!.span.start.line + 1}`
            : `ended ${status}`;
      return run.length === 3 ? [value, said, number!] : [value, said];
    }),
    ...(answer.checks === undefined ? {} : { checks: checksOf(plan) }),
  };
}

for (const row of ROWS)
  test(`${row.name}: V30's answer in the four modes`, () => {
    assert.deepEqual(answerIn(row), row.answer, row.name);
  });

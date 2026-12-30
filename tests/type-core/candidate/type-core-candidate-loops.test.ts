// `while`, `switch`, `break` and `continue` on the candidate route (#2658, #2488's step 2b).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import baseTest from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import {
  diagnosed,
  type DifferentialRecord,
  outcome,
  records,
  type RecordCase,
} from "../../helpers/type-core/row-guard-records.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * A row's expectation in every held mode: `equal`, its stated errors, a plan where it states none, its warning of a
 * missing ending, and the first mode's warnings and run endings; `refused`, declined with this text; `decided`, as
 * `equal` with TSV065 or TSV066 on what a test or case the route decides never runs (#4934, V30 §32).
 */
type Expect = "equal" | { readonly refused: string } | "decided";

interface Row {
  readonly name: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
  readonly expect: Expect;
  /** The codes of the compile errors it states, sorted. */
  readonly errors: readonly string[];
  /** The code of its warning of a missing ending (V30 §30), none by default. */
  readonly unended?: string;
}

const one = (
  name: string,
  source: string,
  expect: Expect = "equal",
  errors: readonly string[] = [],
): Row => ({ name, files: [{ path: "main.tease", source }], expect, errors });

const unended = (name: string, source: string, code: string): Row => ({
  ...one(name, source),
  unended: code,
});

/** The warnings of a missing ending: a file that always, a story that never, and a file that perhaps ends so. */
const UNENDED = new Set(["TSV052", "TSV053", "TSV079"]);

const DECIDED = ["warning TSV065", "warning TSV066"];

/** The failures of one row's record. */
function judge(row: Row, record: DifferentialRecord): string[] {
  const failures: string[] = [];
  const modes = record.candidate.modes.map((mode) => mode.mode);
  if (JSON.stringify(modes) !== JSON.stringify(HELD_MODES.map((mode) => mode.name)))
    return [`${row.name}: the record's modes are ${modes.join(", ")}`];
  const first = record.candidate.modes[0]!;
  for (const mode of record.candidate.modes) {
    const at = `${row.name} [${mode.mode}]`;
    if (mode.threw !== undefined) {
      failures.push(`${at}: threw ${mode.threw}`);
      continue;
    }
    if (typeof row.expect === "object" && "refused" in row.expect) {
      if (mode.outside !== row.expect.refused)
        failures.push(
          `${at}: not refused as "${row.expect.refused}": ${mode.outside ?? "published"}`,
        );
      continue;
    }
    if (mode.outside !== undefined) {
      failures.push(`${at}: refused: ${mode.outside}`);
      continue;
    }
    const errors = (mode.diagnostics ?? [])
      .filter((each) => each.severity === "error")
      .map((each) => each.code)
      .sort();
    if (JSON.stringify(errors) !== JSON.stringify(row.errors))
      failures.push(`${at}: errors [${errors.join(", ")}], stated [${row.errors.join(", ")}]`);
    const endings = (mode.diagnostics ?? []).flatMap(({ code }) =>
      UNENDED.has(code) ? [code] : [],
    );
    if (endings.join() !== (row.unended ?? ""))
      failures.push(`${at}: endings [${endings.join(", ")}], stated [${row.unended ?? ""}]`);
    if (!mode.plan !== row.errors.length > 0)
      failures.push(`${at}: ${mode.plan ? "a plan" : "no plan"}`);
    const [firsts, its] = [diagnosed(first).sort(), diagnosed(mode).sort()];
    if (JSON.stringify(firsts) !== JSON.stringify(its))
      failures.push(
        `${at}: diagnostics ${JSON.stringify(its)}, the first mode's ${JSON.stringify(firsts)}`,
      );
    if (
      row.expect !== "equal" &&
      !its.some((each) => DECIDED.some((one) => each.startsWith(`${one} `)))
    )
      failures.push(`${at}: no TSV065 or TSV066 on what the route decides never runs`);
    const [runs, firstRuns] = [mode.runs ?? [], first.runs ?? []].map((each) => each.map(outcome));
    if (JSON.stringify(runs) !== JSON.stringify(firstRuns))
      failures.push(`${at}: runs ${runs!.join(", ")}, the first mode's ${firstRuns!.join(", ")}`);
  }
  return failures;
}

/** Fails the test where a row's answer is not its expectation. */
function check(rows: readonly Row[], context: { after: (fn: () => void) => void }): void {
  const folder = mkdtempSync(join(tmpdir(), "loops-"));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const cases: RecordCase[] = rows.map((row) => ({ name: row.name, files: row.files }));
  const found = records(cases, folder);
  assert.deepEqual(
    rows.flatMap((row, index) => judge(row, found[index]!)),
    [],
  );
}

test("`while`, `break` and `continue` answer alike in every mode, with no TSV052 on `while true`", (t) => {
  check(
    [
      one("while true, exit", "while true {\n  exit\n}\n"),
      one(
        "while true, a let in the body",
        "while true {\n  let y = hostValue\n  say y\n  exit\n}\n",
      ),
      one("while (true)", "while (true) {\n  exit\n}\n"),
      one("while true, a statement after", 'while true {\n  exit\n}\nsay "unreached"\n'),
      one("while false", 'while false {\n  say "never"\n}\nexit\n'),
      one("while true, break", 'while true {\n  break\n}\nsay "after"\nexit\n'),
      one("a host condition", 'while hostValue != null {\n  exit\n}\nsay "after"\nexit\n'),
      one(
        "a decided condition",
        'let n = 1\nwhile n == null {\n  say "never"\n}\nexit\n',
        "decided",
      ),
      one(
        "nested, break in the inner loop",
        "while true {\n  for x in [1] {\n    break\n  }\n  exit\n}\n",
      ),
      one(
        "R7",
        "let n: integer? = 1\nwhile n != null {\n  let w: integer = n\n  n = null\n}\nexit\n",
      ),
      one(
        "R7's control",
        "let n: integer? = 1\nwhile n != null {\n  let w: integer = n\n  n = 2\n  exit\n}\nexit\n",
      ),
      one(
        "while, break after a store",
        "let i: integer = 0\nwhile true {\n  i = hostValue\n  break\n}\nsay i\nexit\n",
      ),
      one(
        "for, break after a store",
        "let w: integer = 0\nfor x in [1, 2] {\n  w = hostValue\n  break\n}\nexit\n",
      ),
      one(
        "repeat, break after a store",
        "let w: integer = 0\nrepeat 2 {\n  w = hostValue\n  break\n}\nexit\n",
      ),
      one(
        "while, break on a null test",
        "let n: integer? = hostValue\nwhile true {\n  if n == null {\n    break\n  }\n  let w: integer = n\n  exit\n}\nexit\n",
      ),
      one(
        "while, continue",
        "let n: integer? = 1\nwhile n != null {\n  n = null\n  continue\n}\nexit\n",
      ),
      one(
        "for, continue",
        "for x in [1, 2] {\n  if hostValue == null {\n    continue\n  }\n  say x\n}\nexit\n",
      ),
      one(
        "repeat, continue",
        "let n: integer = 0\nrepeat 3 {\n  n = hostValue\n  continue\n}\nexit\n",
      ),
      one(
        "a typed let in the body",
        "while hostValue != null {\n  let y: integer = hostValue\n  exit\n}\nexit\n",
      ),
    ],
    t,
  );
});

test("`switch` answers alike in every mode: each literal kind, a range, a type test, `null`, a default, every case exiting", (t) => {
  check(
    [
      one(
        "literal values and a default",
        'switch hostValue {\n  case 1 {\n    say "one"\n  }\n  case "a", "b" {\n    say "ab"\n  }\n  default {\n    say "d"\n  }\n}\nexit\n',
      ),
      one(
        "the other literal kinds",
        'switch hostValue {\n  case 2.5 {\n    say "n"\n  }\n  case true {\n    say "t"\n  }\n  case null {\n    say "null"\n  }\n}\nexit\n',
      ),
      one(
        "a range",
        'let n = toInteger(hostValue, default: 0)\nswitch n {\n  case 1..3 {\n    say "low"\n  }\n  case 3..=5 {\n    say "mid"\n  }\n  default {\n    say "hi"\n  }\n}\nexit\n',
      ),
      one(
        "type tests",
        "switch hostValue {\n  case is integer {\n    let w: integer = hostValue\n  }\n  case is not string {\n    let v: string? = hostValue\n  }\n}\nexit\n",
      ),
      one(
        "a type test of a list type",
        "switch hostValue {\n  case is integer[] {\n    exit\n  }\n}\nexit\n",
      ),
      one(
        "case null narrows",
        "let n: integer? = hostValue\nswitch n {\n  case null {\n    exit\n  }\n  default {\n    let w: integer = n\n  }\n}\nexit\n",
      ),
      one(
        "every case exits",
        "switch hostValue {\n  case 1 {\n    exit\n  }\n  default {\n    exit\n  }\n}\n",
      ),
      one(
        "every case exits, a statement after",
        'switch hostValue {\n  case 1 {\n    exit\n  }\n  case "a" {\n    exit\n  }\n  default {\n    exit\n  }\n}\nsay "unreached"\n',
      ),
      one(
        "a literal subject",
        'switch 1 {\n  case 1 {\n    say "one"\n  }\n  case 2 {\n    say "two"\n  }\n  default {\n    say "d"\n  }\n}\nexit\n',
        "decided",
      ),
      one(
        "a literal subject, every case exiting",
        'switch 1 {\n  case 1 {\n    exit\n  }\n}\nsay "after"\nexit\n',
        "decided",
      ),
      one(
        "a literal boolean subject",
        'switch true {\n  case true {\n    exit\n  }\n  case false {\n    say "f"\n  }\n}\nsay "after"\n',
        "decided",
      ),
      one(
        "both booleans, a statement after that ends the file",
        'let b = hostValue == null\nswitch b {\n  case true {\n    exit\n  }\n  case false {\n    exit\n  }\n}\nsay "after"\nexit\n',
      ),
      // (a value that may be null where an integer is required, V30 §18)
      one(
        "R8",
        "let n: integer? = 1\nswitch hostValue {\n  case 1 {\n    n = null\n  }\n  default {\n    n = 2\n  }\n}\nlet w: integer = n\nexit\n",
        "equal",
        ["TSV041"],
      ),
      one(
        "R8's control",
        "let n: integer? = 1\nswitch hostValue {\n  case 1 {\n    n = null\n  }\n  default {\n    n = 2\n  }\n}\nif n != null {\n  let w: integer = n\n}\nexit\n",
      ),
      one(
        "a let in a case",
        "switch hostValue {\n  case 1 {\n    let y: integer = hostValue\n    say y\n  }\n}\nexit\n",
      ),
      one(
        "a let in the default",
        "switch hostValue {\n  default {\n    let y = hostValue\n    say y\n  }\n}\nexit\n",
      ),
      one(
        "a store in a case",
        "let w: integer = 0\nswitch hostValue {\n  case 1 {\n    w = hostValue\n  }\n}\nexit\n",
      ),
      one(
        "a switch in a loop, break in a case",
        'while true {\n  switch hostValue {\n    case 1 {\n      break\n    }\n    default {\n      exit\n    }\n  }\n  say "x"\n}\nexit\n',
      ),
      {
        name: "every case exits, in a file a transfer starts",
        files: [
          { path: "main.tease", source: 'goto "part.tease"\n' },
          {
            path: "part.tease",
            source:
              "switch hostValue {\n  case 1 {\n    exit\n  }\n  default {\n    exit\n  }\n}\n",
          },
        ],
        expect: "equal",
        errors: [],
      },
      // (a case value that is no literal, and one that repeats, V30 §32)
      one(
        "TSV047",
        "let a = 1\nswitch hostValue {\n  case a {\n    exit\n  }\n}\nexit\n",
        "equal",
        ["TSV047"],
      ),
      one(
        "TSV048",
        "switch hostValue {\n  case 1 {\n    exit\n  }\n  case 1 {\n    exit\n  }\n}\nexit\n",
        "equal",
        ["TSV048"],
      ),
      one(
        "a union in a type test",
        "switch hostValue {\n  case is integer | range {\n    exit\n  }\n}\nexit\n",
        { refused: "this written type" },
      ),
      one("a type test of null", "switch hostValue {\n  case is null {\n    exit\n  }\n}\nexit\n"),
      one(
        "an optional type test",
        "switch hostValue {\n  case is integer? {\n    exit\n  }\n}\nexit\n",
      ),
      one("a negative case value", "switch hostValue {\n  case -1 {\n    exit\n  }\n}\nexit\n"),
    ],
    t,
  );
});

/**
 * The subjects of the never-matching case's family: where each origin stands, the subject, and its known type
 * (V30 §13, §18; a parse has its default's, as V30 §13's `fromJson`): `?` adds `null`, `unknown` is any value.
 */
const SUBJECTS: Readonly<Record<string, readonly [string, string, string]>> = {
  "an integer literal": ["", "1", "integer"],
  "a number literal": ["", "2.5", "number"],
  "a text literal": ["", '"a"', "string"],
  "a boolean literal": ["", "true", "boolean"],
  null: ["", "null", "null"],
  "a parenthesised literal": ["", "(1)", "integer"],
  "an inferred integer": ["let s = 1\n", "s", "integer"],
  "an inferred text": ['let s = "a"\n', "s", "string"],
  "an inferred list": ["let s = [1]\n", "s", "list"],
  "an inferred object": ["let s = {v: 1}\n", "s", "object"],
  "a branch-joined integer": ["let s = 1\nif hostValue == null {\n  s = 2\n}\n", "s", "integer"],
  "a written integer": ["let s: integer = toInteger(hostValue, default: 0)\n", "s", "integer"],
  "a written integer?, from the host": ["let s: integer? = hostValue\n", "s", "integer?"],
  "a written text?, from the host": ["let s: string? = hostValue\n", "s", "string?"],
  "the host": ["", "hostValue", "unknown"],
  "a load": ['let s = load "k", default: 1\n', "s", "integer"],
  "a conversion": ["", "toInteger(hostValue, default: 0)", "integer"],
  "an element": ["let s = [1, 2]\n", "s[0]", "integer"],
  "a get": ["let s = [1, 2]\n", "s.get(0, default: 0)", "integer"],
  "a property": ["let s = {v: 1}\n", "s.v", "integer"],
  "a parse": ["", "fromJson(hostValue, default: 1)", "integer"],
  "a for loop's variable": ["for s in [1, 2] {\n", "s", "integer"],
};

/** Each case value and its type; a range matches numbers only (V30 §32). */
const VALUES: Readonly<Record<string, string>> = {
  "1": "integer",
  "2.5": "number",
  '"a"': "string",
  true: "boolean",
  null: "null",
  "1..3": "range",
  "(1)": "integer",
};

/** Whether a case of `kind` can never match a subject of type `known`: V30 §32's warning at the case value. */
function typeNever(known: string, kind: string): boolean {
  if (known === "unknown" || (known.endsWith("?") && kind === "null")) return false;
  const type = known.replace(/\?$/, "");
  return type === "integer" || type === "number"
    ? !["integer", "number", "range"].includes(kind)
    : kind !== type;
}

/** The subjects that hold a whole number: no case `2.5` matches them (V30 §5), and the route says it never runs. */
const WHOLE: ReadonlySet<string> = new Set([
  "an integer literal",
  "a parenthesised literal",
  "an inferred integer",
  "a branch-joined integer",
  "a written integer",
  "a load",
  "a conversion",
  "an element",
  "a get",
  "a property",
  "a parse",
  "a for loop's variable",
]);

/** Whether no value of the subject `name` can equal `value`, which the route says never runs. */
const neverEqual = (name: string, value: string): boolean =>
  value === "2.5"
    ? WHOLE.has(name)
    : name === "a number literal" && (value === "1" || value === "(1)");

test("a case value whose type can never match the subject's is warned of there, and every row plans, alike in every mode (V30 §32)", (t) => {
  const rows: Row[] = [];
  /** Each row's case values: the text that holds one, the value, and whether its type can never match there. */
  const values: (readonly (readonly [string, string, boolean])[])[] = [];
  for (const [name, [before, subject, known]] of Object.entries(SUBJECTS))
    for (const [value, kind] of Object.entries(VALUES)) {
      const inLoop = before.startsWith("for ");
      const body = `${before}switch ${subject} {\n  case ${value} {\n    say "in"\n  }\n}\n${inLoop ? "}\n" : ""}`;
      rows.push(
        one(
          `${name}, case ${value}`,
          `${body}say "after"\nexit\n`,
          neverEqual(name, value) ? "decided" : "equal",
        ),
      );
      values.push([[`case ${value} {`, value, typeNever(known, kind)]]);
    }
  // (an integer subject, known or narrowed: text never matches it, and only the text is warned of)
  for (const [name, source, its] of [
    [
      "beside a matching value",
      'let s = 1\nswitch s {\n  case "a", 1 {\n    say "in"\n  }\n}\nexit\n',
      [
        ['case "a", 1', '"a"', true],
        ['case "a", 1', "1", false],
      ],
    ],
    [
      "in a later case",
      'let s = 1\nswitch s {\n  case 1 {\n    say "one"\n  }\n  case "a" {\n    say "a"\n  }\n}\nexit\n',
      [
        ["case 1", "1", false],
        ['case "a"', '"a"', true],
      ],
    ],
    [
      "narrowed by a type test",
      'let s = hostValue\nif s is integer {\n  switch s {\n    case "a" {\n      say "a"\n    }\n  }\n}\nexit\n',
      [['case "a"', '"a"', true]],
    ],
    [
      "narrowed by a null test",
      'let s: integer? = hostValue\nif s != null {\n  switch s {\n    case "a" {\n      say "a"\n    }\n  }\n}\nexit\n',
      [['case "a"', '"a"', true]],
    ],
  ] as const) {
    rows.push(one(name, source));
    values.push(its);
  }
  const folder = mkdtempSync(join(tmpdir(), "loops-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const found = records(
    rows.map((row) => ({ name: row.name, files: row.files })),
    folder,
  );
  const failures = rows.flatMap((row, index) => {
    const record = found[index]!;
    const source = row.files[0]!.source;
    const shown = diagnosed(record.candidate.modes[0]!);
    return [
      ...judge(row, record),
      ...values[index]!.flatMap(([holder, value, never]) => {
        const start = source.indexOf(holder) + holder.indexOf(value);
        const at = ` ${start}:${start + value.length}`;
        const warned = shown.some((each) => each.startsWith("warning ") && each.endsWith(at));
        return warned === never ? [] : [`${row.name}: ${warned ? "a" : "no"} warning at ${value}`];
      }),
    ];
  });
  assert.deepEqual(failures, []);
});

const OR_SKIPS_EXIT =
  'function stop: boolean {\n  exit\n}\nlet xs = [1]\nif xs is list or stop() {\n  goto "main.tease"\n}\n';
const OTHER_SPEAKER =
  'speaker dom { firstName: "Dom" }\nswitch dom {\n  case player {\n    exit\n  }\n  case dom {\n    let again = askBoolean "Again?"\n    goto "main.tease"\n  }\n}\n';

test("a `switch` whose cases take every value its subject holds, or a test that takes the whole type, plans alike in every mode (#2660)", (t) => {
  check(
    [
      one(
        "both booleans",
        "let b = hostValue == null\nswitch b {\n  case true {\n    exit\n  }\n  case false {\n    exit\n  }\n}\n",
      ),
      {
        name: "every button of an `askChoice`",
        files: [
          {
            path: "main.tease",
            source:
              'let c = askChoice "a", "b"\nswitch c {\n  case "a" {\n    goto "part.tease"\n  }\n  case "b" {\n    exit\n  }\n}\n',
          },
          { path: "part.tease", source: "exit\n" },
        ],
        expect: "equal",
        errors: [],
      },
      one("a type case", "let s = 1\nswitch s {\n  case is integer {\n    exit\n  }\n}\n"),
      // (a kind alone passes every value of it, V30 §13)
      one("a kind alone", "let xs = [1]\nswitch xs {\n  case is list {\n    exit\n  }\n}\n"),
      one("its twin without a `switch`", 'let s = 1\nif s is integer {\n  exit\n}\nsay "after"\n'),
      one(
        "an `askChoice` written in place",
        'switch askChoice "a", "b" {\n  case "a" {\n    exit\n  }\n  case "b" {\n    exit\n  }\n}\n',
      ),
      // (a value no case takes runs no case and reaches the file's end: V30 §30, §32)
      unended(
        "a button no case takes",
        'let c = askChoice "a", "b"\nswitch c {\n  case "a" {\n    exit\n  }\n}\n',
        "TSV079",
      ),
      unended(
        "one boolean",
        "let b = hostValue == null\nswitch b {\n  case true {\n    exit\n  }\n}\n",
        "TSV079",
      ),
    ],
    t,
  );
  // (no run reaches the only exit: a call `or` skips, a case of another speaker; and the built-in speaker matches
  // itself; V30 §30, §32, §37)
  for (const [source, ends] of [
    [OR_SKIPS_EXIT, false],
    [OTHER_SPEAKER, false],
    ["switch player {\n  case player {\n    exit\n  }\n}\n", true],
  ] as const) {
    const files = [{ path: "main.tease", source }];
    for (const mode of HELD_MODES) {
      const result = mode.run(() =>
        compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND),
      );
      assert.ok(
        result.plan !== null &&
          (ends
            ? result.diagnostics.length === 0
            : result.diagnostics.some((each) => each.code === "TSV053")),
        `${source} [${mode.name}]`,
      );
    }
  }
  // (an optional parameter's `case is not null` and `case null` take every value, and each returns: V30 §13, §32, #6445)
  const covered =
    "function f(x: integer?): integer {\n  switch x {\n    case is not null { return 1 }\n    case null { return 2 }\n  }\n}\nsay f(5)\nsay f(null)\nexit\n";
  for (const mode of HELD_MODES) {
    const { plan, diagnostics } = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source: covered }], {}, CORE_BACKEND),
    );
    assert.ok(plan !== null && diagnostics.length === 0, `#6445 [${mode.name}]`);
    const says = firstStop(plan, { globals: {} }).events.flatMap((event) =>
      event.kind === "say" ? [event.text] : [],
    );
    assert.deepEqual(says, ["1", "2"], `#6445 [${mode.name}]`);
  }
});

test("a `while true` whose body waits: the run waits in every held mode", () => {
  const loop = "while true {\n  wait 1 s\n  exit\n}\n";
  for (const files of [
    [{ path: "main.tease", source: loop }],
    [
      { path: "main.tease", source: 'goto "part.tease"\n' },
      { path: "part.tease", source: loop },
    ],
  ]) {
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() => compileProjectWithBackend(files, {}, CORE_BACKEND));
      assert.ok(plan !== null, `${files[0]!.source} [${mode.name}]`);
      const result = firstStop(plan, { globals: {} });
      assert.deepEqual(
        [result.status, result.events.some((event) => event.kind === "runtimeFailure")],
        ["waiting", false],
        `${files[0]!.source} [${mode.name}]`,
      );
    }
  }
});

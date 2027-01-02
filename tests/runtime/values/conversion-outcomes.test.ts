// V30 §13's outcomes of a conversion of a value on today's checker (#4905; the route's are #4960): beside a `default:` of
// the result type every input plans; without one, an input that may convert plans and is checked as the script runs,
// and one whose every kind, `null` included, never converts is TSV043. Which kinds convert is V30 §13's table, written
// apart from the compiler's.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { CONVERSIONS } from "../../../src/conversions.js";
import { CONVERSION_FUNCTIONS } from "../../../src/language-facts.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/** A sampled kind: its literal, its written type, and the conversions V30 §13's table converts it with. */
interface Kind {
  readonly literal: string;
  readonly written: string;
  readonly converts: readonly string[];
}

const KINDS: Readonly<Record<string, Kind>> = {
  integer: { literal: "4", written: "integer", converts: ["toString", "toNumber", "toInteger"] },
  boolean: { literal: "true", written: "boolean", converts: ["toString", "toBoolean"] },
  date: { literal: 'toDate("2026-01-02")', written: "date", converts: ["toString", "toDate"] },
  list: { literal: "[4]", written: "list[integer]", converts: [] },
};

/** `null` converts only to text (V30 §13: `toString` converts `null`). */
const NULL_CONVERTS = ["toString"];

/** Each conversion's default of its result type. */
const DEFAULTS: Readonly<Record<string, string>> = {
  toString: '"d"',
  toNumber: "0.5",
  toInteger: "7",
  toBoolean: "false",
  toDate: 'toDate("2026-01-01")',
  toTime: 'toTime("14:30")',
  toDateTime: 'toDateTime("2026-01-01T12:30")',
  toAbsoluteDateTime: 'toAbsoluteDateTime("2026-01-01T12:30:00Z")',
};

/**
 * Where the value is read: its lines, the operand as written, and every kind it may hold there, the first the one the
 * run with `hostValue` 0 reads. `null` stands for the null kind.
 */
interface Occurrence {
  readonly name: string;
  readonly lines: string;
  readonly operand: string;
  readonly kinds: readonly string[];
}

const occurrences = (kind: string, { literal, written }: Kind): readonly Occurrence[] => [
  { name: `${kind}, written in place`, lines: "", operand: literal, kinds: [kind] },
  {
    name: `${kind}, a written result's copy`,
    lines: `function f: ${written} {\n  return ${literal}\n}\nlet w = f()\n`,
    operand: "w",
    kinds: [kind],
  },
  {
    name: `${kind}, tested not null`,
    lines: `let w: ${written}? = ${literal}\nif hostValue == 1 { w = null }\nif w != null {\n`,
    operand: "w",
    kinds: [kind],
  },
  {
    name: `${kind} or null`,
    lines: `let w: ${written}? = ${literal}\nif hostValue == 1 { w = null }\n`,
    operand: "w",
    kinds: [kind, "null"],
  },
];

const OCCURRENCES: readonly Occurrence[] = [
  ...Object.entries(KINDS).flatMap(([kind, sample]) => occurrences(kind, sample)),
  { name: "null, written in place", lines: "", operand: "null", kinds: ["null"] },
  {
    name: "null, tested null",
    lines: "let w: integer? = 4\nif hostValue == 0 { w = null }\nif w == null {\n",
    operand: "w",
    kinds: ["null"],
  },
  { name: "outside data", lines: "", operand: "hostValue", kinds: [] },
];

const converts = (conversion: string, kind: string): boolean =>
  kind === "null" ? NULL_CONVERTS.includes(conversion) : KINDS[kind]!.converts.includes(conversion);

const compile = (source: string) =>
  compileProject([{ path: "main.tease", source }], { globals: ["hostValue"] });

// (each conversion of a value the language has, so that one without its default here fails its own rows)
for (const conversion of CONVERSION_FUNCTIONS.filter((name) => CONVERSIONS[name].takes === "value"))
  for (const occurrence of OCCURRENCES)
    for (const defaulted of [false, true])
      test(`a conversion's outcome is V30's: ${conversion}, ${occurrence.name}, ${defaulted ? "a default" : "no default"}`, () => {
        const fallback = DEFAULTS[conversion];
        assert.ok(fallback !== undefined, `${conversion} has no default in the family`);
        const call = `${conversion}(${occurrence.operand}${defaulted ? `, default: ${fallback}` : ""})`;
        const opened = occurrence.lines.endsWith("{\n");
        const use = defaulted ? `let r = ${call}\nsay r == ${fallback}` : `let r = ${call}`;
        const source = `${occurrence.lines}${use}\n${opened ? "}\n" : ""}exit\n`;
        const outside = occurrence.kinds.length === 0;
        const takes = occurrence.kinds.some((kind) => converts(conversion, kind));
        const fails = !defaulted && !outside && !takes;
        const compiled = compile(source);
        const at = source;
        assert.deepEqual(
          compiled.diagnostics
            .filter((d) => d.severity === "error")
            .map((d) => `${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`),
          fails ? [`TSV043 «${occurrence.operand}»`] : [],
          at,
        );
        const plan = compiled.plan;
        assert.equal(plan === null, fails, at);
        if (plan === null || outside) return;
        // (the run with `hostValue` 0 reads the first kind: converted, else the default, else a stop at the call)
        const run = runGlobals(plan, { hostValue: 0 });
        const first = occurrence.kinds[0]!;
        const convertsHere = converts(conversion, first);
        if (defaulted)
          assert.deepEqual(
            run.said.map(({ text }) => text),
            [convertsHere ? "false" : "true"],
            at,
          );
        else {
          assert.equal(run.status, convertsHere ? "halted" : "failed", at);
          if (!convertsHere)
            assert.equal(
              run.failure,
              `TSR058@${source.indexOf(call)}:${source.indexOf(call) + call.length}`,
              at,
            );
        }
      });

/** A row: its source, its errors as `code «site»`, and each host value's run as what it says, or the stop at the call. */
type Row = readonly [
  name: string,
  source: string,
  errors: readonly string[],
  runs: readonly (readonly [host: string | null, said: readonly string[] | "stops"])[],
];

const ROWS: readonly Row[] = [
  // (a direct call's kinds are its written result's: none converts, or one may, checked as the script runs)
  [
    "a call of a function with a written result no value of which converts",
    "function f: boolean {\n  if hostValue is boolean {\n    return hostValue\n  }\n  return false\n}\nsay toInteger(f())",
    ["TSV043 «f()»"],
    [],
  ],
  [
    "a call of a function with a written result some value of which converts",
    "function f: string? {\n  if hostValue is string {\n    return hostValue\n  }\n  return null\n}\nsay toInteger(f())",
    [],
    [
      ["42", ["42"]],
      [null, "stops"],
    ],
  ],
  // (a kind proved without a written type: one a call gives, and those a choice may give)
  [
    "a copy of an untyped function's result",
    "function inferred {\n  return true\n}\nlet copy = inferred()\nsay toInteger(copy)",
    ["TSV043 «copy»"],
    [],
  ],
  [
    "a choice of a boolean or null",
    "let c = askChoice [true, null]\nsay toInteger(c)",
    ["TSV043 «c»"],
    [],
  ],
  // text the compiler can see converts as the script would convert it
  ["text made of known parts", 'say toInteger("b" + "ad")', ['TSV043 «"b" + "ad"»'], []],
  ["known text that converts", 'say toInteger("4")', [], [[null, ["4"]]]],
];

for (const [name, body, errors, runs] of ROWS)
  test(`a conversion's input is classed by every value it may hold: ${name}`, () => {
    const source = `${body}\nexit\n`;
    const compiled = compile(source);
    assert.deepEqual(
      compiled.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => `${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`),
      errors,
    );
    const plan = compiled.plan;
    assert.equal(plan === null, errors.length > 0);
    if (plan === null) return;
    for (const [hostValue, said] of runs) {
      const run = runGlobals(plan, { hostValue });
      // (a stop is the conversion's, over the call the last line says)
      const call = body.slice(body.lastIndexOf("say ") + 4);
      const at = source.lastIndexOf(call);
      if (said === "stops") assert.equal(run.failure, `TSR058@${at}:${at + call.length}`);
      else
        assert.deepEqual(
          run.said.map(({ text }) => text),
          said,
        );
    }
  });

test("a value that may be null and never converts is named by its other kind, with that kind's fix (#4966)", () => {
  for (const choice of ["[null, 7]", "[7, null]"]) {
    const source = `let v = askChoice ${choice}\nsay toBoolean(v)\nexit\n`;
    assert.deepEqual(
      compile(source)
        .diagnostics.filter((d) => d.severity === "error")
        .map((d) => d.message),
      [
        "toBoolean(...) converts text and true or false (boolean), not a whole number (integer). Compare the number instead, such as value != 0.",
      ],
      source,
    );
  }
});

import assert from "node:assert/strict";
import baseTest from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileAndPlayVariants } from "../../helpers/flow-differential.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/* The order inside one line (V30 §5) where the line changes a list in place beside a tested read of it, or holds the
 * change inside the path it uses. `narrowing-order-differential` has every construct's parts, with a variable a
 * function clears.
 */

interface Row {
  readonly name: string;
  readonly source: string;
  /** The line under the test, 1-based. */
  readonly at: number;
  /** What a right line says, which then takes no error or warning; `null` where the change may undo the test. */
  readonly says: readonly string[] | null;
}

/** The rows that go wrong today, each by the issue, or the step of #8091, that mends it. */
const KNOWN: readonly (readonly [rows: RegExp, mendedBy: string])[] = [
  // a change in place counts at the end of its statement, not at its call
  [/\| (removeFirst|removeAt|remove|reverse), then the read \| arguments$/, "#8091 step 2"],
  // a path is read where its name stands, not after its last key or its method's arguments
  [/\| (cleared|cleared by a timer) \| (a key|contains|get)$/, "#8091 step 5b"],
  [/^known \| cleared \| (add|\+=|=|= of a sum)$/, "#8091 step 5b"],
  [/^known \| cleared by a timer \| (add|\+?=.*)$/, "#8091 step 5b"],
  // no test counts for what a store or a method goes into
  [/^loaded \| unchanged \| (add|\+?=.*)$/, "#8091 steps 6 and 7"],
  // an emptied list is read as if it held something
  [/\| clear, then the read \| arguments$/, "#3748"],
  // a `clear` after which the list's kind is known less is refused
  [/^loaded \| the read, then clear \| and$/, "#3706"],
];

const DATA: Readonly<Record<string, (declared: string, value: string) => string>> = {
  known: (declared, value) => `let ${declared} = ${value}`,
  // (a literal's exact value would answer without the test)
  loaded: (declared, value) => `let ${declared} = load("list", default: ${value})`,
};

/** The functions a line may call besides `act`. */
const HELPERS: Readonly<Record<string, readonly string[]>> = {
  one: ["function one(a) {", "  return 1", "}"],
  two: ["function two(a, b) {", "  return 1", "}"],
  whole: ["function whole(n: integer) {", '  say "got ${n}"', "  return 1", "}"],
};

function row(
  name: string,
  parts: {
    readonly declaration: string;
    readonly test: string;
    readonly line: string;
    /** The body of `act`, which the line may call. */
    readonly act: string;
    readonly says: readonly string[] | null;
  },
): Row {
  const lines = [
    parts.declaration,
    `if ${parts.test} {`,
    `  ${parts.line}`,
    "}",
    'say "after"',
    "exit",
    "function act {",
    `  ${parts.act}`,
    "}",
    ...Object.entries(HELPERS).flatMap(([name, code]) =>
      parts.line.includes(`${name}(`) ? code : [],
    ),
  ];
  return { name, source: `${lines.join("\n")}\n`, at: 3, says: parts.says };
}

/** What changes the list, worth 1 in the line, and the body of the function it calls. */
const CHANGES: Readonly<Record<string, readonly [expression: string, act: string]>> = {
  removeFirst: ["one(xs.removeFirst())", "return 1"],
  removeAt: ["one(xs.removeAt(0))", "return 1"],
  remove: ["one(xs.remove(5))", "return 1"],
  reverse: ["one(xs.reverse())", "return 1"],
  clear: ["one(xs.clear())", "return 1"],
  "a removal in a function": ["act()", "xs.removeFirst()\n  return 1"],
  "an element a function replaces": ["act()", "xs[0] = null\n  return 1"],
  "an element a timer replaces": [
    "act()",
    "timer async hidden 1 s { xs[0] = null }\n  wait 2 s\n  return 1",
  ],
  "no change": ["act()", 'say "act"\n  return 1'],
};

const LINES: Readonly<Record<string, (first: string, second: string) => string>> = {
  arguments: (first, second) => `let r = two(${first}, ${second})`,
  // (its right side runs on a way of its own, where a change on the left has been counted)
  and: (first, second) => `let r = ${first} > 0 and ${second} > 0`,
};

const BESIDE: readonly Row[] = Object.entries(DATA).flatMap(([data, declare]) =>
  Object.entries(CHANGES).flatMap(([change, [expression, act]]) =>
    Object.entries(LINES).flatMap(([kind, line]) => {
      const parts = {
        declaration: declare("xs: list[integer?]", "[5, null]"),
        test: "xs[0] != null",
        act,
      };
      const acts = change === "no change" ? ["act"] : [];
      return [
        row(`${data} | ${change}, then the read | ${kind}`, {
          ...parts,
          line: line(expression, "whole(xs[0])"),
          says: change === "no change" ? [...acts, "got 5"] : null,
        }),
        row(`${data} | the read, then ${change} | ${kind}`, {
          ...parts,
          line: line("whole(xs[0])", expression),
          says: ["got 5", ...acts],
        }),
      ];
    }),
  ),
);

/** A line that uses the path `m`, `[5, 6]`, with a call inside it: what the call gives, and what a right line says. */
const USES: Readonly<Record<string, readonly [line: string, gives: string, says?: string]>> = {
  "a key": ["let r = whole(m[act()])", "0", "got 5"],
  contains: ['say "${m.contains(act())}"', "1", "false"],
  get: ['say "${m.get(act(), default: 3)}"', "0", "5"],
  add: ["m.add(act())", "1"],
  "=": ["m[0] = act()", "1"],
  // (the sum is the store's last part, after the call that may set a timer)
  "= of a sum": ["m[0] = 1 + act()", "1"],
  "= at a key": ["m[act()] = 1", "0"],
  "+=": ["m[0] += act()", "1"],
  "+= at a key": ["m[act()] += 1", "0"],
};

const INSIDE: readonly Row[] = Object.entries(DATA).flatMap(([data, declare]) =>
  Object.entries({
    cleared: "m = null",
    "cleared by a timer": "timer async hidden 1 s { m = null }\n  wait 2 s",
    unchanged: 'say "act"',
  }).flatMap(([change, act]) =>
    Object.entries(USES).map(([use, [line, gives, says]]) =>
      row(`${data} | ${change} | ${use}`, {
        declaration: declare("m: list[integer]?", "[5, 6]"),
        test: "m != null",
        line,
        act: `${act}\n  return ${gives}`,
        says: change === "unchanged" ? ["act", ...(says === undefined ? [] : [says])] : null,
      }),
    ),
  ),
);

/**
 * What is wrong with a row, or `null`. A right line takes no error or warning and says its words in order; a line whose
 * change may undo the test takes one, or its run goes on with a whole number.
 */
function fault({ source, at, says }: Row): string | null {
  const { diagnostics, runs } = compileAndPlayVariants([{ path: "main.tease", source }], []);
  const reported = diagnostics.filter((one) => one.span.start.line + 1 === at);
  const elsewhere = diagnostics.find((one) => one.severity === "error" && !reported.includes(one));
  if (elsewhere !== undefined) return `an error elsewhere: ${elsewhere.code}`;
  if (reported.length > 0) return says === null ? null : `a needless ${reported[0]!.code}`;
  const run = runs[0];
  if (run === undefined) return "no run";
  if (says !== null) {
    const heard = [...run.says, ...(run.failure === null ? [] : [`stop ${run.failure.code}`])];
    return isDeepStrictEqual(heard, [...says, "after"]) ? null : `says ${heard.join(", ")}`;
  }
  if (run.failure !== null) return `stops unannounced with ${run.failure.code}`;
  const got = run.says.find((text) => text.startsWith("got "));
  return got === undefined || /^got \d+$/u.test(got) ? null : `lets in ${got}`;
}

for (const [title, rows] of [
  ["a change beside a tested read", BESIDE],
  ["a change inside the path a line uses", INSIDE],
] as const)
  test(`${title} is reported where it may undo the test and nowhere else, and a right line runs in order (V30 §5)`, () => {
    const wrong = rows.flatMap((one) => {
      const found = fault(one);
      const known = KNOWN.find(([names]) => names.test(one.name));
      if (known === undefined) return found === null ? [] : [`${one.name}: ${found}`];
      return found === null ? [`${one.name}: right now, so no longer held under ${known[1]}`] : [];
    });
    assert.deepEqual(wrong, []);
  });

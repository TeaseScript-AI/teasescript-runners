// A division whose left side is a number is a `number` whatever its right side (#3477, ADR 0021 rule 1.7): each row
// below, with host data on the right, gives the verdict, the errors (code, span, message) and the run of its twin with
// `/ 4`, on the core past its gates in four modes; a plan runs to its end and a source without one has an error.
// Warnings, checks and fault spans are not compared.

import assert from "node:assert/strict";
import test from "node:test";

import { writeJson } from "../../src/compiler/javascript/json.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { compiledByLine, compiledErrors, MODES } from "../helpers/type-core-oracles.js";
import type { CompiledByLine, Mode } from "../helpers/type-core-oracles.js";

const GLOBALS = ["hostValue", "other", "flag"];

/** `source` compiled past the gates in `mode` and run with `hostValue` set (`compiledByLine`). */
function byLine(
  source: string,
  hostValue: SerializableRuntimeValue,
  mode: Mode = MODES[0]!,
): CompiledByLine {
  return compiledByLine([{ path: "main.tease", source }], mode, GLOBALS, "past", { hostValue });
}

/** Each row with `D` for the divisor: `hostValue` (4 when run) against the literal `4`. */
const TWINS: readonly {
  readonly name: string;
  readonly source: string;
  readonly plans: boolean;
}[] = [
  // (a store: the place widens as for `/ 4`, so a fraction continues)
  { name: "a store", source: "let n = 2\nn = n / D\nsay n, instant\nexit\n", plans: true },
  // (a whole-number use of the widened place: the twin's compile error, after the store and before it)
  {
    name: "an index after",
    source: "let xs = [10, 20, 30]\nlet n = 2\nn = n / D\nsay xs[n], instant\nexit\n",
    plans: false,
  },
  {
    name: "an index before",
    source: "let xs = [10, 20, 30]\nlet n = 2\nsay xs[n], instant\nn = n / D\nexit\n",
    plans: false,
  },
  // (a left side narrowed to a number, and one narrowed from a nullable type)
  {
    name: "a narrowed left side",
    source:
      "let xs = [10, 20, 30]\nlet x = other\nif x is number {\n  let n = 2\n  n = x / D\n  say xs[n], instant\n}\nexit\n",
    plans: false,
  },
  {
    name: "a left side without null",
    source:
      "let xs = [10, 20, 30]\nlet x: number? = 2\nif flag { x = null }\nif x is not null {\n  let n = 2\n  n = x / D\n  say xs[n], instant\n}\nexit\n",
    plans: false,
  },
];

/** In four modes, a source's errors (`compiledErrors`) and, for a row that plans, its run (`byLine`). */
function answered(
  source: string,
  plans: boolean,
): { errors: string[]; run: readonly string[] | null }[] {
  return MODES.map((mode) => ({
    errors: compiledErrors([{ path: "main.tease", source }], mode, GLOBALS, "past"),
    run: plans ? byLine(source, 4, mode).run : null,
  }));
}

test("a division whose left side is a number gives its twin's verdict and errors with a known divisor (#3477)", () => {
  for (const { name, source, plans } of TWINS) {
    const [host, known] = [source.replaceAll("D", "hostValue"), source.replaceAll("D", "4")];
    const answer = answered(host, plans);
    const shown = `${name}: ${writeJson(answer[0])}`;
    assert.deepEqual(answer, answered(known, plans), name);
    for (const each of answer) assert.deepEqual(each, answer[0], `${name}: the four modes agree`);
    // (a plan runs to its end; a source without one has its compile error, which leaves no plan)
    const { errors, run } = answer[0]!;
    assert.ok(plans ? run?.at(-1) === "halted" : errors.length > 0, shown);
  }
});

test("its right side's own checks stay: text or zero stops the script at the `/` (#3477)", () => {
  const source = "let n = 2\nn = n / hostValue\nsay n, instant\nexit\n";
  const { diagnostics, run } = byLine(source, 4);
  assert.deepEqual(diagnostics, ["main.tease:2 warning TSV043"]);
  assert.deepEqual(run, ["say 0.5", "halted"]);
  assert.deepEqual(byLine(source, "no").run, ["TSR027 at line 2", "failed"]);
  assert.deepEqual(byLine(source, 0).run, ["TSR036 at line 2", "failed"]);
});

test("a division whose left side is not known to be a number, and other operators, keep the store's check (#3477)", () => {
  for (const [source, value] of [
    ["let n = 2\nn = hostValue / 4\nsay n, instant\nexit\n", 2],
    ["let n = 2\nn = n * hostValue\nsay n, instant\nexit\n", 0.75],
    ["let n = 2\nn = n % hostValue\nsay n, instant\nexit\n", 0.75],
  ] as const)
    assert.deepEqual(byLine(source, value).run, ["TSR058 at line 2", "failed"], source);
});

test("the quotient keeps the operand it stands for: an outer operation groups its kinds by it (#3477)", () => {
  // (the outer multiplication's warnings past the gates, one per group of kinds: three for two host values, one for
  // the same host value twice)
  for (const [source, line, count] of [
    [
      "let xs = [10, 20, 30]\nlet n = 2\nn = (n / hostValue) * other\nsay xs[n], instant\nexit\n",
      3,
      3,
    ],
    [
      "let xs = [10, 20, 30]\nlet h = hostValue\nlet n = 2\nn = (n / h) * h\nsay xs[n], instant\nexit\n",
      4,
      1,
    ],
  ] as const)
    assert.deepEqual(
      byLine(source, 4).diagnostics.filter((each) => each.endsWith(" TSV041")),
      Array<string>(count).fill(`main.tease:${line} warning TSV041`),
      source,
    );
});

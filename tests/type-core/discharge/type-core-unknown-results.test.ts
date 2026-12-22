// A function's result without a written type, reached by a returned value of unknown type or by one that depends on a
// parameter without a type (ADR 0021 rule 1.5; V30 §11): the return owes nothing at the result, the known returns still
// agree, and a caller's use or written destination keeps its own warning and check. Host values of four kinds pass
// through an unwritten result; a written destination fails what does not fit it.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { skipping } from "../../helpers/core-refusals.js";
import {
  OPTIONS,
  at,
  candidatePlan,
  decision,
  failed,
  halted,
  ran,
  runWith,
} from "../../helpers/type-core/type-core-discharge-runtime-setup.js";

const test = skipping(baseTest, import.meta.url);

/** Host values of four kinds, and what `say` shows of each (V30 §16). */
const HOSTS: readonly (readonly [SerializableRuntimeValue, string])[] = [
  [2, "2"],
  [2.5, "2.5"],
  ["word", "word"],
  [null, "null"],
];

/** The candidate route plans `source`, and its plan with each host value says that value and ends. */
function passesThrough(source: string): void {
  const plan = candidatePlan(source);
  for (const [host, shown] of HOSTS)
    assert.deepEqual(ran(runWith(plan, host)), halted([shown]), `${source} with ${shown}`);
}

/**
 * Whether the core's decision has a diagnostic or a check of a kind at `site`; external data's own boundary, which
 * validates it against `unknown` wherever it goes, is no check of a kind.
 */
function owesAt(source: string, site: string): boolean {
  const { diagnostics, checks } = decision(source);
  return [...diagnostics, ...checks].some(
    (entry) => entry.endsWith(`@${site}`) && !entry.includes("[unknown] boundary"),
  );
}

/** The site of the value `return` returns, where its text is `value`. */
function returned(source: string, value: string): string {
  const start = source.indexOf(`return ${value}\n`) + "return ".length;
  return `${start}:${start + value.length}`;
}

const FETCH =
  "function fetch(flag) {\n    if flag {\n        return 1\n    }\n    return hostValue\n}\n";

test('"A returned value of unknown type makes the result unknown": the return owes nothing at the result, in either order of the returns, and through a copy, a fallback or a load', () => {
  for (const [source, value] of [
    [`${FETCH}say fetch(false)\nexit\n`, "hostValue"],
    [
      "function fetch(flag) {\n    if flag {\n        return hostValue\n    }\n    return 1\n}\nsay fetch(true)\nexit\n",
      "hostValue",
    ],
    [
      "function fetch(flag) {\n    let copy = hostValue\n    if flag {\n        return 1\n    }\n    return copy\n}\nsay fetch(false)\nexit\n",
      "copy",
    ],
    [
      "function fetch(flag) {\n    if flag {\n        return 1\n    }\n    return hostValue otherwise 2\n}\nsay fetch(false)\nexit\n",
      "hostValue otherwise 2",
    ],
    [
      'function fetch(flag) {\n    if flag {\n        return 1\n    }\n    return load("count", default: hostValue)\n}\nsay fetch(false)\nexit\n',
      'load("count", default: hostValue)',
    ],
  ] as const) {
    assert.ok(!owesAt(source, returned(source, value)), source);
    if (value === "hostValue") passesThrough(source);
  }
});

test("\"A returned value of unknown type makes the result unknown\": a caller's written destination keeps its check, a caller's operation its warning", () => {
  const written = `${FETCH}let n: integer = fetch(false)\nsay n\nexit\n`;
  assert.ok(owesAt(written, at(written, "fetch(false)")), written);
  const plan = candidatePlan(written);
  assert.deepEqual(ran(runWith(plan, 2)), halted(["2"]));
  for (const host of [2.5, "word", null])
    assert.deepEqual(
      ran(runWith(plan, host)),
      failed(`TSR058@${at(written, "fetch(false)")}`),
      JSON.stringify(host),
    );
  const used = `${FETCH}let n = fetch(false)\nsay n + 1\nexit\n`;
  const operand = used.indexOf("n + 1");
  assert.ok(owesAt(used, `${operand}:${operand + 1}`), used);
});

test('"A returned value of unknown type makes the result unknown": an operation over host data is no such value, and its return keeps its check, also through a copy, a member or a fallback', () => {
  // (`return 1 - hostValue` beside `return 1` keeps the result `integer` with its return checked, #2727; through a
  // copy, a member or a fallback `main` owes no result check for it either, so only the direct return is held)
  for (const operation of ["-hostValue", "hostValue + hostValue", "1 - hostValue"])
    for (const [before, value] of [
      ["", operation],
      ...(operation === "1 - hostValue"
        ? []
        : [
            [`let copy = ${operation}\n    let alias = copy\n`, "alias"],
            [`let box = {a: ${operation}}\n`, "box.a"],
            ["", `(${operation}) otherwise 2`],
          ]),
    ]) {
      const source = `function fetch(flag) {\n    ${before}    if flag {\n        return 1\n    }\n    return ${value}\n}\nsay fetch(false)\nexit\n`;
      assert.ok(
        decision(source).checks.some((check) =>
          check.startsWith("copy-type fetch.result [integer]"),
        ),
        source,
      );
    }
});

test('"the known returned values must still agree": two known returns of other types stay an error beside an unknown one, and beside a written or reassigned parameter\'s', () => {
  for (const [source, wrong] of [
    [
      "function fetch(flag, other) {\n    if flag {\n        return 1\n    }\n    if other {\n        return hostValue\n    }\n" +
        '    return "word"\n}\nsay fetch(true, false)\nexit\n',
      '"word"',
    ],
    // (another function's known result is a known return, though it comes through a call; the later one errs)
    [
      'function one(x) {\n    return 1\n}\nfunction fetch(flag) {\n    if flag {\n        return "word"\n    }\n    return one(0)\n}\n' +
        "say fetch(true)\nexit\n",
      "one(0)",
    ],
    // (a parameter with a written type that leaves its parts open, and one a type test narrowed: their kinds are known)
    [
      "function fetch(flag, x: list) {\n    if flag {\n        return 1\n    }\n    return x\n}\nsay fetch(false, [2])\nexit\n",
      "x",
    ],
    [
      'function fetch(flag, x) {\n    if flag {\n        return 1\n    }\n    if x is string {\n        return x\n    }\n    return 2\n}\nsay fetch(false, "word")\nexit\n',
      "x",
    ],
    // (a parameter the body stores into returns what the body stored, whatever its calls pass)
    [
      'function fetch(flag, x) {\n    x = 0\n    if flag {\n        return "word"\n    }\n    return x\n}\nsay fetch(false, 2)\nexit\n',
      "x",
    ],
    [
      'function fetch(flag, x) {\n    x = toInteger(x, default: 0)\n    if flag {\n        return "word"\n    }\n    return x\n}\n' +
        "say fetch(false, 2)\nexit\n",
      "x",
    ],
  ] as const)
    assert.ok(
      decision(source).diagnostics.some(
        (entry) =>
          entry.startsWith("compile-error") && entry.endsWith(`@${returned(source, wrong)}`),
      ),
      source,
    );
});

test('"A returned value that depends on a parameter without a type follows each call": it owes nothing at the result, in either order of the returns', () => {
  for (const source of [
    'function pick(flag, x) {\n    if flag {\n        return 1\n    }\n    return x\n}\nsay pick(false, 2)\nsay pick(false, "word")\nexit\n',
    'function pick(flag, x) {\n    if flag {\n        return x\n    }\n    return 1\n}\nsay pick(true, "word")\nsay pick(false, 2)\nexit\n',
  ])
    assert.ok(!owesAt(source, returned(source, "x")), source);
});

test('"A returned value that depends on a parameter without a type follows each call": no warning says a call that passes a number may give text', () => {
  // (the calls' offers joined say `pick(false, 2)` may be text; no call that passes 2 gives text, so nothing may say so,
  // whether the route refuses the program or types each call)
  const source =
    "function pick(flag, x) {\n    if flag {\n        return 1\n    }\n    return x\n}\nrepeat pick(false, 2) {\n}\n" +
    'say pick(false, "word")\nexit\n';
  let published: readonly { readonly message: string }[] = [];
  try {
    published = compileSourceWithBackend(source, OPTIONS, CORE_BACKEND).diagnostics;
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
  }
  assert.deepEqual(
    published.filter(
      (diagnostic) =>
        diagnostic.message.includes("'pick(false, 2)'") && diagnostic.message.includes("text"),
    ),
    [],
  );
});

// A kind only host data can give, through an operator over it (`Item.extOnly`): beside the program's own kinds it
// decides, widens and settles nothing (#2727, ADR 0021 1.1 and 1.7).

import assert from "node:assert/strict";
import test from "node:test";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { CoreProgram } from "../../src/type-inference/core/program.js";
import { compactAnalysis, coreRequest } from "../helpers/type-core-analysis.js";
import { inMode, MODES } from "../helpers/type-core-oracles.js";

/** In four modes, the type a binding's place is admitted with: its kinds, sorted, and how it was decided. */
function admitted(source: string, name: string): string[] {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  const place = new CoreProgram(request).places.find(
    (each) => each.kind.kind === "binding" && each.kind.name === name,
  )!.id;
  return MODES.map((mode) =>
    inMode(mode, () => {
      const found = analyseCore(request).place(place, []).admitted;
      return found.by === "decided" ? `decided ${[...found.kinds].sort().join("|")}` : found.by;
    }),
  ).filter((each, index, all) => all.indexOf(each) === index);
}

test("a number only host data gives through an operator does not widen a place a whole number decides (#2727)", () => {
  for (const [source, type] of [
    // (the program's own whole number decides; the operation's number is host data's, checked where it is stored)
    ["let n = 1\nn = n - hostValue\nexit\n", "decided integer"],
    ["let n = 1\nn -= hostValue\nexit\n", "decided integer"],
    ["let n = 1\nn = hostValue / n\nexit\n", "decided integer"],
    // (a division whose left side is a number is the program's own number whatever its right side, here one an
    // operation over host data gives, #3477)
    ["let n = 1\nn = n / (hostValue - 2)\nexit\n", "decided number"],
    // (a number of the program's own widens it, ADR 0021 1.1)
    ["let n = 1\nn = 2.5\nn = n - hostValue\nexit\n", "decided number"],
    // (no kind of the program's own: the operation's kinds stand)
    ["let m = 1 - hostValue\nexit\n", "decided integer|number"],
    ['let s = "a"\ns = s + hostValue\nexit\n', "decided string"],
  ] as const)
    assert.deepEqual(admitted(source, source.slice(4, 5)), [type], source);
});

/**
 * In four modes, the analysis's outcome and its checks of a store's place, each `target<against>` (none of the host value
 * or of a call's result).
 */
function storeChecks(source: string): string[] {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  return MODES.map((mode) =>
    inMode(mode, () => {
      const record = compactAnalysis(request);
      const checks = record.checks
        .filter(
          (check) =>
            check.kind === "copy-type" &&
            check.target !== "hostValue" &&
            !check.target.includes("("),
        )
        .map((check) => `${check.target}<${check.against.join("|")}`);
      return [record.outcome, ...new Set(checks)].join(" ");
    }),
  ).filter((each, index, all) => all.indexOf(each) === index);
}

test("a store of such a number into a place a whole number decides owes its check there (#2727)", () => {
  const CHECKED = "warning-runtime-check";
  for (const [source, checked] of [
    ["let n = 1\nn = n - hostValue\nexit\n", `${CHECKED} n<integer`],
    ["let n = 1\nn -= hostValue\nexit\n", `${CHECKED} n<integer`],
    ["let o = {a: 1}\no.a = o.a - hostValue\nexit\n", `${CHECKED} o.a<integer`],
    ["let xs = [1]\nxs[0] = xs[0] - hostValue\nexit\n", `${CHECKED} xs.element<integer`],
    // (a division whose left side is a number widens the place and owes no check there, #3477)
    ["let n = 1\nn = n / hostValue\nexit\n", CHECKED],
    // (no contribution decides a fallback's place: it is published with every kind it holds, as today's checker
    // takes it, and only the host value it starts with is checked)
    ["let n = hostValue otherwise 1\nn = 1 - hostValue\nexit\n", `${CHECKED} n<integer|number`],
    // (a kind the program's type test keeps is its own: nothing to check, as today's checker)
    ["let n = 1\nlet k = n - hostValue\nif k is number {\n  n = k\n}\nexit\n", CHECKED],
    ["let o = {a: 1}\nlet k = 1 / hostValue\nif k is number {\n  o.a = k\n}\nexit\n", CHECKED],
    // (a proof in a collection, and one a copy forwards: the copies keep today's answer)
    ["let n = [1]\nlet k = [1 / hostValue]\nif k is list[number] {\n  n = k\n}\nexit\n", CHECKED],
    [
      "let b = 1\nlet k = 1 / hostValue\nif k is number {\n  b = k\n}\nlet n = 1\nn = b\nexit\n",
      CHECKED,
    ],
    // (an operation over such a proof or copy is no host data's own: today's answer)
    [
      "let b = 1\nlet k = 1 / hostValue\nif k is number {\n  b = k\n}\nlet n = 1\nn = b + 0\nexit\n",
      CHECKED,
    ],
    [
      "let n = [1]\nlet k = [1 / hostValue]\nif k is list[number] {\n  n = k + []\n}\nexit\n",
      CHECKED,
    ],
    [
      "let n = 1\nlet k = [1 / (hostValue + 2)]\nif k is list[number] {\n  n = k.removeAt(hostValue)\n}\nexit\n",
      CHECKED,
    ],
    // (so a place written `integer` checks what it copies from it)
    [
      "let n = 1\nlet k = 1 / hostValue\nif k is number {\n  n = k\n}\nlet m: integer = n\nexit\n",
      `${CHECKED} m<integer`,
    ],
    // (every kind the operation gives fits a number: nothing to check)
    ["let n = 0.5\nn = n - hostValue\nexit\n", CHECKED],
  ] as const)
    assert.deepEqual(storeChecks(source), [checked], source);
});

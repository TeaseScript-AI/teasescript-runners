import assert from "node:assert/strict";
import test from "node:test";

import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { candidate, insideSlice } from "../../helpers/type-core/type-core-candidate-setup.js";

// #5796, V30 §4 "Arithmetic operators": TSV050 at a step the source alone proves has no result, wherever it stands,
// a warning where it cannot run (ADR 0021 rule 1.11); a step whose proof would need a name's value, its first value or
// a function's, plans and fails when it runs (109019).

const DYNAMIC = "function dynamic(value) {\n  return value\n}\n";

test("a step the source alone proves has no result gives TSV050, a warning where no run reaches it (#5796)", () => {
  for (const [source, codes] of [
    ['say "${5 % (2 - 2)}"\nexit\n', ["error TSV050"]],
    ["global g = 1 / 0\nexit\n", ["error TSV050"]],
    ['let b = false and 1 / 0 == 0\nsay "${b}"\nexit\n', ["warning TSV050"]],
    // (an untyped function's result too)
    ['function f {\n  return 9 / 0\n}\nsay "${f()}"\nexit\n', ["error TSV050"]],
    // (a guard the name's value never passes)
    [
      'let total = 12\nlet divisor = 0\nif divisor != 0 {\n  say "${total / divisor}"\n}\nexit\n',
      [],
    ],
    // (a `fromJson` a run may replace by its default is no known value: here 3, not 0.5 floored to 0)
    ['say 12 / floor(fromJson("0.5", default: 3))\nexit\n', []],
  ] as const) {
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result, null, source);
    if (!codes.some((code) => code.startsWith("error")))
      assert.notEqual(result!.plan ?? null, null, source);
    assert.deepEqual(
      result!.diagnostics.filter((d) => d.code === "TSV050").map((d) => `${d.severity} ${d.code}`),
      codes,
      source,
    );
  }
});

test("a step whose proof needs a name's value, its first value or a function's, plans and stops when it runs (#5796)", () => {
  for (const zero of ["2 - 2", "dynamic(0)"]) {
    const source = `${DYNAMIC}say "before"\nlet zero = ${zero}\nsay "\${1 / zero}"\nexit\n`;
    const result = insideSlice(() => candidate(source));
    assert.deepEqual(result?.diagnostics ?? null, [], source);
    const { events } = firstStop(result!.plan!, {});
    assert.deepEqual(saidTexts(events), ["before"], source);
    const failure = events.find((event) => event.kind === "runtimeFailure");
    assert.equal(failure?.kind === "runtimeFailure" ? failure.code : null, "TSR036", source);
  }
});

test("the checks after the step's own leave a value unknown where its walk spends the known-value work (#5796)", () => {
  // (the look's case on 107155: the counts use up the work, so `scoreX` stays unknown at `chance` and plans, as at the
  // base; the branch never runs)
  const source =
    'function keepIt(valX) { return valX }\nfunction sideCall(qq) { return qq }\nsay sideCall(9), instant\nsay sideCall("ready"), instant\nlet zz = "x".repeat(2000000)\nlet scoreX = keepIt(zz.count("x"))\nif scoreX <= 100 { say chance(scoreX) }\nsay zz.count("a") + zz.count("b") + zz.count("c"), instant\nexit\n';
  const result = insideSlice(() => candidate(source));
  assert.notEqual(result?.plan ?? null, null);
});

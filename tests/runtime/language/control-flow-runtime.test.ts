import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { compileValidPlan as plan } from "../../helpers/compile-valid-plan.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A host function that gives back its argument, so `pick(...)` gives a value that comes from the host.
const HOST = { pick: (call: RuntimeCapabilityCall) => call.positional[0]! };

test("executes exclusive and inclusive integer ranges", () => {
  assert.deepEqual(said(runSource("for value in 1..4 { say value }\nexit")), ["1", "2", "3"]);
  assert.deepEqual(said(runSource("for value in 1..=4 { say value }\nexit")), ["1", "2", "3", "4"]);
});

test("a range that contains no numbers runs its loop no time, with a warning when both bounds are numbers", () => {
  for (const [range, message] of [
    [
      "4..1",
      "This range contains no numbers, so the loop never runs: a range never counts down. Write '1..4' to count up.",
    ],
    [
      "(-1..=-3)",
      "This range contains no numbers, so the loop never runs: a range never counts down. Write '-3..=-1' to count up.",
    ],
    [
      "5..5",
      "This range contains no numbers, so the loop never runs: '5..5' excludes its end. Write '5..=5' for the single number 5.",
    ],
  ]) {
    const source = `for value in ${range} { say value }\nsay "after"\nexit`;
    assert.deepEqual(
      compileSource(source).diagnostics.map((diagnostic) => [
        diagnostic.severity,
        diagnostic.code,
        diagnostic.message,
        source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
      ]),
      [["warning", "TSV046", message, range]],
    );
    assert.deepEqual(playValid(source, { warnings: ["TSV046"] }).said, ["after"]);
  }
  // A computed bound, a variable, or a global gets no range warning, even where the compiler knows its value, and a
  // range kept in a variable one where it is written. A loop over a constant expression such as `(2 + 2)..=1` still
  // never runs its body, which is reported as code that never runs.
  assert.deepEqual(
    said(
      runSource(
        [
          "let high = 4",
          "global top = 5",
          "let count = 0",
          "let reversed = 4..1",
          "for value in high..1 { say value }",
          "for value in top..top { say value }",
          "for value in (2 + 2)..=1 { say value }",
          "for value in 0..count { say value }",
          "for value in reversed { say value }",
          "for value in 2..=2 { say value }",
          "exit",
        ].join("\n"),
        1,
        ["TSV046", "TSV065"],
      ),
    ),
    ["2"],
  );
});

test("iterates lists and sets in order and performs zero iterations", () => {
  const result = runSource(
    [
      'for item in ["a", "b"] { say item }',
      'for item in set["b", "a", "b"] { say item }',
      'repeat 0 { say "never" }',
      "exit",
    ].join("\n"),
    1,
    ["TSV065"],
  );

  assert.deepEqual(said(result), ["a", "b", "b", "a"]);
});

test("supports nested loops, repeat, break, continue, and lexical variables", () => {
  const result = runSource(
    [
      "repeat 2 {",
      "  for value in 1..=4 {",
      "    if value == 2 { continue }",
      "    if value == 4 { break }",
      "    say value",
      "  }",
      "}",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(said(result), ["1", "3", "1", "3"]);
});

test("resolves variables in many-binding frames as they grow, from functions, and after resume", async () => {
  const result = await playContinued(
    [
      "let first = 1",
      ...Array.from({ length: 40 }, (_, index) => `let unrelated${index} = ${index}`),
      "say first + unrelated39",
      // Declared after the root frame was already read.
      "let late = 2",
      "late += first",
      "wait 1 s",
      "function sumLocals {",
      ...Array.from({ length: 20 }, (_, index) => `  let local${index} = ${index}`),
      "  return local19 + late",
      "}",
      "say sumLocals()",
      "say sumLocals()",
      "say late",
      "exit",
    ].join("\n"),
    { scenarioName: "many-binding frames" },
  );
  assert.deepEqual(
    result.events.filter((event) => event.kind === "say").map((event) => event.text),
    ["40", "22", "22", "3"],
  );
});

test("executes while and else-if deterministically", () => {
  const result = runSource(
    [
      "let count = 0",
      "while count < 2 { count = count + 1 }",
      'if count == 1 { say "one" } else if count == 2 { say "two" } else { say "other" }',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(said(result), ["two"]);
});

test("uses one deterministic RNG for random, chance, and randomInteger", () => {
  const source = [
    "say random()",
    "say chance(50)",
    "say randomInteger(1..=6)",
    "say randomInteger(0..3)",
    "exit",
  ].join("\n");
  const seed = 0x1234_5678;
  const first = runSource(source, seed);
  const second = runSource(source, seed);

  assert.deepEqual(first.events, second.events);
  assert.deepEqual(first.session.inspectState().state.rng, second.session.inspectState().state.rng);
  const [unit, coin, die, index] = said(first);
  assert.ok(Number(unit) >= 0 && Number(unit) < 1, unit);
  assert.ok(coin === "true" || coin === "false", coin);
  assert.ok(["1", "2", "3", "4", "5", "6"].includes(die!), die);
  assert.ok(["0", "1", "2"].includes(index!), index);

  // Each built-in draws from the session RNG; the same seed without a draw keeps the RNG unchanged.
  const undrawn = runSource("let value = 0\nexit", seed).session.inspectState().state.rng;
  for (const call of ["random()", "chance(50)", "randomInteger(1..=6)", "randomInteger(0..3)"]) {
    assert.notDeepEqual(
      runSource(`let value = ${call}\nexit`, seed).session.inspectState().state.rng,
      undrawn,
      call,
    );
  }
});

test("invalid random built-in arguments fail with source-associated errors", () => {
  for (const [source, call, code, message, warnings] of [
    // A percentage the compiler cannot know reaches the runtime; the held tests below cover one it can see.
    [
      "function draw(percent) {\n    return chance(percent)\n}\nsay draw(101)\nexit",
      "chance(percent)",
      "TSR039",
      "chance(...) needs a percentage from 0 through 100, not 101.",
      [],
    ],
    [
      'function draw(percent) {\n    return chance(percent)\n}\nsay draw("50")\nexit',
      "chance(percent)",
      "TSV043",
      null,
      ["TSV078"],
    ],
    // A fractional bound from the host reaches the runtime; a literal one is value-check-forms' compile error.
    [
      "function draw(low) {\n    return randomInteger(low..=3)\n}\nsay draw(pick(1.5))\nexit",
      "randomInteger(low..=3)",
      "TSR045",
      "randomInteger(range) needs a range of whole numbers, but this range is 1.5..=3. Round the bounds with the floor, round or ceil function first.",
      ["TSV010"],
    ],
    // So does an empty range whose bounds the compiler cannot know.
    [
      "function draw(low) {\n    return randomInteger(low..3)\n}\nsay draw(3)\nexit",
      "randomInteger(low..3)",
      "TSR041",
      null,
      [],
    ],
    [
      "function draw(bounds) {\n    return randomInteger(bounds)\n}\nsay draw(pick(6))\nexit",
      "randomInteger(bounds)",
      "TSR040",
      null,
      ["TSV078"],
    ],
  ] as const) {
    const result = playValid(source, { builtins: HOST, warnings });
    const start = source.indexOf(call);
    assert.equal(result.status, "failed", source);
    assert.equal(result.events.at(-1)?.kind, "runtimeFailure", source);
    // The built-in's own code, not a wrapping one.
    assert.equal(result.failure?.code, code, source);
    if (message !== null) assert.equal(result.failure.message, message, source);
    assert.deepEqual(
      [result.failure.span.start.offset, result.failure.span.end.offset],
      [start, start + call.length],
      source,
    );
  }

  // A percentage passed to a function fails when the script runs; the held tests below cover one the compiler can see.
  for (const [percent, value] of [
    ["-1", "-1"],
    ["100 + 1", "101"],
  ]) {
    const expected = `chance(...) needs a percentage from 0 through 100, not ${value}.`;
    const { failure } = playValid(
      `function draw(percent) {\n    return chance(percent)\n}\nsay draw(${percent})\nexit`,
    );
    assert.deepEqual([failure?.code, failure?.message], ["TSR039", expected]);
  }
});

/** `source`'s draw from an empty range: it compiles with `warnings` and stops at `call` when the draw runs (V30 §6). */
function emptyDraw(source: string, call: string, warnings: readonly string[]): void {
  const result = playValid(source, { warnings });
  const start = source.indexOf(call);
  assert.deepEqual(
    [result.failure?.code, result.failure?.span.start.offset, result.failure?.span.end.offset],
    ["TSR041", start, start + call.length],
  );
}

test("a draw from 3..3, whose bounds are written as numbers, warns and stops when it runs", () => {
  emptyDraw("say randomInteger(3..3)\nexit", "randomInteger(3..3)", ["TSV046"]);
});

test("a draw from (2 + 1)..=1, a computed bound, stops when it runs", () => {
  emptyDraw("say randomInteger((2 + 1)..=1)\nexit", "randomInteger((2 + 1)..=1)", []);
});

test("a draw from a range given by name, range: 3..=1, warns and stops when it runs", () => {
  emptyDraw("say randomInteger(range: 3..=1)\nexit", "randomInteger(range: 3..=1)", ["TSV046"]);
});

/** A percentage the compiler can see, also one it computes, fails as the same value fails at runtime. */
function seenPercentage(percent: string, value: string): void {
  const expected = `chance(...) needs a percentage from 0 through 100, not ${value}.`;
  const staticSource = `say chance(${percent})\nexit`;
  assert.deepEqual(
    compileSource(staticSource).diagnostics.map(({ severity, code, message, span }) => [
      `${severity} ${code}`,
      message,
      staticSource.slice(span.start.offset, span.end.offset),
    ]),
    [["error TSV043", expected, percent]],
  );
}

test("chance(-1) is a compile error that names the percentage", () => {
  seenPercentage("-1", "-1");
});

test("chance(101) is a compile error that names the percentage", () => {
  seenPercentage("101", "101");
});

test("chance(100 + 1) is a compile error that names the percentage it computes", () => {
  seenPercentage("100 + 1", "101");
});

test("chance at both ends of the percentage range is certain", () => {
  // Seed 1's first draw, `chance(0)`'s, is about 0.000063; seed 3764646662's second, `chance(100)`'s, is the highest
  // a seed gives, 1 - 2^-32. No seed draws 0.
  for (const seed of [1, 3_764_646_662])
    assert.deepEqual(runSource("say chance(0)\nsay chance(100)\nexit", seed).said, [
      "false",
      "true",
    ]);
});

test("a long setup loop finishes before the first message", () => {
  // Legacy teases such as guessthenumber fill a 10,000-entry table before their first message (#613).
  const setup = runSource(
    [
      "let table = []",
      "let i = 0",
      "while i < 10000 {",
      "    table.add(i % 7 == 0)",
      "    i += 1",
      "}",
      'say "ready"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(said(setup), ["ready"]);
});

test("loop plans are deterministic, JSON-safe, and reject malformed targets", () => {
  const source = [
    "for value in 1..=3 {",
    "  if value == 2 { continue }",
    "  say value",
    "}",
    "exit",
  ].join("\n");
  const first = plan(source);
  const second = plan(source);
  assert.deepEqual(first, second);
  // EVIDENCE: fixture: JSON round-trip preserves the compiler-produced instruction plan shape.
  const parsed = JSON.parse(JSON.stringify(first)) as InstructionPlan;
  assert.deepEqual(parsed, first);
  assert.equal(validateInstructionPlan(parsed).valid, true);
  const control = parsed.instructions.find((instruction) => instruction.kind === "loopControl");
  assert.ok(control?.kind === "loopControl");
  // EVIDENCE: fixture: the loopControl guard above exposes its readonly target for malformed-plan validation.
  (control as { target: number }).target = parsed.instructions.length;
  assert.equal(validateInstructionPlan(parsed).valid, false);
});

test("a save inside every loop kind resumes the loop where it stood", async () => {
  for (const [source, expected] of [
    ['repeat 3 {\n  say "repeat"\n  wait 1 ms\n}\nexit', ["repeat", "repeat", "repeat"]],
    ['for value in ["a", "b", "c"] {\n  say value\n  wait 1 ms\n}\nexit', ["a", "b", "c"]],
    ['for value in set["a", "b", "c"] {\n  say value\n  wait 1 ms\n}\nexit', ["a", "b", "c"]],
    [
      "let value = 0\nwhile value < 3 {\n  value = value + 1\n  say value\n  wait 1 ms\n}\nexit",
      ["1", "2", "3"],
    ],
    [
      "for value in 1..=3 {\n  if value == 2 {\n    wait 1 ms\n    continue\n  }\n  say value\n  wait 1 ms\n}\nexit",
      ["1", "3"],
    ],
  ] as const) {
    const { said } = await playContinued(source, { seed: 9 });
    assert.deepEqual(said, expected, source);
  }
});

test("loop variables deep-copy composite list elements", () => {
  const result = runSource(
    [
      "let source = [[1], [2]]",
      "for item in source { item[0] = 9 }",
      "say source[0][0]",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(said(result), ["1"]);
});

function runSource(source: string, seed = 1, warnings: readonly string[] = []) {
  const result = playValid(source, { seed, warnings });
  // An empty or partial say list is only evidence when the run completed instead of failing early.
  assert.equal(result.status, "halted", source);
  return result;
}

function said(result: { readonly said: readonly string[] }): readonly string[] {
  return result.said;
}

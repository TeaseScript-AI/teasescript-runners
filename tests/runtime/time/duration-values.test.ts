import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { wholeDuration } from "../../../src/duration.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { validateCapturedSerializableValue } from "../../../src/runtime/values/serializable-values.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";
import { fromHost } from "./from-host.js";

const test = skipping(baseTest, import.meta.url);

function sayTexts(source: string): string[] {
  const { failure, said } = playValid(source);
  assert.equal(failure, null, JSON.stringify(failure));
  return said;
}

function diagnostics(source: string): string[] {
  const result = compileSource(source);
  assert.equal(result.plan, null, `${JSON.stringify(source)} must not compile`);
  return result.diagnostics.map((diagnostic) => {
    assert.equal(diagnostic.severity, "error", source);
    return diagnostic.code;
  });
}

function runtimeFailure(source: string): string | undefined {
  return playValid(source).failure?.code;
}

// The compiler follows this identity when its argument has a known type.
const DYNAMIC = "function dynamic(value) {\n  return value\n}\n";

test("duration literals accept short and long elapsed units and convert exactly", () => {
  assert.deepEqual(
    sayTexts(
      [
        'say "${500 ms} ${1 millisecond} ${30 s} ${1 second} ${2 seconds}"',
        'say "${10 min} ${1 minute} ${3 minutes} ${2 h} ${1 hour} ${4 hours}"',
        'say "${90 s} ${1.5 s} ${3725.25 s} ${0 ms} ${-(90 s)}"',
        "exit",
      ].join("\n"),
    ),
    [
      "500 milliseconds 1 millisecond 30 seconds 1 second 2 seconds",
      "10 minutes 1 minute 3 minutes 2 hours 1 hour 4 hours",
      "1 minute 30 seconds 1.5 seconds 1 hour 2 minutes 5.25 seconds 0 seconds -1 minute 30 seconds",
    ],
  );
});

test("interpolation writes duration unit words in full, singular only for exactly 1 or -1 (ADR 0026)", () => {
  assert.deepEqual(
    sayTexts(
      [
        'say "${2 days + 6 h} | ${2 weeks} | ${90 min} | ${500 ms}"',
        'say "${1 day} | ${1 h} | ${1.5 s} | ${-(1 s)} | ${0.5 ms}"',
        'say "${1 calendar day - 2 h} | ${0 calendar days} | ${1 calendar month + 16 calendar days} | ${-(1 calendar day)}"',
        "exit",
      ].join("\n"),
    ),
    [
      "2 days 6 hours | 14 days | 1 hour 30 minutes | 500 milliseconds",
      "1 day | 1 hour | 1.5 seconds | -1 second | 1 millisecond",
      "1 calendar day -2 hours | 0 calendar days | 1 calendar month 16 calendar days | -1 calendar day",
    ],
  );
});

test("duration arithmetic and cross-unit comparisons follow V30 section 35", () => {
  assert.deepEqual(
    sayTexts(
      // A known duration and a known number are never equal, which the compiler warns about (ADR 0021 rule 4.5).
      DYNAMIC +
        [
          'say "${90 seconds > 1 minute} ${90 s == 1.5 min} ${60 min == 1 h} ${59 s >= 1 min}"',
          'say "${1 min + 30 s} ${1 min - 90 s} ${2 * 30 s} ${30 s * 3} ${1 h / 4}"',
          'say "${1 h / 30 min} ${[5 s].random} ${10 s != dynamic(10)} ${10 s == dynamic(10000)}"',
          "exit",
        ].join("\n"),
    ),
    [
      "true true true false",
      "1 minute 30 seconds -30 seconds 1 minute 1 minute 30 seconds 15 minutes",
      "2 5 seconds true false",
    ],
  );
});

test("mixing plain numbers with durations fails instead of guessing a unit", () => {
  const arithmetic = "Add or subtract two durations, or multiply or divide a duration by a number.";
  for (const [declaration, expression, message] of [
    [
      "let n = 1",
      "1 s + n",
      `'+' cannot combine a duration (1 second) and the number 1. ${arithmetic}`,
    ],
    [
      "let n = 1",
      "n - 1 s",
      `'-' cannot combine the number 1 and a duration (1 second). ${arithmetic}`,
    ],
    [
      "let n = 2",
      "n / 1 s",
      `'/' cannot combine the number 2 and a duration (1 second). ${arithmetic}`,
    ],
    [
      "let n = 2",
      "1 s < n",
      "'<' cannot compare a duration (1 second) with the number 2. Use a duration on both sides.",
    ],
    [
      "let d = 1 s",
      "d * d",
      `'*' cannot combine a duration (1 second) and a duration (1 second). ${arithmetic}`,
    ],
  ] as const) {
    const source = `${declaration}\nsay "\${${expression}}"\nexit`;
    // #6416: duration and number combinations currently give TSV043.
    assert.deepEqual(diagnostics(source), ["TSV043"], source);
    const dynamic = `${declaration.replace(/= (.*)$/, "= dynamic($1)")}\nsay "\${${expression}}"\nexit`;
    const { failure } = playValid(
      dynamic,
      // #6398: both operands of d * d warn about the same host value.
      fromHost(expression === "d * d" ? ["TSV043", "TSV042", "TSV043"] : ["TSV043"]),
    );
    assert.deepEqual([failure?.code, failure?.message], ["TSR009", message], dynamic);
  }
  // `%` takes no duration whatever the other operand is, so the compiler rejects it also beside a call.
  for (const declaration of ["let n = 2", `${DYNAMIC}let n = dynamic(2)`])
    assert.deepEqual(
      diagnostics(`${declaration}\nsay "\${1 s % n}"\nexit`),
      ["TSV043"],
      declaration,
    );
  // #6416: the same code applies with literal operands.
  for (const source of [
    'say "${1 s + 1}"',
    "wait 1 + 2 ms",
    'say "${2 < 1 min}"',
    'say "${1 / 1 s}"',
    'say "${-1 + 1 s}"',
  ]) {
    assert.deepEqual(diagnostics(source), ["TSV043"], source);
  }
  assert.equal(playValid("wait (1 + 2) ms\nexit").session.view().foregroundAction?.kind, "delay");
  assert.deepEqual(sayTexts('say "${2 * 1 s} ${1 s * 2} ${1 s / 2} ${-(1 s) * 2}"\nexit'), [
    "2 seconds 2 seconds 500 milliseconds -2 seconds",
  ]);
});

test("dividing one zero duration by another fails at runtime", () => {
  // #6398: both operands of d / d warn about the same host value.
  assert.equal(
    playValid(
      'let d = dynamic(0 s)\nsay "${d / d}"\nexit',
      fromHost(["TSV043", "TSV042", "TSV043"]),
    ).failure?.code,
    "TSR036",
  );
});

test("dividing a duration by zero fails at runtime", () => {
  assert.equal(
    playValid('let n = dynamic(0)\nsay "${1 s / n}"\nexit', fromHost(["TSV043"])).failure?.code,
    "TSR036",
  );
});

test("wait never measures a calendar duration; doubled units and overflow are rejected at compile time", () => {
  // A calendar day or month has no fixed number of hours (ADR 0026): a calendar duration that the compiler can see is a
  // compile error located in it, and one it cannot see fails when the wait starts.
  for (const [source, duration] of [
    ["wait 3 calendar days\nexit", "3 calendar days"],
    ["let n = 3\nwait n calendar days", "n calendar days"],
    ["let n = 3\nwait n months", "months"],
    ["wait 2 calendar weeks\nexit", "2 calendar weeks"],
    ["wait 1 h + 1 calendar mo\nexit", "1 h + 1 calendar mo"],
  ] as const) {
    const start = source.indexOf(duration);
    const compiled = compileSource(source);
    assert.equal(compiled.plan, null, source);
    assert.ok(
      compiled.diagnostics.some(
        ({ severity, span }) =>
          severity === "error" &&
          span.start.offset >= start &&
          span.end.offset <= start + duration.length,
      ),
      `${JSON.stringify(source)}: an error must be located in ${JSON.stringify(duration)}`,
    );
  }
  assert.deepEqual(diagnostics("wait 10 s ms"), ["TSP033"]);
  assert.deepEqual(diagnostics("let a = 1e306 h"), ["TSC001"]);
});

test("a wait rejects a calendar duration at runtime", () => {
  assert.equal(
    playValid("let a = dynamic(1 calendar mo)\nwait a\nexit", fromHost(["TSV078"])).failure?.code,
    "TSR065",
  );
});

test("a unit only binds to a number on the same line", () => {
  const plan = compileValidPlan("let s = 1\nlet a = 2\ns = a\nexit");
  assert.equal(validateInstructionPlan(plan).valid, true);
  // `min` is a protected built-in (V30 §13), so the unit name used as a variable is `ms`.
  assert.deepEqual(sayTexts('let ms = 3\nsay "${ms} ${2 ms}"\nexit'), ["3 2 milliseconds"]);
});

test("wait accepts duration values and keeps its trailing unit form", () => {
  for (const [source, deadline] of [
    ["wait 250 ms\nexit", 250],
    ["wait 2 min\nexit", 120_000],
    ["let d = 1.5 s\nwait d\nexit", 1_500],
    ["let n = 3\nwait n ms\nexit", 3],
    ["wait 2 s\nexit", 2_000],
    // A day is exactly 24 hours (ADR 0026). Held in a variable, it gets no TSV061 warning.
    ["let day = 1 day\nwait day\nexit", 86_400_000],
  ] as const) {
    const { status, session } = playValid(source);
    assert.equal(status, "waiting", source);
    const delay = session.view().foregroundAction;
    assert.equal(delay?.kind, "delay");
    assert.equal(delay?.kind === "delay" && delay.deadlineMs, deadline, source);
  }
  assert.deepEqual(diagnostics("wait -(1 s)\nexit"), ["TSV011"]);
  assert.equal(
    playValid("wait d\nexit", { globals: { d: wholeDuration(-1000) }, warnings: ["TSV078"] })
      .failure?.code,
    "TSR050",
  );
});

test("wait rejects a dynamic duration with a trailing unit", () => {
  assert.equal(
    playValid("let d = dynamic(1 s)\nwait d ms\nexit", fromHost(["TSV078"])).failure?.code,
    "TSR027",
  );
});

test("wait rejects a known duration with a trailing unit", () => {
  assert.deepEqual(diagnostics("let d = 1 s\nwait d ms\nexit"), ["TSV043"]);
});

test("duration values persist through a save and reject malformed data", async () => {
  const { session, restore } = await freshPlay('let d = 90 s\nwait 1 s\nsay "${d}"\nexit');
  session.run();
  const restored = restore(session.exportSave());
  restored.observeTime(1_000, []);
  const resumed = restored.run();
  assert.equal(restored.view().status, "halted");
  assert.deepEqual(
    resumed.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["1 minute 30 seconds"],
  );
  assert.equal(
    validateCapturedSerializableValue({ kind: "duration", milliseconds: Number.NaN }) === null,
    false,
  );
  assert.equal(
    validateCapturedSerializableValue({ kind: "duration", milliseconds: "1" }) === null,
    false,
  );
  assert.equal(
    validateCapturedSerializableValue({ kind: "duration", milliseconds: 1, unit: "s" }) === null,
    false,
  );
  assert.equal(validateCapturedSerializableValue({ kind: "duration", milliseconds: -5 }), null);
});

test("+= and -= apply to variables, properties, and indexes with one target evaluation", () => {
  assert.deepEqual(
    sayTexts(
      [
        "let x: number = 1",
        "x += 2",
        "x -= 0.5",
        "let o = { a: 1 }",
        "o.a += 10",
        "let l = [1, 2]",
        "let i = 0",
        "function next {",
        "  i += 1",
        "  return i",
        "}",
        "l[next()] += 5",
        "let d = 1 min",
        "d -= 15 s",
        'say "${x} ${o.a} ${l[1]} ${i} ${d}"',
        "exit",
      ].join("\n"),
    ),
    ["2.5 11 7 1 45 seconds"],
  );
});

test("compound assignment reads the target before an instruction-emitting operand runs", () => {
  assert.deepEqual(
    sayTexts(
      [
        "let x = 1",
        "function bump {",
        "  x = 100",
        "  return 1",
        "}",
        "x += bump()",
        'say "${x}"',
        "exit",
      ].join("\n"),
    ),
    ["2"],
  );
  assert.deepEqual(diagnostics("let x = 1\nx += true\nexit"), ["TSV043"]);
  assert.deepEqual(diagnostics("y += 1"), ["TSV003"]);
});

test("compound assignment rejects a boolean from storage at runtime", () => {
  assert.equal(
    runtimeFailure('let flag = load "fl" + "ag", default: true\nlet x = 1\nx += flag\nexit'),
    "TSR027",
  );
});

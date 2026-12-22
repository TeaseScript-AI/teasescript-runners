import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function said(source: string): string[] {
  const result = playValid(source);
  assert.equal(result.failure, null, source);
  return result.said;
}

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

// A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host.
const HOST = { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! } };

test("min and max pick from two or more numbers or durations", () => {
  assert.deepEqual(
    said(
      [
        "let punishments = 30",
        "let level = 12",
        'say "${min(20, 5 + punishments)} ${max(1, min(level, 10))} ${max(2, 2.5)} ${min(3, -1, 7, 0)}"',
        'say "${max(1 min, 90 s)} ${min(1 min, 90 s, 45 s)} ${min(-0, 0)}"',
        "exit",
      ].join("\n"),
    ),
    ["20 10 2.5 -1", "1 minute 30 seconds 45 seconds 0"],
  );
});

test("min and max of integers are integers, otherwise numbers, and of durations durations", () => {
  assert.deepEqual(
    diagnostics(
      [
        "let whole: integer = max(1, min(4, 10))",
        "let fraction: number = min(1, 2.5)",
        "let pause: duration = max(1 s, 2 s)",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(diagnostics("let whole: integer = max(1, 2.5)\nexit"), [
    [
      "TSV041",
      "'whole' is declared as a whole number (integer), so it cannot take a number. Round the number with the floor, round or ceil function first.",
      "max(1, 2.5)",
    ],
  ]);
});

test("misuse the compiler can see is a compile error", () => {
  const cases: [string, string, string, string][] = [
    [
      "say min(1)\nexit",
      "TSV020",
      "min() takes 2 or more arguments, or one list, received 1.",
      "min(1)",
    ],
    [
      "say max(1, 2 s)\nexit",
      "TSV043",
      "max(...) needs values of one kind, but this is a duration and an earlier one is a number.",
      "2 s",
    ],
    [
      'say min(1, "2")\nexit',
      "TSV043",
      "min(...) needs numbers, durations, angles, or date and time values, not text (string).",
      '"2"',
    ],
    [
      "say max(null, 1)\nexit",
      "TSV043",
      "max(...) needs numbers, durations, angles, or date and time values, not null.",
      "null",
    ],
    [
      "say min(1, 2, to: 3)\nexit",
      "TSV022",
      "min() takes its arguments without names. Remove 'to:'.",
      "to",
    ],
    [
      "let max = 10",
      "TSV001",
      "Declaration 'max' conflicts with a protected TeaseScript name. Choose another name, such as 'maxValue'.",
      "max",
    ],
  ];
  for (const [source, code, message, text] of cases)
    assert.deepEqual(diagnostics(source), [[code, message, text]], source);
});

test("values the compiler cannot know are checked at runtime", () => {
  const cases: [string, string, string[]][] = [
    [
      "say max(dynamic(1), dynamic(2 s))\nexit",
      "max(...) needs values of one kind: all numbers, all durations, all calendar durations, all angles, or all dates, times, datetimes, or absolute dates and times.",
      ["TSV078", "TSV078"],
    ],
    [
      'say min(dynamic("1"), 2)\nexit',
      "min(...) needs numbers, durations, angles, or date and time values, not text (string).",
      ["TSV078"],
    ],
  ];
  for (const [source, message, warnings] of cases) {
    const result = playValid(source, { ...HOST, warnings });
    assert.deepEqual([result.failure?.code, result.failure?.message], ["TSR059", message], source);
  }
});

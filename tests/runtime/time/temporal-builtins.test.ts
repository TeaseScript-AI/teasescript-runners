import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { CLOCK_FUNCTIONS } from "../../../src/language-facts.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import type { SerializableRuntimeTemporal } from "../../../src/values/value-shapes.js";
import { temporalNow } from "../../../src/runtime/host-data/temporal-captures.js";
import { temporalMethod } from "../../../src/runtime/values/temporal-operations.js";
import { createSourcePosition, createSourceSpan } from "../../../src/source.js";
import {
  CALENDAR_DURATION_PARTS,
  CLOCK_CONTRACTS,
  hasTemporalField,
  hasTemporalMethod,
  TEMPORAL_FIELDS,
  TEMPORAL_KINDS,
  TEMPORAL_METHODS,
  type TemporalKind,
} from "../../../src/temporal-builtins.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { AMSTERDAM, utc } from "../../helpers/runtime/temporal-fixtures.js";
import { skipping } from "../../helpers/core-refusals.js";
import { fromHost } from "./from-host.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The contracts of the built-ins of date and time values (V30 §35) decide what the compiler accepts and what the runtime
 * does: a built-in that a value has gives a value of the contract's type in both, and one that it does not have, or a
 * call with arguments, fails with the same text in both.
 */

// The compiler follows calls to this script identity, unlike the host builtin of the same name.
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

const VALUES: { readonly [Kind in TemporalKind]: string } = {
  date: 'toDate("2024-12-30")',
  time: 'toTime("14:30:15.250")',
  datetime: 'toDateTime("2026-10-25T02:30:00.001")',
  absoluteDateTime: 'toAbsoluteDateTime("2026-10-25T01:30:00Z")',
};

const CALENDAR_DURATION = "14 calendar months + 10 calendar days - 90 min";

function errors(source: string): (readonly [string, string, number])[] {
  return compileSource(source).diagnostics.flatMap((diagnostic) =>
    diagnostic.severity === "error"
      ? [[diagnostic.code, diagnostic.message, diagnostic.span.start.offset] as const]
      : [],
  );
}

/** Runs `source` with a clock at 02:30 on the night that Amsterdam leaves summer time. */
function outcome(
  source: string,
  hostWarnings?: readonly string[],
): { readonly says: string[]; readonly failure: [string, string] | null } {
  const { said, failure } = playValid(`${source}\nexit`, {
    ...(hostWarnings === undefined ? {} : fromHost(hostWarnings)),
    temporalContext: AMSTERDAM,
    wallClockMs: utc("2026-10-25T00:30:00"),
  });
  return { says: said, failure: failure === null ? null : [failure.code, failure.message] };
}

{
  const members = [
    ...Object.entries(TEMPORAL_METHODS).map(([name, { result }]) => ({ name, result, call: "()" })),
    ...Object.entries(TEMPORAL_FIELDS).map(([name, { result }]) => ({ name, result, call: "" })),
  ];
  test("temporal members have their contract's type when compiled and when run", () => {
    for (const kind of TEMPORAL_KINDS)
      for (const { name, result, call } of members) {
        if (!(call === "()" ? hasTemporalMethod(kind, name) : hasTemporalField(kind, name)))
          continue;
        compileValidPlan(`let r: ${result} = ${VALUES[kind]}.${name}${call}\nexit`);
        const source = `${DYNAMIC}let v = dynamic(${VALUES[kind]})\nsay v.${name}${call}`;
        assert.deepEqual(outcome(`${source} is ${result}`).says, ["true"], `${kind} ${name}`);
      }
  });

  test("a member of a date or time value has its contract's receivers and type when compiled and when it runs", () => {
    for (const kind of TEMPORAL_KINDS)
      for (const { name, call } of members) {
        if (call === "()" ? hasTemporalMethod(kind, name) : hasTemporalField(kind, name)) continue;
        const reported = errors(`let v = ${VALUES[kind]}\nsay v.${name}${call}\nexit`);
        assert.equal(reported.length, 1, `${kind} ${name}`);
        const hidden = `let v = dynamic(${VALUES[kind]})\nsay v.${name}${call}`;
        assert.deepEqual(
          outcome(hidden, ["TSV043"]).failure,
          [call === "()" ? "TSR016" : "TSR017", reported[0]![1]],
          `${kind} ${name}`,
        );
      }
  });
}

test("unavailable date and time members warn in an uncalled function and fail on a host value", () => {
  // #6410: one warning per member of the union at each use.
  compileValidPlan(
    "function f(u: date | time) {\n    say u.trim()\n    say u.length\n}\nexit",
    {},
    ["TSV043", "TSV043", "TSV043", "TSV043"],
  );
  assert.deepEqual(outcome(`say dynamic(${VALUES.date}).trim()`, ["TSV043"]).failure, [
    "TSR016",
    "A date has no method 'trim'. Convert the value to text first with the toString function.",
  ]);
  assert.deepEqual(outcome(`say dynamic(${VALUES.date}).length`, ["TSV043"]).failure, [
    "TSR017",
    "A date has no property 'length'. Convert the value to text first with the toString function.",
  ]);
  // A field of a local value names the conversion of an absolute date and time, as the source writes it.
  assert.deepEqual(
    errors(`let moment = ${VALUES.absoluteDateTime}\nsay moment.hour\nexit`)[0]![1],
    "An absolute date and time has no property 'hour', so 'moment.hour' cannot be used. Convert 'moment' first, as in 'moment.toDateTime().hour'.",
  );
  assert.deepEqual(
    outcome(`let moment = dynamic(${VALUES.absoluteDateTime})\nsay moment.hour`, ["TSV043"])
      .failure,
    [
      "TSR017",
      "An absolute date and time has no property 'hour'. Convert it first, as in 'moment.toDateTime().hour'.",
    ],
  );
});

test("clock reads and calendar duration parts compile with their contract's type", () => {
  for (const [name, { result }] of Object.entries(CLOCK_CONTRACTS))
    compileValidPlan(`let r: ${result} = ${name}()\nexit`);
  for (const [name, { result }] of Object.entries(CALENDAR_DURATION_PARTS))
    compileValidPlan(`let r: ${result} = (${CALENDAR_DURATION}).${name}\nexit`);
});

for (const [name, { result }] of Object.entries(CLOCK_CONTRACTS))
  test(`the result of ${name}() is ${result} at runtime`, () => {
    assert.deepEqual(outcome(`${DYNAMIC}say dynamic(${name}()) is ${result}`).says, ["true"], name);
  });
for (const [name, { result }] of Object.entries(CALENDAR_DURATION_PARTS))
  test(`calendar duration part ${name} is ${result} at runtime`, () => {
    assert.deepEqual(
      outcome(`${DYNAMIC}say dynamic(${CALENDAR_DURATION}).${name} is ${result}`).says,
      ["true"],
      name,
    );
  });

test("a clock read and a part of a calendar duration have their contract's type when compiled and when it runs", () => {
  const reported = errors(`let c = ${CALENDAR_DURATION}\nsay c.weeks\nexit`);
  assert.equal(reported.length, 1);
  assert.deepEqual(
    outcome(`let c = dynamic(${CALENDAR_DURATION})\nsay c.weeks`, ["TSV043"]).failure,
    ["TSR017", reported[0]![1]],
  );
});

{
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
  const fault = (call: () => void): readonly [string, string] => {
    try {
      call();
    } catch (error) {
      if (error instanceof RuntimeFault) return [error.code, error.message];
      throw error;
    }
    assert.fail("The call did not fail.");
  };
  const capture = { boundaryMs: 0, sinceEventSequence: 0, epochMs: 0, context: AMSTERDAM };
  for (const name of CLOCK_FUNCTIONS)
    for (const [written, positional, named] of [
      ["1", [1], {}],
      ["x: 1", [], { x: 1 }],
    ] as const) {
      test(`clock arguments: ${name}(${written})`, () => {
        const reported = errors(`say ${name}(${written})\nexit`);
        // A name is an unknown named argument, as for any other built-in.
        assert.deepEqual(
          reported.map(([code]) => code),
          [Object.keys(named).length > 0 ? "TSV022" : "TSV020"],
          name,
        );
        assert.deepEqual(
          fault(() => temporalNow(name, positional, named, capture, 0, span)),
          ["TSR028", reported[0]![1]],
          name,
        );
      });
    }
  const values: { readonly [Kind in TemporalKind]: SerializableRuntimeTemporal } = {
    date: { kind: "date", year: 2024, month: 12, day: 30 },
    time: { kind: "time", hour: 14, minute: 30, second: 15, millisecond: 250 },
    datetime: {
      kind: "datetime",
      year: 2026,
      month: 10,
      day: 25,
      hour: 2,
      minute: 30,
      second: 0,
      millisecond: 1,
    },
    absoluteDateTime: { kind: "absoluteDateTime", epochMilliseconds: utc("2026-10-25T01:30:00") },
  };
  for (const [name, method] of Object.entries(TEMPORAL_METHODS))
    for (const kind of method.receivers)
      for (const [written, positional, named] of [
        ["1", [1], {}],
        ["1, 2", [1, 2], {}],
        ["x: 1", [], { x: 1 }],
      ] as const) {
        test(`temporal arguments: ${kind}.${name}(${written})`, () => {
          // The same text at the method's name, or at a name it does not take, whether the compiler knows the value or not.
          const call = `say v.${name}(${written})\nexit`;
          const at = (source: string) =>
            errors(source).map(([code, message, offset]) => [
              code,
              message,
              offset - source.indexOf(call),
            ]);
          const known = at(`let v = ${VALUES[kind]}\n${call}`);
          const wrapped = at(`${DYNAMIC}let v = dynamic(${VALUES[kind]})\n${call}`);
          const [code, offset] =
            Object.keys(named).length > 0
              ? ["TSV022", `say v.${name}(`.length]
              : ["TSV020", "say v.".length];
          assert.deepEqual(known, [[code, known[0]![1], offset]], `${kind} ${name}`);
          assert.deepEqual(wrapped, known, `${kind} ${name}(${written})`);
          assert.deepEqual(
            fault(() => temporalMethod(values[kind], name, positional, named, AMSTERDAM, span)),
            ["TSR015", known[0]![1]],
            `${kind} ${name}(${written})`,
          );
        });
      }
}

test("no other value has a method of a date or time value, so a call of one only reads", () => {
  const others = [
    '"abc"',
    "[1]",
    "set[1]",
    'dict{ "a": 1 }',
    "(1..=2)",
    "5",
    "true",
    "1 s",
    "1 calendar day",
    "1 deg",
    "/x/",
  ];
  for (const name of Object.keys(TEMPORAL_METHODS))
    for (const other of others)
      assert.equal(
        errors(`let v = ${other}\nsay v.${name}()\nexit`).length,
        1,
        `${other}.${name}()`,
      );
});

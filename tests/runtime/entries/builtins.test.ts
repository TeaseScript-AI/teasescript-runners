import assert from "node:assert/strict";
import { planLabel } from "../../../src/operand-labels.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import { AMSTERDAM, utc } from "../../helpers/runtime/temporal-fixtures.js";
import { compareModule, ending, first, host, ownEnding, program, say } from "./hand-written.js";

// `rt.builtin` in generated code written by hand: `say <call>, instant` with the call's arguments read from the host's
// `hostValue` or written as literals, each play checked against its expected row (recorded once from the interpreter),
// and its own ending named, so a row is the case it means.

const test = expectedTest(import.meta.url);

/** One argument as generated code gives it: the host's `hostValue`, or a literal. */
type Argument = { readonly host: true } | { readonly literal: number | string | boolean };

/** The calls whose `hostValue` gives no warning: `toJson` takes any value, and a list function's list is #6431's. */
const SILENT = new Set(["average", "max", "percentile", "randomWeighted", "sum", "toJson"]);

/**
 * `say <name>(…), instant` and `exit`, where `call` is the call as the source writes it, played with `hostValue` as the
 * host gives it: its ending, and its own (`halted`, or the failure's code and message).
 */
async function compared(
  call: string,
  args: readonly Argument[],
  hostValue?: SerializableRuntimeValue,
  options: Partial<FreshRuntimeOptions> = {},
): Promise<{ readonly verdict: string; readonly own: string }> {
  const warned = call.includes("(hostValue") && !SILENT.has(call.slice(0, call.indexOf("(")));
  const warnings = warned ? ["TSV078"] : [];
  const { plan, table } = program(`say ${call}, instant\nexit`, undefined, warnings);
  const { index, instruction } = first(plan, "say");
  const expression = instruction.value;
  assert.ok(expression.kind === "call" && expression.callee.kind === "identifier");
  const values: string[] = expression.arguments.map((argument, position) => {
    const given = args[position]!;
    const place = table.place(index, argument.value.span);
    if ("host" in given) return `rt.global(K[2], ${place})`;
    return JSON.stringify(given.literal);
  });
  const constant = {
    name: expression.callee.name,
    names: expression.arguments.map((argument) =>
      argument.kind === "named" ? argument.name : null,
    ),
    labels: expression.arguments.map((argument) => planLabel(argument.value, plan)),
  };
  const shown = say(
    plan,
    table,
    0,
    `rt.builtin(K[1], ${table.place(index, expression.span)}, [${values.join(", ")}])`,
    0,
  );
  const exit = `return rt.exit(null, ${table.place(first(plan, "exit").index)});`;
  const fresh = { ...host(hostValue), ...options };
  const trace = await compareModule(
    plan,
    table,
    [shown.code, exit].join(" "),
    [shown.constant, constant, { name: "hostValue" }],
    fresh,
  );
  said = trace.operations.flatMap((operation) =>
    Array.isArray(operation.events)
      ? operation.events.flatMap((event) =>
          typeof event === "object" &&
          event !== null &&
          !Array.isArray(event) &&
          event.kind === "say"
            ? [String(event.text)]
            : [],
        )
      : [],
  );
  return { verdict: ending(trace), own: ownEnding(trace) };
}

/** What the last play's says showed. */
let said: string[] = [];

const HOST: Argument = { host: true };
const halted = { verdict: "halted", own: "halted" };

test("a numeric function gives today's result, with a named argument too, and fails as today's", async () => {
  assert.deepEqual(await compared("round(hostValue)", [HOST], 2.6), halted);
  assert.deepEqual(said, ["3"]);
  // V30 §13, "Type conversion": `round(2.5)` is 3
  assert.deepEqual(await compared("round(hostValue)", [HOST], 2.5), halted);
  assert.deepEqual(said, ["3"]);
  assert.deepEqual(
    await compared("round(hostValue, decimals: 1)", [HOST, { literal: 1 }], 2.66),
    halted,
  );
  const text = await compared("sqrt(hostValue)", [HOST], "nine");
  assert.equal(text.verdict, "failed");
  assert.match(text.own, /^TSV043 /u);
  // A list reaches the rule as a canonical copy, which its message describes.
  const list = await compared("sqrt(hostValue)", [HOST], { kind: "list", items: [9] });
  assert.equal(list.verdict, "failed");
  assert.match(list.own, /list/u);
});

test("a random function draws once from the session's generator, after its arguments are checked", async () => {
  assert.deepEqual(await compared("random()", []), halted);
  assert.deepEqual(await compared("chance(hostValue)", [HOST], 0.5), halted);
  assert.deepEqual(
    await compared("randomInteger(hostValue)", [HOST], {
      kind: "range",
      start: 1,
      end: 6,
      inclusive: true,
    }),
    halted,
  );
  const notRange = await compared("randomInteger(hostValue)", [HOST], 6);
  assert.equal(notRange.verdict, "failed");
  assert.match(notRange.own, /^TSR040 /u);
});

test("a clock function reads the session's time and its capture, and fails without a clock", async () => {
  const clock = { temporalContext: AMSTERDAM, wallClockMs: utc("2026-10-04T16:00:00") };
  assert.deepEqual(await compared("getTime()", [], undefined, clock), halted);
  assert.deepEqual(await compared("getDate()", [], undefined, clock), halted);
  const none = await compared("getTime()", []);
  assert.equal(none.verdict, "failed");
  assert.match(none.own, /^TSR064 /u);
});

test("a conversion converts as today's, and its failure's fix names the argument by its label", async () => {
  assert.deepEqual(await compared("toNumber(hostValue)", [HOST], "2.5"), halted);
  assert.deepEqual(await compared("toString(hostValue)", [HOST], 3), halted);
  const number = await compared("toBoolean(hostValue)", [HOST], 1);
  assert.equal(number.verdict, "failed");
  assert.match(number.own, /'\(hostValue != 0\)'/u);
  const text = await compared("toNumber(hostValue)", [HOST], "x");
  assert.equal(text.verdict, "failed");
  assert.match(text.own, /^TSR058 /u);
});

test("hashText and script give today's values and fail on what is no text", async () => {
  assert.deepEqual(await compared("hashText(hostValue)", [HOST], "abc"), halted);
  assert.deepEqual(await compared("script(hostValue)", [HOST], "main.tease"), halted);
  const hash = await compared("hashText(hostValue)", [HOST], 3);
  assert.equal(hash.verdict, "failed");
  assert.match(hash.own, /^TSV043 /u);
  const reference = await compared("script(hostValue)", [HOST], 3);
  assert.equal(reference.verdict, "failed");
  assert.match(reference.own, /^TSR058 /u);
});

test("a list function gives today's result and fails as today's", async () => {
  const numbers: SerializableRuntimeValue = { kind: "list", items: [3, 1, 2] };
  assert.deepEqual(await compared("sum(hostValue)", [HOST], numbers), halted);
  assert.deepEqual(await compared("max(hostValue)", [HOST], numbers), halted);
  assert.deepEqual(
    await compared("percentile(hostValue, 50)", [HOST, { literal: 50 }], numbers),
    halted,
  );
  const empty = await compared("average(hostValue)", [HOST], { kind: "list", items: [] });
  assert.equal(empty.verdict, "failed");
  assert.match(empty.own, /^TS[RV]\d{3} /u);
  const text = await compared("sum(hostValue)", [HOST], { kind: "list", items: ["a"] });
  assert.equal(text.verdict, "failed");
  assert.match(text.own, /^TS[RV]\d{3} /u);
});

test("randomWeighted draws once from the session's generator, and fails as today's", async () => {
  const weights: SerializableRuntimeValue = {
    kind: "dict",
    entries: [
      { key: "x", value: 3 },
      { key: "y", value: 0 },
      { key: "z", value: 1 },
    ],
  };
  assert.deepEqual(await compared("randomWeighted(hostValue)", [HOST], weights), halted);
  const negative = await compared("randomWeighted(hostValue)", [HOST], {
    kind: "dict",
    entries: [{ key: "x", value: -1 }],
  });
  assert.equal(negative.verdict, "failed");
  assert.match(negative.own, /^TS[RV]\d{3} /u);
});

test("toJson with files: false writes a value as today's and refuses what JSON cannot hold", async () => {
  // With any other `files:`, the compiler makes the call a file store, not a call of a built-in. A speaker, whose
  // properties it would read, needs a declaration no entry gives yet.
  const noFiles: Argument = { literal: false };
  assert.deepEqual(
    await compared("toJson(hostValue, files: false)", [HOST, noFiles], {
      kind: "list",
      items: [1, "two", null],
    }),
    halted,
  );
  const range = await compared("toJson(hostValue, files: false)", [HOST, noFiles], {
    kind: "range",
    start: 1,
    end: 3,
    inclusive: true,
  });
  assert.equal(range.verdict, "failed");
  assert.match(range.own, /^TS[RV]\d{3} /u);
});

test("escapeMarkup escapes as today's and refuses what is no text", async () => {
  assert.deepEqual(await compared("escapeMarkup(hostValue)", [HOST], "*bold* [x]"), halted);
  const number = await compared("escapeMarkup(hostValue)", [HOST], 3);
  assert.equal(number.verdict, "failed");
  assert.match(number.own, /^TSV043 /u);
});

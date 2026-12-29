import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { candidate, insideSlice } from "../../helpers/type-core/type-core-candidate-setup.js";

// The arguments whose kinds V30 §20 and §41 name, judged by one table (`ARGUMENT_KIND_RULES`, #5749): a value the
// analysis gives as another kind is TSV043 at the operand, with the sentence the run gives that value at its use.

/** The host value is the written one as the run holds it. */
const CASES: readonly (readonly [string, string, SerializableRuntimeValue])[] = [
  ['let r = askBooleans(message: _, texts: ["A"], prefill: [true])', "7", 7],
  ['let r = askForm("Q", fields: { n: { type: "text" } }, outro: _)', "7", 7],
  ['let r = askForm("Q", fields: { n: { type: "text" } }, submit: _)', "12", 12],
  [
    'let r = askBooleans("Q", texts: ["A"], prefill: [true], cancel: _)',
    "{ text: 12 }",
    { kind: "object", properties: [{ name: "text", value: 12 }] },
  ],
  ['let r = askBooleans("Q", texts: _, prefill: [true])', "[1]", { kind: "list", items: [1] }],
  ["let r = findImages(any: _)", "set[1]", { kind: "set", items: [1] }],
  ["let r = findImages(none: _)", "[1]", { kind: "list", items: [1] }],
];

test("a written value of a kind an argument does not take is TSV043 at it, with the sentence its run check gives (V30 §20, §41, #5749; askBooleans' message has none, #6308)", () => {
  for (const [use, written, host] of CASES) {
    const source = `${use.replace("_", written)}\nexit\n`;
    const result = insideSlice(() => candidate(source));
    const errors = (result?.diagnostics ?? []).filter((d) => d.severity === "error");
    const at = source.indexOf(written);
    assert.deepEqual(
      errors.map((d) => `${d.code}@${d.span.start.offset}:${d.span.end.offset}`),
      [`TSV043@${at}:${at + written.length}`],
      source,
    );
    // (`askBooleans`' message has no run check, #6308: its sentence is the compile's alone)
    if (use.includes("message:")) continue;
    const hosted = insideSlice(() => candidate(`${use.replace("_", "hostValue")}\nexit\n`));
    const { events } = firstStop(hosted!.plan!, { globals: { hostValue: host } });
    const failure = events.find((event) => event.kind === "runtimeFailure");
    assert.equal(
      failure?.kind === "runtimeFailure" ? failure.message : null,
      errors[0]!.message,
      source,
    );
  }
});

test("a tag's comparison bound keeps its own check, not a tag list's (V30 §41, #5749)", () => {
  const result = insideSlice(() =>
    candidate('let r = findImages(where: "level" > hostValue)\nexit\n'),
  );
  const faults = [2.5, "blue"].map((hostValue) =>
    firstStop(result!.plan!, { globals: { hostValue } }).events.flatMap((event) =>
      event.kind === "runtimeFailure" ? [event.code] : [],
    ),
  );
  assert.deepEqual(faults, [[], ["TSR080"]]);
});

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("deep linear prefix chains compile and evaluate without native recursion", () => {
  // An even count of `not` or `-` cancels out; an odd count applies once.
  const sources = [
    ["even not", `let value = ${"not ".repeat(10_000)}true\nexit`, true],
    ["odd not", `let value = ${"not ".repeat(9_999)}true\nexit`, false],
    ["even unary minus", `let value = ${"-".repeat(10_000)}1\nexit`, 1],
    ["odd unary minus", `let value = ${"-".repeat(9_999)}1\nexit`, -1],
  ] as const;

  for (const [name, source, expected] of sources) {
    const result = playValid(source);
    assert.equal(result.status, "halted", name);
    assert.equal(
      result.session.inspectState().chain[0]?.bindings.find((binding) => binding.name === "value")
        ?.value,
      expected,
      name,
    );
  }
});

test("deep parentheses in a direct speaker property evaluate to the grouped value", () => {
  const expression = `${"(".repeat(500)}1${")".repeat(500)}`;
  // A speaker's property is known only when the script runs, so `+` checks it then.
  const result = playValid(`speaker vera { value: ${expression} }\nsay vera.value + 1\nexit`, {
    warnings: ["TSV043", "TSV043"],
  });
  assert.deepEqual(result.said, ["2"]);
  assert.equal(result.status, "halted");
});

test("deep parenthesis chains execute through the source-to-runtime path", () => {
  const depth = 2_000;
  const expression = `${"(".repeat(depth)}41${")".repeat(depth)}`;
  const result = playValid(`let value = ${expression}\nsay value + 1\nexit`);
  assert.deepEqual(result.said, ["42"]);
  assert.equal(result.status, "halted");
});

test("deep list chains compile in direct expression-plan contexts", () => {
  const depth = 2_000;
  const expression = `${"[".repeat(depth)}1${"]".repeat(depth)}`;
  const compiled = compileSource(`speaker vera { value: ${expression} }\nexit`);
  assert.deepEqual(compiled.diagnostics, []);
  const declaration = compiled.plan?.instructions[0];
  assert.equal(declaration?.kind, "declareSpeaker");
  if (declaration?.kind !== "declareSpeaker") return;
  let value = declaration.properties[0]?.value;
  let observedDepth = 0;
  while (value?.kind === "list") {
    observedDepth += 1;
    value = value.elements[0];
  }
  assert.equal(observedDepth, depth);
  assert.equal(value?.kind, "literal");
});

test("deep collection parameter defaults finish semantic validation with located results", () => {
  const depth = 2_000;
  const wrap = (expression: string) => `${"[".repeat(depth)}${expression}${"]".repeat(depth)}`;
  // Rejecting a blocking interaction in a parameter default (TSV032) is a provisional implementation restriction,
  // not TeaseScript semantics. The deep default must compile or fail inside the default, never internally.
  const interactionSource = `function sample(value = ${wrap("askText")}) {\nexit\n}`;
  const interaction = compileSource(interactionSource);
  if (interaction.plan === null) {
    assert.notEqual(interaction.diagnostics.length, 0);
    for (const diagnostic of interaction.diagnostics) {
      assert.match(diagnostic.code, /^TS[LPV]\d{3}$/u);
      assert.ok(diagnostic.span.start.offset >= interactionSource.indexOf("["), diagnostic.code);
      assert.ok(
        diagnostic.span.end.offset <= interactionSource.lastIndexOf("]") + 1,
        diagnostic.code,
      );
    }
  }

  const laterReference = compileSource(
    `function sample(value = ${wrap("later")}, later = 1) {\nexit\n}`,
  );
  assert.deepEqual(
    laterReference.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSV025", "TSV002"],
  );
});

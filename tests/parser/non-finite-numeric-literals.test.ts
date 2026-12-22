import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";

for (const source of ["let value = 1e999\nexit", "let value = -1e999\nexit"]) {
  test(`rejects non-finite numeric literal in ${JSON.stringify(source)}`, () => {
    const result = compileSource(source);
    const literalStart = source.indexOf("1e999");

    assert.equal(result.plan, null);
    assert.equal(result.parserDiagnostics.length, 1);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0]?.code, "TSC001");
    assert.deepEqual(
      [result.diagnostics[0]?.span.start.offset, result.diagnostics[0]?.span.end.offset],
      [literalStart, literalStart + "1e999".length],
    );
  });
}

test("reports a literal once that a speculation reads too, and none that recovery drops", () => {
  const refused = (source: string) =>
    compileSource(source)
      .diagnostics.filter(({ code }) => code === "TSC001")
      .map(({ span }) => source.slice(span.start.offset, span.end.offset));

  assert.deepEqual(refused('say "a ${1e999} ${1e306 h}", instantly\nexit'), ["1e999", "1e306 h"]);
  assert.deepEqual(refused("let a = 1e999 +\nexit"), []);
});

test("a fix for the unit of a literal that is not finite is still offered", () => {
  const { diagnostics } = compileSource("wait 1e999 m\nexit");

  assert.match(diagnostics[0]!.message, /write '1e999 min'/);
});

test("preserves large finite scientific notation", () => {
  const result = compileSource("let value = 1e308\nexit");

  assert.deepEqual(result.diagnostics, []);
  assert.notEqual(result.plan, null);
});

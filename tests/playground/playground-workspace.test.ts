import assert from "node:assert/strict";
import test from "node:test";

import {
  compileWorkspaceSource,
  decodeWorkspaceSourceBytes,
} from "../../playground/workspace/controller.js";
import { compileSource } from "../../src/index.js";

test("workspace helper reports parser and semantic diagnostics", () => {
  for (const source of ["let =", "missing = 1"]) {
    const result = compileWorkspaceSource(source);
    assert.equal(result.plan, null, source);
    // Workspace diagnostics are the canonical diagnostics with one-based line/column locations.
    const canonical = compileSource(source).diagnostics.map((diagnostic) => ({
      code: diagnostic.code,
      line: diagnostic.span.start.line + 1,
      column: diagnostic.span.start.column + 1,
      length: diagnostic.span.end.offset - diagnostic.span.start.offset,
    }));
    assert.notEqual(canonical.length, 0, source);
    assert.deepEqual(
      result.diagnostics.map(({ code, line, column, length }) => ({ code, line, column, length })),
      canonical,
    );
  }
});

test("workspace helper accepts source beyond the former local byte limit", () => {
  const source = `${"// padding\n".repeat(10_000)}say "large source"\nexit`;

  const result = compileWorkspaceSource(source);

  assert.ok(result.plan);
});

test("workspace import decoding accepts large UTF-8 source and rejects malformed UTF-8", () => {
  const source = `say "${"🙂".repeat(20_000)}"`;
  assert.equal(decodeWorkspaceSourceBytes(new TextEncoder().encode(source).buffer), source);
  assert.throws(() => decodeWorkspaceSourceBytes(new Uint8Array([0xc3, 0x28]).buffer), TypeError);
});

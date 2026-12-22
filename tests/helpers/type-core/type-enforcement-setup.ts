// The type enforcement tests' shared setup (tests/type-core/enforcement/): each diagnostic of a source with its code,
// message and text, and what a run says.

import assert from "node:assert/strict";

import { compileSource } from "../../../src/compiler.js";
import { playValid } from "../runtime/emitted-play.js";

export function mismatches(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

/** The code and source text of each diagnostic, for tests whose exact wording is covered elsewhere. */
export function codes(source: string): [string, string][] {
  return mismatches(source).map(([code, , text]) => [code, text]);
}

/** Each diagnostic's severity, code, message and the source text it marks, in compiler order. */
export function worded(source: string): [string, string, string, string][] {
  return compileSource(source).diagnostics.map(({ severity, code, message, span }) => [
    severity,
    code,
    message,
    source.slice(span.start.offset, span.end.offset),
  ]);
}

/** Each diagnostic's severity, code and the source text it marks, in compiler order. */
export function stated(source: string): [string, string, string][] {
  return worded(source).map(([severity, code, , text]) => [severity, code, text]);
}

export function sayTexts(source: string): string[] {
  const result = playValid(source);
  assert.equal(result.failure, null, JSON.stringify(result.failure));
  return result.said;
}

import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// What the first line of a file says when it holds another number of hyphens than a header's `---` (#7875).

const HEADER_LINE =
  "A header opens and closes with a line of exactly three hyphens, with nothing beside them. Write this line as ---, and write --- again on the line below the header's last field.";

/** Each error of `source`: its code, its line and column from 1, and whether it speaks of a header's lines. */
function errors(source: string): string[] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, span: { start }, message }) => {
      const place = `${code} ${start.line + 1}:${start.column + 1}`;
      return message === HEADER_LINE ? `${place} header line` : place;
    });
}

test("a first line of two, or four or more, hyphens above a header field says how a header's lines are written", () => {
  for (const [source, ...expected] of [
    ['----\ntitle: "Hall"\n----\nexit', "TSP016 1:1 header line", "TSP002 2:6", "TSP012 4:1"],
    ['--\ntags: "calm"\n---\nexit', "TSP016 1:1 header line", "TSP002 2:5", "TSH002 3:1"],
    ['// Hall\n\n-----\n\n// About\nauthor: "Vera"\nexit', "TSP016 3:1 header line", "TSP002 6:7"],
  ] as const) {
    assert.deepEqual(errors(source), expected, source);
  }
});

test("any other line of hyphens says nothing about a header's lines", () => {
  for (const source of [
    '-\ntitle: "Hall"\nexit',
    '- - - -\ntitle: "Hall"\nexit',
    '---- title: "Hall"\nexit',
    "----\nintro:\nexit",
    '----\ntitle "Hall"\nexit',
    '---\ntitle: "Hall"\n---\n----\ntitle: "Hall"\nexit',
  ]) {
    const found = errors(source);
    assert.notDeepEqual(found, [], source);
    assert.ok(!found.some((error) => error.endsWith("header line")), source);
  }
});

import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// In a header's list of tags or keywords the entries behind and below a wrong one are still read (#9577).

function told(source: string): string[] {
  return compileSource(source).diagnostics.map(
    ({ code, span: { start, end } }) =>
      `${code} ${start.line + 1} ${source.slice(start.offset, end.offset)}`,
  );
}

test("the list goes on behind a wrong entry, so a right one there or below gets no error", () => {
  for (const [lines, ...expected] of [
    ['tags: "bad tag",\n"calm",\n"worse tag"', 'TSH009 2 "bad tag"', 'TSH009 4 "worse tag"'],
    // Of a line's errors only the first is told, also where the second is a comma with nothing below it.
    ['tags: "bad tag", "worse tag",\n"calm"', 'TSH009 2 "bad tag"'],
    ['tags: "bad tag",\nversion: 1.2.3', 'TSH009 2 "bad tag"'],
    ['tags: "bad tag", speed:\n2,\n"calm"', 'TSH009 2 "bad tag"'],
    ['tags: "speed":\n2,\n"calm"', 'TSH009 2 "speed"'],
    ['tags: "speed":', 'TSH009 2 "speed"'],
    // The lexer reads `1e` as a number that lacks its exponent, but here it begins a right tag's name.
    ['tags: "a" "b", 1easy: 2,\n"calm"', 'TSH015 2 "'],
    // With its comma lost, `1easy` is still a name; its number is wrong.
    ['tags: "a" 1easy: 3e,\n"calm"', "TSL006 2 3e", "TSH015 2 1e"],
    // The commas of a call, and its `min: 1`, are no part of the list.
    ["tags: rank: clamp(level, min: 1, max: 5),\nmin: 3", "TSH010 2 clamp"],
    ['tags: "a",\nversion: 2 mood: 3,\n"calm"', "TSH019 3 version", "TSH015 3 mood"],
    ['keywords: "",\n"long"', 'TSH013 2 ""'],
    // `"a": "b"` is no keyword `"a"` with a comma lost behind it, so the right `"a"` below repeats nothing.
    ['keywords: "a": "b",\n"a"', "TSH015 2 :"],
    // Behind the comma `version: 4` is a tag, as it is below a right entry; without the comma it is the field.
    ['tags: "bad tag",\nversion: 4', 'TSH009 2 "bad tag"', "TSH019 3 version"],
    ['tags: "bad tag"\nversion: 4', 'TSH009 2 "bad tag"'],
    ['tags: "ok"\ntags: "bad tag",\n"calm"', "TSH005 3 tags"],
  ] as const) {
    // The last line's own error shows that it is read as a field.
    const last = lines.split("\n").length + 2;
    assert.deepEqual(
      told(`---\n${lines}\ntitle: 5\n---\nexit\n`),
      [...expected, `TSH006 ${last} 5`],
      lines,
    );
  }
});

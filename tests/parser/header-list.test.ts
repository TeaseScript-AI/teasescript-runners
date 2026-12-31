import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// A header's list of tags or keywords goes on below a line with an error that ends in a comma (#9577).

/** Each diagnostic of `source`: its code, its line from 1, and the text it marks. */
function told(source: string): string[] {
  return compileSource(source).diagnostics.map(
    ({ code, span: { start, end } }) =>
      `${code} ${start.line + 1} ${source.slice(start.offset, end.offset)}`,
  );
}

test("below a wrong entry the list goes on, so only what is wrong there gets an error", () => {
  for (const [lines, ...expected] of [
    ['tags: "bad tag",\n"calm"', 'TSH009 2 "bad tag"'],
    ['tags: "bad tag",\n"calm",\n"worse tag"', 'TSH009 2 "bad tag"', 'TSH009 4 "worse tag"'],
    // An error still ends the reading of its own line.
    ['tags: "bad tag", "worse tag",\n"calm"', 'TSH009 2 "bad tag"'],
    ['tags: "a" "b",\n"calm"', 'TSH015 2 "'],
    ['keywords: "",\n"long"', 'TSH013 2 ""'],
    // Behind the comma `version: 4` is a tag, as it is below a right entry; without the comma it is the field.
    ['tags: "bad tag",\nversion: 4', 'TSH009 2 "bad tag"', "TSH019 3 version"],
    ['tags: "bad tag"\nversion: 4', 'TSH009 2 "bad tag"'],
    ['tags: "ok"\ntags: "bad tag",\n"calm"', "TSH005 3 tags"],
    // Behind a text the comma itself is the mistake, and the next line is a field.
    ['author: "Me",\ndescription: "Hall"', "TSH015 2 ,"],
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

test("a list whose last comma ends the file is read to its end once", () => {
  assert.deepEqual(told('---\ntags: "calm",'), ["TSH016 2 ,", "TSH001 1 ---"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { breaks } from "./entries-readme.mjs";

/** A page that keeps the rules for the file `a.ts`. */
const page = "# Runtime entries\n\nThe scope.\n\n- `a.ts`: one.\n\n## The calling convention\n";
const refusals = (text, files = ["a.ts"]) =>
  breaks(text, files).map(({ line, rule }) => [line, rule]);

test("a third heading, an item for a missing file, a file without an item and a table row are refused at their line", () => {
  assert.deepEqual(refusals(`${page}\n## Contracts\n`), [[9, 1]]);
  assert.deepEqual(refusals(page, []), [[5, 2]]);
  assert.deepEqual(refusals(page, ["a.ts", "b.ts"]), [[5, 2]]);
  assert.deepEqual(refusals(`${page}\n| Entry | Contract |\n| --- | --- |\n`), [[9, 3]]);
});

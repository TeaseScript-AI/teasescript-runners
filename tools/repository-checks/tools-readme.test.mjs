import assert from "node:assert/strict";
import { test } from "node:test";

import { SUPPORT, breaks } from "./tools-readme.mjs";

/** A page that lists the tools `a.mjs` and `b/`, of the files below and one file of each support entry. */
const page = "# Tools\n\n- `a.mjs`: one.\n- `b/`: two.\n";
const files = ["README.md", "a.mjs", "a.test.mjs", "b/c.mjs", "b/c.test.mjs"];
const support = Object.keys(SUPPORT).map((entry) =>
  entry.endsWith("/") ? `${entry}x.mjs` : entry,
);
const refusals = ({ text = page, more = [], without = null, read = () => "" } = {}) =>
  breaks(text, [...files, ...more, ...support.filter((file) => file !== without)], read).map(
    ({ line, rule }) => [line, rule],
  );

test("an unlisted entry, an item for no tool and an item not of the form are refused at their line", () => {
  assert.deepEqual(refusals(), []);
  assert.deepEqual(refusals({ more: ["d.sh"] }), [[1, 2]]);
  assert.deepEqual(refusals({ more: ["e/f.json"] }), [[1, 2]]);
  for (const name of ["gone.mjs", "b", "a.test.mjs", "README.md", "fixture-git.mjs"])
    assert.deepEqual(refusals({ text: `${page}- \`${name}\`: three.\n` }), [[5, 2]], name);
  assert.deepEqual(refusals({ text: `${page}- \`a.mjs\`: again.\n` }), [[5, 1]]);
  for (const item of ["- gone.mjs: bare.", "- `gone.mjs` bare.", "- `gone.mjs`:"])
    assert.deepEqual(refusals({ text: `${page}${item}\n` }), [[5, 1]], item);
  // (an item not of the form lists nothing, so `b/` has none)
  assert.deepEqual(refusals({ text: `${page}  - \`a.mjs\`: nested.\n` }), [
    [1, 2],
    [4, 1],
    [5, 1],
  ]);
});

test("a support entry that is gone or holds a command is refused; its tests may hold one", () => {
  assert.deepEqual(refusals({ without: "fixture-git.mjs" }), [[null, 3]]);
  const marked = (mark) => (file) => (file === "probe/x.mjs" ? mark : "");
  for (const mark of [
    "#!/usr/bin/env node\n",
    "if (import.meta.main) main();\n",
    "require.main === module",
    "module == require.main",
  ])
    assert.deepEqual(refusals({ read: marked(mark) }), [[null, 3]], mark);
  const test = (file) => (file === "probe/x.test.mjs" ? "#!/usr/bin/env node\n" : "");
  assert.deepEqual(refusals({ more: ["probe/x.test.mjs"], read: test }), []);
});

test("a page over its 5,000 bytes is refused at its first line; at 5,000 it is not", () => {
  const padded = (bytes) => `${page}\n${"x".repeat(bytes - Buffer.byteLength(page, "utf8") - 2)}\n`;
  assert.deepEqual(refusals({ text: padded(5000) }), []);
  assert.deepEqual(refusals({ text: padded(5001) }), [[1, 4]]);
});

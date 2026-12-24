import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { addNames, checkCommentDeclarations, citedNames } from "./check-comment-declarations.mjs";
import { scriptsOf } from "./comments.mjs";

/** The names `code` declares or reads, as the check collects them. */
function namesOf(code, file = "a.ts") {
  const names = new Set();
  for (const { source } of scriptsOf(file, code)) addNames(source, names);
  return names;
}

// Each way the repository can name `target`, as a source that does and nothing else.
const NAMINGS = {
  function: "function target() {}",
  class: "class target {}",
  interface: "interface target {}",
  "type alias": "type target = number;",
  "enum member": "enum E { target }",
  variable: "const target = 1;",
  parameter: "function f(target: number) { return target; }",
  property: "interface I { target: number }",
  method: "class C { target() {} }",
  "object property": "const o = { target: 1 };",
  import: 'import { target } from "./x.js";',
  "property read": "const v = process.env.target;",
  "destructured property read": "const { target: renamed } = process.env;",
  "string literal": 'const kind = "target";',
  "template literal": "const line = `say ${x} target`;",
  "doc comment's type": '/** @type {"target"} */\nconst kind = "other";',
};
// How a comment cites a name: each shape, with the names it must resolve.
const SHAPES = {
  identifier: ["target", ["target"]],
  call: ["target()", ["target"]],
  "property chain": ["outer.target", ["outer", "target"]],
  "private member": ["#target", ["target"]],
  "class member": ["Outer#target", ["Outer", "target"]],
};

test("every kind of naming names its name, and every shape of a citation cites its names", () => {
  for (const [naming, code] of Object.entries(NAMINGS))
    assert.ok(namesOf(code).has("target"), naming);
  assert.ok(!namesOf("const other = 1;").has("target"), "unrelated");
  for (const [shape, [cited, parts]] of Object.entries(SHAPES))
    assert.deepEqual(citedNames(cited), parts, shape);
});

test("a cited name counts as declared where any file declares it, a file read after the citing one too", (t) => {
  const root = mkdtempSync(join(tmpdir(), "comment-declarations-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "// Calls `laterName` and `nowhereName`.\nexport {};\n");
  writeFileSync(join(root, "src", "b.ts"), "export function laterName() {}\n");
  assert.deepEqual(checkCommentDeclarations(root), [
    {
      fileName: "src/a.ts",
      line: 1,
      column: 1,
      message: "`nowhereName` names nothing the repository declares or reads",
    },
  ]);
});

test("code, file names, issues and SHAs in backticks cite no name", () => {
  for (const text of [
    "pnpm run check",
    '"text"',
    "a/b",
    ".foo-bar",
    'say "hi"',
    "42",
    "stagePhotos.ts",
    "bindings.jsonl.gz",
    "#123",
    "bf9b655a9",
    "x + 1",
  ])
    assert.deepEqual(citedNames(text), [], text);
  // A hex word without a digit is a name, and must resolve.
  assert.deepEqual(citedNames("defaced"), ["defaced"]);
});

test("a .vue file's scripts are the blocks Vue's parser finds, each with where it starts", () => {
  const text =
    '<template>\n<!-- <script>const hidden = 1;</script> -->\n</template>\n<script setup lang="ts" generic="T extends Array<string>">const a = 1;\n</script>\n<script\n data-x="const b = 2;"\n lang="ts">const b = 2;</script>\n';
  assert.deepEqual(
    scriptsOf("a.vue", text).map(({ text: script, lineOffset, columnOffset }) => ({
      script,
      lineOffset,
      columnOffset,
    })),
    [
      { script: "const a = 1;\n", lineOffset: 3, columnOffset: 58 },
      { script: "const b = 2;", lineOffset: 7, columnOffset: 11 },
    ],
  );
});

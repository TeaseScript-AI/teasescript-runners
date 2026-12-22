import assert from "node:assert/strict";
import { test } from "node:test";

import { helper, moveOf } from "./pure-move-check-fixture.mjs";

const both = `export ${helper("sumOfSquares")}\n\nexport ${helper("weighted")}\n`;
// (a package whose TypeScript Node loads as modules, so a target's names are its exports)
const esm = { "package.json": JSON.stringify({ type: "module" }) };
const run = (before, after, family) => {
  const move = moveOf({ ...esm, ...before }, after);
  try {
    return move.run("--renames", move.renames(family));
  } finally {
    move.done();
  }
};
const lines = (out, prefix) => out.split("\n").filter((line) => line.startsWith(prefix));

test(
  "a dynamic import outside the change lists the names it reads, destructured or read as a property, with advice for a name the move took away, and never fails the check",
  { timeout: 60_000 },
  () => {
    const result = run(
      {
        "src/a.ts": both,
        "src/use.ts": [
          'const { sumOfSquares } = await import("./a.js");',
          'const mod = await import("./a.js");',
          "sumOfSquares([1]);",
          "mod.weighted([2]);",
          "",
        ].join("\n"),
      },
      {
        "src/a.ts": `export ${helper("sumOfSquares")}\n`,
        "src/b.ts": `export ${helper("weighted")}\n`,
      },
      { "src/a.ts": ["src/a.ts", "src/b.ts"] },
    );
    assert.equal(result.status, 0, result.out);
    assert.deepEqual(lines(result.out, "  not judged: "), [
      "  not judged: dynamic import outside the change, src/use.ts:1: of src/a.ts; names read, at least: sumOfSquares",
      "  not judged: dynamic import outside the change, src/use.ts:2: of src/a.ts; names read, at least: weighted (after the move src/a.ts does not export weighted; src/b.ts does)",
    ]);
  },
);

test(
  "a built file's import through a loader, spread into the object a function returns and read where it is passed, is listed with the name the move took away (#4376)",
  { timeout: 60_000 },
  () => {
    // (refusal-count.mjs's treeOf before #4375, reduced: the tree read `positionsOf`, which #4376 moved)
    const count = [
      'import { join } from "node:path";',
      'import { pathToFileURL } from "node:url";',
      "async function treeOf(root) {",
      '  const load = (file) => import(pathToFileURL(join(root, "dist", "src", file)).href);',
      '  const [syntax, facts] = await Promise.all([load("syntax.js"), load("facts.js")]);',
      "  return { ...syntax, ...facts, builtins: 1 };",
      "}",
      "const formAt = (tree, node) => tree.weighted(node) + tree.builtins;",
      "export async function count(root) {",
      "  const tree = await treeOf(root);",
      "  return formAt(tree, [1]);",
      "}",
      "",
    ].join("\n");
    const result = run(
      {
        "tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: ".", outDir: "dist" } }),
        "src/syntax.ts": both,
        "src/facts.ts": "export const FACTS = 1;\n",
        "tools/count.mjs": count,
      },
      {
        "src/syntax.ts": `export ${helper("sumOfSquares")}\n`,
        "src/syntax/operand-rules.ts": `export ${helper("weighted")}\n`,
      },
      { "src/syntax.ts": ["src/syntax.ts", "src/syntax/operand-rules.ts"] },
    );
    assert.equal(result.status, 0, result.out);
    assert.deepEqual(lines(result.out, "  not judged: "), [
      "  not judged: dynamic import outside the change, tools/count.mjs:4: of src/syntax.ts; names read, at least: weighted (after the move src/syntax.ts does not export weighted; src/syntax/operand-rules.ts does)",
    ]);
  },
);

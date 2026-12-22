import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ts } from "ts-morph";

import {
  frozenSubsetReads,
  frozenSubsetSources,
  frozenSubsetTestFiles,
  RUNTIME_READS,
} from "./frozen-subset-tests.mjs";
import { SOURCE_READER_TESTS } from "./source-reader-tests.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PRELOAD = "tests/helpers/retained-instrument-preload.ts";
// the modules through which code reads files, starts a process or loads a module by its path, or builds a TypeScript
// program, under either name
const READING_MODULES = new Set(
  ["fs", "fs/promises", "child_process", "module", "worker_threads"]
    .flatMap((name) => [name, `node:${name}`])
    .concat(["ts-morph", "typescript"]),
);

/**
 * Whether the module `path`'s `text` may read at run time, by its syntax tree: it imports or re-exports a module of
 * `READING_MODULES` (a type-only import aside), or calls `import()` or `require()` with an argument that is no string
 * literal, or with one that names such a module. Unseen: `fetch`, `process.binding`, and code it runs without importing.
 */
function readsAtRunTime(path, text) {
  const kind = /\.[cm]?js$/u.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const reading = (name) => ts.isStringLiteralLike(name) && READING_MODULES.has(name.text);
  const visit = (node) => {
    if (ts.isImportDeclaration(node))
      return !node.importClause?.isTypeOnly && reading(node.moduleSpecifier);
    if (ts.isExportDeclaration(node))
      return (
        !node.isTypeOnly && node.moduleSpecifier !== undefined && reading(node.moduleSpecifier)
      );
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
      return reading(node.moduleReference.expression);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      const [name] = node.arguments;
      if (name === undefined || !ts.isStringLiteralLike(name) || reading(name)) return true;
    }
    return ts.forEachChild(node, visit) === true;
  };
  return visit(source);
}

/**
 * The modules among `reads` of `tree`, outside the core, that may read at run time (`readsAtRunTime`) and neither
 * `runtimeReads` nor the source-reader list names.
 */
function unlistedRuntimeReaders(tree, reads, runtimeReads) {
  const listed = new Set(Object.keys(SOURCE_READER_TESTS).map((name) => `tests/${name}`));
  return reads.filter(
    (path) =>
      !path.endsWith("/") &&
      !path.startsWith("src/type-inference/core/") &&
      !(path in runtimeReads) &&
      !listed.has(path) &&
      readsAtRunTime(path, readFileSync(join(tree, path), "utf8")),
  );
}

/** A tree in a new temporary folder holding `files`, each path with its text. */
function tree(files) {
  const folder = mkdtempSync(join(tmpdir(), "frozen-subset-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, dirname(path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

const SUBSET = 'export const FROZEN_IN_CI = new Map([["type-core-a.test", "1 first"]]);\n';

test("each frozen subset name resolves to one test file, whose reads hold the instrument and no src/ file outside the core, and each module among them that reads at run time names what (#5570)", async () => {
  const reads = frozenSubsetReads(ts, await frozenSubsetSources(root), root);
  for (const path of [
    PRELOAD,
    "tests/helpers/retained-instrument.ts",
    "tests/helpers/retained-subset.ts",
  ])
    assert.ok(reads.includes(path), path);
  assert.deepEqual(
    reads.filter((path) => path.startsWith("src/") && !path.startsWith("src/type-inference/core/")),
    [],
  );
  assert.deepEqual(unlistedRuntimeReaders(root, reads, RUNTIME_READS), []);
});

test("negative: every file the preload or a subset test reads, by an import or at run time, selects the subset, an unread helper or src/ file outside the core does not, a module that reads at run time unnamed is found, and a missing input fails the selection", async () => {
  const folder = tree({
    "tests/helpers/retained-subset.ts": SUBSET,
    [PRELOAD]:
      'import { FROZEN_IN_CI } from "./retained-subset.js";\nimport "./a.js";\nimport "./handle.js";\n',
    "tests/helpers/a.ts": 'export * from "./b.js";\n',
    "tests/helpers/b.ts": "export const b = 1;\n",
    // (round 2's two forms: a file handle's read, and an import() whose argument holds a comment)
    "tests/helpers/handle.ts": 'import { open } from "node:fs/promises";\nexport { open };\n',
    "tests/helpers/c.ts":
      "export const c = await import /* local */ (process.env.C ?? './b.js');\n",
    "tests/helpers/fixture.ts":
      'import { readFileSync } from "node:fs";\nexport const cells = () => readFileSync(new URL("../fixtures/cells/a.jsonl", import.meta.url), "utf8");\n',
    "tests/helpers/unread.ts": "\n",
    "tests/fixtures/data.json": "{}\n",
    "tests/fixtures/cells/a.jsonl": "{}\n",
    "tests/families/f.mjs": 'export * from "./g.mjs";\n',
    "tests/families/g.mjs": "export const g = 1;\n",
    "tests/type-core/x/type-core-a.test.ts":
      'import data from "../../fixtures/data.json";\nimport { parse } from "../../../src/parse.js";\n' +
      'import { cells } from "../../helpers/fixture.js";\n' +
      'const c = await import("../../helpers/c.js");\nconst f = await import(join(root, "tests/families/f.mjs"));\n',
    "tests/type-core/retained-instrument.test.ts": "\n",
    "src/parse.ts": 'import "../tests/helpers/unread.js";\n',
  });
  const runtimeReads = {
    "tests/helpers/fixture.ts": ["tests/fixtures/cells/"],
    "tests/type-core/x/type-core-a.test.ts": ["tests/families/f.mjs"],
  };
  const selects = async (path) =>
    (await frozenSubsetTestFiles(ts, [path], folder, runtimeReads)).length > 0;
  try {
    for (const path of [
      PRELOAD,
      "tests/helpers/retained-subset.ts",
      "tests/helpers/a.ts",
      "tests/helpers/b.ts",
      "tests/helpers/c.ts",
      "tests/fixtures/data.json",
      "tests/fixtures/cells/a.jsonl",
      "tests/families/g.mjs",
      "tests/type-core/x/type-core-a.test.ts",
      "tests/type-core/retained-instrument.test.ts",
      "src/type-inference/core/new.ts",
      "tools/test-output-filter.mjs",
    ])
      assert.ok(await selects(path), path);
    for (const path of ["tests/helpers/unread.ts", "src/parse.ts"])
      assert.ok(!(await selects(path)), path);
    const sources = await frozenSubsetSources(folder);
    assert.deepEqual(unlistedRuntimeReaders(folder, frozenSubsetReads(ts, sources, folder), {}), [
      "tests/helpers/c.ts",
      "tests/helpers/fixture.ts",
      "tests/helpers/handle.ts",
      "tests/type-core/x/type-core-a.test.ts",
    ]);
    rmSync(join(folder, PRELOAD));
    await assert.rejects(
      frozenSubsetSources(folder),
      /the frozen subset's .*preload\.ts is missing/u,
    );
    writeFileSync(join(folder, "tests/type-core/type-core-a.test.ts"), "\n");
    await assert.rejects(
      frozenSubsetSources(folder),
      /type-core-a\.test: tests\/type-core\/type-core-a\.test\.ts, tests\/type-core\/x\//u,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

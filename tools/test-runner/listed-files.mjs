// Which of the suite's compiled test files can hold a listed test, and a shard of them (#7457), which
// `run-test-files.mjs` runs under `TEASESCRIPT_LISTED_SHARD` (`listed-outcomes.mjs`). A listed test registers in the
// module its `HELD_LISTS` entry names, a test file or a helper such as `expected-play.ts`, so a test file can hold one
// when it is such a module or loads one, over any number of modules under `dist/tests/`. It reads each module's
// imports, re-exports and `import()`s from its syntax, a type-only one gone from the compiled file. An `import()` whose
// file it cannot tell (`filesOf`), or a `createRequire`, may load any module: a test file that reaches one is chosen
// too. Not seen: a load through a module outside `dist/tests/`, through code run from text, or of a `data:` module,
// which the tests make of generated programs. An entry only such a load registers gets no outcome, by which
// `main-listing.mjs` knows it and runs the whole suite.

import { existsSync, globSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import * as measured from "./costly-test-files.mjs";
import { refusalEntries, shardFiles, shardOption, suiteName } from "./test-shards.mjs";

const COMPILED = "dist/tests/";
/** A helper whose computed `import()` loads the Playroom's bundle (`dist/player-test-modules/`) alone. */
const LOADS_PLAYROOM = `${COMPILED}helpers/player-modules.js`;
/** The functions a path is built with, each with the argument that ends it. */
const PATH_ENDS = { join: -1, resolve: -1, fileURLToPath: 0, pathToFileURL: 0 };

/**
 * The file names the path expression `node` can end in, or `undefined` where it is not one of these: a string that ends
 * in a file's name, `new URL(PATH, …)`, `PATH.href`, a call of `PATH_ENDS`, or a name every declaration of which in
 * `source` is a `const` of one of these.
 */
function filesOf(node, source) {
  if (ts.isStringLiteralLike(node)) {
    const name = posix.basename(node.text);
    return /[^.]\.[a-z]+$/u.test(name) ? [name] : undefined;
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === "href")
    return filesOf(node.expression, source);
  if (ts.isNewExpression(node) && node.expression.text === "URL")
    return filesOf(node.arguments[0], source);
  if (ts.isCallExpression(node) && Object.hasOwn(PATH_ENDS, node.expression.text ?? "")) {
    const end = node.arguments.at(PATH_ENDS[node.expression.text]);
    return end === undefined ? undefined : filesOf(end, source);
  }
  if (!ts.isIdentifier(node)) return undefined;
  const ends = [];
  const visit = (at) => {
    if (at.name?.text === node.text && !ts.isPropertyAccessExpression(at))
      ends.push(
        ts.isVariableDeclaration(at) && at.parent.flags & ts.NodeFlags.Const && at.initializer
          ? filesOf(at.initializer, source)
          : undefined,
      );
    ts.forEachChild(at, visit);
  };
  visit(source);
  return ends.length === 0 || ends.includes(undefined) ? undefined : ends.flat();
}

/** The modules under `dist/tests/` that the compiled `module` loads, `named` giving them by file name; `null` for any. */
function loadedBy(module, named) {
  const source = ts.createSourceFile(
    module,
    readFileSync(module, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const loaded = [];
  let any = false;
  const visit = (node) => {
    let path;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) path = node.moduleSpecifier;
    else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) [path] = node.arguments;
      else if (node.expression.text === "createRequire") any = true;
    }
    if (path !== undefined) {
      if (ts.isStringLiteralLike(path) && path.text.startsWith("."))
        loaded.push(posix.join(posix.dirname(module), path.text));
      // (a bare name is a package's or Node's own module)
      else if (!ts.isStringLiteralLike(path) || /^(?:\/|file:)/u.test(path.text)) {
        const files = filesOf(path, source);
        if (files !== undefined) loaded.push(...files.flatMap((file) => named.get(file) ?? []));
        else if (!(ts.isTemplateExpression(path) && path.head.text.startsWith("data:"))) any = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (any && module !== LOADS_PLAYROOM) return null;
  return loaded.filter((path) => path.startsWith(COMPILED) && existsSync(path));
}

/** Of `names`, compiled test files by their paths under `dist/tests/`, those that can hold a listed test. */
export function listedTestFiles(names) {
  const held = new Set(
    (refusalEntries("tests") ?? []).map(({ file }) => `dist/${file.replace(/\.ts$/u, ".js")}`),
  );
  const named = Map.groupBy(globSync(`${COMPILED}**/*.js`), (path) => posix.basename(path));
  const loads = new Map();
  const canHold = (name) => {
    const reached = new Set([`${COMPILED}${name}`]);
    for (const module of reached) {
      if (held.has(module)) return true;
      if (!loads.has(module)) loads.set(module, loadedBy(module, named));
      if (loads.get(module) === null) return true;
      for (const loaded of loads.get(module)) reached.add(loaded);
    }
    return false;
  };
  return names.filter(canHold);
}

/**
 * Of the compiled test `files`, shard `shard` (`I/N`) of those that can hold a listed test, shared out as the suite's
 * shards are (`shardFiles`), but with no allowance for the checks CI runs before its last shard's tests, and for the
 * files at once the run is given (`TEST_FILES_AT_ONCE`).
 */
export function listedShardFiles(files, shard) {
  const { index, count } = shardOption(`--shard=${shard}`);
  const { TEST_FILES_AT_ONCE: atOnce = measured.testFilesAtOnce } = process.env;
  return shardFiles(listedTestFiles(files.map(suiteName)), index, count, {
    ...measured,
    testFilesAtOnce: Number(atOnce),
    pretestSeconds: 0,
  }).map((name) => `${COMPILED}${name}`);
}

// The test files a focused run adds for `--naming <word>...`: every suite test file whose TypeScript source names one of
// the words as a whole identifier, so a change to what a statement does, says or counts also runs the tests that write
// its name. A test that reaches the word only through a helper, a fixture or a name built at run time is not found.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { suiteTestFiles } from "./test-shards.mjs";

/** A character that can continue a JavaScript identifier, as ECMAScript defines one. */
const IDENTIFIER_PART = String.raw`[\p{ID_Continue}$\u200C\u200D]`;
/** A test file's name under `tests/` that Node's runner, which reads every path as a glob, matches only itself. */
const LITERAL_NAME = /^[\w./-]+$/u;
const IDENTIFIER = new RegExp(String.raw`^[\p{ID_Start}$_]${IDENTIFIER_PART}*$`, "u");

/**
 * The words at the start of `args`, the arguments after `--naming`, and the arguments after them: every argument up to
 * the first that is not a JavaScript identifier (a path, an option) is a word. No word throws.
 */
export function namingWords(args) {
  let end = 0;
  while (end < args.length && IDENTIFIER.test(args[end])) end += 1;
  if (end === 0) throw new Error("--naming needs at least one word, a name as the tests write it");
  return { words: args.slice(0, end), rest: args.slice(end) };
}

/**
 * The compiled files, `<root>/dist/tests/<name>.test.js`, of the suite test files under `<root>/tests/`
 * (`suiteTestFiles`) whose source names a word of `words` as a whole identifier, case-sensitive, anywhere in the file;
 * sorted, each once; and how many files name each word. Throws when a word names no test file, a selected file's name
 * holds a character Node's glob could read as a pattern, or a selected file has no compiled file.
 */
export function filesNaming(words, root = ".") {
  const counts = new Map(words.map((word) => [word, 0]));
  const patterns = [...counts.keys()].map((word) => [
    word,
    new RegExp(`(?<!${IDENTIFIER_PART})${RegExp.escape(word)}(?!${IDENTIFIER_PART})`, "u"),
  ]);
  const files = [];
  for (const name of suiteTestFiles(join(root, "tests"), ".test.ts")) {
    const source = readFileSync(join(root, "tests", name), "utf8");
    let names = false;
    for (const [word, pattern] of patterns)
      if (pattern.test(source)) {
        counts.set(word, counts.get(word) + 1);
        names = true;
      }
    if (!names) continue;
    if (!LITERAL_NAME.test(name))
      throw new Error(
        `Node would read tests/${name} as a glob; name it with letters, digits and . _ -`,
      );
    files.push(join(root, "dist", "tests", name.replace(/\.ts$/u, ".js")));
  }
  const unnamed = [...counts].filter(([, count]) => count === 0).map(([word]) => `'${word}'`);
  if (unnamed.length > 0) throw new Error(`no test file names ${unnamed.join(", ")}`);
  const missing = files.filter((file) => !existsSync(file));
  if (missing.length > 0)
    throw new Error(
      `${missing.length} of the ${files.length} test files naming the words have no compiled file, ` +
        `${missing[0]} among them; run 'pnpm run build' first`,
    );
  return { files, counts };
}

/** Whether `path` names a folder, following links, as Node's runner asks of each path argument before it globs. */
const isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * The files of `selected` that the files Node globs from the path arguments `paths`, `named`, do not already hold,
 * compared by real path. Throws for a folder among `paths` or `named`, which Node searches for test files by its own
 * pattern instead, and for two spellings of one file, which Node runs twice.
 */
export function filesToAdd(paths, named, selected) {
  const folder = paths.find(isFolder);
  if (folder !== undefined)
    throw new Error(
      `--naming takes test files or globs, not the folder '${folder}'; give '${folder}/**/*.test.js'`,
    );
  const held = new Map();
  for (const file of new Set(named)) {
    if (isFolder(file))
      throw new Error(
        `--naming takes test files or globs, not the folder '${file}'; give '${file}/**/*.test.js'`,
      );
    const real = realpathSync(file);
    if (held.has(real))
      throw new Error(`'${held.get(real)}' and '${file}' are one file; name it once`);
    held.set(real, file);
  }
  return selected.filter((file) => !held.has(realpathSync(file)));
}

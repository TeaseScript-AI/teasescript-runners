// The whole frozen survey's count (#1072 step 1b, docs/TESTING.md, "Frozen retained state"): what every type-core test
// file wrote in a survey (`RETAINED_SURVEY=<folder>`, `tests/helpers/retained-instrument-preload.ts`), one JSON file per
// test process, read from the folders given and every folder below them (a gathered queue campaign included). It prints
// the files surveyed, the shapes refused and the writes to frozen data, then each refusal and frozen write by its
// count, and names each test file of `tests/type-core/`, a folder down in it included, that wrote no survey. Which files
// those are the survey says itself: `tools/test-output-filter.mjs` writes the suite's (`suiteTestFiles`) of the checkout
// it runs in beside them, so the count runs from any checkout. A survey of a commit before that has no such list: then
// they are the working directory's, and a line says so.
//
//   node tools/retained-survey.mjs FOLDER...
//   node tools/retained-survey.mjs --items
//
// `--items` prints, one a line as `dist/tests/…/x.test.js`, the files a survey of this tool's own checkout runs, wherever
// it is started, and says so where that is another folder (Q-736): the ones the count expects, so a file
// `tests/helpers/core-refusals.ts` leaves out of the suite whole is neither run nor expected (#5851); it exits 0.
//
// The count's exit: 0, every type-core test file surveyed, no refusal and no frozen write; 1: any of them missing or
// noted, or folders whose lists differ, which are not of one commit; 2: usage. Whether the tests passed is not in these
// files: the runs' own exits say it.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { suiteTestFiles } from "./test-runner/test-shards.mjs";

/**
 * Each survey under `folder` and below it, a JSON object naming its `file` with its `noted` and `frozen` counts, and each
 * list of a run's `suite`.
 */
function surveys(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const value = JSON.parse(readFileSync(join(entry.parentPath, entry.name), "utf8"));
    if (
      Array.isArray(value?.suite) ||
      (typeof value?.file === "string" &&
        typeof value.noted === "object" &&
        typeof value.frozen === "object")
    )
      found.push(value);
  }
  return found;
}

/** The sum of the counts of `entries` by their key, over every survey. */
function add(total, entries) {
  for (const [key, count] of Object.entries(entries)) total.set(key, (total.get(key) ?? 0) + count);
}

const folders = process.argv.slice(2);
/** The type-core test files of the suite, by their path under `tests/`. */
const typeCoreFiles = () =>
  suiteTestFiles("tests", ".test.ts").filter((path) => path.startsWith("type-core/"));
if (folders.length === 1 && folders[0] === "--items") {
  const own = dirname(import.meta.dirname);
  if (realpathSync(".") !== realpathSync(own))
    process.stderr.write(`the files of ${own}, not of this folder\n`);
  process.chdir(own);
  const items = typeCoreFiles().map((path) => `dist/tests/${path.replace(/\.ts$/u, ".js")}\n`);
  // (exit only once the list is written: an exit drops what a pipe has not taken yet)
  await new Promise((resolve) => process.stdout.write(items.join(""), resolve));
  process.exit(0);
}
if (folders.length === 0 || folders.some((folder) => folder.startsWith("-"))) {
  process.stderr.write("usage: node tools/retained-survey.mjs FOLDER... | --items\n");
  process.exit(2);
}
const files = new Set();
const noted = new Map();
const frozen = new Map();
const lists = new Map();
for (const survey of folders.flatMap(surveys)) {
  if (survey.suite !== undefined) {
    lists.set(survey.suite.join("\n"), survey.suite);
    continue;
  }
  files.add(survey.file.replace(/\.js$/u, ""));
  add(noted, survey.noted);
  add(frozen, survey.frozen);
}
const sum = (counts) => [...counts.values()].reduce((a, b) => a + b, 0);
const expected = lists.size === 0 ? typeCoreFiles() : new Set([...lists.values()].flat());
const missing = [...expected]
  .map((path) => basename(path, ".ts"))
  .filter((name) => !files.has(name))
  .sort();
process.stdout.write(
  `retained survey: ${files.size} files, ${sum(noted)} refusals, ${sum(frozen)} frozen writes\n`,
);
for (const [title, counts] of [
  ["refused", noted],
  ["frozen write", frozen],
])
  for (const [key, count] of [...counts].sort((a, b) => b[1] - a[1]))
    process.stdout.write(`  ${title} ${count}x: ${key}\n`);
for (const name of missing) process.stdout.write(`  not surveyed: ${name}\n`);
if (lists.size === 0)
  process.stdout.write(
    "  (which files it should hold is this checkout's: the survey carries no list)\n",
  );
if (lists.size > 1)
  process.stdout.write("  not of one commit: the folders' lists of test files differ\n");
process.exitCode = missing.length + noted.size + frozen.size > 0 || lists.size > 1 ? 1 : 0;

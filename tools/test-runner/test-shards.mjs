import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import {
  costlyTestFiles,
  costlyTestSeconds,
  otherTestSeconds,
  pretestSeconds,
  testFilesAtOnce,
} from "./costly-test-files.mjs";

/** The measured weights `tools/test-runner/costly-test-files.mjs` holds; a test passes fixed ones to pin the rule apart from them. */
const MEASURED = {
  costlyTestFiles,
  costlyTestSeconds,
  otherTestSeconds,
  pretestSeconds,
  testFilesAtOnce,
};

/**
 * The weights of shards that all start their tests at once (`--shard=i/N:even`): the pre-test checks run elsewhere, on
 * GitHub's runners of four cores in a job of their own (`tools/check/github-job.mjs`). Four files at once keep those cores
 * 95 to 99% busy, three 81 to 91%, and five gain nothing (2026-12-22).
 */
export const EVEN = { ...MEASURED, pretestSeconds: 0, testFilesAtOnce: 4 };

const secondsOf = (weights) => (file) =>
  weights.costlyTestSeconds[file] ?? weights.otherTestSeconds;

/** The seconds shard `index` of `count` spends before its tests: CI's last test job runs the pre-test checks first. */
const startSeconds = (index, count, weights) =>
  count > 1 && index === count ? weights.pretestSeconds : 0;

/**
 * The compiled test files of shard `index` (1-based) of `count`, in the order the full suite runs them (the costly
 * files first, `costlyTestFiles`). Each shard runs `testFilesAtOnce` files at once, so the files go longest first, ties
 * by name, to the shard that has a file slot free soonest, the last shard's slots starting after the pre-test checks:
 * the shards then end close together (#1638: CI's test phase as parallel jobs). Every file is in exactly one shard.
 */
export function shardFiles(files, index, count, weights = MEASURED) {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > count
  )
    throw new Error(`no shard ${index} of ${count}`);
  const seconds = secondsOf(weights);
  const byCost = (a, b) => seconds(b) - seconds(a) || (a < b ? -1 : a > b ? 1 : 0);
  const slots = Array.from({ length: count }, (_, shard) =>
    Array(weights.testFilesAtOnce).fill(startSeconds(shard + 1, count, weights)),
  );
  const mine = new Set();
  for (const file of [...files].sort(byCost)) {
    let [shard, slot] = [0, 0];
    for (const [s, times] of slots.entries())
      for (const [t, time] of times.entries())
        if (time < slots[shard][slot]) [shard, slot] = [s, t];
    slots[shard][slot] += seconds(file);
    if (shard === index - 1) mine.add(file);
  }
  return [
    ...weights.costlyTestFiles.filter((file) => mine.has(file)),
    ...[...files]
      .sort()
      .filter((file) => mine.has(file) && !weights.costlyTestFiles.includes(file)),
  ];
}

/**
 * The estimated seconds until shard `index` of `count` ends, given its files: the pre-test checks it runs first, then
 * its files `testFilesAtOnce` at once in the order given, each starting when a slot frees.
 */
export function shardSeconds(files, index, count, weights = MEASURED) {
  const seconds = secondsOf(weights);
  const slots = Array(weights.testFilesAtOnce).fill(startSeconds(index, count, weights));
  for (const file of files) slots[slots.indexOf(Math.min(...slots))] += seconds(file);
  return Math.max(...slots);
}

/** The folders under `tests/` that hold no test files, so the suite reads none of them: a closed list. */
const NOT_TEST_FOLDERS = new Set(["fixtures", "helpers"]);

/** The folders TypeScript's `include` patterns pass over at any depth, in any ASCII case, as a name that begins with `.`. */
const PACKAGE_FOLDER = /^(?:node_modules|bower_components|jspm_packages)$/u;

/** A test file's name, in any language Node's runner reads or the build compiles: `x.test.ts`, `x.test.mjs`. */
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;

/** The test files under `tests/` that another CI step runs, by folder and ending: a closed list the suite leaves out. */
const RUN_ELSEWHERE = [
  // (the property tool's own tests, `pnpm run test:families`)
  { folder: "families/property/test", ending: ".test.mjs" },
];

/**
 * Whether `name`, a path under `tests/` or `dist/tests/` with `/` between folders, is where the suite reads a test file
 * ending in `suffix`: at any depth, but not in `fixtures/` or `helpers/` at the top (`NOT_TEST_FOLDERS`), as
 * `player/x.test.js` or `player/debug/deeper/x.test.js`.
 */
export function isSuiteTestPath(name, suffix) {
  const parts = name.split("/");
  return name.endsWith(suffix) && (parts.length === 1 || !NOT_TEST_FOLDERS.has(parts[0]));
}

/**
 * The suite's files under `folder` (`tests/` or `dist/tests/`) whose names end in `suffix`, by their path under it
 * (`isSuiteTestPath`), regular files only, a file at the top by its name alone (the costly table's keys stay a flat
 * suite's). Any other test file (`TEST_FILE`) throws with its path, unless another step runs it (`RUN_ELSEWHERE`) or the
 * type core's list leaves it out (`leftOutTestFiles`).
 */
export function suiteTestFiles(folder, suffix) {
  const files = [];
  const notRun = [];
  const leftOut = new Set(leftOutTestFiles(folder, suffix));
  // (`tsc` compiles, and Node's globs match, no name that begins with `.`, nor anything in a `PACKAGE_FOLDER`)
  const read = (under, runs) => {
    for (const entry of readdirSync(join(folder, under), { withFileTypes: true })) {
      const name = under === "" ? entry.name : `${under}/${entry.name}`;
      if (leftOut.has(name)) continue;
      const listed =
        runs &&
        !entry.name.startsWith(".") &&
        !PACKAGE_FOLDER.test(entry.name.replace(/[A-Z]/gu, (letter) => letter.toLowerCase()));
      const elsewhere = RUN_ELSEWHERE.some(
        (run) => run.folder === under && name.endsWith(run.ending),
      );
      if (entry.isDirectory()) read(name, listed);
      else if (entry.isFile() && listed && isSuiteTestPath(name, suffix)) files.push(name);
      else if (entry.isFile() && TEST_FILE.test(name) && !(listed && elsewhere)) notRun.push(name);
    }
  };
  read("", true);
  if (notRun.length > 0) {
    const paths = notRun.sort().map((name) => join(folder, name));
    throw new Error(
      `${paths.join(", ")}: a test file the suite does not run (\`suiteTestFiles\`, ` +
        "tools/test-runner/test-shards.mjs)",
    );
  }
  return files.sort();
}

/**
 * The held lists of #5692, by their paths from the checkout: the type core's, and the Playroom's tests' and readers'
 * (#7354), one format, read as one list; and one entry of either on a line, with `kind: "differs"` where the test waits
 * on an answer that differs rather than on a refusal (#7288).
 */
export const HELD_LISTS = ["tests/helpers/core-refusals.ts", "tests/helpers/player-refusals.ts"];
const ENTRY =
  /^ {2}\{ file: ("(?:[^"\\]|\\.)*"), test: ("(?:[^"\\]|\\.)*"), issue: ([1-9][0-9]*)(, kind: "differs")? \},$/u;

/**
 * The entries of the `HELD_LISTS` beside the suite's `tests` folder, in their order, each `{ file, test, issue, kind,
 * line, list }` (`kind` `refused` or `differs`, `list` its module's path), or null where there is none. It reads each
 * list as text, every line of its `LISTED` array one entry, gives each to `check` as it reads it (which may throw), and
 * throws for a malformed line: the suite and the counters read them alike (`tools/counters.mjs`).
 */
export function refusalEntries(tests, check = () => {}) {
  const lists = HELD_LISTS.filter((list) => existsSync(join(tests, "..", list)));
  if (lists.length === 0) return null;
  return lists.flatMap((list) => {
    const path = join(tests, "..", list);
    return listedEntries(readFileSync(path, "utf8"), path, (read) => check({ ...read, list })).map(
      (read) => ({ ...read, list }),
    );
  });
}

/** The entries of a held list's text, read as `refusalEntries` reads each list; `label` names it in an error. */
export function listedEntries(text, label, check = () => {}) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("const LISTED"));
  const end = lines.indexOf("];", start);
  if (start < 0 || end < 0) throw new Error(`${label}: no LISTED array`);
  const entries = [];
  for (let at = start + 1; at < end; at += 1) {
    const entry = ENTRY.exec(lines[at]);
    if (entry === null) throw new Error(`${label}:${at + 1}: a malformed entry`);
    const read = {
      file: JSON.parse(entry[1]),
      test: JSON.parse(entry[2]),
      issue: Number(entry[3]),
      kind: entry[4] === undefined ? "refused" : "differs",
      line: at + 1,
    };
    check(read);
    entries.push(read);
  }
  return entries;
}

/**
 * The suite's files under `folder` that the `HELD_LISTS` leave out whole (their `test: "*"` entries, #5692), named as
 * `suiteTestFiles` names them; none where `folder` has no such list beside it. It throws for a malformed line
 * (`refusalEntries`) or a whole file that does not exist.
 */
export function leftOutTestFiles(folder, suffix) {
  const tests = suffix.endsWith(".ts") ? folder : join(folder, "..", "..", "tests");
  const left = [];
  // (each whole file checked as its line is read, so the first wrong line is named whatever is wrong with it)
  refusalEntries(tests, ({ file, test, line, list }) => {
    if (test !== "*") return;
    if (
      !file.startsWith("tests/") ||
      !file.endsWith(".test.ts") ||
      !existsSync(join(tests, "..", file))
    )
      throw new Error(
        `${join(tests, "..", list)}:${line}: ${file}: a whole-file entry whose file does not exist`,
      );
    left.push(`${file.slice("tests/".length, -".test.ts".length)}${suffix}`);
  });
  return left;
}

/** A compiled test file's name, as `suiteTestFiles` gives it: its path under `dist/tests/`, with `/` between folders. */
export function suiteName(file) {
  return relative(resolve("dist/tests"), file).split(sep).join("/");
}

/** Whether a test file, by its path under `tests/` or `dist/tests/`, is a type-core one: its own name says so. */
export function isTypeCoreTestFile(name) {
  return name.split("/").at(-1).startsWith("type-core-");
}

/**
 * `--shard=i/N`'s shard, or `null` for any other argument; a malformed one throws. `--shard=i/N:even` is a shard of N
 * without the pre-test checks before the last one's tests (`EVEN`).
 */
export function shardOption(argument) {
  if (!argument.startsWith("--shard")) return null;
  const found = /^--shard=(\d+)\/(\d+)(:even)?$/.exec(argument);
  const [index, count] = found === null ? [0, 0] : [Number(found[1]), Number(found[2])];
  if (count < 1 || index < 1 || index > count)
    throw new Error(`'${argument}' is not --shard=i/N with 1 <= i <= N`);
  return { index, count, ...(found[3] === undefined ? {} : { even: true }) };
}

// One job of a CI run on GitHub's free runners (docs/testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md, "CI on GitHub"), in a
// checkout of the head's files whose only parent is the base's, after `pnpm install`:
//
//   node tools/check/github-job.mjs checks        what check-2 runs before its tests, and the Playroom's type check
//   node tools/check/github-job.mjs shard-I-of-N  the build, then the compiled tests' shard I of N, shared out evenly
//   node tools/check/github-job.mjs listing       the build, then the files that can hold a listed test, for
//                                                 `tools/test-runner/main-listing.mjs`
//   node tools/check/github-job.mjs survey-I-of-N the build, then shard I of N of the type core's whole frozen survey
//                                                 (docs/TESTING.md)
//
// Together the checks and the shards run what `.forgejo/workflows/ci.yml`'s check-1 and check-2 run on the full path, but for their
// reported steps that read real history. Every part runs, whatever failed before it, but the tests after a failed build.
//
// Its last line is `ci-result {JSON}`, by which the driver on our side judges the job (the agents' tools, github_ci.py):
// `job`; `tree`, the tree it ran on; `ended`, `passed` or `failed`; `suite`, how many test files the whole suite has,
// which `checks` counts in `tests/` and a shard in `dist/tests/`; of a shard `files`, those that ran, `failed`, those of
// them that failed, and `tests`, node:test's counts; and of `checks` `names`, the sha256 of the suite's compiled files,
// sorted, one a line, and `reported`, the text of what never fails (the reading route's size). A job that prints no such
// line proves nothing: a part that a signal ended (out of memory, a limit) ends this script with exit 3 and without the
// line, so our own runners do the work.
//
// A shard records what each test file took in (`tools/test-runner/inputs/record.mjs`), as `record.json` in the folder
// `JOB_OUT` names, where it is set. With `TEST_RECORD`, the file of an earlier run's record, it also says in `reuse`
// that run's number (`run`), how many of the suite's files its record fits here (`fits`; `which`, their names' hash),
// what differs for all where none can fit (`shared`), and which of its own files of those failed (`wrong`): each passed
// there with the same inputs. With `TEST_LEAVE_OUT=1` it does not run its own files that fit but names them in `left`,
// and its record takes along what the earlier one holds of them. `files` are those that ran.
//
// A listing passes when its record is complete, whatever its tests did. It leaves the record in `JOB_OUT`, and its result
// line gives `files` and `outcomes`, how many of each the record is of. The tests' own output, some megabytes of failures the
// record holds too, is not printed.
//
// A survey leaves what its test files wrote in the folder `survey` of `JOB_OUT`, for `tools/retained-survey.mjs`. Its result
// line is a shard's, with no record; its `suite` counts the type-core files.
//
// Exit status: 0 passed, 1 failed, 2 usage, 3 no verdict.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carried } from "../test-runner/inputs/record.mjs";
import { EVEN, shardFiles, suiteTestFiles } from "../test-runner/test-shards.mjs";

/** `checks`' parts: each its name in the report and its command, `BASE` the base's commit. */
export const CHECKS = [
  ["pretest", "pnpm", "run", "check:pretest"],
  ["comment-limits", "node", "tools/oxlint/comments/check-comment-limits.mjs", "--base", "BASE"],
  ["imports-waiting-list", "node", "tools/repository-checks/imports.mjs", "--base", "BASE"],
  ["generator-version", "node", "tools/generated-comparison/version.mjs", "--base", "BASE"],
  ["typecheck-player", "pnpm", "run", "typecheck:player"],
];

const SHARD = /^shard-(\d+)-of-(\d+)$/u;
const SURVEY = /^survey-(\d+)-of-(\d+)$/u;
/**
 * The heap every Node process of a job may use, as on our CI runners: Node's own choice follows the machine's memory, and
 * `growth-stores.test.ts` ran out of the 2 GB it gives on a machine of 8 GB.
 */
const HEAP = "--max-old-space-size=4096";
/** The exit a shell gives a command a signal ended is above this. */
const SIGNALLED = 128;

const hashOf = (names) => createHash("sha256").update(names.join("\n")).digest("hex");

/** What the shards together must have run: the compiled files of the test files in `tests/`, counted and by name. */
export function suiteOf(sources) {
  const files = sources.map((file) => file.replace(/\.ts$/u, ".js")).sort();
  return { suite: files.length, names: hashOf(files) };
}

/** node:test's counts in a run's output (`ℹ tests 3600`), of its last summary. */
export function testCounts(output) {
  const counts = {};
  for (const [, name, count] of output.matchAll(
    /^ℹ (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gmu,
  ))
    counts[name] = Number(count);
  return counts;
}

/**
 * The test files that the compact output of a run of named files counts, by their path under `dist/tests/`, and those of
 * them that failed.
 */
export function filesCounted(output) {
  const counted = [...output.matchAll(/^ℹ dist\/tests\/(\S+\.test\.js): (.+)$/gmu)];
  const fails = /\d (?:failed|cancelled)\b|; (?:the file failed|it ran no test)/u;
  return {
    files: counted.map(([, file]) => file).sort(),
    failed: counted
      .filter(([, , counts]) => fails.test(counts))
      .map(([, file]) => file)
      .sort(),
  };
}

/** Runs a command, its output passed on and kept: whether it passed, `null` where a signal ended it, and the output. */
function part(command, args, env = {}) {
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(command, args, {
      env: { ...process.env, NODE_OPTIONS: HEAP, ...env },
      stdio: ["ignore", "pipe", "inherit"],
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      process.stdout.write(chunk);
      output += chunk;
    });
    child.on("error", () => resolve({ passed: null, output }));
    child.on("close", (code) =>
      resolve({ passed: code === null || code > SIGNALLED ? null : code === 0, output }),
    );
  });
}

/** A failed part's output as `ci-failures.mjs` reads a failed step's: from its failing tests on, or whole without any. */
export function failureOf(output) {
  const at = output.search(/^✖ failing tests:$/mu);
  return at === -1 ? output : output.slice(at);
}

/**
 * `part`, then its name and outcome on a line as `run-parallel.mjs` writes a step's; a failed one's failure stands again
 * below that line, where `ci-failures.mjs` looks: steps of the part's own may have ended what stands above it.
 */
async function named(name, command, args, env) {
  const from = performance.now();
  const result = await part(command, args, env);
  if (result.passed !== null)
    console.log(
      `\n[${name}] ${result.passed ? "PASS" : "FAIL"} (${((performance.now() - from) / 1000).toFixed(2)}s)`,
    );
  if (result.passed === false) process.stdout.write(failureOf(result.output));
  return result;
}

/** The `checks` job's result: its parts one after another, each named with its outcome as `run-parallel.mjs` names one. */
async function checks() {
  const base = spawnSync("git", ["rev-parse", "HEAD^"], { encoding: "utf8" }).stdout.trim();
  const passed = [];
  for (const [name, command, ...args] of CHECKS) {
    // (check:pretest names its own steps)
    const result = await (name === "pretest" ? part : named.bind(null, name))(
      command,
      args.map((arg) => (arg === "BASE" ? base : arg)),
    );
    if (result.passed === null) return null;
    passed.push(result.passed);
  }
  const route = await part("node", ["tools/reading-route-size.mjs", "--base", base]);
  return {
    passed: passed.every(Boolean),
    ...suiteOf(suiteTestFiles("tests", ".test.ts")),
    reported: route.output.slice(0, 8000),
  };
}

const build = (job) =>
  named(`${job}-build`, "pnpm", ["run", "build:tree"], { BUILD_SOURCEMAPS: "0" });

/** The result of the `listing` job (the header's rule). */
async function listing() {
  const built = await build("listing");
  if (built.passed === null) return null;
  if (!built.passed) return { passed: false };
  const folder = mkdtempSync(join(tmpdir(), "github-job-"));
  const out = process.env.JOB_OUT ?? folder;
  const [record, seconds] = [join(out, "record.json"), join(folder, "seconds.json")];
  const { status } = spawnSync(process.execPath, ["tools/test-output-filter.mjs"], {
    env: {
      ...process.env,
      CI: undefined, // (a held list's own run refuses CI, whose check this is not)
      NODE_OPTIONS: HEAP,
      BUILD_SOURCEMAPS: "0",
      TEST_FILES_AT_ONCE: String(EVEN.testFilesAtOnce),
      TEST_FILE_SECONDS: seconds,
      TEASESCRIPT_LISTED: "refusals",
      TEASESCRIPT_LISTED_SHARD: "1/1",
      TEASESCRIPT_LISTED_RECORD: record,
    },
    stdio: ["ignore", openSync(join(folder, "listed.txt"), "w"), "inherit"],
  });
  if (status === null || status > SIGNALLED || !existsSync(record) || !existsSync(seconds))
    return null;
  const ran = Object.entries(JSON.parse(readFileSync(seconds, "utf8")).seconds);
  const longest = ran.sort(([, a], [, b]) => b - a).slice(0, 5);
  console.log(`the longest: ${longest.map(([file, took]) => `${file} ${took} s`).join(", ")}`);
  const { complete, outcomes } = JSON.parse(readFileSync(record, "utf8"));
  // (the filter exits 1 for the listed tests that fail)
  return { passed: status <= 1 && complete === true, files: ran.length, outcomes: outcomes.length };
}

/** The result of `job`, shard `index` of `count`: the build, then its tests. */
async function shard(job, index, count) {
  const built = await build(job);
  if (built.passed === null) return null;
  if (!built.passed) return { passed: false, suite: null, files: [], tests: {} };
  const folder = mkdtempSync(join(tmpdir(), "github-job-"));
  const [seconds, fits] = ["seconds.json", "fits.json"].map((name) => join(folder, name));
  const out = process.env.JOB_OUT;
  const tests = await named(
    job,
    process.execPath,
    ["tools/test-output-filter.mjs", `--shard=${index}/${count}:even`],
    {
      BUILD_SOURCEMAPS: "0",
      TEST_FILES_AT_ONCE: String(EVEN.testFilesAtOnce),
      TEST_IN_FLIGHT_LATE_SECONDS: "540",
      TEST_FILE_SECONDS: seconds,
      ...(out === undefined ? {} : { TEST_INPUTS: join(out, "record.json") }),
      ...(process.env.TEST_RECORD === undefined ? {} : { TEST_FITS: fits }),
    },
  );
  // (the runner writes the seconds as it ends: without them it did not end by itself)
  if (tests.passed === null || !existsSync(seconds)) return null;
  const ran = JSON.parse(readFileSync(seconds, "utf8"));
  const earlier = existsSync(fits) ? JSON.parse(readFileSync(fits, "utf8")) : null;
  const record = join(out ?? folder, "record.json");
  if (earlier !== null && earlier.left.length > 0 && existsSync(record)) {
    const [own, before] = [record, process.env.TEST_RECORD].map((file) =>
      JSON.parse(readFileSync(file, "utf8")),
    );
    writeFileSync(record, `${JSON.stringify(carried(own, before, earlier.left))}\n`);
  }
  return {
    passed: tests.passed,
    suite: suiteTestFiles("dist/tests", ".test.js").length,
    files: Object.keys(ran.seconds).sort(),
    left: earlier?.left.sort() ?? [],
    failed: ran.failed,
    tests: testCounts(tests.output),
    ...(earlier === null
      ? {}
      : {
          reuse: {
            run: earlier.run,
            fits: earlier.fits.length,
            which: hashOf(earlier.fits.sort()),
            shared: earlier.shared,
            wrong: ran.failed.filter((file) => earlier.fits.includes(file)),
          },
        }),
  };
}

/** The result of `job`, shard `index` of `count` of the whole frozen survey: the build, then its test files. */
async function survey(job, index, count) {
  const built = await build(job);
  if (built.passed === null) return null;
  if (!built.passed) return { passed: false, suite: null, files: [], tests: {} };
  const suite = suiteTestFiles("dist/tests", ".test.js").filter((file) =>
    file.startsWith("type-core/"),
  );
  const files = shardFiles(suite, Number(index), Number(count), EVEN);
  const tests = await named(
    job,
    process.execPath,
    [
      "tools/test-output-filter.mjs",
      `--test-concurrency=${EVEN.testFilesAtOnce}`,
      ...files.map((file) => `dist/tests/${file}`),
    ],
    {
      CI: undefined, // (with it a test measures less than on our workers, whose survey this must equal)
      BUILD_SOURCEMAPS: "0",
      RETAINED_SURVEY: join(process.env.JOB_OUT ?? tmpdir(), "survey"),
    },
  );
  const counted = filesCounted(tests.output);
  // (the filter counts the files as it ends: without them it did not end by itself)
  if (tests.passed === null || counted.files.length === 0) return null;
  return { passed: tests.passed, suite: suite.length, ...counted, tests: testCounts(tests.output) };
}

/** The jobs that no number divides. */
const WHOLE = new Map([
  ["checks", checks],
  ["listing", listing],
]);

if (import.meta.main) {
  const job = process.argv[2] ?? "";
  const divided = SURVEY.test(job) ? survey : shard;
  const [, index, count] = SURVEY.exec(job) ?? SHARD.exec(job) ?? [];
  if (process.argv.length !== 3 || (!WHOLE.has(job) && index === undefined)) {
    console.error(
      "usage: node tools/check/github-job.mjs checks | listing | shard-I-of-N | survey-I-of-N",
    );
    process.exit(2);
  }
  const result = await (WHOLE.get(job) ?? divided)(job, index, count);
  if (result === null) {
    console.error(
      `github-job: ${job}: a part was ended by a signal or could not start: no verdict`,
    );
    process.exitCode = 3;
  } else {
    const { passed, ...rest } = result;
    const tree = spawnSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).stdout.trim();
    console.log(
      `ci-result ${JSON.stringify({ job, tree, ended: passed ? "passed" : "failed", ...rest })}`,
    );
    process.exitCode = passed ? 0 : 1;
  }
}

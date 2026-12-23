import { writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { runFilesAtOnce } from "./test-files-at-once.mjs";
import { TEST_LIMIT_MS, trackInFlight } from "./test-in-flight.mjs";
import { recorderEnvironment, recordOf, testEnvironment } from "./inputs/record.mjs";
import { listedSwitch, trackListed } from "./listed-outcomes.mjs";
import { expectedWholeFailures } from "./listed-spec.mjs";
import { suiteName } from "./test-shards.mjs";

// Runs the test files given as arguments in that order, each in its own process. A file whose process ended with exit
// 0 before its tests were done (`process.exit(0)`: `node:test` passes it with the tests it had reported, or as its file
// entry alone), or that registers no test or suite, is named and fails the run. A signal cancels the run as it cancels
// `node --test`, which stops the files' processes instead of leaving them running.

// (`TEASESCRIPT_LISTED_SHARD`: that shard of the given files that can hold a listed test; `listed-files.mjs` loads
// TypeScript, so it is loaded only then)
const { TEASESCRIPT_LISTED_SHARD: listedShard } = process.env;
const files =
  listedShard === undefined
    ? process.argv.slice(2)
    : (await import("./listed-files.mjs")).listedShardFiles(process.argv.slice(2), listedShard);
const atOnce = runFilesAtOnce({ files: files.length });
// (for this run alone: a test that starts a runner of its own must find its own figure)
delete process.env.TEST_FILES_AT_ONCE;
// A test runner option is any of Node's `--test…` or `--experimental-test…` options, also negated with `--no-`; Node
// reads `_` in an option's name as `-`, so `--test_name_pattern=x` is one too.
const testOptions = process.execArgv.filter((option) =>
  /^--(?:no-)?(?:experimental-)?test(?:-|$)/u.test(option.split("=", 1)[0].replaceAll("_", "-")),
);
if (testOptions.length > 0) {
  await new Promise((resolve) =>
    process.stderr.write(
      `run-test-files: it runs ${atOnce} files at once, as \`node --test\` does by default or fewer under a memory ` +
        `limit, and takes no test runner option: ${testOptions.join(" ")}.\n`,
      resolve,
    ),
  );
  process.exit(1);
}

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => controller.abort());

// (this run's alone, as its figure of files at once)
const { TEST_FILES_NAMED: named } = process.env;
delete process.env.TEST_FILES_NAMED;
/**
 * Writes the file `TEST_FILES_NAMED` names: each given file with what `result` says of it, so that a search of a queue
 * job's results says which shard ran a file (#8135). The tests run all the same without it.
 */
const nameFiles = (result) => {
  if (!named) return;
  try {
    writeFileSync(named, files.map((file) => `${file}\t${result(file)}\n`).join(""));
  } catch (error) {
    process.stderr.write(`run-test-files: the list of its test files: ${error.message}\n`);
  }
};
const NO_RESULT = "no result: the run did not end";
// (what stands where the run is killed)
nameFiles(() => NO_RESULT);

// (`TEASESCRIPT_LISTED=plain` or `refusals`: each listed test's outcome, `listed-outcomes.mjs`; a refused switch throws
// before any file starts)
const listed = listedSwitch();
// (`TEST_INPUTS`: the file to write the record of what each passing test file took in to, `inputs/record.mjs`)
const { TEST_INPUTS: inputsFile, ...given } = process.env;
// (a record decides nothing here: without one, for whatever reason, the tests run and are judged as ever)
const recording = (what, make) => {
  try {
    return make();
  } catch (error) {
    process.stderr.write(
      `run-test-files: no record of what the tests took in: ${what}: ${error.message}\n`,
    );
    return null;
  }
};
const recorder =
  inputsFile === undefined ? null : recording("the recorder", () => recorderEnvironment());
const environment = recorder === null ? given : testEnvironment(given);
const tests = run({
  files,
  env: { ...environment, ...recorder },
  concurrency: atOnce,
  isolation: "process",
  timeout: TEST_LIMIT_MS,
  // (no `forceExit`: with it, a full run reported 3899 of 3952 tests and exited 0, job 1111163300ceb7)
  signal: controller.signal,
});
// (CI gives the seconds after which every running file is named at each look, below its job's limit: #3299)
const late = Number(process.env.TEST_IN_FLIGHT_LATE_SECONDS);
trackInFlight((type, listener) => tests.on(type, listener), {
  late: Number.isFinite(late) && late > 0 ? late * 1000 : Infinity,
});
const finishListed = listed
  ? trackListed((type, listener) => tests.on(type, listener), { refusals: listed === "refusals" })
  : () => {};
// (a listed run's spec output shows a whole-file entry's expected failure as such, `listed-spec.mjs`)
const expected = listed ? expectedWholeFailures() : (event) => event;
const seconds = {};
// The files whose tests were all done, and those `node:test` failed as a whole (a killed process): a given file in
// neither ended early. A file's process sends its own summary, with its path, once its last test has ended and it held
// one (Node 26); the run's summary has no `file`. A result is the given file's that ran it (`entryFile`), whichever
// module registered the test; a file's own entry has no `entryFile`.
const finished = new Set();
const failedWhole = new Set();
// (each file with a failed result, by its name under `dist/tests/`, which a red integration run reports: player-tests.mjs)
const failed = new Set();
tests.on("test:complete", (data) => {
  if (data.nesting !== 0) return;
  // (a failing `test.todo` fails neither its file nor the run)
  const fails = !data.details.passed && data.todo === undefined;
  if (fails && (data.entryFile ?? data.file) !== undefined)
    failed.add(suiteName(data.entryFile ?? data.file));
  // (a result may have no source location, as a test registered from a microtask: it is still its entry file's)
  if (data.entryFile !== undefined || data.file === undefined) return;
  // (its seconds are kept by its path under `dist/tests/`, which for a file at the top is its name, as
  // `suiteTestFiles` names it)
  seconds[suiteName(data.file)] = data.details.duration_ms / 1000;
  if (!data.details.passed) failedWhole.add(data.file);
});
tests.on("test:summary", (summary) => {
  if (summary.file !== undefined) finished.add(summary.file);
  if (!summary.success) process.exitCode = 1;
});
// A signal to the whole process group, as from Ctrl+C, also ends the filter that reads stdout, so the results may find no
// reader. The same signal ends the files' processes, and this process can report one of them before its own signal
// listener runs, so a write can fail before the run is cancelled. A reader that has gone stops the run, whichever came
// first. (stdout stays open for the listed run's last lines, `finishListed`)
await pipeline(
  tests,
  async function* (events) {
    for await (const event of events) yield expected(event);
  },
  spec(),
  process.stdout,
  { end: false },
).catch((error) => {
  if (error.code !== "EPIPE") throw error;
  controller.abort();
  process.exitCode = 1;
});
const unfinished = files
  .map((given) => resolve(given))
  .filter((file) => !controller.signal.aborted && !finished.has(file) && !failedWhole.has(file));
finishListed(unfinished.length);
for (const file of unfinished) {
  process.stderr.write(
    `run-test-files: ${relative(process.cwd(), file)} did not run all its tests: its process ended before they were done, or it has none\n`,
  );
  failed.add(suiteName(file));
  process.exitCode = 1;
}
if (process.env.TEST_FILE_SECONDS)
  writeFileSync(
    process.env.TEST_FILE_SECONDS,
    `${JSON.stringify({ filesAtOnce: atOnce, seconds, failed: [...failed].sort() })}\n`,
  );
nameFiles((file) => {
  // (a stopped run reports each file it cut off, or never started, as failed)
  if (controller.signal.aborted && !finished.has(resolve(file))) return NO_RESULT;
  return failed.has(suiteName(resolve(file))) ? "failed" : "passed";
});
if (recorder !== null && !controller.signal.aborted)
  recording("their record", () => {
    const names = files.map((file) => suiteName(resolve(file)));
    const passed = new Set(names.filter((name) => !failed.has(name)));
    const record = recordOf(recorder.INPUTS_TO, passed, { env: environment });
    writeFileSync(inputsFile, `${JSON.stringify(record)}\n`);
  });

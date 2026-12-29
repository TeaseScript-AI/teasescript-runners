// Measures what `tools/test-runner/costly-test-files.mjs` records: each compiled test file's seconds, from its process's start to its
// end, and the seconds of the checks CI's last test job runs before its tests (`pnpm run check:pretest`). `--write`
// rewrites `tools/test-runner/costly-test-files.mjs`; `--raw FILE` keeps the measurement.
//
// `--from-ci RUN ...` (with `gh`) takes them from CI's own runs of the suite, the machines the shards balance: each test
// job keeps its files' seconds as an artifact for 7 days (`TEST_FILE_SECONDS`, `.github/workflows/ci.yml`), the jobs
// API gives the pre-test step's seconds, and each file counts its median over the runs, at least three since CI's
// runners vary. A run counts its last attempt (re-running a run removes its earlier attempts' artifacts), when every
// test step ("Build and run tests, shard i of N") and its pre-test step passed, whatever the run's own conclusion.
// `--from-ci --base-branch BRANCH` takes the first three matches among CI's latest hundred passed pull-request runs into
// BRANCH, and names them. They may be of one pull request or one head and may predate BRANCH's tip; the current checkout
// supplies the file set. GitHub names a run's pull requests only while they are open, so a run of a merged pull request
// is passed over. The module records the runs taken.
//
// `--from-forgejo RUN ...` reads the temporary Forgejo's CI runs (`tools/issues/forge.mjs` takes the token), which keep
// no artifact: each test job prints its files' seconds on one line of its log (`.forgejo/workflows/ci.yml`), and a run
// is its `id` in `GET …/actions/runs?event=pull_request`, not the web page's number. A job run again replaces its steps
// and log, so a run counts each job's last attempt.
// A run counts as with `--from-ci`, a run of a narrower path passed over, named, but its runners differ (the desktop's
// run 7 files at once, the laptop's 5, `/opt/apps/forgejo/README.md`), so each test job counts on its own: those at the
// largest value among the runs are kept and the others named on standard error, each file counts its median over at
// least three kept jobs, and the pre-test seconds come from the kept jobs that ran that step. A file fewer kept jobs
// measured (a new one the laptop alone ran) keeps its previous weight, named: its listed seconds, or else the others'
// mean. `--from-forgejo --base-branch BRANCH` takes CI's newest passed pull-request runs into BRANCH, of its latest
// hundred, until every file has three kept jobs' seconds, or else the newest that measure as many files three times as
// all of them do, and names them. Requests go 500 ms apart, or
// `MEASURE_TEST_FILES_GAP_MS` apart.
//
// For a local look, `TEST_FILE_SECONDS=<file> pnpm test` writes each file's seconds, which do not predict CI's (#1719).

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ForgeError,
  PAGE,
  forgeFromEnvironment,
  forgeRequest,
  redactingOutput,
} from "../issues/forge.mjs";
import { costlyTestSeconds, otherTestSeconds } from "./costly-test-files.mjs";
import { isTypeCoreTestFile, suiteTestFiles } from "./test-shards.mjs";

const stderr = redactingOutput(process.stderr, process.env);
const usage =
  "Usage: node tools/test-runner/measure-test-files.mjs [--write] [--raw FILE] (--from-ci RUN ... | --from-ci --base-branch BRANCH | --from-forgejo RUN ... | --from-forgejo --base-branch BRANCH)\n";
const argv = process.argv.slice(2);
const write = argv[0] === "--write";
if (write) argv.shift();
let raw = null;
if (argv[0] === "--raw" && argv.length >= 2)
  [raw] = argv
    .splice(0, 2)
    .slice(1)
    .map((p) => resolve(p));
const forgejo = argv[0] === "--from-forgejo";
const fromRuns = argv[0] === "--from-ci" || forgejo;
const base = fromRuns && argv[1] === "--base-branch" ? argv[2] : null;
const fromCi = fromRuns && base === null ? argv.slice(1) : null;
if (
  !fromRuns ||
  // (`--base-branch` only after `--from-ci` or `--from-forgejo`, then a branch: never with runs, nor without a branch)
  (argv.includes("--base-branch") && (argv.length !== 3 || !base || base.startsWith("-"))) ||
  // (a run is its id, digits only: an option among the runs, in any spelling, is refused here, not asked of gh)
  (fromCi !== null && !fromCi.every((id) => /^[1-9]\d*$/u.test(id))) ||
  (fromCi !== null && new Set(fromCi).size !== fromCi.length) ||
  (fromCi !== null && fromCi.length < 3)
) {
  stderr.write(
    `${usage}(--from-ci and --from-forgejo take three distinct run ids or more, or --base-branch and a branch, not both;\n` +
      "for a local look, `TEST_FILE_SECONDS=<file> pnpm test` writes each file's seconds)\n",
  );
  process.exit(1);
}

// The files listed by name: every type-core file, whose cost grows with the checker's tests, and any other of this many
// seconds or more. The rest count their mean.
const listedSeconds = 10;
const target = new URL("./costly-test-files.mjs", import.meta.url);
const fail = (lines) => {
  stderr.write(lines.map((line) => `measure-test-files: ${line}\n`).join(""));
  process.exit(1);
};

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// (how to give the runs instead, which each refusal of `--base-branch` adds)
const giveRuns =
  "find runs with `gh run list --workflow ci.yml --event pull_request --limit 100 --json databaseId,headSha,conclusion`, then give them: --from-ci RUN ...";

/** The ids of the newest three CI runs that passed for a pull request into `branch`, named on standard error. */
function runsInto(branch) {
  // (each run's id and its pull requests' bases only: a hundred whole runs pass the output buffer's 1 MiB)
  let passed;
  try {
    passed = JSON.parse(
      gh(
        "api",
        "repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=100",
        "-q",
        "[.workflow_runs[] | {id, bases: [.pull_requests[].base.ref]}]",
      ),
    );
  } catch (error) {
    fail([
      `cannot read CI's passed pull-request runs (${error.message.split("\n")[0]}): give the runs`,
      giveRuns,
    ]);
  }
  // (the shape the projection makes; anything else is refused, not read)
  const run = (found) =>
    Number.isSafeInteger(found?.id) &&
    found.id > 0 &&
    Array.isArray(found.bases) &&
    found.bases.every((name) => typeof name === "string");
  if (!Array.isArray(passed) || !passed.every(run))
    fail([
      "CI's passed pull-request runs did not read as a list of ids and base branches: give the runs",
      giveRuns,
    ]);
  const into = passed.filter((run) => run.bases.includes(branch));
  if (into.length < 3)
    fail([
      `${into.length} of CI's newest passed runs are for an open pull request into ${branch}, not 3: give the runs`,
      giveRuns,
    ]);
  const ids = [];
  for (const found of into) {
    if (ids.length === 3) break;
    const id = String(found.id);
    const path = narrowerPath(runJobs(id));
    if (path !== null)
      stderr.write(
        `measure-test-files: run ${id} took CI's ${path} path, which runs no shard: passed over\n`,
      );
    else ids.push(id);
  }
  if (ids.length < 3)
    fail([
      `${ids.length} of CI's newest passed runs into ${branch} ran the shards, not 3: give the runs`,
      giveRuns,
    ]);
  stderr.write(
    `measure-test-files: runs ${ids.join(", ")}, the newest passed for a pull request into ${branch}\n`,
  );
  return ids;
}

/** A run's jobs, its last attempt's: re-running a run removes the artifacts of its earlier attempts. */
const runJobs = (runId) =>
  JSON.parse(gh("api", `repos/{owner}/{repo}/actions/runs/${runId}/jobs`, "-q", ".jobs"));

/**
 * The steps that stand for the shards where none ran on our runners, by path: check-2's on CI's narrower paths
 * (`.github/workflows/ci.yml`), and on GitHub's free runners the job `github`'s (`.forgejo/workflows/ci.yml`).
 */
const NARROWER_STEPS = new Map([
  ["Build and run the tests that read documents", "short"],
  ["Build and run the player path's tests", "player"],
  ["GitHub's runners did this run", "github"],
]);

/** The narrower path a run took, which runs no shard (`--base-branch` and `--from-forgejo` pass over it), or null. */
const narrowerPath = (jobs) =>
  jobs
    .flatMap((job) => job.steps ?? [])
    .filter((found) => found.conclusion === "success" && NARROWER_STEPS.has(found.name))
    .map((found) => NARROWER_STEPS.get(found.name))[0] ?? null;

/** A run's number of test steps and its pre-test step's seconds, from its jobs' steps, or a refusal unless all passed. */
function passedSteps(runId, conclusion, jobs) {
  const path = narrowerPath(jobs);
  if (path !== null)
    fail([`run ${runId} took CI's ${path} path, which runs no shard: give another run`]);
  // (the run counts by its test steps, "shard i of N": all N passed, so no shard is missing whose files the other
  // runs would then cover alone; the run's own conclusion can differ, as a run cancelled after its jobs passed)
  const shards = jobs
    .flatMap((job) => job.steps ?? [])
    .filter((found) => found.name.startsWith("Build and run tests"));
  const counts = new Set(shards.map((found) => /, shard \d+ of (\d+)$/u.exec(found.name)?.[1]));
  const count = Number([...counts][0]);
  if (
    counts.size !== 1 ||
    !(count > 0) ||
    shards.length !== count ||
    shards.some((found) => found.conclusion !== "success")
  )
    fail([`run ${runId}'s test steps did not all pass (run ${conclusion})`]);
  const step = jobs
    .flatMap((job) => job.steps ?? [])
    .find((found) => found.name === "Check source before the tests");
  if (step?.conclusion !== "success") fail([`run ${runId} has no passed pre-test step`]);
  return { count, pretest: (Date.parse(step.completed_at) - Date.parse(step.started_at)) / 1000 };
}

/** A run's test jobs' kept seconds (`kept`, one `{ filesAtOnce, seconds }` each), refused unless every test job kept them. */
function keptJobs(runId, conclusion, count, kept) {
  if (kept.length !== count)
    fail([`run ${runId} kept ${kept.length} test jobs' seconds, not ${count}`]);
  if (conclusion !== "success")
    stderr.write(
      `measure-test-files: run ${runId} ended ${conclusion}, but its ${count} test steps passed: counted\n`,
    );
  return kept;
}

/** A GitHub run's record from its test jobs' kept seconds, refused unless they all ran one number of files at once. */
function runSeconds(runId, commit, conclusion, { count, pretest }, kept) {
  keptJobs(runId, conclusion, count, kept);
  const atOnce = new Set(kept.map((found) => found.filesAtOnce));
  if (atOnce.size !== 1)
    fail([`run ${runId}'s test jobs ran ${[...atOnce].join(" and ")} files at once`]);
  const seconds = Object.assign({}, ...kept.map((found) => found.seconds));
  return { run: runId, commit, pretest, filesAtOnce: [...atOnce][0], seconds };
}

/** CI's runs: each run's files' seconds (every test job's artifact), its pre-test step's seconds and its commit. */
function ciRuns(ids) {
  return ids.map((runId) => {
    const where = `repos/{owner}/{repo}/actions/runs/${runId}`;
    const { head_sha: commit, conclusion } = JSON.parse(gh("api", where));
    const steps = passedSteps(runId, conclusion, runJobs(runId));
    const folder = mkdtempSync(join(tmpdir(), "measure-test-files-ci-"));
    gh("run", "download", runId, "--pattern", "test-file-seconds-*", "--dir", folder);
    const kept = readdirSync(folder).map((name) =>
      JSON.parse(readFileSync(join(folder, name, "test-file-seconds.json"), "utf8")),
    );
    return runSeconds(runId, commit, conclusion, steps, kept);
  });
}

// The line on which a Forgejo test job prints its files' seconds, after the log's timestamp (`.forgejo/workflows/ci.yml`)
const keptLine = /^\S+ test-file-seconds (\{.*\})$/mu;
// The newest passed pull-request runs `--from-forgejo --base-branch` reads, as `--from-ci`'s hundred
const forgejoListPages = 2;

/** One Forgejo CI run, counted as `ciRuns` counts GitHub's: its commit and test jobs with their logs' seconds; null, named, for a narrower path. */
async function forgejoRun(get, runId) {
  const { commit_sha: commit, status: conclusion } = await get(`/actions/runs/${runId}`);
  // (a job's steps come only with the job itself; Forgejo's names their fields as GitHub's below)
  const jobs = [];
  for (const { id } of await get(`/actions/runs/${runId}/jobs`)) {
    const { steps } = await get(`/actions/jobs/${id}`);
    jobs.push({
      id,
      steps: (steps ?? []).map((step) => ({
        name: step.name,
        number: step.number,
        conclusion: step.status,
        started_at: step.started,
        completed_at: step.stopped,
      })),
    });
  }
  const path = narrowerPath(jobs);
  if (path !== null) {
    stderr.write(
      `measure-test-files: run ${runId} took CI's ${path} path, which runs no shard: passed over\n`,
    );
    return null;
  }
  const { count } = passedSteps(runId, conclusion, jobs);
  const kept = [];
  for (const job of jobs) {
    if (!job.steps.some((found) => found.name.startsWith("Build and run tests"))) continue;
    const step = job.steps.find((found) => found.name === "Keep each test file's seconds");
    const log = step && (await get(`/actions/jobs/${job.id}/logs?step=${step.number}`));
    const line = keptLine.exec(typeof log === "string" ? log : "")?.[1];
    if (line === undefined)
      fail([
        `run ${runId}'s job ${job.id} printed no test files' seconds in its log (a run before they were printed?)`,
      ]);
    // (the pre-test step, which `passedSteps` found passed, in the job that ran it)
    const pretest = job.steps.find((found) => found.name === "Check source before the tests");
    kept.push({
      job: job.id,
      ...JSON.parse(line),
      pretest:
        pretest && (Date.parse(pretest.completed_at) - Date.parse(pretest.started_at)) / 1000,
    });
  }
  return { run: runId, commit, jobs: keptJobs(runId, conclusion, count, kept) };
}

/** The given runs, or with `ids` null those `forgejoRun` reads into `base` until `suite` is measured; narrower paths left out. */
async function forgejoRuns(ids, suite) {
  let forge;
  try {
    forge = forgeFromEnvironment(process.env);
  } catch (error) {
    fail([error.message]);
  }
  // (the forge's README: at most two requests a second)
  const gapText = process.env.MEASURE_TEST_FILES_GAP_MS ?? "500";
  if (!/^\d{1,6}$/u.test(gapText))
    fail([`MEASURE_TEST_FILES_GAP_MS is not a whole number of milliseconds`]);
  const gap = Number(gapText);
  let last = 0;
  const get = async (path) => {
    const wait = last + gap - Date.now();
    if (wait > 0) await delay(wait);
    last = Date.now();
    return (await forgeRequest(forge, fetch, "GET", path)).data;
  };
  stderr.write(
    `measure-test-files: about 10 requests a run, ${ids === null ? `up to ${forgejoListPages * PAGE} runs` : `${ids.length} runs`}, ${gap} ms apart\n`,
  );
  const runs = [];
  // (whether `run`, the list's record, is into `base`, then the run itself; a run that does not read is named)
  const take = async (runId, run) => {
    try {
      if (run && JSON.parse(run.event_payload ?? "null")?.pull_request?.base?.ref !== base) return;
      const found = await forgejoRun(get, runId);
      if (found !== null) runs.push(found);
    } catch (error) {
      if (!(error instanceof ForgeError || error instanceof SyntaxError)) throw error;
      fail([`cannot read Forgejo's run ${runId}: ${error.message}`]);
    }
  };
  try {
    if (ids !== null) {
      for (const runId of ids) await take(runId);
      return runs;
    }
    const seen = new Set();
    for (let page = 1; page <= forgejoListPages; page++) {
      const listed = (
        await get(
          `/actions/runs?event=pull_request&status=success&workflow_id=ci.yml&limit=${PAGE}&page=${page}`,
        )
      )?.workflow_runs;
      if (!Array.isArray(listed) || !listed.every((found) => Number.isSafeInteger(found?.id)))
        fail([`Forgejo's passed pull-request runs, page ${page}, did not read as a list of runs`]);
      // (a run the list moved onto this page is read once)
      for (const found of listed.filter(({ id }) => !seen.has(id))) {
        seen.add(found.id);
        await take(String(found.id), found);
        if (keptOf(runs, suite).enough) return named(runs);
      }
      if (listed.length < PAGE) break;
    }
    return named(newestEnough(runs, suite));
  } catch (error) {
    if (!(error instanceof ForgeError || error instanceof SyntaxError)) throw error;
    fail([`cannot read Forgejo's passed pull-request runs: ${error.message}`]);
  }
}

/** The newest of `runs` that give as many files three kept measurements, and a pre-test, as all of them: older add none. */
function newestEnough(runs, suite) {
  const all = keptOf(runs, suite);
  const done = ({ few, pretests }) =>
    few.length === all.few.length && (pretests.length > 0 || all.pretests.length === 0);
  let count = 1;
  while (count < runs.length && !done(keptOf(runs.slice(0, count), suite))) count++;
  return runs.slice(0, count);
}

/** `runs`, named on standard error as those `--base-branch` took. */
function named(runs) {
  if (runs.length === 0)
    fail([
      `no passed pull-request run into ${base} among Forgejo's newest ${forgejoListPages * PAGE} ran the shards`,
    ]);
  stderr.write(
    `measure-test-files: runs ${runs.map((found) => found.run).join(", ")}, the newest passed for a pull request into ${base}\n`,
  );
  return runs;
}

/** Forgejo's test jobs of `runs`, those kept (at the largest files-at-once value), and each file's kept seconds. */
function keptOf(runs, suite) {
  const jobs = runs.flatMap((found) => found.jobs);
  const atOnce = Math.max(...jobs.map((job) => job.filesAtOnce));
  const kept = jobs.filter((job) => job.filesAtOnce === atOnce);
  const pretests = kept.flatMap((job) => job.pretest ?? []);
  const measuredBy = Object.fromEntries(
    suite.map((file) => [file, kept.flatMap((job) => job.seconds[file] ?? [])]),
  );
  const few = suite.filter((file) => measuredBy[file].length < 3);
  return {
    jobs,
    atOnce,
    kept,
    pretests,
    measuredBy,
    few,
    enough: few.length === 0 && pretests.length > 0,
  };
}

/**
 * The measurement from Forgejo's runs, of `suite`'s files: only the test jobs at the largest files-at-once value. A file
 * that fewer than three of them measured keeps its previous weight: its listed seconds, or else the others' mean.
 */
function forgejoMeasured(runs, suite) {
  if (runs.length === 0) fail(["none of the runs ran the shards"]);
  const { jobs, atOnce, kept, pretests, measuredBy, few } = keptOf(runs, suite);
  for (const found of runs) {
    const left = found.jobs.filter((job) => job.filesAtOnce !== atOnce);
    if (left.length > 0)
      stderr.write(
        `measure-test-files: run ${found.run}: left out ${left.map((job) => `job ${job.job} (${job.filesAtOnce} files at once, not ${atOnce})`).join(", ")}\n`,
      );
  }
  if (pretests.length === 0)
    fail([
      `no kept test job ran the pre-test step: give a run whose pre-test job ran ${atOnce} files at once`,
    ]);
  // (each run gives a file one kept job's seconds as often as the given runs kept their test jobs)
  const runsMore = (count) => Math.ceil((3 - count) / (kept.length / jobs.length));
  for (const file of few)
    stderr.write(
      `measure-test-files: ${file}: measured by ${measuredBy[file].length} kept test jobs, not 3, so it keeps ${file in costlyTestSeconds ? `its listed ${costlyTestSeconds[file]} s` : "the other files' mean"}; about ${runsMore(measuredBy[file].length)} runs more would likely give them\n`,
    );
  return {
    source: `--from-forgejo ${runs.map((found) => found.run).join(" ")}`,
    from: `Forgejo's CI runs ${runs.map((found) => `${found.run} (${found.commit.slice(0, 9)})`).join(", ")}, their ${kept.length} test jobs that ran the most files at once${few.length > 0 ? ` (${few.length} files that fewer of them measured kept their previous weight)` : ""}`,
    filesAtOnce: atOnce,
    pretestSeconds: median(pretests),
    atPreviousMean: few.filter((file) => !(file in costlyTestSeconds)).length,
    fileSeconds: Object.fromEntries(
      suite.flatMap((file) =>
        measuredBy[file].length >= 3
          ? [[file, median(measuredBy[file])]]
          : file in costlyTestSeconds
            ? [[file, costlyTestSeconds[file]]]
            : [],
      ),
    ),
    runs,
  };
}

// (the suite as the checkout has it: a file no run measured is refused, one the checkout lost is left out)
const checkoutSuite = () =>
  suiteTestFiles(join(import.meta.dirname, "../../tests"), ".test.ts").map((file) =>
    file.replace(/\.ts$/, ".js"),
  );

let measured;
if (forgejo) {
  const suite = checkoutSuite();
  measured = forgejoMeasured(await forgejoRuns(fromCi, suite), suite);
} else {
  const runs = ciRuns(fromCi ?? runsInto(base));
  const suite = checkoutSuite();
  const unmeasured = suite.filter((file) =>
    runs.every((found) => found.seconds[file] === undefined),
  );
  if (unmeasured.length > 0) fail(unmeasured.map((file) => `no CI run measured ${file}`));
  const atOnce = new Set(runs.map((found) => found.filesAtOnce));
  if (atOnce.size !== 1) fail([`the runs ran ${[...atOnce].join(" and ")} files at once`]);
  measured = {
    source: `--from-ci ${runs.map((found) => found.run).join(" ")}`,
    from: `CI runs ${runs.map((found) => `${found.run} (${found.commit.slice(0, 9)})`).join(", ")}`,
    filesAtOnce: [...atOnce][0],
    pretestSeconds: median(runs.map((found) => found.pretest)),
    fileSeconds: Object.fromEntries(
      suite.map((file) => [file, median(runs.flatMap((found) => found.seconds[file] ?? []))]),
    ),
    runs,
  };
}

const sorted = Object.entries(measured.fileSeconds).sort(
  ([a, x], [b, y]) => y - x || (a < b ? -1 : 1),
);
const listed = sorted.filter(
  ([file, seconds]) => isTypeCoreTestFile(file) || seconds >= listedSeconds,
);
const others = sorted.filter((entry) => !listed.includes(entry));
// (with no other file measured, as when every one kept its previous weight, the mean stays the previous one)
const mean =
  others.length === 0
    ? otherTestSeconds
    : others.reduce((sum, [, seconds]) => sum + seconds, 0) / others.length;
const moduleText = `// Generated by \`node tools/test-runner/measure-test-files.mjs --write ${measured.source}\` from
// ${measured.from}; ${measured.filesAtOnce} files at once. Regenerate it from three CI runs or more when a test file's
// cost changes much. A new type-core test file runs in full without an entry, which the coordinator lands from the
// merge's CI runs (\`check-changed\` and \`tools/test-runner/test-shards.test.mjs\` name it until then).
// The full suite starts the listed files first, costliest first, and CI's test jobs share the files out by these
// seconds (\`tools/test-runner/test-shards.mjs\`).

/** Each compiled type-core test file's seconds, and every other's of ${listedSeconds} s or more, costliest first. */
export const costlyTestSeconds = {
${listed.map(([file, seconds]) => `  ${JSON.stringify(file)}: ${Math.max(1, Math.round(seconds))},`).join("\n")}
};

/** The seconds of every other test file in the same runs, ${others.length > 0 ? `their mean (${others.length} files${measured.atPreviousMean ? `, not the ${measured.atPreviousMean} that kept their previous weight` : ""})` : "none measured, so the previous mean"}. */
export const otherTestSeconds = ${mean.toFixed(1)};

/** The seconds of the checks CI's last test job runs before its tests (\`check:pretest\`). */
export const pretestSeconds = ${Math.round(measured.pretestSeconds)};

/** The test files one CI test job runs at once: \`node --test\`'s default on CI's four CPUs. */
export const testFilesAtOnce = ${measured.filesAtOnce};

export const costlyTestFiles = Object.keys(costlyTestSeconds);
`;

// (after a failed write under --write, the module's earlier text is written back where it had one)
const previous = existsSync(target) ? readFileSync(target, "utf8") : null;
try {
  if (raw !== null) writeFileSync(raw, `${JSON.stringify(measured, null, 1)}\n`);
  if (write) writeFileSync(target, moduleText);
} catch (error) {
  if (write && previous !== null) writeFileSync(target, previous);
  throw error;
}
process.stdout.write(
  `measure-test-files: ${sorted.length} files, ${sorted.reduce((sum, [, s]) => sum + s, 0).toFixed(0)} s summed, ` +
    `pre-test checks ${measured.pretestSeconds.toFixed(0)} s, ${measured.filesAtOnce} files at once, from ${measured.from}\n`,
);

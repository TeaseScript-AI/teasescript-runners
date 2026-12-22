import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

// A test run that focused-run left on the queue (its exit 3: the job had not ended at the caller's bound or the queue's
// wait cap) has its result pending, which is no failure. The job is kept per worktree and run, in the git folder, so
// that the same run again checks it before it queues a replacement, and queues one only once sx-job reports it ended.

/** The line `pnpm run check` reads a pending result from: the job's id, and the command that waits for its result. */
export const PENDING = /^ℹ test-output-filter: result pending: queue job (\S+) /mu;

/** `PENDING`'s line for `job`. */
export const pendingLine = (job) =>
  `ℹ test-output-filter: result pending: queue job ${job} has not ended, which is no failure; \`sx-job wait ${job}\` ` +
  "waits for its result\n";

/**
 * The job focused-run's standard error (`stderr`) names where it exits 3: sx-job's `NOT ENDED` line at the queue's
 * wait cap (`… to wait on: sx-job wait ID …`), or its own `focused-run: queue job ID not ended at …` at the caller's
 * bound; the last such line counts.
 */
export function leftJob(stderr) {
  for (const line of stderr.split("\n").reverse()) {
    const job =
      /^sx-job wait: NOT ENDED: .*\bto wait on: sx-job wait ([^\s`'"]+)/u.exec(line)?.[1] ??
      /^focused-run: queue job (\S+) not ended at /u.exec(line)?.[1];
    if (job !== undefined) return job;
  }
  return undefined;
}

/** The file in `cwd`'s git folder that keeps each run's pending job, or undefined outside a git checkout. */
function keptIn(cwd) {
  const found = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", "test-output-filter-pending.json"],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return found.status === 0 ? found.stdout.trim() : undefined;
}

/** The jobs `file` keeps by run: `{}` where it does not exist; throws where it cannot be read or holds no such record. */
function kept(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  const jobs = JSON.parse(text);
  if (typeof jobs !== "object" || jobs === null || Array.isArray(jobs))
    throw new Error("not a record of jobs by run");
  return jobs;
}

/**
 * Keeps `job` as `run`'s pending job in `cwd`'s checkout (`job` undefined: forgets it), replacing the file whole; throws
 * where the record cannot be read or written.
 */
export function keepPending(cwd, run, job) {
  const file = keptIn(cwd);
  if (file === undefined) return;
  const jobs = kept(file);
  if (job === undefined) delete jobs[run];
  else jobs[run] = job;
  const next = `${file}.${process.pid}`;
  writeFileSync(next, `${JSON.stringify(jobs)}\n`);
  renameSync(next, file);
}

/**
 * `run`'s pending job in `cwd`'s checkout: undefined where none is kept; `{ job, ended }` where `sx-job status` reports
 * it done, failed or cancelled; `{ job, state }` for any other state it reports; `{ problem }`, which names what to do,
 * where the record cannot be read or sx-job reports no state (an unreadable state and a job it no longer keeps both
 * answer "no job matches").
 */
export function earlierJob(cwd, run) {
  const file = keptIn(cwd);
  if (file === undefined) return undefined;
  let job;
  try {
    job = kept(file)[run];
  } catch (error) {
    return {
      problem: `the record of runs left pending, ${file}, cannot be read (${error.message}): mend or remove it`,
    };
  }
  if (typeof job !== "string") return undefined;
  const shown = spawnSync("sx-job", ["status", job, "--json", "--fields", "state"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  let jobs;
  try {
    jobs = JSON.parse(shown.stdout);
  } catch {
    jobs = undefined;
  }
  const state = shown.status === 0 && Array.isArray(jobs) ? jobs[0]?.state : undefined;
  if (typeof state !== "string") {
    const why =
      shown.error?.message ??
      `exit ${shown.status}: ${shown.stderr.trim().split("\n").at(-1) ?? ""}`;
    return {
      problem:
        `an earlier run of this left queue job ${job} pending, and sx-job status ${job} reports no state (${why}): ` +
        `\`sx-job wait ${job}\` for its result, or, once it has surely ended, remove ${file} to queue a new run`,
    };
  }
  return ["done", "failed", "cancelled"].includes(state) ? { job, ended: state } : { job, state };
}

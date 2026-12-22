import { setTimeout as delay } from "node:timers/promises";

import {
  DRAFT_PREFIX,
  forgeFromEnvironment,
  forgeRequest,
  ForgeError,
  PAGE,
  redactingOutput,
} from "./forge.mjs";

// Each CI job's duration for one or two heads, as table rows a READY quotes. The forge's job records carry no times;
// its action tasks list does, newest first by id, so the tool reads it back to the oldest task its jobs name. A run's
// own record has its start and stop: `headRunsPage`, `runTime` and `passedRunsInto` serve `integration.mjs check`.
const PAGES = 20;
// the forge's README: at most two requests a second
export const GAP_MS = 500;
const WORKFLOW = "ci.yml";
const USAGE = `usage: node tools/issues/ci-durations.mjs REF [REF]

REF is a pull request, "#N" (quoted, or the shell reads a comment) or "N", for its head now, or a head's full SHA.
Prints first how many requests it may send, then a Markdown table: one row per job of each head's newest ${WORKFLOW}
run, one column per REF, each cell the job's current task's duration (m:ss, its last update less its start: the
tasks list gives no end) and status, "(attempt K)" after a rerun job's, the job's status alone before it has a task,
"not read" for a task the list did not show, "–" where that run has no such job.
Reads GET /pulls/N for a pull request, GET /actions/runs?head_sha=SHA&workflow_id=${WORKFLOW} for each head's newest
run and GET /actions/runs/ID/jobs for its jobs' tasks, then the tasks list, ${PAGE} a page, until it has passed the
oldest of those tasks, at the list's end, or at a page whose first task was seen before (the list moved), or after
${PAGES} pages; requests at least ${GAP_MS} ms apart.

Exit status: 0 every head's run and task read; 1 a head with no ${WORKFLOW} run, or a task not read (run it again);
2 a refused argument or a failed request.
`;

// a task's statuses once it has ended, Forgejo's; any other is shown without a duration
const ENDED = new Set(["success", "failure", "cancelled", "skipped"]);
const PULL = /^#?([1-9]\d{0,8})$/u;
const SHA = /^[0-9a-f]{40}$/u;
// The pages of passed runs `passedRunsInto` reads at most.
const RUN_PAGES = 3;

/** `ms` as m:ss. */
export const minutes = (ms) => {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * The ci.yml runs on head `sha` in page `page` of the forge's list, newest first; `get(path)` is the forge's data at
 * `path`. An empty page is past the last (`last`): a forge whose cap is below PAGE cuts each page to it.
 */
export async function headRunsPage(get, sha, page) {
  const runs = (
    await get(`/actions/runs?head_sha=${sha}&workflow_id=${WORKFLOW}&page=${page}&limit=${PAGE}`)
  )?.workflow_runs;
  if (!Array.isArray(runs))
    throw new ForgeError(`GET /actions/runs: the forge did not answer with a list of runs`);
  return {
    runs: runs
      .filter((each) => each.commit_sha === sha && each.workflow_id === WORKFLOW)
      .sort((a, b) => b.id - a.id),
    last: runs.length === 0,
  };
}

/** The ci.yml runs on head `sha` in the forge's first page, newest first. */
const headRuns = async (get, sha) => (await headRunsPage(get, sha, 1)).runs;

/** The pull request a run's event names, or undefined. */
export const pullOfRun = (run) => {
  try {
    return JSON.parse(run.event_payload ?? "").pull_request ?? undefined;
  } catch {
    return undefined;
  }
};

/** Whether `run` is of a draft pull request, which CI fails at once without a check. */
export const isDraftRun = (run) => DRAFT_PREFIX.test(pullOfRun(run)?.title ?? "");

/** An ended run's milliseconds from its start to its stop, or undefined. */
export const runTime = (run) => {
  const ms = Date.parse(run.stopped) - Date.parse(run.started);
  return ENDED.has(run.status) && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
};

/**
 * The newest `count` passed ci.yml runs of pull requests into `base` but those on a head in `skip`, newest
 * first, from at most RUN_PAGES pages of the passed runs.
 */
export async function passedRunsInto(get, base, count, skip = new Set()) {
  const found = [];
  for (let page = 1; page <= RUN_PAGES && found.length < count; page++) {
    const runs = (
      await get(`/actions/runs?workflow_id=${WORKFLOW}&status=success&page=${page}&limit=${PAGE}`)
    )?.workflow_runs;
    if (!Array.isArray(runs))
      throw new ForgeError(`GET /actions/runs: the forge did not answer with a list of runs`);
    for (const run of runs)
      if (
        run.workflow_id === WORKFLOW &&
        run.status === "success" &&
        pullOfRun(run)?.base?.ref === base &&
        !skip.has(run.commit_sha) &&
        runTime(run) !== undefined
      )
        found.push(run);
    if (runs.length === 0) break;
  }
  return found.sort((a, b) => b.id - a.id).slice(0, count);
}

/** A forge GET of `path`'s data, each call awaited in turn at least `GAP_MS` after the last: `now()` and `sleep(ms)` pace it. */
export function pacedGet(forge, fetch, now, sleep) {
  let last = -Infinity;
  return async (path) => {
    const wait = last + GAP_MS - now();
    if (wait > 0) await sleep(wait);
    last = now();
    return (await forgeRequest(forge, fetch, "GET", path)).data;
  };
}

/** Runs the tool; returns its exit status. `now()` and `sleep(ms)` pace the requests. */
export async function run({
  argv,
  env,
  fetch,
  stdout: out,
  stderr: errors,
  now = Date.now,
  sleep = delay,
}) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  if (argv.includes("--help")) {
    stdout.write(USAGE);
    return 0;
  }
  const refs = argv.map((arg) => ({
    arg,
    pull: PULL.exec(arg)?.[1],
    sha: SHA.test(arg) ? arg : undefined,
  }));
  const wrong = refs.filter((ref) => ref.pull === undefined && ref.sha === undefined);
  if (refs.length < 1 || refs.length > 2 || wrong.length > 0) {
    stderr.write(
      `give one or two REFs, "#N" or a full SHA${wrong.length > 0 ? `; not one: ${wrong.map((ref) => `"${ref.arg}"`).join(", ")}` : ""}\n${USAGE}`,
    );
    return 2;
  }
  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  const pulls = refs.filter((ref) => ref.pull !== undefined).length;
  stdout.write(
    `requests: at most ${pulls + 2 * refs.length + PAGES} (${pulls} for pull requests, ${2 * refs.length} for runs and jobs, up to ${PAGES} pages of tasks)\n`,
  );
  const get = pacedGet(forge, fetch, now, sleep);
  try {
    for (const ref of refs) {
      if (ref.pull !== undefined) ref.sha = (await get(`/pulls/${ref.pull}`))?.head?.sha;
      if (!SHA.test(ref.sha ?? ""))
        throw new ForgeError(`GET /pulls/${ref.pull}: the forge gave no head SHA`);
      ref.run = (await headRuns(get, ref.sha))[0];
      if (ref.run === undefined) continue;
      ref.jobs = await get(`/actions/runs/${ref.run.id}/jobs`);
      if (!Array.isArray(ref.jobs))
        throw new ForgeError(
          `GET /actions/runs/${ref.run.id}/jobs: the forge did not answer with a list`,
        );
    }
    // each job's current task by id (a job not started has none), found as the list is read
    const tasks = new Map();
    for (const ref of refs)
      for (const job of ref.jobs ?? []) if (job.task_id > 0) tasks.set(job.task_id, null);
    const oldest = Math.min(...tasks.keys());
    const seen = new Set();
    let total;
    for (let page = 1, done = tasks.size === 0; !done && page <= PAGES; page++) {
      const data = await get(`/actions/tasks?page=${page}&limit=${PAGE}`);
      const list = data?.workflow_runs;
      if (!Array.isArray(list))
        throw new ForgeError(`GET /actions/tasks: the forge did not answer with a list of tasks`);
      if (page === 1) total = data.total_count;
      if (list.length > 0 && seen.has(list[0].id)) break;
      for (const task of list) {
        seen.add(task.id);
        if (tasks.has(task.id)) tasks.set(task.id, task);
      }
      done =
        list.length < PAGE ||
        (page - 1) * PAGE + list.length >= (total ?? Infinity) ||
        list.at(-1).id <= oldest;
    }
    const names = [];
    const cells = refs.map((ref) => {
      const cell = new Map();
      for (const job of ref.jobs ?? []) {
        if (!names.includes(job.name)) names.push(job.name);
        const task = tasks.get(job.task_id);
        const time =
          task && ENDED.has(task.status)
            ? `${minutes(Date.parse(task.updated_at) - Date.parse(task.run_started_at))} `
            : "";
        const status = job.task_id > 0 ? (task?.status ?? "not read") : job.status;
        cell.set(job.name, `${time}${status}${job.attempt > 1 ? ` (attempt ${job.attempt})` : ""}`);
      }
      return cell;
    });
    const heading = (ref) =>
      `${ref.pull === undefined ? "" : `#${ref.pull} `}${ref.sha.slice(0, 10)}${ref.run === undefined ? `, no ${WORKFLOW} run` : `, run ${ref.run.index_in_repo}`}`;
    stdout.write(
      `| job | ${refs.map(heading).join(" | ")} |\n|${" --- |".repeat(refs.length + 1)}\n`,
    );
    for (const name of names)
      stdout.write(`| ${name} | ${cells.map((cell) => cell.get(name) ?? "–").join(" | ")} |\n`);
    const unread = [...tasks.values()].filter((task) => task === null).length;
    if (unread > 0)
      stdout.write(
        `${unread} of ${tasks.size} tasks not read: the tasks list moved, or they lie past ${PAGES} pages; run it again\n`,
      );
    return refs.every((ref) => ref.run !== undefined) && unread === 0 ? 0 : 1;
  } catch (error) {
    stderr.write(`${error instanceof ForgeError ? error.message : error.stack}\n`);
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
  });

// `tools/probe.mjs --time` (its header gives the usage and the exit statuses): the wall time of one source's runs as
// generated code, per input of a domain file (`probe-route.mjs`'s header gives its form; without one, one input with
// no values), as a Markdown table with the conditions above it.
//
// What it measures: per input, the lowest of `--runs` wall times (`performance.now`), each from a fresh
// session to where the run stops as `--run` plays it (the end, a failure, a wait for the player with no answer left,
// or 10,000 clock moves), but without `--route --run`'s save and restore at each wait and without `--run`'s 2 s stop
// of a call. Compiling, generating and loading the build are not timed.
// The runs follow each other in one process, so later runs are warm, and garbage collection falls where it falls. A
// row's end is the run's status, its event count and what it said last; `runs differ:` with each end where the runs
// gave more than one status, list of events as `--run` describes them, count of answers given or refused answer's
// kind. A cell's text keeps to one line (a line break shows as `\n`); `--json` keeps it as it was.
//
// What it does not: it is no benchmark (no spread, no warm-up control, no repeat across processes or workers) and no
// capacity figure (not what a player's device takes). A figure compares only with one printed under the same
// conditions line. A run that never stops is ended by the queue job's --timeout alone.
//
// It runs only as a queue job, alone on its worker, as it measures wall time (on the LXC without SX_JOB it refuses):
//   sx-job submit --owner <lane> --alone 'probe --time wall time' --start-limit 30m --checkout <pushed SHA>
//     --in main.tease --in inputs.json -- bash -c 'cd "$SX_CHECKOUT" && node tools/probe.mjs --time --runs 3
//     --domain "$SX_IN/inputs.json" "$SX_IN/main.tease"'
// (`--worktree-onto <SHA>` for uncommitted work; `--json` for one JSON object of the conditions and the rows.) The
// commit is Git's, else that of a queue tree's `.sha`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, hostname } from "node:os";
import { join } from "node:path";
import { asks, focusedRunFor } from "../test-runner/focused-run-route.mjs";

const QUEUE_COMMAND =
  "sx-job submit --owner <lane> --alone 'probe --time wall time' --start-limit 30m --checkout <pushed SHA> " +
  '--in main.tease --in inputs.json -- bash -c \'cd "$SX_CHECKOUT" && node tools/probe.mjs --time --runs 3 ' +
  '--domain "$SX_IN/inputs.json" "$SX_IN/main.tease"\'';

/** Why `--time` does not run here, on the LXC (where focused-run is) without a queue job's SX_JOB, or undefined. */
export function timeRefusal(env) {
  // (an environment with no job, CI or focused-run mark, so that focusedRunFor answers by this host alone)
  const host = { FOCUSED_RUN_COMMAND: env.FOCUSED_RUN_COMMAND };
  if (asks(env.SX_JOB) || focusedRunFor(host, { whole: true, paths: [] }) === undefined)
    return undefined;
  return `probe --time: on this host it runs only as a queue job, alone on its worker: ${QUEUE_COMMAND}`;
}

/** The conditions a figure is printed with: this worker, its processors, Node, the checkout's commit, the queue job. */
export function conditionsOf(root, env, runs) {
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  let commit;
  try {
    const changed = git("status", "--porcelain", "--untracked-files=no") !== "";
    commit = `${git("rev-parse", "HEAD").trim()}${changed ? " with changes not committed" : ""}`;
  } catch {
    commit = queueTreeCommit(root) ?? "unknown (no Git checkout and no queue tree's .sha)";
  }
  const processors = cpus();
  return {
    worker: hostname(),
    processors: `${processors[0]?.model ?? "unknown"} × ${processors.length}`,
    node: process.version,
    commit,
    job: env.SX_JOB ?? null,
    runs,
  };
}

/** The commit an `sx-job --commit` tree, which has no Git, names in its `.sha`, or undefined. */
function queueTreeCommit(root) {
  try {
    const sha = readFileSync(join(root, ".sha"), "utf8").trim();
    return /^[0-9a-f]{40}$/u.test(sha) ? `${sha} (the queue's tree)` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The table of `plan`'s runs: `{ text, json }`. `build` is `{ prepare(plan) → prepared or a refusal's message,
 * start(prepared, fresh) → session, advance(session) → events }`, a session with `view`, `observeTime` and
 * `completeAction`; `fresh(input)` a run's fresh session options; `play` `--run`'s `nextDueMs`, `describe`, `submitAnswer` and
 * `maxClockMoves`.
 */
export async function probeTime({ plan, inputs, runs, build, fresh, play, conditions }) {
  const prepared = await build.prepare(plan);
  const rows = inputs.map((input, index) => {
    const row = { input: input.label ?? index };
    if (typeof prepared === "string") return { ...row, refused: prepared };
    const runsMs = [];
    const ends = [];
    try {
      for (let run = 0; run < runs; run += 1) {
        const { ms, end } = timedRun(build, prepared, fresh(input), input.answers ?? [], play);
        runsMs.push(Math.round(ms * 100) / 100);
        if (!ends.includes(end)) ends.push(end);
      }
    } catch (error) {
      // (a run that throws ends the input's runs)
      return { ...row, threw: `${error?.name}: ${error?.message}` };
    }
    return {
      ...row,
      bestMs: runsMs.reduce((best, ms) => Math.min(best, ms)),
      runsMs,
      ends: ends.map(JSON.parse),
    };
  });
  const json = { conditions, rows };
  return { json, text: tableText(json) };
}

/** One run's wall time and its end as JSON: `status`, `events` described, `lastSaid`, `answered`, `refusedAnswer`. */
function timedRun(build, prepared, fresh, answers, play) {
  const raw = [];
  const take = (events) => {
    for (const event of events) raw.push(event);
  };
  const started = performance.now();
  const session = build.start(prepared, fresh);
  let answered = 0;
  let refusedAnswer = null;
  let clockMoves = 0;
  for (;;) {
    take(build.advance(session));
    const view = session.view();
    const next = view.status === "waiting" ? play.nextDueMs(view) : null;
    const done = play.submitAnswer(session, view.foregroundAction, next, answers[answered]);
    if (done) {
      answered += 1;
      take(done.events);
      if (done.outcome.kind === "completed") continue;
      refusedAnswer = done.outcome.kind;
      break;
    }
    if (next === null || clockMoves === play.maxClockMoves) break;
    clockMoves += 1;
    take(session.observeTime(next).events);
  }
  const ms = performance.now() - started;
  const end = {
    status: session.view().status,
    events: raw.map(play.describe),
    lastSaid: raw.findLast((event) => event.kind === "say")?.text ?? null,
    answered,
    refusedAnswer,
  };
  return { ms, end: JSON.stringify(end) };
}

function tableText({ conditions, rows }) {
  const { worker, processors, node, commit, job, runs } = conditions;
  const cell = (row) =>
    row.bestMs !== undefined
      ? row.bestMs.toFixed(1)
      : row.refused !== undefined
        ? `not admitted: ${row.refused}`
        : `threw ${row.threw}`;
  const endText = ({ status, events, lastSaid, answered, refusedAnswer }) =>
    [
      status,
      `${events.length} event${events.length === 1 ? "" : "s"}`,
      ...(lastSaid === null ? [] : [`last said ${lastSaid}`]),
      ...(answered > 0 ? [`${answered} answered`] : []),
      ...(refusedAnswer === null ? [] : [`answer refused: ${refusedAnswer}`]),
    ].join(", ");
  const endOf = ({ ends }) =>
    ends === undefined
      ? ""
      : ends.length === 1
        ? endText(ends[0])
        : `runs differ: ${ends.map(endText).join(" / ")}`;
  const escape = (text) =>
    String(text)
      .replaceAll("|", "\\|")
      .replace(/\r\n|[\n\r\u2028\u2029]/gu, "\\n");
  return [
    `Wall time in ms of generated code, the lowest of ${runs} runs, from a fresh session to where the run stops; ` +
      "compiling and generating not timed. No benchmark and no capacity figure (tools/probe/time.mjs).",
    `Worker ${worker} (${processors}), Node ${node}, commit ${commit}${job === null ? "" : `, job ${job}`}, ` +
      `${runs} runs.`,
    "",
    "| input | ms | end |",
    "| --- | ---: | --- |",
    ...rows.map((row) => `| ${[row.input, cell(row), endOf(row)].map(escape).join(" | ")} |`),
  ].join("\n");
}

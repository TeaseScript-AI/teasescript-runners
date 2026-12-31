// The whole browser smoke of a commit over several queue jobs, and one line that says whether every scenario passed
// (#7840), as one background command:
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] [--for WHO] COMMIT
//
// queues N jobs (6 unless given), each `PLAYER_SMOKE_PART=i/N node tools/player-browser-smoke.mjs` in a checkout of
// COMMIT, a pushed commit; waits for them; and judges what each played and how it ended (`smoke-parts.mjs`,
// `partsVerdict`). Its last line is `player-browser-smoke: PASS …` or `FAIL …`, above it the reasons and the
// results folder of each part that did not pass, with the command that queues it again. `--for` goes to `sx-job submit`,
// whose help says who may use which value: `--for landing` for the smoke a landing waits for (Q-819); `--for ready`
// takes only a COMMIT that holds `main`'s tip (#8745). It waits
// once, at most 50 minutes: the queue ends all waits of one command after 55. Exit status: 0 for a pass; 1 for any other
// verdict or where nothing is queued; 2 for a usage error; 3 where the wait ran out first: the jobs stay queued, and it
// prints the command that waits on, as a command of its own:
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C --wait ID...
//
// A part that ran again counts by its last run: give that job's id after the others'. The verdict names the run before.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { lastRuns, PART_RECORD, partCommand, partsVerdict } from "./smoke-parts.mjs";

const USAGE =
  "usage: node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] [--for WHO] COMMIT\n" +
  "       node tools/player-smoke/queue-smoke.mjs --owner O --campaign C --wait ID...\n";
const SELF = "tools/player-smoke/queue-smoke.mjs";
const WAIT = "50m";
/** `sx-job wait`'s exit statuses for jobs that had not ended: its bound ran out, or the command's budget of waits. */
const NOT_ENDED = [3, 4];

/**
 * `argv` read: `owner`, `campaign`, and either `commit` with `parts` and `who` (`--for`) or the `ids` to wait on; null
 * for a usage error.
 */
export function readOptions(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        owner: { type: "string" },
        campaign: { type: "string" },
        parts: { type: "string", default: "6" },
        for: { type: "string" },
        wait: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    return null;
  }
  const { owner, campaign, parts, wait, for: who } = parsed.values;
  const { positionals } = parsed;
  if (!owner || !campaign || positionals.length === 0 || who === "") return null;
  if (!/^[1-9]\d*$/u.test(parts)) return null;
  // An id alone, no path: a path could name an earlier attempt's folder or another campaign's job.
  if (wait)
    return who === undefined && positionals.every((id) => /^[0-9a-f]{12,}$/u.test(id))
      ? { owner, campaign, ids: positionals }
      : null;
  return positionals.length === 1
    ? { owner, campaign, parts: Number(parts), who, commit: positionals[0] }
    : null;
}

/** `sx-job submit`'s arguments for the smoke of `commit` in `parts` parts. */
export function submitArgs({ owner, campaign, parts, who, commit }) {
  return [
    "submit",
    "--shards",
    String(parts),
    "--owner",
    owner,
    "--campaign",
    campaign,
    "--name",
    "smoke-{i1}-of-{n}",
    ...(who === undefined ? [] : ["--for", who]),
    ...(who === "ready" ? ["--unmerged", "the commit holds main's tip"] : []),
    "--checkout",
    commit,
    "--",
    ...partCommand("{i1}", "{n}"),
  ];
}

/**
 * The job whose results are in `folder`, as `partsVerdict` reads it: what is missing or unreadable is null. So is the
 * `commit` of a job that is not the one `submitArgs` queues: where the queue names any change to its checkout (a patch, a
 * worktree, a merge) or another tree or file for it, or where the part itself found its checkout changed (`tree`).
 */
export function readJob(folder) {
  const read = (name) => {
    const path = join(folder, name);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return null;
    }
  };
  const meta = read("meta.json");
  const record = read(join("out", PART_RECORD));
  const whole = ["all", "ran", "failed", "leftOut"].every((key) => Array.isArray(record?.[key]));
  const { SX_CHECKOUT: checkout, ...trees } = meta?.revisions ?? {};
  const { commit = null, ...changes } = checkout ?? {};
  const plain =
    [trees, changes, meta?.inputs, meta?.in_result, meta?.data, meta?.merged_with].every(
      (each) => Object.keys(each ?? {}).length === 0,
    ) &&
    (!whole || record.tree === commit);
  return {
    command: meta?.command ?? null,
    commit: plain ? commit : null,
    exit: meta?.exit ?? null,
    record: whole ? record : null,
  };
}

/**
 * The full SHA of `name` as the `commit` to play for READY, or why it may not be played (`lacks`): two changes that each
 * pass alone can fail the smoke together, so it holds `main`'s tip. The queue would look a branch's name up on the forge.
 */
function commitForReady(name) {
  const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
  const fetched = git("fetch", "--quiet", "origin", "main");
  if (fetched.status !== 0) return { lacks: `main could not be fetched: ${fetched.stderr}` };
  const read = git("rev-parse", "--verify", `${name}^{commit}`);
  if (read.status !== 0) return { lacks: `git does not know ${name}: ${read.stderr}` };
  const commit = read.stdout.trim();
  return git("merge-base", "--is-ancestor", "FETCH_HEAD", commit).status === 0
    ? { commit }
    : {
        lacks: `${name} lacks main's tip, which --for ready needs: merge origin/main into your branch and push the resulting commit`,
      };
}

const forLanding = (ids) =>
  `where a landing waits for them: sx-job priority now --for landing ${ids.join(" ")}`;

function main(argv) {
  const options = readOptions(argv);
  if (options === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  let { ids } = options;
  if (ids === undefined) {
    const { commit = options.commit, lacks } =
      options.who === "ready" ? commitForReady(options.commit) : {};
    if (lacks !== undefined) {
      console.error(`player-browser-smoke: nothing queued: ${lacks}`);
      return 1;
    }
    const submitted = spawnSync("sx-job", submitArgs({ ...options, commit }), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    ids = submitted.stdout?.match(/^[0-9a-f]{12,}$/gmu) ?? [];
    if (submitted.status !== 0 || ids.length !== options.parts) {
      process.stderr.write(submitted.stderr ?? "");
      console.error(
        `player-browser-smoke: the queue took ${ids.length} of ${options.parts} parts: ${ids.join(" ")}`,
      );
      return 1;
    }
    console.log(
      `player-browser-smoke: ${ids.length} parts queued: ${ids.join(" ")}${options.who === undefined ? `; ${forLanding(ids)}` : ""}`,
    );
  }
  const { owner, campaign } = options;
  const waited = spawnSync("sx-job", ["wait", ...ids, "--max", WAIT], { stdio: "ignore" });
  const folders = ids.map((id) => join(homedir(), "jobs/results", owner, campaign, id));
  const jobs = folders.map(readJob);
  // A failed job's own status can be 3 or 4 too; the queue gives a job its results only as it ends.
  if (NOT_ENDED.includes(waited.status) && jobs.some(({ command }) => command === null)) {
    console.log(
      `player-browser-smoke: NOT ENDED within the wait (${WAIT}); the jobs stay queued; ${forLanding(ids)}; ` +
        `to wait on, in a new command: node ${SELF} --owner ${owner} --campaign ${campaign} --wait ${ids.join(" ")}`,
    );
    return 3;
  }
  const { last, again } = lastRuns(jobs);
  const { passed, faulty, lines } = partsVerdict(last, again);
  for (const index of faulty) {
    const part = `part ${index + 1}/${last.length}`;
    console.log(`player-browser-smoke: ${part}: ${folders[jobs.indexOf(last[index])]}`);
    const { commit } = last[index];
    if (commit)
      console.log(
        `player-browser-smoke: ${part} again, then --wait with its id last: sx-job submit --owner ${owner} --campaign ${campaign} --checkout ${commit} -- bash -c '${partCommand(index + 1, last.length)[2]}'`,
      );
  }
  for (const line of lines) console.log(`player-browser-smoke: ${line}`);
  return passed ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

// The browser smoke as queue jobs, each use one background command: the whole of it for a commit or a landing list, with
// one line that says whether every scenario passed (#7840), and scenarios played many times on two commits, with one
// table (#9416).
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] [--for WHO] COMMIT
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] [--for WHO] --list LIST
//
// queues N jobs (6 unless given), each `PLAYER_SMOKE_PART=i/N node tools/player-browser-smoke.mjs` in a checkout of
// COMMIT, a pushed commit, or of what LIST would land as: LIST is the file `tools/issues/integration.mjs` reads, whose
// `assemble LIST --local` puts its heads on `main`'s tip, approved or not. That commit is pushed as `smoke/…`, since
// the queue plays pushed commits; the branch goes again when the smoke passes, and stays for a part to play again when
// it does not. Either costs six jobs of 5 to 10 minutes side by side. It waits for them, and judges what each played
// and how it ended (`smoke-parts.mjs`, `partsVerdict`). Its last line is `player-browser-smoke: PASS …` or `FAIL …`,
// above it the reasons and the results folder of each part that did not pass, with the command that queues it again.
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--times N] [--for WHO] --only NAME,… --compare BASE HEAD
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--times N] [--for WHO] --part I/N --compare BASE HEAD
//
// answers whether a scenario that failed fails as often on BASE: it plays each NAME alone N times (32 unless given) on
// both pushed commits, `PLAYER_SMOKE_TIMES` in jobs of up to 8 plays, and prints a table: scenario, plays passed on each
// side, and what threw at which line, with how often (`smoke-compare.mjs`). 32 plays cost four jobs a side for each
// NAME, of 2 to 5 minutes; one that fails once in 50 plays needs more than 100 a side to show. `--part` plays that whole
// part of the smoke N times instead, for a scenario that fails only after others, and lists each scenario that failed:
// a job of 5 to 10 minutes for each play on each side, so give a small `--times`. The last line is `COMPARED …`, or
// `INCOMPLETE …` where a job's plays are not all there.
//
// `--for` goes to `sx-job submit`, whose help says who may use which value: `--for landing` for the smoke a landing
// waits for (Q-819); `--for ready` takes only a COMMIT that holds `main`'s tip (#8745), as LIST's does. It waits
// once, at most 50 minutes: the queue ends all waits of one command after 55. Exit status: 0 for a pass, or a table of
// every play, whatever failed in it; 1 for any other verdict or where nothing is queued; 2 for a usage error; 3 where
// the wait ran out first: the jobs stay queued, and it prints the command that waits on, as a command of its own:
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--compare] --wait ID...
//
// A part that ran again counts by its last run: give that job's id after the others'. The verdict names the run before.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { branchOf, dropped, pushedLandingHead } from "./landing-head.mjs";
import { compared, playJobs, readPlays } from "./smoke-compare.mjs";
import { lastRuns, PART_RECORD, partCommand, partOption, partsVerdict } from "./smoke-parts.mjs";

const USAGE =
  "usage: node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] [--for WHO] COMMIT|--list LIST\n" +
  "       … --owner O --campaign C [--times N] [--for WHO] --only NAME,…|--part I/N --compare BASE HEAD\n" +
  "       … --owner O --campaign C [--compare] --wait ID...\n";
const SELF = "tools/player-smoke/queue-smoke.mjs";
const WAIT = "50m";
/** `sx-job wait`'s exit statuses for jobs that had not ended: its bound ran out, or the command's budget of waits. */
const NOT_ENDED = [3, 4];

/**
 * `argv` read: `owner`, `campaign`, `compare`, and the `ids` to wait on, or `who` (`--for`) with what to queue: the
 * whole smoke of a `commit` or a `list` in `parts`, or for `compare` its `plays` (`playJobs`) on two `commits`; null for
 * a usage error.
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
        parts: { type: "string" },
        for: { type: "string" },
        list: { type: "string" },
        compare: { type: "boolean", default: false },
        only: { type: "string" },
        part: { type: "string" },
        times: { type: "string" },
        wait: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    return null;
  }
  const { owner, campaign, compare, wait, for: who, ...rest } = parsed.values;
  const { list, only, part, parts = "6", times = "32" } = rest;
  const { positionals } = parsed;
  if (!owner || !campaign || who === "" || list === "") return null;
  const given = Object.keys(rest);
  const takes = (...names) => given.every((name) => names.includes(name));
  // An id alone, no path: a path could name an earlier attempt's folder or another campaign's job.
  if (wait)
    return takes() &&
      who === undefined &&
      positionals.length > 0 &&
      positionals.every((id) => /^[0-9a-f]{12,}$/u.test(id))
      ? { owner, campaign, compare, ids: [...new Set(positionals)] }
      : null;
  if (![parts, times].every((count) => /^[1-9]\d*$/u.test(count))) return null;
  if (!compare)
    return takes("list", "parts") && positionals.length === (list === undefined ? 1 : 0)
      ? { owner, campaign, compare, parts: Number(parts), who, list, commit: positionals[0] }
      : null;
  const asked =
    part === undefined ? /^\w+(?:,\w+)*$/u.test(only ?? "") : only === undefined && isPart(part);
  return takes("only", "part", "times") && asked && positionals.length === 2
    ? {
        owner,
        campaign,
        compare,
        who,
        commits: positionals,
        plays: { only: [...new Set(only?.split(","))], part, times: Number(times) },
      }
    : null;
}

function isPart(value) {
  try {
    return partOption(value) !== null;
  } catch {
    return false;
  }
}

/** `sx-job submit`'s arguments for the smoke of `commit` in `parts` parts. */
export const submitArgs = ({ parts, ...asked }) =>
  jobArgs({
    ...asked,
    shards: parts,
    name: "smoke-{i1}-of-{n}",
    unmerged: "the commit holds main's tip",
    command: partCommand("{i1}", "{n}"),
  });

/** `sx-job submit`'s arguments for `shards` jobs of `command` in a checkout of `commit`. */
function jobArgs({ owner, campaign, shards, name, who, unmerged, commit, command }) {
  return [
    "submit",
    "--shards",
    String(shards),
    "--owner",
    owner,
    "--campaign",
    campaign,
    "--name",
    name,
    ...(who === undefined ? [] : ["--for", who]),
    ...(who === "ready" ? ["--unmerged", unmerged] : []),
    "--checkout",
    commit,
    "--",
    ...command,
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
 * The full SHA of `name` as the `commit` to play for READY, or why it may not be played (`refused`): two changes that each
 * pass alone can fail the smoke together, so it holds `main`'s tip. The queue would look a branch's name up on the forge.
 */
function commitForReady(name) {
  const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
  const fetched = git("fetch", "--quiet", "origin", "main");
  if (fetched.status !== 0) return { refused: `main could not be fetched: ${fetched.stderr}` };
  const read = git("rev-parse", "--verify", `${name}^{commit}`);
  if (read.status !== 0) return { refused: `git does not know ${name}: ${read.stderr}` };
  const commit = read.stdout.trim();
  return git("merge-base", "--is-ancestor", "FETCH_HEAD", commit).status === 0
    ? { commit }
    : {
        refused: `${name} lacks main's tip, which --for ready needs: merge origin/main into your branch and push the resulting commit`,
      };
}

const say = (line) => console.log(`player-browser-smoke: ${line}`);

const forLanding = (ids) =>
  `where a landing waits for them: sx-job priority now --for landing ${ids.join(" ")}`;

/** Queues `shards` jobs with `args`: the `ids` the queue took, and whether those are `all`, which it says if not. */
function queued(args, shards) {
  const submitted = spawnSync("sx-job", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ids = submitted.stdout?.match(/^[0-9a-f]{12,}$/gmu) ?? [];
  if (submitted.status === 0 && ids.length === shards) return { ids, all: true };
  process.stderr.write(submitted.stderr ?? "");
  console.error(
    `player-browser-smoke: the queue took ${ids.length} of ${shards} jobs: ${ids.join(" ")}`,
  );
  return { ids, all: false };
}

/**
 * The ids of the whole smoke's parts, queued for the commit or the list `options` names, or null where the queue did
 * not take them all; a list's branch then stays for those it took.
 */
function queueWhole(options) {
  const pushed = options.list === undefined ? undefined : pushedLandingHead(options.list);
  const { commit, refused } =
    pushed ?? (options.who === "ready" ? commitForReady(options.commit) : options);
  if (refused !== undefined) {
    console.error(`player-browser-smoke: nothing queued: ${refused}`);
    return null;
  }
  if (pushed !== undefined) say(`${options.list} lands as ${commit}, pushed as ${pushed.branch}`);
  const { ids, all } = queued(submitArgs({ ...options, commit }), options.parts);
  if (all)
    say(
      `${ids.length} parts queued: ${ids.join(" ")}${options.who === undefined ? `; ${forLanding(ids)}` : ""}`,
    );
  else if (pushed !== undefined)
    say(
      ids.length === 0
        ? dropped(pushed.branch)
        : `${pushed.branch} stays for the jobs the queue took; once they ended: git push origin --delete ${pushed.branch}`,
    );
  return all ? ids : null;
}

/** The ids of the plays `options` asks for, the first commit's first, or null where the queue did not take them all. */
function queuePlays({ commits, plays, ...options }) {
  const ids = [];
  for (const commit of commits)
    for (const job of playJobs(plays)) {
      const taken = queued(
        jobArgs({ ...options, ...job, commit, unmerged: "two commits compared" }),
        job.shards,
      );
      if (!taken.all) {
        if (ids.length > 0) say(`queued before that: ${ids.join(" ")}`);
        return null;
      }
      ids.push(...taken.ids);
    }
  say(`${ids.length} jobs queued: ${ids.join(" ")}`);
  return ids;
}

function main(argv) {
  const options = readOptions(argv);
  if (options === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  const { owner, campaign, compare } = options;
  const ids = options.ids ?? (compare ? queuePlays(options) : queueWhole(options));
  if (ids === null) return 1;
  const waited = spawnSync("sx-job", ["wait", ...ids, "--max", WAIT], { stdio: "ignore" });
  const folders = ids.map((id) => join(homedir(), "jobs/results", owner, campaign, id));
  const jobs = folders.map(readJob);
  // A failed job's own status can be 3 or 4 too; the queue gives a job its results only as it ends.
  if (NOT_ENDED.includes(waited.status) && jobs.some(({ command }) => command === null)) {
    say(
      `NOT ENDED within the wait (${WAIT}); the jobs stay queued; ${compare ? "" : `${forLanding(ids)}; `}` +
        `to wait on, in a new command: node ${SELF} --owner ${owner} --campaign ${campaign} ${compare ? "--compare " : ""}--wait ${ids.join(" ")}`,
    );
    return 3;
  }
  if (compare) {
    const { whole, lines } = compared(
      folders.map((folder, index) => readPlays(folder, jobs[index])),
      folders,
    );
    for (const line of lines) (line.startsWith("|") ? console.log : say)(line);
    return whole ? 0 : 1;
  }
  const { last, again } = lastRuns(jobs);
  const { passed, faulty, lines } = partsVerdict(last, again);
  for (const index of faulty) {
    const part = `part ${index + 1}/${last.length}`;
    say(`${part}: ${folders[jobs.indexOf(last[index])]}`);
    const { commit } = last[index];
    if (commit)
      say(
        `${part} again, then --wait with its id last: sx-job submit --owner ${owner} --campaign ${campaign} --checkout ${commit} -- bash -c '${partCommand(index + 1, last.length)[2]}'`,
      );
  }
  const branch = last[0].commit ? branchOf(last[0].commit) : undefined;
  if (branch !== undefined)
    say(passed ? dropped(branch) : `${branch} stays for a part to play again; a pass deletes it`);
  for (const line of lines) say(line);
  return passed ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

// The whole browser smoke of a commit over several queue jobs, and one line that says whether every scenario passed
// (#7840), as one background command:
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] COMMIT
//
// queues N jobs (6 unless given), each `PLAYER_SMOKE_PART=i/N node tools/player-browser-smoke.mjs` in a checkout of
// COMMIT, a pushed commit; waits for them; and judges what each played and how it ended (`smoke-parts.mjs`,
// `partsVerdict`). Its last line is `player-browser-smoke: PASS …` or `FAIL …`, above it the reasons and the
// results folder of each part that did not pass. Exit status: 0 for a pass; 1 for any other verdict or where the queue
// takes no job; 2 for a usage error; 3 where the wait's bound ran out first, with the command that waits on:
//
//   node tools/player-smoke/queue-smoke.mjs --owner O --campaign C --wait ID...
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { PART_RECORD, partCommand, partsVerdict } from "./smoke-parts.mjs";

const USAGE =
  "usage: node tools/player-smoke/queue-smoke.mjs --owner O --campaign C [--parts N] COMMIT\n" +
  "       node tools/player-smoke/queue-smoke.mjs --owner O --campaign C --wait ID...\n";
const SELF = "tools/player-smoke/queue-smoke.mjs";
const WAIT = "50m";

/** `argv` read: `owner`, `campaign`, `parts` and either `commit` or the `ids` to wait on; null for a usage error. */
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
        wait: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    return null;
  }
  const { owner, campaign, parts, wait } = parsed.values;
  const { positionals } = parsed;
  if (!owner || !campaign || positionals.length === 0 || !/^[1-9]\d*$/u.test(parts)) return null;
  // An id alone, no path: a path could name an earlier attempt's folder or another campaign's job.
  if (wait)
    return positionals.every((id) => /^[0-9a-f]{12,}$/u.test(id))
      ? { owner, campaign, ids: positionals }
      : null;
  return positionals.length === 1
    ? { owner, campaign, parts: Number(parts), commit: positionals[0] }
    : null;
}

/** `sx-job submit`'s arguments for the smoke of `commit` in `parts` parts. */
export function submitArgs({ owner, campaign, parts, commit }) {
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

function main(argv) {
  const options = readOptions(argv);
  if (options === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  let { ids } = options;
  if (ids === undefined) {
    const submitted = spawnSync("sx-job", submitArgs(options), {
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
    console.log(`player-browser-smoke: ${ids.length} parts queued: ${ids.join(" ")}`);
  }
  const waited = spawnSync("sx-job", ["wait", ...ids, "--max", WAIT], { stdio: "ignore" });
  if (waited.status === 3) {
    console.log(
      `player-browser-smoke: NOT ENDED within ${WAIT}; to wait on: node ${SELF} --owner ${options.owner} --campaign ${options.campaign} --wait ${ids.join(" ")}`,
    );
    return 3;
  }
  const folders = ids.map((id) =>
    join(homedir(), "jobs/results", options.owner, options.campaign, id),
  );
  const { passed, faulty, lines } = partsVerdict(folders.map(readJob));
  for (const index of faulty)
    console.log(`player-browser-smoke: part ${index + 1}/${ids.length}: ${folders[index]}`);
  for (const line of lines) console.log(`player-browser-smoke: ${line}`);
  return passed ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

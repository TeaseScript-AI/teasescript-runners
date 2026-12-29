// What the JavaScript generator gives for every package of a folder, or for every recorded program of the families
// (#6201), compared between two trees through the queue (#4373): per program and form (release, debug), the module and
// the table equal with the generator's version apart, differing, or refused alike or apart; and the plan and its resume
// places. `bytes-shard.mjs`'s header defines the programs, the comparison and its counts.
//
//   node tools/generated-comparison/bytes.mjs run --owner O --campaign C --base SHA --head SHA [--head-patch FILE]
//     (--packages DIR | --families) [--shards N]
//   node tools/generated-comparison/bytes.mjs report --owner O ID...
//
// `run` queues N jobs of campaign C, each `bytes-shard.mjs` from this checkout (`--in`) over shard i of N
// of DIR's packages, DIR a folder under `~/work` the queue copies to the worker (`--data`), or of the families'
// recorded programs of BASE's `tests/families`, each compiled with its host globals, on the built trees of the pushed
// commits BASE and HEAD (`--commit`); with `--head-patch`, the head is HEAD's checkout with FILE applied and built
// (`--checkout`, `--patch`), for a change not pushed. N defaults to 8 for `--packages` and to 48 for `--families`: a
// family program takes about 0.27 s, so 48 shards of today's 51,549 programs end within each job's 30 minutes on a
// loaded worker, where 8 did not (#7260). Each job gets one random token of the submission. It prints the
// job ids and the `report` command on stderr, then reports on them. `report` waits on the jobs (`sx-job wait`), reads
// each done one's `bytes.json` from `~/jobs/results/O/<campaign>/ID/out/` and prints two lines: `{ jobs, planned,
// counts }`, `planned` the programs with a plan on both sides (those whose comparison then threw included; `null` where
// a shard written before it counted them had a package that threw) and `counts` the shards' counts summed with keys
// sorted, then `{ verdict, differing, errors, failed, notEnded, missing }`: the programs whose counts are not all equal
// ones, by digest with the parts apart; the programs that threw, by digest; the jobs, but those not ended, that did not
// end done with a readable result of the first result's token and N; the jobs with no results that `sx-job status`,
// read before the results, gives in a state other than done, failed or cancelled, with the `report` command on stderr;
// and the shards of that N with no result (a job not ended included) or with two. Counts and digests only: no program's
// name, path or text. Exit status: 0 `equal`, every program's counts equal ones (`SAME`); 1 `differs`; 3 `incomplete`,
// a job failed or has not ended, a shard is missing or twice, or a program threw; 2 a usage error (an option missing or
// empty, or not one of `--packages` and `--families`) or a refused submit.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { JOB_ID, queuedIds, resultOf, treesOf } from "../count-run.mjs";

const SHARD_SCRIPT = fileURLToPath(new URL("bytes-shard.mjs", import.meta.url));
/** The least cap a shard job asks (`--mem`): the probes' shard jobs this replaces peaked at 1,480 MiB under it. */
const MEM = "3G";
const USAGE = `usage: node tools/generated-comparison/bytes.mjs run --owner O --campaign C --base SHA --head SHA [--head-patch FILE] --packages DIR [--shards N]
       node tools/generated-comparison/bytes.mjs run --owner O --campaign C --base SHA --head SHA [--head-patch FILE] --families [--shards N]
       node tools/generated-comparison/bytes.mjs report --owner O ID...`;

class Usage extends Error {}

/** `sx-job submit`'s arguments for the shard jobs of `run`'s options. */
function submitArgs({ owner, campaign, base, head, "head-patch": patch, packages, shards, token }) {
  // (the families' programs come from the base tree: no data to copy)
  const programs = packages === undefined ? "--families" : packages;
  const described = "a generator change compared by bytes.mjs";
  const { trees, headTree } = treesOf({ base, head, "head-patch": patch }, described);
  return [
    "submit",
    "--owner",
    owner,
    "--campaign",
    campaign,
    "--name",
    "bytes-{i1}of{n}",
    "--shards",
    shards,
    "--mem",
    MEM,
    "--timeout",
    "30m",
    ...trees,
    ...(packages === undefined ? [] : ["--data", packages]),
    "--in",
    SHARD_SCRIPT,
    "--",
    "bash",
    "-c",
    `node "$SX_IN/bytes-shard.mjs" "$SX_TREE_base" ${headTree} "$0" {i} {n} "$1"`,
    programs,
    token,
  ];
}

/**
 * A shard's `planned`; for one written before it counted that, its `plan.equal` and `plan.differs`, which are exact
 * unless a package threw, where it is unknown (`null`).
 */
function plannedIn({ planned, counts }) {
  if (planned !== undefined) return planned;
  return counts.errors ? null : (counts["plan.equal"] ?? 0) + (counts["plan.differs"] ?? 0);
}

/** The two lines and the exit status of `report` over the jobs' records, each `{ id, outcome, result }`. */
export function reportOf(jobs) {
  const counts = {};
  let planned = 0;
  const differing = [];
  const errors = [];
  const failed = [];
  const notEnded = [];
  const seen = new Map();
  let shards;
  let run;
  for (const { id, outcome, result } of jobs) {
    if (outcome === "not ended") {
      notEnded.push(id);
      continue;
    }
    shards ??= result?.shards;
    run ??= result?.run;
    if (
      outcome !== "done" ||
      result === undefined ||
      result.shards !== shards ||
      result.run !== run
    ) {
      failed.push(id);
      continue;
    }
    seen.set(result.shard, (seen.get(result.shard) ?? 0) + 1);
    const own = plannedIn(result);
    planned = planned === null || own === null ? null : planned + own;
    for (const [key, count] of Object.entries(result.counts))
      counts[key] = (counts[key] ?? 0) + count;
    for (const item of result.differing) differing.push(item);
    for (const item of result.errors) errors.push(item);
  }
  const missing = Array.from({ length: shards ?? 0 }, (_, shard) => shard).filter(
    (shard) => seen.get(shard) !== 1,
  );
  const verdict =
    failed.length > 0 ||
    notEnded.length > 0 ||
    missing.length > 0 ||
    errors.length > 0 ||
    jobs.length === 0
      ? "incomplete"
      : differing.length > 0
        ? "differs"
        : "equal";
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    lines: [
      { jobs: jobs.length, planned, counts: sorted },
      { verdict, differing, errors, failed, notEnded, missing },
    ],
    status: { equal: 0, differs: 1, incomplete: 3 }[verdict],
  };
}

/** The jobs `sx-job status` gives in a state other than the queue's final ones; none where it gives no list. */
function notEndedOf(ids) {
  const status = spawnSync("sx-job", ["status", "--json", "--fields", "id,state", ...ids], {
    encoding: "utf8",
  });
  try {
    return new Set(
      JSON.parse(status.stdout)
        .filter(({ state }) => !["done", "failed", "cancelled"].includes(state))
        .map(({ id }) => id),
    );
  } catch {
    return new Set();
  }
}

/**
 * A job's `{ id, outcome, result }` from its results folder below `~/jobs/results/<owner>/`; with none, `not ended`
 * where it is in `running`, which is read first, as the queue writes a job's results before its final state.
 */
function recordOf(owner, id, running) {
  const folder = resultOf(path.join(homedir(), "jobs", "results", owner), id);
  if (folder === undefined) return { id, outcome: running.has(id) ? "not ended" : "no results" };
  const { outcome } = JSON.parse(readFileSync(path.join(folder, "meta.json"), "utf8"));
  if (outcome !== "done") return { id, outcome };
  try {
    return {
      id,
      outcome,
      result: JSON.parse(readFileSync(path.join(folder, "out", "bytes.json"), "utf8")),
    };
  } catch {
    return { id, outcome: "no readable result" };
  }
}

function report(owner, ids) {
  if (ids.length === 0 || !ids.every((id) => JOB_ID.test(id)))
    throw new Usage("report takes the job ids run printed");
  spawnSync("sx-job", ["wait", ...ids], { encoding: "utf8" });
  const running = notEndedOf(ids);
  const { lines, status } = reportOf(ids.map((id) => recordOf(owner, id, running)));
  const { notEnded } = lines[1];
  if (notEnded.length > 0)
    console.error(
      `${notEnded.length} of ${ids.length} jobs not ended; read them out later: node tools/generated-comparison/bytes.mjs report --owner ${owner} ${ids.join(" ")}`,
    );
  for (const line of lines) console.log(JSON.stringify(line));
  return status;
}

function run(options) {
  for (const name of ["campaign", "base", "head"])
    if (!options[name]) throw new Usage(`run needs --${name}`);
  if ((options.packages === undefined) === (options.families === undefined))
    throw new Usage("run takes one of --packages DIR and --families");
  const shards = options.shards ?? (options.families ? "48" : "8");
  if (!/^[1-9]\d*$/u.test(shards))
    throw new Usage(`--shards takes a whole number from 1, not ${shards}`);
  const given = {
    ...options,
    shards,
    token: randomBytes(8).toString("hex"),
    ...(options.packages === undefined ? {} : { packages: path.resolve(options.packages) }),
    ...(options["head-patch"] === undefined
      ? {}
      : { "head-patch": path.resolve(options["head-patch"]) }),
  };
  const submit = spawnSync("sx-job", submitArgs(given), { encoding: "utf8" });
  const ids = queuedIds(submit, Number(shards));
  if (ids === null) {
    console.error("sx-job submit did not queue the shards");
    return 2;
  }
  console.error(`queued ${ids.join(" ")}`);
  console.error(
    `report: node tools/generated-comparison/bytes.mjs report --owner ${options.owner} ${ids.join(" ")}`,
  );
  return report(options.owner, ids);
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        ...Object.fromEntries(
          ["owner", "campaign", "base", "head", "head-patch", "packages", "shards"].map((name) => [
            name,
            { type: "string" },
          ]),
        ),
        families: { type: "boolean" },
      },
    });
    const [step, ...rest] = positionals;
    if (!values.owner) throw new Usage("--owner is needed");
    if (Object.values(values).includes("")) throw new Usage("an option is empty");
    if (step === "run" && rest.length === 0) process.exitCode = run(values);
    else if (step === "report" && Object.keys(values).length === 1)
      process.exitCode = report(values.owner, rest);
    else throw new Usage(step === undefined ? "no step" : `${step} does not take these arguments`);
  } catch (error) {
    if (!(error instanceof Usage) && !String(error?.code).startsWith("ERR_PARSE_ARGS_"))
      throw error;
    console.error(`${error.message}\n${USAGE}`);
    process.exitCode = 2;
  }
}

// `rerun-shard` submits one shard again into its campaign, `submit`'s own submission with the shard written in, as the
// rerun of `<job>` (a split shard by the costs file its record names, from `~/work/replay-costs/`, refused where that
// is not there): its `bash -c` script opens with `: replaces <job>;`, which `collect` reads from the rerun's record
// (`meta.json`'s `command`, kept verbatim), refusing one that names a job outside its shard. `<job>` may itself be a
// rerun, or an earlier attempt's folder (`<id>.attempt<n>`), taken as its job (`jobIdOf`); it is refused when `<job>` is
// not in the campaigns or ran another script or trees. A shard of a job that ran several (`bundles.mjs`) is
// `<id>/<shard>`, as `collect` and `landing-read` name it; its rerun is a job of its own. `<base>` and `<head>` go
// to the queue as full SHAs: what this clone resolves each to, else the job's recorded commit it is a hexadecimal
// prefix of. The rerun reads the plan the job read (its `--in-result plan`) and goes at the queue's level the job was
// submitted at (`levelAs`), a landing's with the landing. `--host` pins the worker.
//
// `rerun-stalls` reruns the standing area attempts' stalled sources on both trees in one queue job (`stalls.mjs --index
// --plan`, the replay's plan, then `stalls.mjs rerun`, at `--memory`, 12,288 MB unless given) as `<prefix>-rerun`;
// `--host` pins the worker. A standing attempt without a work record, or whose record opens with no work header, an
// area that did not run whole (`ranWhole`), or records `stalls.mjs` refuses, is a usage error, never "no stalled
// source".
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { kindOf } from "../../tests/families/frames.mjs";
import { costsHash } from "../../tests/families/split.mjs";
import {
  ROOT,
  Usage,
  usage,
  areasOf,
  baselineNameOf,
  casesFile,
  inTemporaryFolder,
  queue,
} from "./common.mjs";
import { APART } from "../../tests/families/baselines.mjs";
import { BASE_RECORD } from "./base-records.mjs";
import { FACTS_BUDGET, familiesAtHead, keptOf, shardOf, submissions } from "./submit.mjs";
import {
  REPLACES,
  areaOf,
  campaignCoverage,
  countIn,
  jobIdOf,
  jobsOf,
  resultsOf,
  scriptOf,
} from "./results.mjs";
import { coverageText, ranWhole } from "../../tests/families/coverage.mjs";

/** `rerun-stalls`' submission of the stall index `index`: the arguments after `sx-job submit`. */
export function stallsSubmission(prefix, base, head, index, { owner, memory, host }) {
  return [
    "--name",
    `${prefix}-rerun`,
    "--owner",
    owner,
    "--campaign",
    `${prefix}-rerun`,
    "--commit",
    `base=${base}`,
    "--commit",
    `head=${head}`,
    "--in",
    `index.json=${index}`,
    // (the queue holds no run of it to size it by, as it runs seldom: each stalled source's process takes `--memory` of
    // heap)
    "--mem",
    `${Math.ceil(Number(memory) / 1024) + 2}G`,
    "--big",
    "--timeout",
    "3h",
    ...(host === undefined ? [] : ["--host", host]),
    "--",
    "bash",
    "-c",
    `cd "$SX_TREE_head" && node tests/families/stalls.mjs rerun "$SX_IN/index.json" "$SX_TREE_base" "$SX_TREE_head" "$SX_OUT/rerun" --memory ${memory} > "$SX_OUT/rerun.log" 2>&1`,
  ];
}

export function rerunStalls({ positional: [prefix, base, head], options }) {
  if (head === undefined || options.owner === undefined) throw usage("rerun-stalls");
  const results = resultsOf(prefix, options);
  const { file: planFile, attempts, coverage } = campaignCoverage(prefix, results, options.replace);
  const work = [...attempts]
    .filter(([part]) => part !== "set")
    .flatMap(([, list]) => list)
    .map(({ name, file }) => {
      if (!existsSync(file)) throw new Usage(`${name} stands without its work record ${file}`);
      if (kindOf(file) !== "work") throw new Usage(`${name}'s ${file} opens with no work header`);
      return file;
    });
  const short = Object.entries(coverage).filter(
    ([part, value]) => part !== "set" && !ranWhole(value),
  );
  if (work.length === 0 || short.length > 0)
    throw new Usage(
      `the replay's coverage is not whole (${work.length === 0 ? "no work record" : short.map(([area, value]) => `${area} ${coverageText(value)}`).join(", ")}): no stall rerun`,
    );
  // (`sx-job submit` copies `--in index.json` before it returns)
  return inTemporaryFolder((folder) => {
    const index = path.join(folder, "index.json");
    const run = spawnSync(
      process.execPath,
      [path.join(ROOT, "tests/families/stalls.mjs"), ...work, "--plan", planFile, "--index", index],
      { encoding: "utf8" },
    );
    if (run.status !== 0 && run.status !== 1)
      throw new Usage(
        `stalls.mjs refused the work records: ${(run.stderr.trim() || run.stdout.trim()).split("\n").at(-1)}`,
      );
    if (JSON.parse(readFileSync(index, "utf8")).entries?.length === 0) {
      process.stdout.write("no stalled source\n");
      return 0;
    }
    for (const id of queue([
      "submit",
      ...stallsSubmission(prefix, base, head, index, {
        ...options,
        memory: options.memory ?? "12288",
      }),
    ]))
      process.stdout.write(`${id}\n`);
    return 0;
  });
}

/**
 * `submit`'s submission of one shard (`<name>-<i>of<n>`, of `campaign`), the shard written in and its script opened with
 * `: replaces <id>;`, so that the rerun's record states the job it replaces; `--host` pins it.
 */
export function shardSubmission(all, campaign, name, id, host) {
  const [, area, i, n] = /^(.+)-(\d+)of(\d+)$/u.exec(name) ?? [];
  // (a capped replay names an area with apart shards by its whole count, of which it queues the first, #5829)
  const args = all.find(
    (a) =>
      a[a.indexOf("--campaign") + 1] === campaign &&
      (a[a.indexOf("--name") + 1] === `${area}-{i}of{n}`
        ? a[a.indexOf("--shards") + 1] === n
        : a[a.indexOf("--name") + 1] === `${area}-{i}of${n}` &&
          Number(i) < Number(a[a.indexOf("--shards") + 1])),
  );
  if (args === undefined) throw new Usage(`submit queues no shard ${name} in ${campaign}`);
  const shard = shardOf(args, Number(i));
  const end = shard.indexOf("--");
  return [
    ...shard.slice(0, end),
    ...(host === undefined ? [] : ["--host", host]),
    ...shard.slice(end, -1),
    `: replaces ${id}; ${shard.at(-1)}`,
  ];
}

/** The level the queue's job `id` was given, as `sx-job submit` takes it; none where the queue has it no more. */
function levelAs(id) {
  const ran = spawnSync("sx-job", ["status", id, "--json", "--fields", "level,for"], {
    encoding: "utf8",
  });
  try {
    const [{ level, for: blocked }] = JSON.parse(ran.stdout);
    return ["--priority", level, ...(blocked ? ["--for", blocked] : [])];
  } catch {
    return [];
  }
}

export async function rerunShard({ positional: [prefix, givenBase, givenHead, given], options }) {
  if (given === undefined || options.owner === undefined) throw usage("rerun-shard");
  const id = jobIdOf(given);
  const results = resultsOf(prefix, options);
  const jobs = ["areas", "set"].flatMap((kind) =>
    jobsOf(results, `${prefix}-${kind}`).map((j) => ({ ...j, kind })),
  );
  const job = jobs.find((j) => j.id === id);
  if (jobs.some((j) => j.id.startsWith(`${id}/`)))
    throw new Usage(`${id} ran several shards: name the one to run again, ${id}/<shard>`);
  if (job === undefined) throw new Usage(`${id} is not a job of ${prefix}-areas or ${prefix}-set`);
  // (each commit a full SHA, both compared and submitted, so the queue never reads a name again: the one this clone
  // resolves the name to, else the job's recorded commit the name is a prefix of, else the name, which then differs)
  const recorded = job.record.commits ?? {};
  const fullSha = (ref, tree) => {
    const run = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (run.status === 0) return run.stdout.trim();
    return /^[0-9a-f]+$/u.test(ref) && recorded[tree]?.startsWith(ref) ? recorded[tree] : ref;
  };
  const [base, head] = [fullSha(givenBase, "base"), fullSha(givenHead, "head")];
  // (a split shard by the costs file its record names, by the sha256 that names it, and its area's count of shards)
  const hash = job.record.inputs?.["costs.json"];
  let split;
  if (hash !== undefined) {
    const file = path.join(homedir(), "work", "replay-costs", `${hash}.json`);
    if (!existsSync(file) || costsHash(readFileSync(file, "utf8")) !== hash)
      throw new Usage(
        `${id} (${job.name}) was split by the costs file ${hash}, which ${file} is not`,
      );
    split = { file, areas: { [areaOf(job.name)]: { count: countIn(job.name), seconds: [] } } };
  }
  // (a stored replay's shard, `submit --baseline`: its head side stored again, by the same PLAN shard, into the same head
  // seed)
  const capped = scriptOf(job.record)?.includes(" --capped ") === true;
  const area = areaOf(job.name);
  // (`submit --computed`'s: the head's store read again)
  const computed = scriptOf(job.record)?.includes(" --computed ")
    ? baselineNameOf(head)
    : undefined;
  const stored =
    computed !== undefined || scriptOf(job.record)?.includes('--store "$SX_OUT/head-store"')
      ? { seed: job.record.in_result?.seed, shards: { [area]: countIn(job.name) } }
      : undefined;
  // (a capped replay's rerun reads this checkout's areas as `submit` did, and its kept shards: no rerun of an apart one,
  // #5829)
  if (stored !== undefined && capped) familiesAtHead(head);
  if (stored !== undefined && capped && APART.has(area))
    stored.kept = {
      [area]: await keptOf(
        area,
        areasOf(ROOT).find(({ name }) => name === area).folder,
        countIn(job.name),
        head,
      ),
    };
  if (stored !== undefined && computed === undefined && stored.seed === undefined)
    throw new Usage(
      `${id} (${job.name}) stored its head side from no head seed (--in-result seed)`,
    );
  const plan = job.record.in_result?.plan;
  if (plan === undefined)
    throw new Usage(
      `${id} (${job.name}) read no plan (--in-result plan): a campaign submitted before #3304 is rerun by its own commit`,
    );
  // (the sizes are the job's script's: the job may have ended before `slotFault` held it to its plan, and the script
  // check below holds the rerun to that script)
  const full = scriptOf(job.record)?.includes(" --full-sizes ") === true;
  const args = shardSubmission(
    submissions(base, head, {
      plan,
      full,
      capped,
      owner: options.owner,
      prefix,
      baseline: options.baseline,
      baseSrc: options.baseline ? baselineNameOf(base) : null,
      computed,
      split,
      stored,
      cases: job.kind === "set" ? casesFile() : undefined,
    }),
    `${prefix}-${job.kind}`,
    job.name,
    id,
    options.host,
  );
  // (the job it replaces, itself perhaps a rerun, ran this same script on these trees: else the rerun is of another
  // shard, trees or baseline)
  // (a shard that read its base from a record is the same shard, which its rerun runs on both trees)
  const bare = (text) =>
    text?.replace(REPLACES, "").replace(FACTS_BUDGET, "").replace(BASE_RECORD, "");
  const trees = { base, head };
  const commits = Object.entries(recorded);
  if (
    bare(scriptOf(job.record)) !== bare(args.at(-1)) ||
    commits.length === 0 ||
    !commits.every(([tree, sha]) => sha === trees[tree])
  )
    throw new Usage(
      `${id} (${job.name}) ran another script or trees than submit's for this shard; check <base>, <head> and --baseline`,
    );
  const submit = [
    "submit",
    ...levelAs(id.split("/")[0]),
    ...args,
    ...(options.dry ? ["--dry"] : []),
  ];
  if (options.dry) process.stdout.write(`${JSON.stringify(submit)}\n`);
  else for (const rerun of queue(submit)) process.stdout.write(`${rerun}\n`);
  return 0;
}

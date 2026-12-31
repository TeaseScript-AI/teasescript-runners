// A replay campaign's jobs read from the queue's results: which attempt of each shard stands (`shardsOf`).
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { coverageOf, planRead } from "../../tests/families/coverage.mjs";
import { decode } from "../../tests/families/frames.mjs";
import { Usage } from "./common.mjs";

/** Each JSON line of `file` (none where it is missing). */
export const lines = (file) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line))
    : [];

/** A queue job's id, which names its folder in its campaign's. */
const JOB_ID = /^[0-9a-f]{14}$/u;

/**
 * The job a results folder is of: its name, or for an earlier attempt the queue keeps beside the job's own folder
 * (`<id>.attempt<n>`, the only one where a retry was cancelled before it started), the id before it (#5429).
 */
export const jobIdOf = (name) => name.replace(/\.attempt\d+$/u, "");

/**
 * The owner level of the queue's results (`<owner level>/<campaign>/<job>`): `--results`, or `~/jobs/results/<owner>`.
 * `--results` may name, its links resolved, a job's folder (a `meta.json` file) or a campaign's (a job's, by its id)
 * instead; else it is the owner level. One that holds two levels' (`<prefix>-` campaigns the owner level's) is refused.
 */
export function resultsOf(prefix, { owner, results }) {
  if (results === undefined) return path.join(homedir(), "jobs", "results", owner);
  const given = path.resolve(results);
  const folder = existsSync(given) ? realpathSync(given) : given;
  const isFile = (file) => statSync(file, { throwIfNoEntry: false })?.isFile() === true;
  let names = [];
  try {
    names = readdirSync(folder);
  } catch {
    // (absent, a file, or not listable: no entries, and the campaigns are looked up by name)
  }
  const levels = [
    [
      isFile(path.join(folder, "meta.json")),
      "a job's meta.json",
      path.dirname(path.dirname(folder)),
    ],
    [
      names.some((n) => JOB_ID.test(jobIdOf(n)) && isFile(path.join(folder, n, "meta.json"))),
      "a campaign's jobs",
      path.dirname(folder),
    ],
    [names.some((n) => n.startsWith(`${prefix}-`)), `${prefix}'s campaigns`, folder],
  ].filter(([holds]) => holds);
  if (levels.length > 1)
    throw new Usage(
      `--results ${results} holds ${levels.map(([, what]) => what).join(" and ")}: give the owner level, the folder of ${prefix}'s campaigns (~/jobs/results/<owner>)`,
    );
  return levels[0]?.[2] ?? folder;
}

/**
 * A campaign's jobs in their folders' order: each `{ id, name, out, record }`, its id `jobIdOf` its folder's and its
 * name from its queue record (`meta.json`); in place of a job that ran several shards, those (`shardsIn`), of its last
 * attempt alone, which ran them all again.
 */
export function jobsOf(results, campaign) {
  const folder = path.join(results, campaign);
  if (!existsSync(folder)) return [];
  const names = readdirSync(folder).sort();
  return names.flatMap((name) => {
    const meta = path.join(folder, name, "meta.json");
    const record = existsSync(meta) ? JSON.parse(readFileSync(meta, "utf8")) : {};
    const id = jobIdOf(name);
    const last = names.includes(id) ? id : names.findLast((other) => jobIdOf(other) === id);
    if (runsShards(record) && name !== last) return [];
    return shardsIn({ id, name: record.name ?? name, out: path.join(folder, name, "out"), record });
  });
}

/** The script of a job of several shards, up to their names and scripts, each in single quotes (`bundles.mjs`). */
export const RUN_SHARDS = 'cd "$SX_TREE_head" && exec node tools/compiler-replay.mjs run-shards ';
/** A shard's `$SX_OUT` in such a job's `out`, and the file there that keeps its exit. */
export const shardFolder = (out, shard) => path.join(out, "shards", shard);
export const ENDED = "ended.json";

const runsShards = (record) => scriptOf(record)?.startsWith(RUN_SHARDS) === true;

/** The words of `text` in single quotes, as `common.mjs`' `quoted` writes them. */
export const wordsIn = (text) =>
  [...text.matchAll(/'((?:[^']|'\\'')*)'/gu)].map(([, word]) => word.replaceAll("'\\''", "'"));

/**
 * The job `{ id, name, out, record }` itself, or where it ran several shards (`bundles.mjs`) each as a job of its own:
 * its id `<job>/<shard>`, its folder the shard's, its record the job's with the shard's name, script and exit. A shard
 * the job did not run to its end has no exit, and an outcome that says so.
 */
export function shardsIn(job) {
  if (!runsShards(job.record)) return [job];
  const given = wordsIn(scriptOf(job.record).slice(RUN_SHARDS.length));
  return given.flatMap((name, k) => {
    if (k % 2 !== 0) return [];
    const out = shardFolder(job.out, name);
    const exit = lastLine(path.join(out, ENDED))?.exit ?? null;
    const ending =
      exit === null
        ? { exit, outcome: `not ended, its job ${job.record.outcome ?? "without a record"}` }
        : { exit, outcome: exit === 0 ? "done" : `exit ${exit}`, oom: [], timed_out: false };
    const record = { ...job.record, name, command: ["bash", "-c", given[k + 1]], ...ending };
    return [{ id: `${job.id}/${name}`, name, out, record }];
  });
}

/** A job's script, where its record keeps the command `submit` makes, `bash -c <script>`: else `null`. */
export const scriptOf = ({ command: c }) =>
  Array.isArray(c) && c.length === 3 && c[0] === "bash" && c[1] === "-c" && typeof c[2] === "string"
    ? c[2]
    : null;

/** `rerun-shard`'s opening of a rerun's script, naming the job it replaces, or the shard of one (`shardsIn`). */
export const REPLACES = /^: replaces ([0-9a-f]{14}(?:\/[\w-]+)?); /u;

/** The job a rerun's record says it replaces (`REPLACES`), or `null`. */
const replacesOf = (record) => REPLACES.exec(scriptOf(record) ?? "")?.[1] ?? null;

/**
 * The last JSON line of `file`, a runner's summary: `undefined` where there is none or it does not parse, as when the
 * attempt was killed while writing it.
 */
export function lastLine(file) {
  if (!existsSync(file)) return undefined;
  const last = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .at(-1);
  try {
    return last === undefined ? undefined : JSON.parse(last);
  } catch {
    return undefined;
  }
}

/**
 * Whether a job's record shows its runner's own ending: one of the runner's `exits` (`run.mjs` 0, 1 or 3, `plans.mjs` 0
 * or 1; a job's `resultEnding` makes a 1 for what differs alone 0), the queue's outcome for it ("done", with its disk
 * warning where the queue gave one, or "exit <n>", not a stop), no OOM kill, no timeout, no lost test file.
 */
export const ranOut = (record, exits) =>
  exits.includes(record.exit) &&
  (record.outcome === (record.exit === 0 ? "done" : `exit ${record.exit}`) ||
    (record.exit === 0 &&
      typeof record.disk_warning === "string" &&
      record.outcome === `done; ${record.disk_warning}`)) &&
  (record.oom ?? []).length === 0 &&
  record.timed_out !== true &&
  (record.lost_test_files ?? null) === null;

/**
 * A campaign's shards, by job name: each `{ name, read, attempts }`, `read` the standing attempt's `{ out, summary }`
 * (`null`: not run) and each attempt `{ id, host, outcome, summary, stands }`. An attempt can stand when it left a summary (`summaryOf`) and ran out
 * (`ranOut`); of several, one stands when the others are replaced, by a rerun's record (`replacesOf`) or by `replace`
 * (`[failed, rerun]` pairs, `--replace`). A replacement outside its shard, or several attempts left standing, is refused.
 */
export function shardsOf(jobs, summaryOf, exits, replace = []) {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const pairs = [
    ...jobs.flatMap((job) => {
      const replaced = replacesOf(job.record);
      return replaced === null ? [] : [[replaced, job.id, "its record"]];
    }),
    ...replace.filter(([, rerun]) => byId.has(rerun)).map(([a, b]) => [a, b, "--replace"]),
  ];
  for (const [replaced, rerun, by] of pairs)
    if (byId.get(replaced)?.name !== byId.get(rerun).name)
      throw new Usage(
        `${rerun} (${byId.get(rerun).name}) replaces ${replaced} by ${by}, which is not an attempt of its shard`,
      );
  const shards = new Map();
  for (const job of jobs) {
    const summary = summaryOf(job);
    const attempt = {
      id: job.id,
      host: job.record.worker ?? job.record.host ?? "unknown host",
      outcome: job.record.outcome ?? "no record",
      summary: summary !== undefined,
      stands: false,
      job,
      summaryLine: summary,
      can: summary !== undefined && ranOut(job.record, exits),
    };
    shards.set(job.name, [...(shards.get(job.name) ?? []), attempt]);
  }
  return [...shards].map(([name, attempts]) => {
    const can = attempts.filter((a) => a.can);
    for (const [, rerun, by] of pairs)
      // (a job's earlier attempt, `jobIdOf`'s, may have failed beside the one that stands)
      if (
        by === "--replace" &&
        attempts.some((a) => a.id === rerun) &&
        !attempts.some((a) => a.id === rerun && a.can)
      )
        throw new Usage(
          `--replace names ${rerun} (${name}), which left no summary or did not run out`,
        );
    const replaced = new Set(
      pairs.filter(([, rerun]) => can.some((a) => a.id === rerun)).map(([failed]) => failed),
    );
    const left = can.filter((a) => !replaced.has(a.id));
    if (left.length !== Math.min(can.length, 1))
      throw new Usage(
        `${name}: ${can.map((a) => a.id).join(", ")} ran out with a summary and ` +
          `${left.length === 0 ? "replace each other" : "more than one is left standing"}; --replace <job>=<job> names the one that stands`,
      );
    const stands = left[0];
    if (stands !== undefined) stands.stands = true;
    return {
      name,
      read: stands === undefined ? null : { out: stands.job.out, summary: stands.summaryLine },
      attempts: attempts.map(({ id, host, outcome, summary, stands: s }) => ({
        id,
        host,
        outcome,
        summary,
        stands: s,
      })),
    };
  });
}

/** The areas' and the set's shards of `prefix`'s campaigns under `results` (`shardsOf`), with `--replace`'s pairs. */
export function shardsRead(prefix, results, replace = []) {
  const areaJobs = jobsOf(results, `${prefix}-areas`);
  const setJobs = jobsOf(results, `${prefix}-set`);
  for (const [failed, rerun] of replace)
    if (![...areaJobs, ...setJobs].some((job) => job.id === rerun))
      throw new Usage(
        `--replace ${failed}=${rerun}: ${rerun} is not a job of ${prefix}'s campaigns`,
      );
  const areaShards = shardsOf(
    areaJobs,
    ({ name, out }) => {
      const summary = lastLine(path.join(out, `${areaOf(name)}.log`));
      return summary?.area === undefined ? undefined : summary;
    },
    [0, 1, 3],
    replace,
  );
  const setShards = shardsOf(
    setJobs,
    ({ out }) => {
      const summary = lastLine(path.join(out, "plans.log"));
      return summary?.set === undefined ? undefined : summary;
    },
    [0, 1],
    replace,
  );
  return { areaShards, setShards };
}

/** What a campaign submitted before #3304 is read with: its own commit, never this one. */
export const BEFORE_PLANS =
  "a campaign submitted before #3304: collect it with the collector of its submitting commit (coverage unverified; no landing), or submit it again (`compiler-replay.mjs submit`)";
/** What a campaign that `evidence` queued without the set is read with. */
const WITHOUT_SET =
  "a campaign `evidence` queued without the set: `evidence-report` reads it, and `apart-packages` shows what differs in its packages";

/**
 * The replay's plan (`tests/families/plan.mjs`): `{ plan, digest, file, id, commits }` of the one attempt of
 * `<prefix>-plan` that ran out with exit 0 (`ranOut`) and left its plan, `commits` its queue record's (the campaign's
 * `base` and `head`); none, several, or a plan that does not read is a usage error.
 */
export function campaignPlan(prefix, results) {
  const jobs = jobsOf(results, `${prefix}-plan`);
  if (jobs.length === 0) {
    const isEvidence = ["packages", "checks"].some(
      (part) => jobsOf(results, `${prefix}-${part}`).length > 0,
    );
    throw new Usage(`${prefix}-plan: no plan job: ${isEvidence ? WITHOUT_SET : BEFORE_PLANS}`);
  }
  const ran = jobs.filter((job) => ranOut(job.record, [0]));
  if (ran.length !== 1)
    throw new Usage(
      `${prefix}-plan: ${ran.length === 0 ? "no attempt" : `${ran.map((job) => job.id).join(", ")}`} ran out with exit 0: one plan stands`,
    );
  const file = path.join(ran[0].out, "plan.json");
  const read = planRead(file);
  if (read.refused !== undefined) throw new Usage(`${prefix}-plan (${ran[0].id}): ${read.refused}`);
  return { ...read, file, id: ran[0].id, commits: ran[0].record.commits ?? {} };
}

export function campaignCoverage(prefix, results, replace = []) {
  const planned = campaignPlan(prefix, results);
  const pools = planned.plan.parts.filter(({ assignment }) => assignment.by === "items");
  if (pools.length > 0)
    throw new Usage(
      `${prefix}-plan plans ${pools.map(({ part }) => part).join(", ")} as a pool: judge its batches with stalls.mjs --plan`,
    );
  const shards = shardsRead(prefix, results, replace);
  const attempts = new Map();
  const parts = new Set(planned.plan.parts.map(({ part }) => part));
  const add = (part, { name, read, attempts: all }, file, kind) => {
    parts.add(part);
    if (read === null) return;
    const id = all.find((a) => a.stands).id;
    const out = path.join(read.out, file);
    attempts.set(part, [
      ...(attempts.get(part) ?? []),
      { name, slot: slotIn(name), id, file: out, read: decode(out, kind) },
    ]);
  };
  for (const shard of shards.areaShards)
    add(areaOf(shard.name), shard, `${areaOf(shard.name)}.work.jsonl`, "work");
  for (const shard of shards.setShards) add("set", shard, "plans.jsonl", "set");
  const coverage = Object.fromEntries(
    [...parts].map((part) => [
      part,
      coverageOf(planned.plan, planned.digest, part, attempts.get(part) ?? []),
    ]),
  );
  return { ...planned, ...shards, attempts, coverage };
}

/** A shard's slot in its plan's part (`<i>/<N>`), from its job name (`<area>-<i>of<N>`), or `null`. */
export const slotIn = (name) => {
  const [, i, n] = /-(\d+)of(\d+)$/u.exec(name) ?? [];
  return i === undefined ? null : `${i}/${n}`;
};

/** An area job's area: its name without the shard. */
export const areaOf = (name) => name.replace(/-\d+of\d+$/u, "");

/** A job's count of shards, from its name (`<area>-<i>of<N>`), or `null`. */
export const countIn = (name) => Number(/-\d+of(\d+)$/u.exec(name)?.[1] ?? NaN) || null;

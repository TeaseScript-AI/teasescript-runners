// The `run` and `report` forms of `refusal-count.mjs` and `analysis-sites.mjs` (#5988): a count of a base and a head
// over a folder of packages, sharded through the queue, merged and compared in one more job, so that a count of both
// trees over a large set fits the queue's limits. Its output is the tool's `compare` of both trees' rows, byte for byte
// what one job's count of the whole folder gives (each tool's header).
//
// `run` queues N shard jobs (`--shards`, default 8; `--timeout` each, default 60m) of campaign C: each counts shard i of
// N of DIR's packages (`count --shard`) on the base's tree and then on the head's, both with the head's tool, and
// writes the rows and `shard.json` (the submission's random token, its shard and N, each side's row count) once both
// counts have ended with status 0. Then one merge job (`merge` below, from this checkout through `--in`) takes the
// shards' results (`--in-result`): it refuses, with exit 3 and no comparison, unless each shard 0 to N-1 is there once,
// of this token and N, with as many rows on each side as `shard.json` gives; else it runs the head tool's `compare` over
// both sides' rows and keeps its output, its stderr and its exit status. A shard job that fails, or ends cut short at
// its timeout, fails the merge job unrun, so a run never compares fewer rows than DIR's packages. `run` prints the job
// ids and the `report` command on stderr, then reports. `report` waits once on the merge job (`sx-job wait --max 55m`,
// the queue's most for one wait, as `pull-request.mjs landed` waits: a background command with a timeout over an hour,
// #6909) and prints the comparison on stdout, the compare's stderr on stderr, and the wall time from the first
// submit to the merge's end. Its exit status is the compare's (0, 1 or 2 as the tool's header gives it); 3 where the
// merge job did not end done (a shard failed or was cut short, or the merge refused the shards: their jobs named) or
// the wait ran out, which names the merge job that still runs and the `report` command, which waits for it again; `run`
// exits 2 on a usage error or a refused submit.
// DIR is a folder under `~/work` (`--data`); BASE and HEAD are pushed commits' built trees (`--commit`), or with
// `--head-patch FILE` HEAD's checkout with FILE applied and built (`--checkout`, `--patch`). The rows go back with the
// shards' results, where the corpus's own names are; only counts, sentences, forms and labels are printed, as the
// tool's `compare` prints them without `--names`.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(import.meta.url);
export const JOB_ID = /^[0-9a-f]{14}$/u;
const MERGE_STATUS = 3;
/** `report`'s wait: the queue's most for one wait, where sx-job's own default is 25 minutes. */
const WAIT = "55m";

/** A run's usage error: its message, which `run` prints with the tool's usage line, and exit 2. */
export class RunUsage extends Error {}

/** The value of option `name` in `args`, or `fallback`. */
const optionOf = (args, name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  if (at + 1 >= args.length || args[at + 1] === "" || args[at + 1].startsWith("--"))
    throw new RunUsage(`${name} takes a value`);
  return args[at + 1];
};

/**
 * `run`'s options from `args` for the tool `tool` (`{ file, flags, valued, compareValued, compare }`: its path in a
 * tree, the count's flags it passes on, the count's options with a value, the compare's, and the compare's arguments
 * for the flags and options given, which may throw `RunUsage`).
 */
export function runOptions(tool, args) {
  const known = new Set([
    "--owner",
    "--campaign",
    "--base",
    "--head",
    "--head-patch",
    "--packages",
    "--shards",
    "--timeout",
    ...tool.valued,
    ...(tool.compareValued ?? []),
  ]);
  const flags = [];
  for (let at = 0; at < args.length; at += 1) {
    if (tool.flags.includes(args[at])) flags.push(args[at]);
    else if (known.has(args[at])) at += 1;
    else throw new RunUsage(`run does not take ${args[at]}`);
  }
  const options = Object.fromEntries(
    [...known].map((name) => [name.slice(2), optionOf(args, name, undefined)]),
  );
  for (const name of ["owner", "campaign", "base", "head", "packages"])
    if (options[name] === undefined) throw new RunUsage(`run needs --${name}`);
  const shards = options.shards ?? "8";
  if (!/^[1-9]\d*$/u.test(shards))
    throw new RunUsage(`--shards takes a whole number from 1, not ${shards}`);
  const counted = [...flags];
  // (`--deadline` as the count reads it, refused before any submit)
  const deadline = Number(options.deadline ?? "120") * 1000;
  if (!(deadline > 0 && deadline <= 2 ** 31 - 1))
    throw new RunUsage("--deadline is seconds above 0, at most 2147483");
  for (const name of tool.valued)
    if (options[name.slice(2)] !== undefined) counted.push(name, options[name.slice(2)]);
  return {
    ...options,
    shards,
    timeout: options.timeout ?? "60m",
    packages: path.resolve(options.packages),
    ...(options["head-patch"] === undefined
      ? {}
      : { "head-patch": path.resolve(options["head-patch"]) }),
    counted,
    compared: tool.compare(flags, options),
  };
}

/**
 * The trees' arguments of a job: the base's and the head's (`--commit`, or the head patched, its patch `described`),
 * and the head's tree.
 */
export function treesOf(
  { base, head, "head-patch": patch },
  described = "a count of the head's tree",
) {
  return {
    trees: [
      "--commit",
      `base=${base}`,
      ...(patch === undefined
        ? ["--commit", `head=${head}`]
        : ["--checkout", `head=${head}`, "--patch", `head=${patch}`, "--patch-as-is", described]),
    ],
    headTree: patch === undefined ? '"$SX_TREE_head"' : '"$SX_CHECKOUT_head"',
  };
}

/** `sx-job submit`'s arguments for the shard jobs of `run`. */
export function shardArgs(tool, options, token) {
  const { trees, headTree } = treesOf(options);
  const counter = `${headTree}/${tool.file}`;
  const count = (tree, side) =>
    `node ${counter} count --packages "$0" --shard "$2/$3" --tree ${tree} "\${@:4}" > "$SX_OUT/${side}.jsonl"`;
  return [
    "submit",
    "--owner",
    options.owner,
    "--campaign",
    options.campaign,
    "--name",
    `${tool.name}-{i1}of{n}`,
    "--shards",
    options.shards,
    "--timeout",
    options.timeout,
    ...trees,
    "--data",
    options.packages,
    "--",
    "bash",
    "-c",
    [
      count('"$SX_TREE_base"', "base"),
      count(headTree, "head"),
      `printf '{"run":"%s","shard":%d,"shards":%d,"rows":{"base":%d,"head":%d}}\\n' "$1" "$2" "$3" "$(wc -l < "$SX_OUT/base.jsonl")" "$(wc -l < "$SX_OUT/head.jsonl")" > "$SX_OUT/shard.json"`,
    ].join(" &&\n  "),
    options.packages,
    token,
    "{i}",
    "{n}",
    ...options.counted,
  ];
}

/** `sx-job submit`'s arguments for the merge job of `run` over the shard jobs `ids`. */
export function mergeArgs(tool, options, token, ids) {
  const { trees, headTree } = treesOf(options);
  return [
    "submit",
    "--owner",
    options.owner,
    "--campaign",
    options.campaign,
    "--name",
    `${tool.name}-merge`,
    "--timeout",
    "30m",
    ...trees,
    "--data",
    options.packages,
    "--in",
    HERE,
    ...ids.flatMap((id, at) => ["--in-result", `s${at}=${id}`]),
    "--",
    "bash",
    "-c",
    // (a module that runs nothing of itself, `tools/README.md`'s support entry: its merge started through `-e`, with no
    // text `tools/entrypoint.test.mjs` takes for an entrypoint check)
    `node --input-type=module -e 'const [file, ...args] = process.argv.slice(1); process.exitCode = (await import(file)).mergeJob(args)' "$SX_IN/count-run.mjs" ${headTree}/${tool.file} "$1" "$2" "$0" "\${@:3}"`,
    options.packages,
    token,
    options.shards,
    ...options.compared,
  ];
}

const rowCount = (folder, side) => {
  const text = readFileSync(path.join(folder, `${side}.jsonl`), "utf8");
  // (a row cut within, its newline missing, is no row: `wc -l` counted only the whole ones)
  return text === "" || text.endsWith("\n") ? text.split("\n").length - 1 : -1;
};

/**
 * The shards' folders below `inputs` (each `s<i>/out`) checked as one run's: `null`, or why they are not, where a shard
 * is missing, twice, of another run or N, or holds another count of rows than its `shard.json` gives.
 */
export function shardsRefused(inputs, token, shards) {
  const seen = new Map();
  for (const entry of existsSync(inputs) ? readdirSync(inputs) : []) {
    if (!/^s\d+$/u.test(entry)) continue;
    const folder = path.join(inputs, entry, "out");
    let record;
    try {
      record = JSON.parse(readFileSync(path.join(folder, "shard.json"), "utf8"));
    } catch {
      return `${entry} has no readable shard.json: its counts did not both end`;
    }
    if (record.run !== token || record.shards !== shards)
      return `${entry} is of another run or another number of shards`;
    for (const side of ["base", "head"]) {
      let rows;
      try {
        rows = rowCount(folder, side);
      } catch {
        return `${entry} has no ${side}.jsonl`;
      }
      if (rows < 0) return `${entry}'s ${side} rows end within a row`;
      if (rows !== record.rows?.[side])
        return `${entry} holds ${rows} ${side} rows, not the ${record.rows?.[side]} it counted`;
    }
    if (record.rows.base !== record.rows.head)
      return `${entry} counted ${record.rows.base} base rows and ${record.rows.head} head rows`;
    seen.set(record.shard, [...(seen.get(record.shard) ?? []), folder]);
  }
  for (const [shard, folders] of seen) {
    if (!(Number.isInteger(shard) && shard >= 0 && shard < shards))
      return `a shard outside 0 to ${shards - 1} is there`;
    if (folders.length > 1) return `shard ${shard} of ${shards} is there ${folders.length} times`;
  }
  if (seen.size !== shards) return `${shards - seen.size} of the ${shards} shards are missing`;
  return null;
}

/**
 * The merge job: the shards below `inputs` checked (`shardsRefused`), each side's rows put in a folder of `scratch`,
 * and `tool`'s compare run over them with `compared`; its output, stderr and status kept in `out`. Returns the job's
 * exit status: 0 once the compare ran, whatever its own status; 3 where the shards are refused, which writes nothing.
 */
export function merge({ tool, token, shards, packages, compared, inputs, scratch, out }) {
  const refused = shardsRefused(inputs, token, shards);
  if (refused !== null) {
    console.error(`count-run: the shards are refused, no comparison: ${refused}`);
    return MERGE_STATUS;
  }
  const sides = {};
  for (const side of ["base", "head"]) {
    sides[side] = path.join(scratch, side);
    mkdirSync(sides[side], { recursive: true });
    for (const entry of readdirSync(inputs).filter((name) => /^s\d+$/u.test(name)))
      copyFileSync(
        path.join(inputs, entry, "out", `${side}.jsonl`),
        path.join(sides[side], `${entry}.jsonl`),
      );
  }
  const args = compared.map((arg) => (arg === "{packages}" ? packages : arg));
  const compare = spawnSync(process.execPath, [tool, "compare", ...args, sides.base, sides.head], {
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
  });
  writeFileSync(path.join(out, "compare.txt"), compare.stdout ?? "");
  writeFileSync(path.join(out, "compare.err"), compare.stderr ?? String(compare.error));
  writeFileSync(
    path.join(out, "merged.json"),
    `${JSON.stringify({ status: compare.status ?? 2 })}\n`,
  );
  return 0;
}

/** A job's results folder below `results` (`~/jobs/results/<owner>`), or `undefined`. */
export function resultOf(results, id) {
  const campaign = (existsSync(results) ? readdirSync(results) : []).find((name) =>
    existsSync(path.join(results, name, id, "meta.json")),
  );
  return campaign === undefined ? undefined : path.join(results, campaign, id);
}

const metaOf = (folder) => JSON.parse(readFileSync(path.join(folder, "meta.json"), "utf8"));

/**
 * The report of the merge job `id` from the results below `results`: `{ out, err, status }`, the text for stdout and
 * stderr and the exit status (see the header).
 */
export function reportOf(results, id) {
  const folder = resultOf(results, id);
  // (a merge job a failed shard ended unrun has no results: the queue's status says which shard)
  if (folder === undefined)
    return {
      out: "",
      err: `count-run: incomplete, no comparison: the merge job ${id} has no results\n`,
      status: 3,
    };
  const meta = metaOf(folder);
  const own = path.join(folder, "out");
  if (meta.outcome === "done" && meta.exit === 0 && existsSync(path.join(own, "merged.json"))) {
    const { status } = JSON.parse(readFileSync(path.join(own, "merged.json"), "utf8"));
    const first = Math.min(
      meta.submitted,
      ...Object.values(meta.in_result ?? {}).map((shard) => {
        const shardFolder = resultOf(results, shard);
        return shardFolder === undefined ? Infinity : metaOf(shardFolder).submitted;
      }),
    );
    // (`run_ended` in seconds since the epoch, `ended` a date's text)
    const wall = Math.round((meta.run_ended ?? Date.parse(meta.ended) / 1000) - first);
    return {
      out: readFileSync(path.join(own, "compare.txt"), "utf8"),
      err: `${readFileSync(path.join(own, "compare.err"), "utf8")}count-run: wall time from the first submit to the merge's end: ${Math.floor(wall / 60)}m ${wall % 60}s\n`,
      status,
    };
  }
  const shards = Object.values(meta.in_result ?? {}).map((shard) => {
    const shardFolder = resultOf(results, shard);
    const outcome = shardFolder === undefined ? "no results" : metaOf(shardFolder).outcome;
    return `${shard} ${outcome}`;
  });
  return {
    out: "",
    err: `count-run: incomplete, no comparison: the merge job ${id} ended ${meta.outcome}${meta.exit === undefined ? "" : ` (exit ${meta.exit})`}; its shards: ${shards.join(", ")}\n`,
    status: 3,
  };
}

/** `report` of the merge job `id` under `owner`: one wait, then the report printed; its exit status. */
export function report(tool, owner, id) {
  if (!JOB_ID.test(id ?? ""))
    throw new RunUsage("report takes the merge job's id that run printed");
  const wait = spawnSync("sx-job", ["wait", id, "--max", WAIT], { encoding: "utf8" });
  if (wait.status === 3 || wait.error !== undefined) {
    const again = `\`node ${tool.file} report --owner ${owner} ${id}\` waits for it again, then reports`;
    console.error(
      wait.error === undefined
        ? `count-run: the merge job ${id} still runs (sx-job wait reached its limit); ${again}`
        : `count-run: sx-job wait did not run (${wait.error.message}), so the merge job ${id} may still run; ${again}`,
    );
    return 3;
  }
  const { out, err, status } = reportOf(path.join(homedir(), "jobs", "results", owner), id);
  process.stdout.write(out);
  process.stderr.write(err);
  if (status === 3 && out === "")
    process.stderr.write(spawnSync("sx-job", ["status", id], { encoding: "utf8" }).stdout ?? "");
  return status;
}

/** The job ids `sx-job submit` printed, or null where it failed or queued other than `count` (its output written). */
export function queuedIds(submitted, count) {
  const ids = (submitted.stdout ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => JOB_ID.test(line));
  if (submitted.status === 0 && ids.length === count) return ids;
  process.stderr.write(`${submitted.stdout ?? ""}${submitted.stderr ?? String(submitted.error)}`);
  return null;
}

/** `run` with `args` for `tool`: the shards and the merge queued, then `report`; its exit status. */
export function run(tool, args) {
  const options = runOptions(tool, args);
  const token = randomBytes(8).toString("hex");
  const shardIds = queuedIds(
    spawnSync("sx-job", shardArgs(tool, options, token), { encoding: "utf8" }),
    Number(options.shards),
  );
  if (shardIds === null) {
    console.error("count-run: sx-job submit did not queue the shards");
    return 2;
  }
  const mergeIds = queuedIds(
    spawnSync("sx-job", mergeArgs(tool, options, token, shardIds), { encoding: "utf8" }),
    1,
  );
  if (mergeIds === null) {
    console.error(`count-run: sx-job submit did not queue the merge; cancel ${shardIds.join(" ")}`);
    return 2;
  }
  console.error(`queued shards ${shardIds.join(" ")} and the merge ${mergeIds[0]}`);
  console.error(`report: node ${tool.file} report --owner ${options.owner} ${mergeIds[0]}`);
  return report(tool, options.owner, mergeIds[0]);
}

/** The tool's `mode` (`run` or `report`) with `args`: its exit status; `usage` takes a usage error's message. */
export function runMode(tool, mode, args, usage) {
  try {
    if (mode === "run") return run(tool, args);
    if (args[0] === "--owner" && args.length === 3) return report(tool, args[1], args[2]);
    throw new RunUsage("report takes --owner O MERGE_ID");
  } catch (error) {
    if (!(error instanceof RunUsage)) throw error;
    return usage(error.message);
  }
}

/** The merge job's command, `TOOL TOKEN SHARDS PACKAGES [COMPARE_ARGS...]` in the job: `merge`'s exit status, or 2. */
export function mergeJob([tool, token, shards, packages, ...compared]) {
  if (!/^[1-9]\d*$/u.test(shards ?? "") || process.env.SX_OUT === undefined) {
    console.error(
      "count-run: the merge takes TOOL TOKEN SHARDS PACKAGES [COMPARE_ARGS...] in a job",
    );
    return 2;
  }
  return merge({
    tool,
    token,
    shards: Number(shards),
    packages,
    compared,
    inputs: process.env.SX_IN ?? "",
    scratch: process.env.TMPDIR ?? process.env.SX_OUT,
    out: process.env.SX_OUT,
  });
}

// The `run` and `report` forms of `refusal-count.mjs` and `analysis-sites.mjs` (#5988): a count of a base and a head
// over a folder of packages, sharded through the queue, merged and compared in one more job, so that a count of both
// trees over a large set fits the queue's limits. Its output is the tool's `compare` of both trees' rows, byte for byte
// what one job's count of the whole folder gives (each tool's header).
//
// `run` queues N shard jobs (`--shards`, default 8; `--timeout` each, default 60m) of campaign C: each counts shard i of
// N of DIR's packages (`count --shard`) on the base's tree and then on the head's, both with the head's tool, and
// writes the rows and `shard.json` (the submission's random token, its shard and N, each side's row count, and whether
// it counted the base or reuses a kept one, below) once both counts have ended with status 0 (`shardJob`, run from this
// checkout through `--in`). Then one merge job (`merge` below, from this checkout through `--in`) takes the
// shards' results (`--in-result`): it refuses, with exit 3 and no comparison, unless each shard 0 to N-1 is there once,
// of this token and N, with as many rows on each side as `shard.json` gives; else it runs the head tool's `compare` over
// both sides' rows and keeps its output, its stderr and its exit status. A shard job that fails, or ends cut short at
// its timeout, fails the merge job unrun, so a run never compares fewer rows than DIR's packages. `run` prints the job
// ids and the `report` command on stderr, then reports. `report` waits once on the merge job (`sx-job wait --max 50m`:
// no agent's command waits past 55 minutes, and it says how it ended before the 55-minute timeout that agents give a
// background command stops it, Q-796) and prints the comparison on stdout, the compare's stderr on stderr, and the wall
// time from the first submit to the merge's end, the jobs' CPU time and the most memory one used. Its exit status is
// the compare's (0, 1 or 2 as the tool's header gives it); 3 where the merge job did not end done (a shard failed or
// was cut short, or the merge refused the shards: their jobs named) or the wait ran out, whose last line gives the
// `report` command to run for the answer; `run` exits 2 on a usage error or a refused submit.
// DIR is a folder under `~/work` (`--data`); BASE and HEAD are pushed commits' built trees (`--commit`), or with
// `--head-patch FILE` HEAD's checkout with FILE applied and built (`--checkout`, `--patch`). The rows go back with the
// shards' results, where the corpus's own names are; only counts, sentences, forms and labels are printed, as the
// tool's `compare` prints them without `--names`.
// A shard reuses a kept base, counting the head alone, where `count-run-kept.mjs` (its header) finds it holds, and
// `run --fresh-base` offers none; `run` and `report` say whether and where the base was reused or kept, and why not.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  keptEntry,
  keptKey,
  keptReport,
  keptStore,
  loadsManifest,
  manifestDiffers,
  recorderEnv,
  shardInputs,
} from "./count-run-kept.mjs";

/** This module and the one it imports, which a job takes through `--in`. */
const MODULES = ["count-run.mjs", "count-run-kept.mjs"].flatMap((name) => [
  "--in",
  fileURLToPath(new URL(name, import.meta.url)),
]);
export const JOB_ID = /^[0-9a-f]{14}$/u;
const MERGE_STATUS = 3;
/** `report`'s wait, and the background command's timeout the queue gives with it (ms), which leaves time to say its end. */
const [WAIT, TIMEOUT] = ["50m", 3_300_000];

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
 * `run`'s options from `args` for the tool `tool` (`{ file, flags, valued, compareValued, compare, cutShort }`: its path
 * in a tree, the count's flags it passes on, the count's options with a value, the compare's, the compare's arguments
 * for the flags and options given, which may throw `RunUsage`, and which parts of a row have no answer, each with how
 * its count ended).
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
  let fresh = false;
  for (let at = 0; at < args.length; at += 1) {
    if (tool.flags.includes(args[at])) flags.push(args[at]);
    else if (args[at] === "--fresh-base") fresh = true;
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
  // (sorted, so that one count's options give one key)
  const counted = [...new Set(flags)].sort();
  // (`--deadline` as the count reads it, refused before any submit)
  const deadline = Number(options.deadline) * 1000;
  if (options.deadline !== undefined && !(deadline > 0 && deadline <= 2 ** 31 - 1))
    throw new RunUsage("--deadline is seconds above 0, at most 2147483");
  for (const name of tool.valued)
    if (options[name.slice(2)] !== undefined) counted.push(name, options[name.slice(2)]);
  return {
    ...options,
    shards,
    timeout: options.timeout ?? "60m",
    fresh,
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

/**
 * The shard job's command, `HEAD_ROOT TOOL_FILE TOKEN SHARD SHARDS PACKAGES KEPT [COUNT_ARGS...]` in a job, KEPT
 * `offered` (a kept base's manifest in `$SX_IN/kept-manifest`) or `-`: the base's count, unless the kept base
 * holds here (`manifestDiffers`), recording its loads, then the head's, then `shard.json`. Its exit status: the first
 * count's that failed, else 0; 2 outside a job.
 */
export function shardJob([headRoot, file, token, shard, shards, packages, kept, ...counted]) {
  const { SX_OUT: out, SX_TREE_base: baseRoot, SX_IN: inputs } = process.env;
  if (out === undefined || baseRoot === undefined || !["offered", "-"].includes(kept)) {
    console.error(
      "count-run: a shard takes HEAD_ROOT TOOL_FILE TOKEN SHARD SHARDS PACKAGES KEPT [COUNT_ARGS...] in a job",
    );
    return 2;
  }
  const count = (tree, side, env = {}) => {
    const fd = openSync(path.join(out, `${side}.jsonl`), "w");
    try {
      const args = [
        "count",
        "--packages",
        packages,
        "--shard",
        `${shard}/${shards}`,
        "--tree",
        tree,
      ];
      const ran = spawnSync(process.execPath, [path.join(headRoot, file), ...args, ...counted], {
        stdio: ["ignore", fd, "inherit"],
        env: { ...process.env, ...env },
      });
      return ran.status ?? 1;
    } finally {
      closeSync(fd);
    }
  };
  const record = { run: token, shard: Number(shard), shards: Number(shards), rows: {} };
  const now = shardInputs(headRoot, packages);
  const differs =
    kept === "-"
      ? "-"
      : manifestDiffers(
          JSON.parse(readFileSync(path.join(inputs, "kept-manifest"), "utf8")),
          headRoot,
          now,
        );
  if (differs === null) record.base = "kept";
  else {
    const log = path.join(process.env.TMPDIR ?? out, "count-run-loads.log");
    writeFileSync(log, "");
    const status = count(baseRoot, "base", recorderEnv(log));
    if (status !== 0) return status;
    record.base = "counted";
    if (differs !== "-") record.why = differs;
    record.rows.base = rowCount(out, "base");
    const manifest = loadsManifest(readFileSync(log, "utf8"), headRoot, baseRoot);
    writeFileSync(path.join(out, "loads.json"), `${JSON.stringify({ ...now, ...manifest })}\n`);
  }
  const status = count(headRoot, "head");
  if (status !== 0) return status;
  record.rows.head = rowCount(out, "head");
  writeFileSync(path.join(out, "shard.json"), `${JSON.stringify(record)}\n`);
  return 0;
}

/** A command of a job that runs `name` of this module, copied in through `--in`, with `args` (bash words). */
const moduleCommand = (name, args) =>
  // (a module that runs nothing of itself, `tools/README.md`'s support entry: its function started through `-e`, with
  // no text `tools/entrypoint.test.mjs` takes for an entrypoint check)
  `node --input-type=module -e 'const [file, ...args] = process.argv.slice(1); process.exitCode = (await import(file)).${name}(args)' "$SX_IN/count-run.mjs" ${args}`;

/** `sx-job submit`'s arguments for the shard jobs of `run`, offering the kept base's entry `kept` where not `null`. */
export function shardArgs(tool, options, token, kept = null) {
  const { trees, headTree } = treesOf(options);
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
    ...MODULES,
    ...(kept === null ? [] : ["--in", `kept-manifest=${path.join(kept.folder, "manifest.json")}`]),
    "--",
    "bash",
    "-c",
    moduleCommand("shardJob", `${headTree} ${tool.file} "$1" "$2" "$3" "$0" "$4" "\${@:5}"`),
    options.packages,
    token,
    "{i}",
    "{n}",
    kept === null ? "-" : "offered",
    ...options.counted,
  ];
}

/**
 * `sx-job submit`'s arguments for the merge job of `run` over the shard jobs `ids`, with the run's kept-base key `key`
 * and packages' digest `packages` (or `null`s) and the entry `kept` offered (or `null`).
 */
export function mergeArgs(
  tool,
  options,
  token,
  ids,
  { key = null, packages = null } = {},
  kept = null,
) {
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
    ...MODULES,
    ...(kept === null ? [] : ["--in", `kept-rows=${path.join(kept.folder, "rows.jsonl")}`]),
    ...ids.flatMap((id, at) => ["--in-result", `s${at}=${id}`]),
    "--",
    "bash",
    "-c",
    moduleCommand("mergeJob", `${headTree}/${tool.file} "$1" "$2" "$0" "\${@:3}"`),
    options.packages,
    token,
    options.shards,
    JSON.stringify({ key, packages, entry: kept?.name ?? null }),
    ...options.compared,
  ];
}

/** The rows of a side's file in `folder`, or -1 where its last ends within a row. */
function rowCount(folder, side) {
  const text = readFileSync(path.join(folder, `${side}.jsonl`), "utf8");
  // (a row cut within, its newline missing, is no row: `wc -l` counted only the whole ones)
  return text === "" || text.endsWith("\n") ? text.split("\n").length - 1 : -1;
}

/**
 * The shards' folders below `inputs` (each `s<i>/out`) checked as one run's: `null`, or why they are not, where a shard
 * is missing, twice, of another run or N, or holds another count of rows than its `shard.json` gives (no base rows
 * where it reuses the kept base).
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
    if (!["kept", "counted"].includes(record.base))
      return `${entry} neither counted the base nor reused a kept one`;
    for (const side of record.base === "kept" ? ["head"] : ["base", "head"]) {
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
    if (record.base === "counted" && record.rows.base !== record.rows.head)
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
 * Each shard's base rows below `inputs` (`entries` its folders' names), by its folder's name: its own, or where it
 * reuses the kept base, the rows of `keptRows` (a file's path, or `undefined`) of its head rows' names, in their order;
 * or `{ refused }` where those lack a name's row or hold one twice.
 */
function baseRowsOf(inputs, entries, keptRows) {
  const kept = new Map();
  for (const line of keptRows === undefined
    ? []
    : readFileSync(keptRows, "utf8").split("\n").slice(0, -1)) {
    const { name } = JSON.parse(line);
    if (kept.has(name)) return { refused: "the kept base holds a package's row twice" };
    kept.set(name, `${line}\n`);
  }
  const rows = new Map();
  for (const entry of entries) {
    const read = (file) => readFileSync(path.join(inputs, entry, "out", file), "utf8");
    if (JSON.parse(read("shard.json")).base === "counted") {
      rows.set(entry, read("base.jsonl"));
      continue;
    }
    const names = read("head.jsonl")
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line).name);
    if (!names.every((name) => kept.has(name)))
      return { refused: `the kept base lacks a row of a package ${entry} counted` };
    rows.set(entry, names.map((name) => kept.get(name)).join(""));
  }
  return { rows };
}

/**
 * The merge job: the shards below `inputs` checked (`shardsRefused`), each side's rows put in a folder of `scratch`
 * (the base's by `baseRowsOf`), `tool`'s compare run over them with `compared`, its output, stderr and status kept in
 * `out` with `kept` (`mergeJob`'s). Returns the job's exit status: 0 once the compare ran, whatever its own status; 3
 * where the shards or the kept rows are refused, which writes nothing.
 */
export function merge({
  tool,
  token,
  shards,
  packages,
  kept = { key: null, entry: null },
  keptRows,
  compared,
  inputs,
  scratch,
  out,
}) {
  const entries = (existsSync(inputs) ? readdirSync(inputs) : []).filter((name) =>
    /^s\d+$/u.test(name),
  );
  const refusal = shardsRefused(inputs, token, shards);
  const { rows, refused } =
    refusal === null ? baseRowsOf(inputs, entries, keptRows) : { refused: refusal };
  if (refused !== undefined) {
    console.error(`count-run: the shards are refused, no comparison: ${refused}`);
    return MERGE_STATUS;
  }
  const sides = {};
  for (const side of ["base", "head"]) {
    sides[side] = path.join(scratch, side);
    mkdirSync(sides[side], { recursive: true });
    for (const entry of entries) {
      const text =
        side === "head"
          ? readFileSync(path.join(inputs, entry, "out", "head.jsonl"))
          : rows.get(entry);
      // (a shard without a package, where the packages are fewer than the shards, is no file cut short)
      if (text.length > 0) writeFileSync(path.join(sides[side], `${entry}.jsonl`), text);
    }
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
    `${JSON.stringify({ status: compare.status ?? 2, ...kept })}\n`,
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

/** The CPU seconds of a job's `consumed` (as `5min 2.5s CPU time, …`), or 0 where it gives none. */
function cpuSeconds(consumed) {
  const time = /^(?:(\d+)h )?(?:(\d+)min )?(?:([\d.]+)s|(\d+)ms) CPU time/u.exec(consumed ?? "");
  if (time === null) return 0;
  const [, hours = 0, minutes = 0, seconds = 0, ms = 0] = time;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(ms) / 1000;
}

/** The shard jobs of the merge job's `meta` below `results`: each `{ folder, meta, record }`, by shard. */
const shardJobsOf = (results, meta) =>
  Object.values(meta.in_result ?? {})
    .map((id) => resultOf(results, id))
    .filter((folder) => folder !== undefined)
    .map((folder) => {
      const file = path.join(folder, "out", "shard.json");
      const record = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
      return { folder, meta: metaOf(folder), record };
    })
    .sort((a, b) => (a.record?.shard ?? 0) - (b.record?.shard ?? 0));

/**
 * The report of the merge job `id` from the results below `results`: `{ out, err, status }`, the text for stdout and
 * stderr and the exit status (see the header), and, where the comparison ran, `merged` (its `merged.json`), `shards`
 * (`shardJobsOf`, those whose results are still there) and how many it `expected`.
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
    const merged = JSON.parse(readFileSync(path.join(own, "merged.json"), "utf8"));
    const shards = shardJobsOf(results, meta);
    const first = Math.min(meta.submitted, ...shards.map((shard) => shard.meta.submitted));
    // (`run_ended` in seconds since the epoch, `ended` a date's text)
    const wall = Math.round((meta.run_ended ?? Date.parse(meta.ended) / 1000) - first);
    const cpu = Math.round(shards.reduce((sum, shard) => sum + cpuSeconds(shard.meta.consumed), 0));
    const peak = Math.max(
      0,
      ...[meta, ...shards.map((shard) => shard.meta)].map((job) => job.peak_mib ?? 0),
    );
    return {
      out: readFileSync(path.join(own, "compare.txt"), "utf8"),
      err:
        `${readFileSync(path.join(own, "compare.err"), "utf8")}count-run: wall time from the first submit to the merge's end: ${Math.floor(wall / 60)}m ${wall % 60}s\n` +
        `count-run: CPU time: the ${shards.length} shards' ${cpu} s, the merge's ${Math.round(cpuSeconds(meta.consumed))} s; the most memory a job used: ${peak} MiB\n`,
      status: merged.status,
      merged,
      shards,
      expected: Object.keys(meta.in_result ?? {}).length,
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
  // (its exit status can be the merge job's own, once that ended)
  if (/^sx-job wait: NOT ENDED/mu.test(wait.stdout ?? "") || wait.error !== undefined) {
    const again = `for the comparison, run as one background command with timeout ${TIMEOUT} ms: node ${tool.file} report --owner ${owner} ${id}`;
    console.error(
      wait.error === undefined
        ? `count-run: NOT ENDED, no comparison yet: the jobs go on; ${again}`
        : `count-run: sx-job wait did not run (${wait.error.message}), so the merge job ${id} may still run; ${again}`,
    );
    return 3;
  }
  const reported = reportOf(path.join(homedir(), "jobs", "results", owner), id);
  const { out, err, status } = reported;
  process.stdout.write(out);
  process.stderr.write(err);
  if (reported.merged !== undefined)
    try {
      process.stderr.write(keptReport(keptStore(tool), reported, tool.cutShort));
    } catch (error) {
      process.stderr.write(`count-run: the base: not kept: ${error.message}\n`);
    }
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
  const { key = null, packages = null, why } = keptKey(tool, options);
  const kept =
    key === null || options.fresh ? null : keptEntry(keptStore(tool), key, tool.cutShort);
  console.error(
    key === null
      ? `count-run: the shards count the base, which this run does not keep: ${why}`
      : kept === null
        ? `count-run: the shards count the base${options.fresh ? " (--fresh-base)" : ": no whole kept base of this base, packages and options"}; the run keeps it where every row comes out whole`
        : `count-run: the kept base ${kept.name} of ${new Date(kept.kept).toISOString()} is offered: each shard reuses it where its head's count loads the same files on the same Node, else counts the base`,
  );
  const submitted = spawnSync("sx-job", shardArgs(tool, options, token, kept), {
    encoding: "utf8",
  });
  const shardIds = queuedIds(submitted, Number(options.shards));
  if (shardIds === null) {
    console.error("count-run: sx-job submit did not queue the shards");
    // (as a folder of links to a part of a set: the queue copies a folder to its workers from ~/work, without links)
    if (tool.valued.includes("--matching") && /: --data /u.test(submitted.stderr ?? ""))
      console.error("to count a part of a set, give the set's own folder and --matching REGEX");
    return 2;
  }
  const mergeIds = queuedIds(
    spawnSync("sx-job", mergeArgs(tool, options, token, shardIds, { key, packages }, kept), {
      encoding: "utf8",
    }),
    1,
  );
  if (mergeIds === null) {
    console.error(`count-run: sx-job submit did not queue the merge; cancel ${shardIds.join(" ")}`);
    return 2;
  }
  console.error(`queued shards ${shardIds.join(" ")} and the merge ${mergeIds[0]}`);
  console.error(
    `waiting; where this command is cut off, the jobs go on, and this gives the result: node ${tool.file} report --owner ${options.owner} ${mergeIds[0]}`,
  );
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

/**
 * The merge job's command, `TOOL TOKEN SHARDS PACKAGES KEPT [COMPARE_ARGS...]` in the job, KEPT the run's key and the
 * packages' digest and the kept entry offered (`{ key, packages, entry }` as JSON, each `null` where there is none; the
 * entry's rows in `$SX_IN/kept-rows`):
 * `merge`'s exit status, or 2.
 */
export function mergeJob([tool, token, shards, packages, keptText, ...compared]) {
  let kept;
  try {
    kept = JSON.parse(keptText ?? "");
  } catch {}
  if (
    !/^[1-9]\d*$/u.test(shards ?? "") ||
    process.env.SX_OUT === undefined ||
    typeof kept !== "object" ||
    kept === null
  ) {
    console.error(
      "count-run: the merge takes TOOL TOKEN SHARDS PACKAGES KEPT [COMPARE_ARGS...] in a job",
    );
    return 2;
  }
  return merge({
    tool,
    token,
    shards: Number(shards),
    packages,
    kept,
    keptRows: kept.entry === null ? undefined : path.join(process.env.SX_IN ?? "", "kept-rows"),
    compared,
    inputs: process.env.SX_IN ?? "",
    scratch: process.env.TMPDIR ?? process.env.SX_OUT,
    out: process.env.SX_OUT,
  });
}

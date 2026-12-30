// Whether the compiler can forget a new kind (#7382, #9161): plants a twin of each kind of a family, a second kind that
// means the same, lists where `tsc` asks for it at two commits, and plays the plans that hold it, through the queue.
//
//   node tools/kind-twins/run.mjs run --owner O --campaign C --head SHA [--base SHA] [--family NAME] [--cases FILE]
//     [--shards N | --cases-only | --asks-only] [--runtime]
//   node tools/kind-twins/run.mjs report --owner O ID...
//   node tools/kind-twins/run.mjs plant TREE --kind KIND [--family NAME] [--script FILE]
//   node tools/kind-twins/run.mjs show TREE --script FILE
//
// What it plants (`plant.mjs`): for each kind of the family's union a twin, its name after `t_`, and the family's
// further twins (`named_reference`, a second prepared reference that has a name). Each is answered as its kind only
// where `tsc` asks for it, so a place that forgets a new kind treats it as any other. The functions that only word a
// message always take it as its kind, and a family answers by hand (`answers`) what no test of the value can. A family
// is an entry of `families.mjs`: `expressions` is the default.
//
// Where it plants (`play.mjs`), one row a twin and place: `stored`, a store's target; `called`, a call's callee;
// `held`, the reference a store's own target is read through; `node`, anywhere else a node stands, but where the
// generator refuses any other kind aloud (`places` in `families.mjs`); and `every`, all of a plan's nodes at once.
// A row's nodes of one plan are planted all together, then the first twelve one at a time; the report counts those left
// out.
//
// How an answer is judged: the plan as compiled is what is right, since a twin means what its kind means. For each
// planted copy the plan's facts (waits, resume places, draws, continuation), what holds a variable, and the release
// code are compared, and the debug code where the release code is equal. Facts or release code that differ are no fault
// by themselves (a value copied that need not be); then both are played three ways, and a play that differs is one.
// So is a generator that throws on the copy. One that refuses it aloud (`refused`) is not: it forgets nothing, and what
// the copy would play is not judged.
//
// What it cannot stand for: a kind with a role that no kind has today, since a twin only repeats one. Nor does it show
// a place that no script here reaches, a check of data from outside (a copy keeps its plan's mark, so validation is not
// asked), a warning or an error of a compile, or the debug form played; nor what a function forgets that a call gives
// one kind alone, or a few (`asKind` in `plant.mjs`): it gets the twin as its kind. A `tsc` question is answered by the
// tests that lead to it, so a second test of the same value that `tsc` does not ask about stays unanswered, and shows
// in a play.
//
// The runtime reads the plan beside its code, so with equal code nothing above can differ by it. `--runtime` plays the
// runtime alone (`runtime.mjs`): each planted copy with the code of its plan as compiled, in the release form and the
// debug form traced and stepped, all of a row's nodes at once, over the repository's cases of the value trace and the
// event holds too. A place whose test ends the play or its trace aloud cannot forget a kind unseen: a family names those
// functions (`aloud`), and they take a twin as its kind. The row `(as compiled)` counts and names the plays that end in
// a throw without any twin (`threw`). Such a play compares little, so the verdict is `differs` though each copy throws
// alike.
//
// To try one new kind by hand, `plant` plants KIND's twins, a kind of the family or one of its further twins, into TREE
// on this machine and prints where `tsc` asks. TREE is a checkout with node_modules and no change of its own, best a
// worktree made for it: it stays planted, `git diff` there shows the answers and `git reset --hard` takes them back.
// It takes 5 GB and one to three minutes. So plant in a queue job's checkout (`plant .`, with 6 GB), or, where the tree
// must stay, here under `agent-heavy`. `run --asks-only` prints the asks of a whole family.
// `show` then compiles FILE, one script, with TREE's source as it stands, no build, some ten seconds, and prints for
// each twin that its plan can hold what the compiler makes of the twin beside its kind: the plan's facts, what holds a
// variable (`held`) and the release, debug and counted code, each `equal` or with the lines apart, or the error it
// throws, which begins with `!`. Here a twin also stands where the generator refuses any other kind aloud. To see what
// an answer does to the compile, change it in TREE and run `show` again; `plant --script` does both at once. It plays
// nothing: a difference is no fault by itself, and `equal` no proof that an answer is right, as of one in
// `src/runtime/` or one that this script does not reach.
//
// `run` queues one job a commit that plants, prints the asks (`--base`: those of one commit alone, and how many both
// have), then N jobs (default 60) that play at HEAD, over the scripts of HEAD's tests and `.tease` files and the cases
// of `cases.mjs`, or FILE in its place (`export const cases`, script by title); `--cases-only` plays the cases alone in
// one job, `--asks-only` none. HEAD and BASE are pushed commits. It prints the ids and the `report` command, then
// reports: one line a row, then `{ family, verdict, plans, refused, unplayed, uncompiled, failed, notEnded, missing }`,
// `unplayed` the cases that give no plan, `uncompiled` the repository's own of `--runtime` that give none. A row with
// `programs 0` met no plan. The first plans that differ, with what differs, are in each job's `out/twins.json`. Run it
// as a background command with a limit of two hours: it waits up to 50 minutes for the plants, then as long for the
// plays, and says which jobs had not ended.
// Exit status: 0 `equal`, no play differs; 1 `differs`; 3 `incomplete`, a job failed or has not ended, a shard is
// missing or twice, or, where nothing differs, a case is unplayed or no plan was played; 2 a usage error, a refused
// submit, or a question of `tsc` that `plant.mjs` has no answer to, which it names.
// Exit status of `plant` and `show`: 0 planted, and `equal` where a script is shown; 1 a twin `differs`; 2 a usage
// error, a TREE that cannot be planted, is not to the end or does not load, an unanswered question, or a script with no
// plan or no such kind.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { JOB_ID, queuedIds, resultOf } from "../count-run.mjs";
import { FAMILIES } from "./families.mjs";
import { plant, refusalOf, Unanswered, Unknown } from "./plant.mjs";
import { show } from "./show.mjs";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const COMMAND = "node tools/kind-twins/run.mjs";
const USAGE = `usage: ${COMMAND} run --owner O --campaign C --head SHA [--base SHA] [--family ${Object.keys(FAMILIES).join("|")}] [--cases FILE] [--shards N | --cases-only | --asks-only] [--runtime]
       ${COMMAND} report --owner O ID...
       ${COMMAND} plant TREE --kind KIND [--family ${Object.keys(FAMILIES).join("|")}] [--script FILE]
       ${COMMAND} show TREE --script FILE`;
const SHA = /^[0-9a-f]{40}$/u;
/** The longest that one wait of the two takes. */
const WAIT = "50m";

class Usage extends Error {}

/**
 * Queues `command`, a bash line, with `argument` as its `$0`, as `count` jobs that get `files` of this folder: their
 * ids, or `null` where the queue refuses them.
 */
function submit({ owner, campaign, name, timeout, files, options, command, argument }, count = 1) {
  const named = ["--owner", owner, "--campaign", campaign, "--name", name, "--timeout", timeout];
  const given = files.flatMap((file) => ["--in", here(file)]);
  const args = ["submit", ...named, ...options, ...given, "--", "bash", "-c", command, argument];
  return queuedIds(spawnSync("sx-job", args, { encoding: "utf8" }), count);
}

/** The folder a job of `owner` left its results in, or `undefined`. */
const folderOf = (owner, id) => resultOf(path.join(homedir(), "jobs", "results", owner), id);

const outcomeOf = (folder) =>
  JSON.parse(readFileSync(path.join(folder, "meta.json"), "utf8")).outcome;

function wait(ids) {
  spawnSync("sx-job", ["wait", ...ids, "--remaining", "0", "--max", WAIT], { encoding: "utf8" });
}

/** The asks of `asks` that `others` lacks, by file and place. */
export function only(asks, others) {
  const has = new Set(others.map(({ file, place }) => `${file} ${place}`));
  return asks.filter(({ file, place }) => !has.has(`${file} ${place}`));
}

/** The shards' records, `{ id, outcome, result }`, as `report` prints them, and its exit status. */
export function reportOf(jobs) {
  const rows = new Map();
  const failed = [];
  const notEnded = [];
  const unplayed = [];
  const uncompiled = [];
  const seen = new Map();
  let plans = 0;
  let shards;
  let family;
  for (const { id, outcome, result } of jobs) {
    if (outcome === "not ended") {
      notEnded.push(id);
      continue;
    }
    if (result !== undefined) {
      shards ??= result.shards;
      family ??= result.family;
    }
    if (
      outcome !== "done" ||
      result === undefined ||
      result.shards !== shards ||
      result.family !== family
    ) {
      failed.push(id);
      continue;
    }
    seen.set(result.shard, (seen.get(result.shard) ?? 0) + 1);
    plans += result.plans;
    unplayed.push(...result.unplayed);
    uncompiled.push(...result.uncompiled);
    for (const [name, own] of Object.entries(result.rows)) {
      const row = rows.get(name) ?? {};
      rows.set(name, row);
      for (const [key, value] of Object.entries(own))
        if (typeof value === "number") row[key] = (row[key] ?? 0) + value;
        else {
          row[key] ??= {};
          for (const [reason, count] of Object.entries(value))
            row[key][reason] = (row[key][reason] ?? 0) + count;
        }
    }
  }
  // (0 shards is the one job of the cases alone)
  const missing = Array.from({ length: Math.max(shards ?? 1, 1) }, (_, at) => at).filter(
    (at) => seen.get(at) !== 1,
  );
  const differs = [...rows.values()].some((row) => row.differs + row.threw > 0);
  const refused = [...rows.values()].reduce((sum, row) => sum + row.refused, 0);
  const verdict =
    failed.length + notEnded.length + missing.length > 0
      ? "incomplete"
      : differs
        ? "differs"
        : unplayed.length > 0 || plans === 0
          ? "incomplete"
          : "equal";
  const lines = [...rows].map(([name, row]) => {
    const { reasons, ...counts } = row;
    const why = Object.keys(reasons).length === 0 ? "" : ` ${JSON.stringify(reasons)}`;
    return `${name.padEnd(28)} ${Object.entries(counts)
      .map(([key, count]) => `${key} ${count}`)
      .join(" ")}${why}`;
  });
  return {
    lines: [
      ...lines,
      JSON.stringify({
        family,
        verdict,
        plans,
        refused,
        unplayed,
        uncompiled,
        failed,
        notEnded,
        missing,
      }),
    ],
    status: { equal: 0, differs: 1, incomplete: 3 }[verdict],
  };
}

function report(owner, ids) {
  if (ids.length === 0 || !ids.every((id) => JOB_ID.test(id)))
    throw new Usage("report takes the job ids run printed");
  wait(ids);
  const jobs = ids.map((id) => {
    const folder = folderOf(owner, id);
    if (folder === undefined) return { id, outcome: "not ended" };
    const outcome = outcomeOf(folder);
    if (outcome !== "done") return { id, outcome };
    return {
      id,
      outcome,
      result: JSON.parse(readFileSync(path.join(folder, "out", "twins.json"), "utf8")),
    };
  });
  const { lines, status } = reportOf(jobs);
  for (const line of lines) console.log(line);
  if (jobs.some(({ outcome }) => outcome === "not ended"))
    console.error(
      `not all jobs have ended; read them later: ${COMMAND} report --owner ${owner} ${ids.join(" ")}`,
    );
  return status;
}

/** Plants at each commit, in one job each: its folder with `planted.patch` and `asks.json`, by commit; or a status. */
function plants({ owner, campaign, family }, commits) {
  const queued = commits.map((commit) =>
    submit({
      owner,
      campaign: `${campaign}-plant`,
      name: `plant-${commit.slice(0, 10)}`,
      timeout: "20m",
      files: ["plant.mjs", "families.mjs"],
      // (the type check kept in memory takes some 5 GB)
      options: ["--checkout", commit, "--mem", "6G"],
      command: 'node "$SX_IN/plant.mjs" "$SX_CHECKOUT" "$0" "$SX_OUT"',
      argument: family,
    }),
  );
  if (queued.includes(null)) return 2;
  const ids = queued.flat();
  wait(ids);
  const folders = new Map();
  for (const [at, id] of ids.entries()) {
    const folder = folderOf(owner, id);
    if (folder === undefined || outcomeOf(folder) !== "done") {
      const said =
        folder === undefined
          ? "it has not ended"
          : readFileSync(path.join(folder, "stderr"), "utf8").trim();
      console.error(`the plant at ${commits[at]} (job ${id}) gave no tree: ${said}`);
      return folder === undefined ? 3 : 2;
    }
    folders.set(commits[at], path.join(folder, "out"));
  }
  return folders;
}

function listAsks(title, asks) {
  console.log(`${title}: ${asks.length}`);
  for (const { file, place, code } of asks) console.log(`  ${file} ${place} TS${code}`);
}

function printAsks(folders, base, head) {
  const asksAt = (commit) =>
    JSON.parse(readFileSync(path.join(folders.get(commit), "asks.json"), "utf8"));
  const at = asksAt(head);
  if (base === undefined) return listAsks("tsc asks at", at);
  const before = asksAt(base);
  listAsks("tsc asks at the head alone", only(at, before));
  listAsks("tsc asks at the base alone", only(before, at));
  console.log(`tsc asks at both: ${at.length - only(at, before).length}`);
}

function run(options) {
  const { owner, campaign, head, base, family = "expressions" } = options;
  if (!campaign || !head) throw new Usage("run needs --campaign and --head");
  for (const commit of [head, base])
    if (commit !== undefined && !SHA.test(commit))
      throw new Usage(`${commit} is no full commit id`);
  if (FAMILIES[family] === undefined) throw new Usage(`no family ${family}`);
  const alone = options["cases-only"] === true;
  if (
    [options.shards, options["cases-only"], options["asks-only"]].filter((one) => one !== undefined)
      .length > 1
  )
    throw new Usage("run takes one of --shards, --cases-only and --asks-only");
  const shards = options.shards ?? "60";
  if (!/^[1-9]\d*$/u.test(shards))
    throw new Usage(`--shards takes a whole number from 1, not ${shards}`);
  const folders = plants({ owner, campaign, family }, [...new Set([head, base ?? head])]);
  if (typeof folders === "number") return folders;
  printAsks(folders, base, head);
  if (options["asks-only"] === true) return 0;
  const patch = path.join(folders.get(head), "planted.patch");
  const cases = path.resolve(options.cases ?? here("cases.mjs"));
  const tree = ["--checkout", head, "--patch", patch, "--patch-as-is", "the tree plant.mjs wrote"];
  const ids = submit(
    {
      owner,
      campaign,
      name: alone ? "cases" : "twins-{i1}of{n}",
      timeout: "30m",
      files: ["play.mjs", "runtime.mjs", "plant.mjs", "families.mjs"],
      options: [...tree, "--in", `cases.mjs=${cases}`, ...(alone ? [] : ["--shards", shards])],
      command: `node "$SX_IN/play.mjs" "$SX_CHECKOUT" "$0" ${alone ? "0 0" : "{i} {n}"} "$SX_IN/cases.mjs" "$SX_OUT"${options.runtime ? " runtime" : ""}`,
      argument: family,
    },
    alone ? 1 : Number(shards),
  );
  if (ids === null) return 2;
  console.error(
    `queued ${ids.join(" ")}\nreport: ${COMMAND} report --owner ${owner} ${ids.join(" ")}`,
  );
  return report(owner, ids);
}

function plantHere(tree, { family = "expressions", kind, script }) {
  if (kind === undefined) throw new Usage("plant needs --kind");
  if (FAMILIES[family] === undefined) throw new Usage(`no family ${family}`);
  if (script !== undefined && !existsSync(script)) throw new Usage(`there is no ${script}`);
  const refusal = refusalOf(tree);
  if (refusal !== null) throw new Usage(refusal);
  try {
    listAsks("tsc asks at", plant(tree, FAMILIES[family], kind));
  } catch (error) {
    if (error instanceof Unknown) throw new Usage(error.message);
    if (!(error instanceof Unanswered)) throw error;
    console.error(`${error.message}\n${tree} holds the answers given before it.`);
    return 2;
  }
  return script === undefined ? 0 : showHere(tree, { script });
}

async function showHere(tree, { script }) {
  if (script === undefined) throw new Usage("show needs --script");
  try {
    const { lines, status } = await show(tree, script);
    for (const line of lines) (status === 2 ? console.error : console.log)(line);
    return status;
  } catch (error) {
    // (an answer changed by hand can keep the tree from loading)
    console.error(error);
    return 2;
  }
}

/** The steps that take a TREE of this machine, with the options each takes; the others go through the queue. */
const LOCAL = new Map([
  ["plant", { work: plantHere, options: ["family", "kind", "script"] }],
  ["show", { work: showHere, options: ["script"] }],
]);

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        ...Object.fromEntries(
          ["owner", "campaign", "base", "head", "family", "cases", "shards", "kind", "script"].map(
            (name) => [name, { type: "string" }],
          ),
        ),
        "cases-only": { type: "boolean" },
        "asks-only": { type: "boolean" },
        runtime: { type: "boolean" },
      },
    });
    const [step, ...rest] = positionals;
    const local = LOCAL.get(step);
    const stray = Object.keys(values).find((name) =>
      local === undefined ? name === "kind" || name === "script" : !local.options.includes(name),
    );
    if (stray !== undefined) throw new Usage(`${step} takes no --${stray}`);
    if (local !== undefined) {
      if (rest.length !== 1) throw new Usage(`${step} takes one TREE`);
      process.exitCode = await local.work(path.resolve(rest[0]), values);
    } else if (!values.owner) throw new Usage("--owner is needed");
    else if (step === "run" && rest.length === 0) process.exitCode = run(values);
    else if (step === "report") process.exitCode = report(values.owner, rest);
    else throw new Usage(step === undefined ? "no step" : `${step} does not take these arguments`);
  } catch (error) {
    if (!(error instanceof Usage) && !String(error?.code).startsWith("ERR_PARSE_ARGS_"))
      throw error;
    console.error(`${error.message}\n${USAGE}`);
    process.exitCode = 2;
  }
}

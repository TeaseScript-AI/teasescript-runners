#!/usr/bin/env node
// long-comment -- a repository tool's header states its contract (IMPLEMENTATION-AND-REVIEW.md "Report what cost a wrong turn")
// What a change does to the walk's table of moments (`src/type-inference/core/moments/README.md`), on the queue, over
// many scripts: whether two commits make the same table, what each charges for it, and the audit of the head's (#8764).
//
//   node tools/moment-table/run.mjs --owner O --base SHA --head SHA [--patch FILE] [--scripts PATH]... [--packages DIR]
//     [--shards N]
//   node tools/moment-table/run.mjs --owner O --jobs ID,ID,…
//
// Run it as a background command with a time limit over an hour: it queues 8 jobs, or the N of `--shards`, under your
// name O for the queue, waits for them for at most 55 minutes and prints what follows. Cut off, the jobs go on: the
// second form, which it prints first with their ids, waits for the same jobs again.
//
// Both commits are pushed ones, also from before this tool. For work that is not pushed, `--patch` lays the output of
// `git diff SHA` on the head's SHA, which may be the base's (`git add -N` a new file first). It always compares the
// repository's own scripts for the walk, as the head has them: the rows of `moment-rows.ts` (`row N`, from 0), by
// themselves and beside other lines, the flow corpus and the growth shapes at two sizes. Beside them:
//   --scripts    a cases file of the probe (`tools/probe-route.mjs`' header: a JSON list of `{ name, source }` or `{ name,
//                files: [{ path, source }] }`, with `globals` and `hostFunctions` where it uses any), or a folder: each
//                `.json` file in it
//   --packages   a folder of packages below `~/work`, read where it stands. A package is printed as the first 12 hex
//                digits of its name's SHA-256 and a file of it as `file N`, its number from 1 in their order by path;
//                beside these the report and the jobs' results hold only places, kinds, marks and counts of it. What a
//                walk prints while it reads a package is thrown away, and what it prints on a script stands in the job's
//                log. Not stopped is a walk that itself writes a file or sends on the channel its rows come back on
//
// It prints the commits and the package set, and:
//   - over how many scripts and packages the two tables are the same, and how many places these hold: each expression with
//     what it holds where it stands (`now`), and each variable, parameter and result with what it may ever hold (`ever`),
//     every value whole, with its kinds, marks, element, length, properties and list positions. A script of which no
//     table is made on either tree, as one that does not compile, is counted apart;
//   - each place that differs, by what became of each answer about it, of the whole value and of every property and
//     element in it: LOST (now not known), OTHER KINDS, NARROWER, WIDER, GAINED (was not known), marks alone, or no answer
//     but the value inside, as a list's length. One place can count under several, and what stands below two parts of it
//     that hold the same two values is told once. Of each it names the scripts with the most, FILE:LINE:COLUMN, the
//     part, and base | head. A field that values have on one tree alone makes every place differ; what a field that the
//     tool does not know holds is not printed for a package. Places are matched by where they stand and what they are,
//     and two alike in both by their order, so where a change numbers the program otherwise two such may be mismatched;
//   - each script for which the walks charge other steps. With the fewer of them as the work limit, the cheaper walk must
//     still give its whole table and the other must stop at `work`; whatever else either gives is printed as WRONG;
//   - the audit of the head over the packages: what its rules find, by rule, and how many values each rule compared.
// Every script's row, with up to 50 of its answers of each kind, is a line of a job's `out/rows.jsonl`, under
// `~/jobs/results/O/moment-table-<head>/<job>/`.
//
// What the tables answer at places that you name, in scripts of your own, and whether a run agrees: `ask.mjs`.
//
// Exit 0 where every table is the same, none is wrong at a limit, nothing throws and the audit finds nothing, other steps
// or not; 1 where something of that is not so; 2 on a usage error or a refused submit; 3 where a job did not end, or not
// well.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { JOB_ID, queuedIds, resultOf, treesOf } from "../count-run.mjs";
import { caseList, compileOptionsFor } from "../probe/cases.mjs";
import { report } from "./report.mjs";

const USAGE =
  "usage: node tools/moment-table/run.mjs --owner O (--base SHA --head SHA [--patch FILE] [--scripts PATH]... [--packages DIR] [--shards N] | --jobs ID,ID,…); --help explains it";
/** The wait's bound, the queue's most for one wait. */
const WAIT = "55m";
const TOOLS = fileURLToPath(new URL("..", import.meta.url));

export class Usage extends Error {}
export const refuse = (message) => {
  throw new Usage(message);
};

/** The whole SHA of the commit `name`. */
export function commitOf(name) {
  const asked = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`];
  const { status, stdout } = spawnSync("git", asked, { encoding: "utf8" });
  return status === 0 ? stdout.trim() : refuse(`${name} is no commit here`);
}

/** The header of the tool `file`, but for the lines a tool reads. */
export function headerOf(file) {
  const lines = readFileSync(file, "utf8").split("\n").slice(2);
  const header = lines.slice(
    0,
    lines.findIndex((line) => !line.startsWith("//")),
  );
  return `${header.map((line) => line.slice(3)).join("\n")}\n`;
}

/** The scripts of a cases file, or of each in a folder, as `compare.mjs` takes them. */
function scriptsAt(path) {
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => join(path, name))
    : [path];
  if (files.length === 0) refuse(`${path} holds no .json file`);
  return files.flatMap((file) =>
    caseList(readFileSync(file, "utf8"), (message) => refuse(`${file}: ${message}`)).map(
      (each) => ({
        name: each.name,
        files: each.files,
        options: compileOptionsFor(each, each.inputs ?? [], [], undefined),
      }),
    ),
  );
}

/** Queues the shards; their ids. */
function queued({ owner, base, head, patch, scripts, packages, shards }) {
  const ends = { base: commitOf(base), head: commitOf(head) };
  const { trees, headTree } = treesOf(
    { ...ends, "head-patch": patch === undefined ? undefined : resolve(patch) },
    "a comparison of the walk's table",
  );
  const folder = mkdtempSync(join(tmpdir(), "moment-table-"));
  try {
    const asked = join(folder, "asked.json");
    const set = packages === undefined ? null : resolve(packages);
    const title = [
      `base ${ends.base.slice(0, 10)}`,
      `head ${ends.head.slice(0, 10)}${patch === undefined ? "" : ` with ${basename(patch)}`}`,
      ...(set === null ? [] : [`packages of ${basename(set)}`]),
    ].join(", ");
    writeFileSync(
      asked,
      JSON.stringify({
        run: randomUUID(),
        title,
        packages: set,
        scripts: scripts.flatMap(scriptsAt),
      }),
    );
    const sent = ["moment-table", "refusal-count-modes.mjs", "refusal-count-packages.mjs"];
    const command = `node --stack-size=3900 "$SX_IN/moment-table/compare.mjs" "$SX_TREE_base" ${headTree} "$SX_IN/asked.json" {i}/{n} > "$SX_OUT/rows.jsonl"`;
    const args = [
      ["submit", "--owner", owner, "--campaign", `moment-table-${ends.head.slice(0, 10)}`],
      ["--name", "table-{i1}", "--shards", shards, "--timeout", "30m"],
      trees,
      ...[...sent.map((name) => join(TOOLS, name)), asked].map((path) => ["--in", path]),
      set === null ? [] : ["--data", set],
      ["--", "bash", "-c", command],
    ].flat();
    return queuedIds(spawnSync("sx-job", args, { encoding: "utf8" }), Number(shards));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** Waits for the jobs and prints what they found; the exit status. */
function finish(owner, ids) {
  const again = `node tools/moment-table/run.mjs --owner ${owner} --jobs ${ids.join(",")}`;
  process.stderr.write(`waiting for ${ids.length} jobs; cut off, read them with: ${again}\n`);
  spawnSync("sx-job", ["wait", ...ids, "--max", WAIT], { stdio: ["ignore", 2, 2] });
  const results = join(homedir(), "jobs", "results", owner);
  const short = [];
  const rows = ids.flatMap((id) => {
    const folder = resultOf(results, id);
    const meta = folder && JSON.parse(readFileSync(join(folder, "meta.json"), "utf8"));
    if (meta?.outcome === "done" && meta.exit === 0)
      return readFileSync(join(folder, "out/rows.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    short.push(id);
    return [];
  });
  const made = rows.filter(({ at }) => at !== undefined).sort((a, b) => a.at - b.at);
  const runs = new Set(rows.filter(({ at }) => at === undefined).map((row) => JSON.stringify(row)));
  const subjects = rows[0]?.subjects;
  const whole = made.length === subjects && made.every(({ at }, index) => at === index);
  if (short.length > 0 || runs.size !== 1 || rows[0].run === undefined || !whole) {
    process.stderr.write(
      short.length > 0
        ? `INCOMPLETE: jobs not ended well: ${short.join(", ")}; once they have: ${again}\n`
        : "INCOMPLETE: --jobs takes every job of one run, each once, as the run printed them\n",
    );
    return 3;
  }
  const { lines, clean } = report(made);
  process.stdout.write(`${[rows[0].title, ...lines].join("\n")}\n`);
  return clean ? 0 : 1;
}

function main(args) {
  const text = { type: "string" };
  let options;
  try {
    options = parseArgs({
      args,
      options: {
        owner: text,
        base: text,
        head: text,
        patch: text,
        packages: text,
        jobs: text,
        scripts: { ...text, multiple: true, default: [] },
        shards: { ...text, default: "8" },
        help: { type: "boolean" },
      },
    }).values;
  } catch (error) {
    refuse(error.message);
  }
  if (options.help) {
    process.stdout.write(headerOf(import.meta.filename));
    return 0;
  }
  const { owner, base, head, jobs, shards } = options;
  if (owner === undefined || (jobs === undefined) !== (base !== undefined && head !== undefined))
    refuse(USAGE);
  if (!/^[1-9]\d?$/u.test(shards)) refuse("--shards is a whole number from 1 to 99");
  const ids = jobs === undefined ? queued(options) : jobs.split(",");
  if (ids === null) return 2;
  if (!ids.every((id) => JOB_ID.test(id))) refuse(`--jobs takes the ids that a run printed`);
  return finish(owner, ids);
}

if (import.meta.main)
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Usage) && error.code !== "ENOENT") throw error;
    process.stderr.write(`moment-table: ${error.message}\n`);
    process.exitCode = 2;
  }

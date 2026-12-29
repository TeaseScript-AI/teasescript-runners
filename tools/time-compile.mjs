#!/usr/bin/env node
// long-comment -- a repository tool's header states its contract (IMPLEMENTATION-AND-REVIEW.md "Report what cost a wrong turn")
// Whether a change makes compiling, or one function, cheaper or dearer, by two built trees on the same sources:
//
//   node tools/time-compile.mjs --base TREE --head TREE [--rounds N] SUBJECT...
//
// A SUBJECT is a package's folder, or a `.json` file of cases (`{ name, files: [{ path, source }] }` or `{ name, source }`
// each, with `globals` where it needs host globals), all compiled in one process; `FILE.json:N` takes every Nth case; or
// a `.mjs` as `profile.mjs` takes it, whose default export, called with `{ tree, size }`, is the function to measure, as
// one stage of the compiler: `tree` is the built tree's folder (its code in `dist/src`), `size` the N of `FILE.mjs:N`,
// else 1, and it returns no promise. On the queue, with pushed commits and a SUBJECT under `~/work`:
//
//   sx-job submit --owner O --commit base=SHA --commit head=SHA --data SUBJECT --wait -- bash -c \
//     'node "$SX_TREE_head/tools/time-compile.mjs" --base "$SX_TREE_base" --head "$SX_TREE_head" SUBJECT'
//
// Each measurement (`compileProject`) runs in a process of its own, as a page's first compile does, after one unmeasured
// compile of an empty script. A function's first call is not measured, so what it prepares there and keeps, as the
// stages before its own, does not count (kept by size, as `profile.mjs` runs several sizes in one process); then it runs
// as often as the base does in a second, on both trees alike, and the figures but the peak are those of one run.
// A round (`--rounds`, 9; 6 to 100) measures a subject on both trees, one straight after the other, the first drawn by
// lot. Per measure it prints each tree's median and the median of the rounds' differences in
// percent, with its interval by the sign test: `less` or `more` where the interval leaves out 0, else `no difference
// shown`. By the lot, two trees that cost the same read as different in at most one of twenty measures, whatever the
// load does meanwhile. `no difference shown` is no proof of none: a difference as large as the interval's ends stays
// possible; how closely the interval tells the size of one supposes rounds that are alike. Allocated (V8's
// `total_allocated_bytes`), CPU and wall are the subject's compiles or runs alone; peak is the whole process's resident
// memory, its modules, the sources and the kept answers with it. Of what a function allocates, some 3 % can be V8's own.
// A subject is named by its place on the command line and its size, no name printed, as a package's is a creator's title.
//
// Exit status: 0 measured, 1 measured but the trees' answers (plan and diagnostics) differ, so that the cost is of
// another result, 2 a usage error, a subject it cannot read, or a compile or function that throws. What a function
// returns is not compared, as a stage may return anything: name a package beside it to compare the answers.
import { spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";
import { readPackage } from "./refusal-count-packages.mjs";

const USAGE =
  "usage: node tools/time-compile.mjs --base TREE --head TREE [--rounds N] SUBJECT... (its header)";
const MEASURES = [
  ["allocated", "MB"],
  ["cpu", "ms"],
  ["wall", "ms"],
  ["peak", "MB"],
];

class Usage extends Error {}

/** A `.mjs` subject: its file, and its size where it names one. */
const FUNCTION = /^(.*\.mjs)(?::([1-9]\d*))?$/u;
/** The time (ms) that a function's measured runs take on the base, about. */
const ENOUGH = 1000;

/** One `run` of the function that a `.mjs` subject exports, on `tree`, and its size; undefined for another subject. */
export async function functionOf(subject, tree) {
  const [, file, size = "1"] = FUNCTION.exec(subject) ?? [];
  if (file === undefined) return undefined;
  const { default: call } = await import(pathToFileURL(resolve(file)).href);
  const run = () => {
    if (call({ tree, size: Number(size) }) instanceof Promise)
      throw new Error(
        `${file}: its function returns a promise; the tool measures one that ends when it returns`,
      );
    // (no compile's answer)
    return [];
  };
  return { run, size: Number(size) };
}

/** The projects of `subject`, each its `files` and, where a case names them, its host `globals`. */
export function projectsOf(subject) {
  const [, file, every = "1"] = /^(.*\.json)(?::([1-9]\d*))?$/u.exec(subject) ?? [];
  if (file === undefined) {
    const files = readPackage(subject);
    if (files.link !== undefined) throw new Usage("a package holds a symbolic link");
    if (files.length === 0) throw new Usage("a package holds no .tease file");
    return [{ files }];
  }
  const cases = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(cases) || cases.length === 0)
    throw new Usage("a file of cases holds no list of them");
  const projects = cases
    .filter((_, at) => at % Number(every) === 0)
    .map((each) => ({
      files: each?.files ?? [{ path: "main.tease", source: each?.source }],
      globals: each?.globals,
    }));
  const isFile = (one) => typeof one?.path === "string" && typeof one.source === "string";
  if (
    !projects.every(({ files }) => Array.isArray(files) && files.length > 0 && files.every(isFile))
  )
    throw new Usage("a case has neither `files`, each `{ path, source }`, nor a `source`");
  return projects;
}

/** What a process measures of `subject` on `tree`: `work`, after `first`. */
async function workOf(tree, subject) {
  const own = await functionOf(subject, tree);
  if (own !== undefined) return { first: own.run, work: own.run };
  const { compileProject } = await import(pathToFileURL(join(tree, "dist/src/compiler.js")).href);
  const projects = projectsOf(subject);
  return {
    first: () => compileProject([{ path: "main.tease", source: "exit\n" }]),
    work: () => projects.map(({ files, globals }) => compileProject(files, { globals })),
  };
}

/**
 * One process's work: `subject` measured on `tree` in so many `runs`, or without them in those that `ENOUGH` takes, the
 * cost of one and a digest of its answers. By time alone, a faster tree would run more often and read as needing more
 * memory, as V8 lets garbage grow with the runs.
 */
async function one(tree, subject, runs) {
  const { first, work } = await workOf(tree, subject);
  first();
  // (read once around all of them: a reading itself allocates, about 0.1 MB, which many small cases would add up)
  const read = () => [
    getHeapStatistics().total_allocated_bytes,
    process.cpuUsage(),
    performance.now(),
  ];
  read();
  const [bytes, cpu, start] = read();
  let answers;
  let made = 0;
  let wall;
  do {
    answers = work();
    made += 1;
    wall = performance.now() - start;
  } while (runs === undefined ? wall < ENOUGH : made < runs);
  const { user, system } = process.cpuUsage(cpu);
  const allocated = (getHeapStatistics().total_allocated_bytes - bytes) / 1e6;
  const peak = (process.resourceUsage().maxRSS * 1024) / 1e6;
  const hash = createHash("sha256");
  // (a plan without its version, which a change raises in every plan alike, #8593)
  for (const { plan, diagnostics } of answers)
    hash.update(JSON.stringify([plan && { ...plan, version: undefined }, diagnostics]));
  return {
    runs: made,
    allocated: allocated / made,
    cpu: (user + system) / 1000 / made,
    wall: wall / made,
    peak,
    answers: hash.digest("hex"),
  };
}

const sorted = (values) => values.toSorted((a, b) => a - b);

export function median(values) {
  const all = sorted(values);
  const middle = all.length >> 1;
  return all.length % 2 === 1 ? all[middle] : (all[middle - 1] + all[middle]) / 2;
}

/** The sign test's 95 % interval of the median `values` are drawn around, `[low, high]`; it takes 6 to 100 values. */
export function interval(values) {
  const all = sorted(values);
  // (the chance that at most `cut` of the values fall below the true median, each with chance 1/2)
  let term = 0.5 ** all.length;
  let below = term;
  let cut = 0;
  while (true) {
    term *= (all.length - cut) / (cut + 1);
    if (2 * (below + term) > 0.05) break;
    below += term;
    cut += 1;
  }
  return [all[cut], all[all.length - 1 - cut]];
}

/** One measure's line, from its value a round on each tree. */
export function lineOf([name, unit], base, head) {
  if (!base.every((value) => value > 0)) return `  ${name}: too little on the base to compare`;
  const change = head.map((value, at) => (value / base[at] - 1) * 100);
  const [low, high] = interval(change);
  const verdict = high < 0 ? "less" : low > 0 ? "more" : "no difference shown";
  const percent = (value) => `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
  const from = median(base);
  const digits = from < 10 ? 3 : 0;
  return (
    `  ${name}: ${from.toFixed(digits)} to ${median(head).toFixed(digits)} ${unit}, ` +
    `${percent(median(change))} % (${percent(low)} to ${percent(high)}): ${verdict}`
  );
}

/** How a subject is named: by its size, as its name may be a creator's title. */
function sizeOf(subject) {
  const [, file, size = "1"] = FUNCTION.exec(subject) ?? [];
  if (file !== undefined) return `a function, size ${size}`;
  const projects = projectsOf(subject);
  const sources = projects.flatMap(({ files }) => files.map(({ source }) => source));
  const bytes = sources.reduce((sum, source) => sum + Buffer.byteLength(source), 0);
  return `${projects.length === 1 ? "one project" : `${projects.length} projects`}, ${Math.ceil(bytes / 1000)} kB of source`;
}

function run(argv) {
  const options = { rounds: "9" };
  const subjects = [];
  for (let at = 0; at < argv.length; at += 1)
    if (["--base", "--head", "--rounds"].includes(argv[at]))
      options[argv[at].slice(2)] = argv[++at];
    else if (argv[at].startsWith("--")) throw new Usage(USAGE);
    else subjects.push(argv[at]);
  const rounds = Number(options.rounds);
  if (options.base === undefined || options.head === undefined || subjects.length === 0)
    throw new Usage(USAGE);
  if (!(Number.isSafeInteger(rounds) && rounds >= 6 && rounds <= 100))
    throw new Usage("--rounds is a whole number from 6 to 100: fewer give no 95 % interval");
  let differ = false;
  for (const [at, subject] of subjects.entries()) {
    const size = sizeOf(subject);
    const oneOn = (side, ...runs) => {
      const args = [fileURLToPath(import.meta.url), "--one", resolve(options[side]), subject];
      const child = spawnSync(process.execPath, [...args, ...runs], { encoding: "utf8" });
      if (child.status !== 0)
        throw new Usage(`${side}'s run of subject ${at + 1} failed: ${child.stderr.slice(-800)}`);
      // (the last line: a function may print of its own)
      return JSON.parse(child.stdout.trimEnd().split("\n").at(-1));
    };
    const runs = FUNCTION.test(subject) ? oneOn("base").runs : 1;
    const rows = { base: [], head: [] };
    for (let round = 0; round < rounds; round += 1)
      for (const side of randomInt(2) === 0 ? ["base", "head"] : ["head", "base"])
        rows[side].push(oneOn(side, `${runs}`));
    const answers = new Set([...rows.base, ...rows.head].map((row) => row.answers));
    if (answers.size > 1) differ = true;
    const compared = answers.size > 1 ? "DIFFER" : "equal";
    process.stdout.write(
      `subject ${at + 1} (${size}), ${rounds} rounds, base to head; answers ${FUNCTION.test(subject) ? "not compared" : compared}\n` +
        MEASURES.map(
          (measure) =>
            `${lineOf(
              measure,
              rows.base.map((row) => row[measure[0]]),
              rows.head.map((row) => row[measure[0]]),
            )}\n`,
        ).join(""),
    );
  }
  return differ ? 1 : 0;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  try {
    if (argv[0] === "--one")
      process.stdout.write(
        `\n${JSON.stringify(await one(argv[1], argv[2], argv[3] && Number(argv[3])))}`,
      );
    else if (argv.includes("--help")) process.stdout.write(`${USAGE}\n`);
    else process.exitCode = run(argv);
  } catch (error) {
    if (!(error instanceof Usage) && argv[0] === "--one") throw error;
    process.stderr.write(`time-compile: ${error.message}\n`);
    process.exitCode = 2;
  }
}

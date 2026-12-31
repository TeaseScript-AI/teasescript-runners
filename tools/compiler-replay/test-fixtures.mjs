// The stand-ins and results folders the tests of tools/compiler-replay/ share.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  beginShard,
  DEFAULTS,
  endShard,
  owned,
  outside,
  planned,
  planOf,
} from "../../tests/families/baselines.mjs";
import { familiesTree } from "./common.mjs";
import { INPUTS_LIST } from "../../tests/families/baseline-key.mjs";
import { PLAN, planText } from "../../tests/families/coverage.mjs";
import { FRAME, KINDS, tally } from "../../tests/families/frames.mjs";
import { ORACLE_MODULES } from "../../tests/families/run-child.mjs";
import { refusalOf } from "./queue-refusals.mjs";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REFUSALS = fileURLToPath(new URL("queue-refusals.mjs", import.meta.url));
let head;

/**
 * A head store as `run.mjs --store` writes one, through the store's own writer (`owned`, `planned`, `beginShard`,
 * `endShard`): in `root`, the baseline `src` (40 hex digits) of the area `area` in one shard, holding `lines` (source
 * lines a store keeps, `sourceFault`'s, each with no files nor globals), planned in their generators' order. Its file.
 */
export async function headStore(root, src, area, lines) {
  const identity = { src, oracles: "0".repeat(64), lock: "0".repeat(40), node: process.version };
  const fail = (why) => {
    throw new Error(why);
  };
  const top = await owned(outside(root, [], fail), identity, `commit ${"1".repeat(40)} /h`);
  if (top.refused !== undefined) throw new Error(top.refused);
  const generators = [];
  for (const line of lines) {
    let generator = generators.find(({ name }) => name === line.generator);
    if (generator === undefined)
      generators.push(
        (generator = {
          name: line.generator,
          checks: ["publication"],
          heaps: {},
          leftOut: {},
          sources: [],
        }),
      );
    generator.sources.push({ name: line.source, files: [], globals: [] });
  }
  const plan = await planned(top.baseline, area, planOf(area, generators, 1), true);
  if (plan.refused !== undefined) throw new Error(plan.refused);
  const storing = await beginShard(top.baseline, plan.area, 0);
  if (storing.refused !== undefined) throw new Error(storing.refused);
  const ordered = generators.flatMap(({ name, sources }) =>
    sources.map((source) =>
      lines.find((line) => line.generator === name && line.source === source.name),
    ),
  );
  const ended = await endShard(
    storing.claim,
    ordered.map((line) => `${JSON.stringify(line)}\n`),
    { ...identity, sources: lines.length, stalled: 0, uncharged: 0, units: DEFAULTS.units },
  );
  if (ended.verified !== true)
    throw new Error(ended.refused ?? "the head store's shard does not count");
  return storing.file;
}
/**
 * A commit of this checkout's `tests/families/` and of the files its `INPUTS_LIST` names: HEAD where the checkout holds
 * HEAD's, else a commit of HEAD's tree with the checkout's (`familiesTree`: a branch's diff applied to its merge base,
 * as `check-changed` runs on the queue), which a stored submit's checkout rule (`familiesAtHead`) takes, and whose
 * baseline has a name where the diff adds a listed file (`baselineNameOf`).
 */
export const headCommit = () => (process.env.REPLAY_MAIN = head ??= checkoutCommit());
function checkoutCommit() {
  const git = (...args) =>
    execFileSync("git", ["-C", ROOT, ...args], {
      encoding: "utf8",
      // (a queue worker's checkout has no committer of its own)
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@invalid",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@invalid",
      },
    }).trim();
  const at = git("rev-parse", "HEAD");
  const listed = readFileSync(join(ROOT, INPUTS_LIST), "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
  const tree = familiesTree(at, ROOT, listed);
  return tree === git("rev-parse", `${at}^{tree}`)
    ? at
    : git("commit-tree", tree, "-p", at, "-m", "the checkout's tests/families/ and listed inputs");
}
// (no store of any base, whatever this machine holds: a test that wants one names its own stand-in)
process.env.SX_FILL = "false";
// (and every base a test names is a commit of main: a test of another names its own)
process.env.REPLAY_MAIN = "HEAD";
// (nor any earlier run's results, which a replay looks for under the home: a test that wants some names its own)
process.env.HOME = "/nonexistent";
// (nor the converted Teases' current set)
process.env.SX_ASK_SET = "/nonexistent/converted-set";
export const tool = fileURLToPath(new URL("../compiler-replay.mjs", import.meta.url));

/**
 * The jobs of a dry run's output, each its `["submit", ...arguments]`, from the file it names, which it removes; it throws
 * as `dryJob` does.
 */
export function dryJobs(stdout) {
  const file = /^each job's arguments, one a line: (.+)$/mu.exec(stdout)?.[1];
  if (file === undefined) throw new Error(`no file of a dry run's jobs in: ${stdout}`);
  const jobs = readFileSync(file, "utf8").trim().split("\n");
  rmSync(dirname(file), { recursive: true });
  return jobs.map(dryJob);
}

/** The job of a line of a dry run, or of `rerun-shard --dry` without that word; it throws where `refusalOf` refuses it. */
export function dryJob(line) {
  const job = JSON.parse(line);
  if (job.at(-1) === "--dry") job.pop();
  const refusal = refusalOf(job.slice(1));
  if (refusal !== null) throw new Error(`sx-job submit: ${refusal}`);
  return job;
}

/** A cases file for `CASES_JSON`, which only a queued job would read. */
export const CASES_FILE = "/w/cases.json";

/**
 * A stand-in oracle library `text` in a built tree's `dist/`: the library's entry, which the oracle id hashes, and each
 * module the runner's child loads (`ORACLE_MODULES`) re-exporting it.
 */
export function writeLibrary(tree, text) {
  mkdirSync(join(tree, "dist", "tests", "helpers"), { recursive: true });
  writeFileSync(join(tree, "dist", "tests", "helpers", "type-core-oracles.js"), text);
  for (const module of ORACLE_MODULES)
    writeFileSync(join(tree, "dist", module), 'export * from "./type-core-oracles.js";\n');
}

/**
 * A stand-in `sx-job` in `bin` that logs each call's arguments, but no `--check`, with a batch's lines or a `submit`'s
 * `--in` texts, and prints an id a job: `id`, or with `distinct` one with the call's index and the line's. It refuses
 * `refusalOf`'s jobs and those that name the job in the file `removed` in `bin`, or, after the check, `removed-late`.
 */
export function standInQueue(bin, id = "11111111111111", { distinct = false } = {}) {
  const log = join(bin, "calls.jsonl");
  writeFileSync(
    join(bin, "sx-job"),
    `#!/bin/sh
node -e 'const fs = require("fs"); const [log, ...args] = process.argv.slice(1);
const { jobsIn, refusalOf } = require("${REFUSALS}");
const isCheck = args[1] === "--check";
if (isCheck) args.splice(1, 1);
const call = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n").length - 1 : 0;
const given = args[0] === "submit-batch" ? fs.readFileSync(args[1], "utf8").trim().split("\\n") : [];
const removed = ["removed", ...(isCheck ? [] : ["removed-late"])].map((name) => "${bin}/" + name)
  .filter((file) => fs.existsSync(file)).map((file) => fs.readFileSync(file, "utf8"));
const refusals = jobsIn(given).map((job) => {
  const gone = removed.find((id) => job.some((word) => word.endsWith("=" + id)));
  return gone === undefined ? refusalOf(job) : "no job " + gone + " (--after and --in-result name a job\\u0027s id)";
});
if (isCheck) {
  refusals.forEach((refusal, at) => refusal !== null && console.log("sx-job submit-batch: line " + (at + 1) + ": sx-job submit: " + refusal));
  process.exit(refusals.some((refusal) => refusal !== null) ? 1 : 0);
}
const at = refusals.findIndex((refusal) => refusal !== null);
const lines = at === -1 ? given : given.slice(0, at);
if (at !== -1) {
  console.error("sx-job submit-batch: line " + (at + 1) + " (the lines before it were submitted): sx-job submit: " + refusals[at]);
  process.exitCode = 1;
}
const refusal = args[0] === "submit" ? refusalOf(args.slice(1)) : null;
if (refusal !== null) {
  console.error("sx-job submit: " + refusal);
  process.exit(1);
}
const inputs = Object.fromEntries(args.flatMap((arg, at) => args[at - 1] === "--in"
  ? [[arg.slice(0, arg.indexOf("=")), fs.readFileSync(arg.slice(arg.indexOf("=") + 1), "utf8")]] : []));
fs.appendFileSync(log, JSON.stringify({ args, lines, inputs }) + "\\n");
(args[0] === "submit-batch" ? lines : [0]).forEach((_, i) => console.log(${distinct} ? "${id.slice(0, 8)}" + call.toString(16).padStart(2, "0") + i.toString(16).padStart(4, "0") : "${id}"));' "${log}" "$@"
`,
  );
  chmodSync(join(bin, "sx-job"), 0o755);
  return () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
}

/** `rows` as JSON lines, as the runners write them (none: an empty text). */
const linesText = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");

export const write = (file, rows) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, linesText(rows));
};

const sha = (text) => createHash("sha256").update(text).digest("hex");
const COMPARED = { compiled: null, oracles: "none", identity: { version: 3, src: null } };
const HEADERS = {
  work: {
    frame: FRAME,
    out: null,
    area: "rings",
    plan: null,
    shard: "0/1",
    roots: ["/t/base", "/t/head"],
    units: 4,
    timeout: 1800,
    memory: 2048,
    heapLimit: null,
    capabilities: { base: [], head: [] },
    configuration: {
      sizes: null,
      plan: sha("plan"),
      allowances: [null],
      units: 4,
      checks: {},
      trees: [COMPARED, COMPARED],
    },
  },
  set: {
    frame: FRAME,
    set: "corpus",
    plan: null,
    shard: "0/1",
    only: null,
    limit: null,
    selection: sha("selection"),
    units: 4,
    demands: [],
    stops: false,
    timeout: 1800,
    memory: 2048,
    trees: [COMPARED, COMPARED],
    cases: null,
  },
  aside: { frame: FRAME, plan: { digest: sha("plan") }, trees: [COMPARED, COMPARED], cases: null },
};

const runOf = (run, trees) => {
  const each = (list) => [...list, ...Array(Math.max(0, trees - list.length)).fill(null)];
  const filled = { mode: "src-on", check: "publication", work: [], allowance: [], ms: [], ...run };
  for (const part of ["work", "allowance", "ms", "questions", "peak"])
    if (filled[part] !== undefined) filled[part] = each(filled[part]);
  return filled;
};

export function filled(kind, header, rows, closing) {
  const head = {
    ...HEADERS[kind],
    ...header,
    ...(kind === "work"
      ? { configuration: { ...HEADERS.work.configuration, ...header.configuration } }
      : {}),
  };
  const trees = kind === "work" ? head.roots.length + (head.baseline === undefined ? 0 : 1) : 0;
  const lines =
    kind !== "work"
      ? rows
      : rows.map((row) => {
          const named = { generator: "g.mjs", source: "s", ...row };
          return {
            ...named,
            key: row.key ?? sha(JSON.stringify([named.generator, named.source])),
            runs: (row.runs ?? []).map((run) => runOf(run, trees)),
            counts: row.counts ?? {},
          };
        });
  const into = tally[kind].start(head);
  // (a row of no form is tallied as far as it goes: the decoder refuses its form first)
  for (const row of lines)
    try {
      tally[kind].add(into, row);
    } catch {
      continue;
    }
  const rest =
    kind === "work"
      ? { generators: new Set(lines.map(({ generator }) => generator)).size, modes: 4, node: "v0" }
      : kind === "aside"
        ? {}
        : {
            set: head.set,
            shard: head.shard,
            resumed: 0,
            units: head.units,
            timeout: head.timeout,
            seconds: 0,
            node: "v0",
          };
  return { header: head, rows: lines, closing: { ...rest, ...into, ...closing } };
}

/** `rows` as a record's lines: a header, the rows, the closing line and the end, over `differences` (`null`: none). */
function linesOf(kind, header, rows, closing, differences) {
  const text = [{ [kind]: header }, ...rows, { [KINDS[kind]]: closing }].map(
    (line) => `${JSON.stringify(line)}\n`,
  );
  // (the --out file's lines, or its text as given)
  const side =
    differences === null
      ? null
      : typeof differences === "string"
        ? differences
        : linesText(differences);
  const end = {
    rows: rows.length,
    digest: sha(text.join("")),
    differences: side === null ? null : { rows: side.split("\n").length - 1, digest: sha(side) },
  };
  return [...text, `${JSON.stringify({ end })}\n`].map((line) => JSON.parse(line));
}

export function framed(kind, header, rows, closing, differences = null, { raw = false } = {}) {
  if (raw) return linesOf(kind, { frame: FRAME, ...header }, rows, closing, differences);
  const made = filled(kind, header, rows, closing);
  return linesOf(kind, made.header, made.rows, made.closing, differences);
}

/** The plan job's folder in `root`'s `p-plan`, which a fixture's records name by their plan's digest (`planIn`). */
const planFolder = (root) => join(root, "p-plan", "f0000000000000");

/**
 * A plan job's results in `root` (`p-plan`), a plan of `plan.mjs`' form: `rings` in `n` slots by index, slot `i` its
 * two places `g s<i>.0 k` and `g s<i>.1 k` (or with `rings`, slot `i` the places `rings[i]`), and the set in `sets`
 * slots, slot `i` the places `[name, key]` of `set(i)`'s rows (`null`: no set); `rings` of `scope`. Its digest.
 */
export function planJob(
  root,
  {
    n = 16,
    set = () => [],
    sets = 16,
    rings,
    assignment,
    trees = { base: {}, head: {} },
    scope = null,
    leftOut,
  } = {},
) {
  const slots = (count, of) =>
    Array.from({ length: count }, (_, i) => ({ slot: `${i}/${count}`, places: of(i) }));
  const ringPlaces =
    rings ?? Array.from({ length: n }, (_, i) => ringSources(i, []).map(ringPlace));
  const setPlaces = Array.from({ length: sets }, (_, i) =>
    (set?.(i) ?? []).map((row) => JSON.stringify([row.name, row.key])),
  );
  const part = (name, places, count, by = { by: "index", shards: count }, scoped = null, left) => {
    let at = 0;
    return {
      part: name,
      comparison: {},
      trees,
      places: places.flat(),
      ...(left === undefined ? {} : { leftOut: left }),
      assignment: by,
      slots: by.by === "items" ? [] : slots(count, (i) => places[i].map(() => at++)),
      scope: scoped,
    };
  };
  const { text, digest } = planText({
    plan: PLAN,
    parts: [
      part("rings", ringPlaces, ringPlaces.length, assignment, scope, leftOut),
      ...(set === null ? [] : [part("set", setPlaces, sets)]),
    ],
  });
  write(join(planFolder(root), "meta.json"), [ran("plan")]);
  mkdirSync(join(planFolder(root), "out"), { recursive: true });
  writeFileSync(join(planFolder(root), "out", "plan.json"), text);
  return digest;
}

export const planIn = (root) => {
  const file = join(planFolder(root), "out", "plan.json");
  return existsSync(file) ? planText(JSON.parse(readFileSync(file, "utf8"))).digest : null;
};

/** A queue record that ran out: `done`, on desktop; `fields` override it. */
export const ran = (name, fields = {}) => ({
  name,
  exit: 0,
  outcome: "done",
  oom: [],
  timed_out: false,
  lost_test_files: null,
  worker: "desktop",
  ...fields,
});
export const killed = {
  exit: 143,
  outcome: "killed at its memory cap",
  oom: ["x"],
  worker: "truenas",
};

const ringPlace = (source) => JSON.stringify(["g", source, sha(JSON.stringify(["g", source]))]);
const ringSources = (i, lines) => {
  const named = [...new Set(lines.map(({ source }) => source ?? `s${i}.0`))];
  return [...new Set([...named, `s${i}.0`, `s${i}.1`])].slice(0, Math.max(2, named.length));
};

export function areaAttempt(
  root,
  id,
  i,
  {
    record = {},
    ran: summary = true,
    differences = [],
    work,
    n = 16,
    header = {},
    closing = {},
    left = {},
    rowFields = {},
    sources,
  } = {},
) {
  const folder = join(root, "p-areas", id);
  write(join(folder, "meta.json"), [ran(`rings-${i}of${n}`, record)]);
  const out = join(folder, "out");
  const total = { area: "rings", sources: 2, runs: 8, differences: differences.length };
  if (summary) write(join(out, "rings.log"), [total]);
  const lines = differences.map((d) => ({
    generator: "g",
    source: `s${i}.0`,
    files: [],
    globals: [],
    ...d,
  }));
  write(join(out, "rings.differences.jsonl"), lines);
  // (`sources`: its rows' sources, where no line names them all)
  const rows = (sources ?? ringSources(i, lines)).map((source) => {
    const counts = { runs: 4 };
    for (const line of lines.filter((each) => each.source === source)) {
      const count = sideCountOf(line);
      // (a near-cap line counts in no row: its run's peak is advisory, `run.mjs`' total alone counts it)
      if (count === "nearCap") continue;
      counts[count] = (counts[count] ?? 0) + (count === "uncompared" ? line.uncompared.length : 1);
    }
    // (`left`: a source's runs left unanswered, by its name, as `run.mjs`'s `unanswered`)
    return {
      generator: "g",
      source,
      runs: [],
      counts,
      ...(left[source] === undefined ? {} : { unanswered: left[source] }),
      // (`rowFields`: a source's other fields, its runs among them, by its name)
      ...rowFields[source],
    };
  });
  write(
    join(out, "rings.work.jsonl"),
    work ??
      framed(
        "work",
        {
          out: "rings.differences.jsonl",
          area: "rings",
          shard: `${i}/${n}`,
          roots: ["b", "h"],
          plan: { digest: planIn(root), part: "rings", slot: `${i}/${n}` },
          ...header,
        },
        rows,
        closing,
        lines,
      ),
  );
}

/** What an `--out` line counts of its source, as `frames.mjs` reads it: by the field its form alone holds. */
const sideCountOf = (line) =>
  ["stalled", "uncharged", "uncompared", "nearCap"].find((field) => field in line) ??
  ("thrown" in line ? "exceptions" : "head" in line ? "differences" : "unanswered");

/** A job id of the stand-in queue: `n`'s 14 hexadecimal digits after `tag`. */
export const jobId = (tag, n) => `${tag}${n.toString(16).padStart(13, "0")}`;

// (a set shard's one source, every mode alike: no writer ends a set of no source)
const agreed = (i) => ({
  set: "corpus",
  name: `s${i}`,
  key: createHash("sha256").update(`s${i}`).digest("hex"),
  runs: 4,
  differing: 0,
  modes: [0, 1, 2, 3].map((index) => mode(index)),
});

/** Set shard `i` of `n`'s attempt `id` in `root`'s `p-set`, its record's rows `records`, its header's fields `header`. */
export function setAttempt(
  root,
  id,
  i,
  { n = 16, ran: summary = true, records = [agreed(i)], header = {} } = {},
) {
  const folder = join(root, "p-set", id);
  write(join(folder, "meta.json"), [ran(`set-${i}of${n}`)]);
  const out = join(folder, "out");
  if (summary)
    write(join(out, "plans.log"), [
      { set: "corpus", sources: 1, runs: 4, stalled: 0, uncharged: 0 },
    ]);
  write(
    join(out, "plans.jsonl"),
    framed(
      "set",
      {
        set: "corpus",
        shard: `${i}/${n}`,
        plan: { digest: planIn(root), part: "set", slot: `${i}/${n}` },
        ...header,
      },
      records,
      {},
    ),
  );
}

/**
 * A results folder of `prefix`'s campaigns: their plan (`planJob`, with `plan`'s options), one area's `plan.n` and the
 * set's `plan.sets` shards (16 each unless given), each as `shard(i)` makes it.
 */
export function results(prefix, shard, plan = {}) {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  const { n = 16, sets = 16 } = plan;
  planJob(root, {
    rings: Array.from({ length: n }, (_, i) =>
      (shard(i).area?.sources ?? ringSources(i, shard(i).area?.differences ?? [])).map(ringPlace),
    ),
    ...plan,
    set: (i) => shard(i).set?.records ?? [agreed(i)],
  });
  for (let i = 0; i < Math.max(n, sets); i += 1) {
    const { area = {}, set = {} } = shard(i);
    if (i < n) areaAttempt(root, jobId("a", i), i, { n, ...area });
    if (i < sets) setAttempt(root, jobId("b", i), i, { n: sets, ...set });
  }
  return root;
}

export const same = {
  plan: "a".repeat(32),
  diagnostics: "b".repeat(32),
  checks: 0,
  error: null,
  trace: "1/1/a0",
  questions: "1/a0",
  units: 1,
  allowance: 0,
  stopped: null,
  outside: null,
  thrown: null,
  analysed: false,
};
const OTHER = {
  plan: "c".repeat(32),
  diagnostics: "d".repeat(32),
  error: "e",
  questions: "1/b0",
  trace: "1/1/b0",
};
export const apart = (...fields) => ({
  ...same,
  ...Object.fromEntries(fields.map((field) => [field, OTHER[field]])),
});
/** The held modes by name, in `HELD_MODES`' order. */
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
export const mode = (index, head = same) => ({
  mode: MODES[index],
  base: same,
  head,
  same: ["plan", "diagnostics", "error", "questions", "trace"].every(
    (part) => head[part] === same[part],
  ),
});

/**
 * A stand-in `sx-job` in `bin` that runs a submitted batch's jobs at once, on the trees of `home` that their commits name,
 * and keeps the results there. `status` gives a job of the level `REPLAY_LEVEL`, or of ids their states in `STATES` (else
 * done); `priority` refuses where `HELD` is set. Its calls, `status` and `--check` aside, one a line, in `calls`.
 */
export function queueThatRuns(bin, home) {
  writeFileSync(
    join(bin, "sx-job"),
    `#!${process.execPath}
const { spawnSync } = require("child_process");
const fs = require("fs");
const { jobsIn, refusalOf } = require("${REFUSALS}");
const [step, ...rest] = process.argv.slice(2);
if (step === "status" && !rest[0].startsWith("--")) {
  const given = JSON.parse(process.env.STATES ?? "{}");
  const states = rest.slice(0, rest.indexOf("--json")).map((id) => ({ id, state: given[id] ?? "done" }));
  console.log(JSON.stringify(states.filter(({ state }) => state !== "unknown")));
  process.exit();
}
if (step === "status") {
  console.log(JSON.stringify([{ level: process.env.REPLAY_LEVEL ?? "campaign" }]));
  process.exit();
}
const isCheck = rest[0] === "--check";
const batch = step === "submit-batch" ? jobsIn(fs.readFileSync(rest.at(-1), "utf8").trim().split("\\n")) : [];
for (const args of step === "submit-batch" ? batch : [[step, ...rest]]) {
  const refusal = step === "submit-batch" ? refusalOf(args) : step === "submit" ? refusalOf(rest) : null;
  if (refusal !== null) {
    console.error("sx-job submit: " + refusal);
    process.exit(1);
  }
  if (isCheck) continue;
  fs.appendFileSync("${bin}/calls", JSON.stringify(args) + "\\n");
  if (step === "priority" && process.env.HELD) {
    console.error("sx-job priority: the level landing is held by another");
    process.exit(1);
  }
  if (step !== "submit-batch") continue;
  const id = String(fs.readFileSync("${bin}/calls", "utf8").split("\\n").length).padStart(14, "0");
  const of = (name) => args.flatMap((arg, at) => (args[at - 1] === name ? [arg] : []));
  const at = "${home}/jobs/results/" + of("--owner")[0] + "/" + of("--campaign")[0] + "/" + id;
  fs.mkdirSync(at + "/in", { recursive: true });
  fs.mkdirSync(at + "/out");
  fs.mkdirSync(at + "/work");
  for (const file of of("--in")) fs.copyFileSync(file, at + "/in/" + file.split("/").at(-1));
  const env = { ...process.env, SX_IN: at + "/in", SX_OUT: at + "/out" };
  for (const [tree, commit] of of("--commit").map((pair) => pair.split("=")))
    env["SX_TREE_" + tree] = "${home}/" + (tree === "cut" ? commit : tree);
  for (const [tree] of of("--checkout").map((pair) => pair.split("="))) env["SX_CHECKOUT_" + tree] = "${home}/" + tree;
  const { status } = spawnSync("bash", ["-c", args.at(-1)], { cwd: at + "/work", env, stdio: "ignore" });
  const record = { ...${JSON.stringify(ran("apart"))}, name: of("--name")[0], id, exit: status };
  record.commits = Object.fromEntries(of("--commit").map((pair) => pair.split("=")));
  record.campaign = of("--campaign")[0];
  record.data = Object.fromEntries(of("--data").map((file) => [file, "1".repeat(16)]));
  const sha256 = (file) => require("crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  record.inputs = Object.fromEntries(of("--in").map((file) => [file.split("/").at(-1), sha256(file)]));
  fs.writeFileSync(at + "/meta.json", JSON.stringify(process.env.LOST ? { ...record, exit: 1, outcome: "exit 1" } : record));
  // (an attempt before the job's last, which the queue keeps beside it)
  if (process.env.RETRIED) {
    fs.mkdirSync(at + ".attempt1");
    fs.writeFileSync(at + ".attempt1/meta.json", JSON.stringify({ ...record, exit: 1, outcome: "lost" }));
  }
  console.log(id);
}
`,
    { mode: 0o755 },
  );
  return () =>
    readFileSync(join(bin, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
}

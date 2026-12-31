// What two or more of compiler-replay's steps share: the tree's root and its areas, the queue call and its temporary
// folders, the usage error, the two trees asked for, the mode names, and the `--mem` of a first run.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INPUTS_LIST, listedId } from "../../tests/families/baseline-key.mjs";
import { generatorFolders, holdsGenerators } from "../../tests/families/sources.mjs";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const SHARDS = 16;
/**
 * The `--mem` a job asks, which the queue reserves and caps at only where it holds no run of its kind of command (a
 * first run, or one after a change to the command or its options) and for a retry after a kill at its cap. Each is the
 * cap a measured run gets, 1.3 times the job's highest whole-run peak, to a whole GiB; the aside job's is an estimate.
 */
export const FIRST_RUN_MEM = {
  set: "3G",
  storedArea: "5G",
  area: "9G",
  checks: "12G",
  packages: "5G",
  aside: "8G",
  play: "4G",
};
export class Usage extends Error {}

/** A report step's `--json` writer, its folder made before the step reads anything (a usage error if it cannot). */
export function jsonWriter(file) {
  if (file === undefined) return () => {};
  try {
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  } catch (error) {
    throw new Usage(`--json ${file}: ${error.message}`);
  }
  return (value) => {
    const to = openSync(file, "w");
    for (const part of jsonParts(value)) writeSync(to, part);
    writeSync(to, "\n");
    closeSync(to);
  };
}

/** The JSON of `value` in parts, a row of a list each, since one string cannot hold all the rows of a large crossing. */
function* jsonParts(value) {
  if (value === null || typeof value !== "object") {
    yield JSON.stringify(value);
    return;
  }
  const isList = Array.isArray(value);
  yield isList ? "[" : "{";
  let before = "\n";
  for (const [key, each] of Object.entries(value)) {
    if (each === undefined) continue;
    yield isList ? before + JSON.stringify(each) : `${before}${JSON.stringify(key)}: `;
    if (!isList) yield* jsonParts(each);
    before = ",\n";
  }
  yield (before === "\n" ? "" : "\n") + (isList ? "]" : "}");
}

const ENTRY = path.join(ROOT, "tools", "compiler-replay.mjs");
const SYNOPSIS = "//   node tools/compiler-replay.mjs ";

/**
 * A usage error, `problem` first where given, then `step`'s lines in the header of `tools/compiler-replay.mjs`, their
 * one source: its synopsis and its `e.g.` line; for a step the header does not show, the header's steps.
 */
export function usage(step, problem) {
  const steps = new Map();
  let shown;
  for (const line of readFileSync(ENTRY, "utf8").split("\n")) {
    if (!line.startsWith("//")) break;
    if (line.startsWith(SYNOPSIS)) {
      shown = line.slice(SYNOPSIS.length).split(" ")[0];
      steps.set(shown, [`usage: ${line.slice(5)}`]);
    } else if (shown !== undefined && line.startsWith("//     "))
      steps.get(shown).push(line.slice(5));
    else shown = undefined;
  }
  const lines = steps.get(step) ?? [
    `usage: node tools/compiler-replay.mjs ${[...steps.keys()].join("|")} … (its header)`,
  ];
  return new Usage([...(problem === undefined ? [] : [problem]), ...lines].join("\n"));
}

/** The areas, as `baselines.mjs` takes them: each `{ name, folder }`, the folder relative to a tree's root. */
export function areasOf(root) {
  const fixture = path.join(root, "tools", "corpus", "fixture");
  return [
    ...generatorFolders(path.join(root, "tests", "families")),
    ...(holdsGenerators(fixture) ? [fixture] : []),
  ].map((folder) => ({ name: path.basename(folder), folder: path.relative(root, folder) }));
}

/** An argument as a shell word, for `sx-job submit-batch`'s lines. */
export const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;

/**
 * The corpus's cases file, `CASES_JSON` as given (a job's `--data` and `CASES_JSON`): `/` and parts of `A-Za-z0-9._-`
 * (none empty or starting `.` or `-`), no link, and the set `corpus`'s shape where read here, not a build's case file
 * (#5319); else a usage error before the queue. A path not read here is not checked: the queue may read it elsewhere.
 */
export function casesFile(env = process.env) {
  const file = env.CASES_JSON;
  if (file === undefined || file === "")
    throw new Usage(
      `CASES_JSON is unset: set it to the corpus's cases file, ${CORPUS_CASES} (tests/families/README.md); a build case file goes to node tools/probe.mjs --route --run --cases`,
    );
  const parts = file.split("/").slice(1);
  if (!/^\/[A-Za-z0-9._/-]+$/u.test(file) || parts.some((part) => /^(?:$|[.-])/u.test(part)))
    throw new Usage(
      `CASES_JSON is ${JSON.stringify(file)}: give its absolute path as / and parts of A-Za-z0-9._-, none empty or starting with . or -`,
    );
  let link = false;
  try {
    link = lstatSync(file).isSymbolicLink();
  } catch {
    // (not looked up here: not checked here)
  }
  if (link) throw new Usage(`CASES_JSON is ${file}, a symbolic link: name the file it links to`);
  const problem = shapeProblem(file);
  if (problem !== null)
    throw new Usage(
      `CASES_JSON is ${file}, not the corpus's cases file (a JSON array of { name, files: [{ path, source }] }, the set corpus of tests/families/README.md): ${problem}. A build case file goes to node tools/probe.mjs --route --run --cases ${file}`,
    );
  return file;
}

/** Where the corpus's cases file stands (tests/families/README.md), which a refusal of an unset `CASES_JSON` names. */
export const CORPUS_CASES = path.join(homedir(), "work/evidence/replay-corpus/cases.json");

/** Each file's shape problem as `casesFile` read it here, by path: one read however often a step asks. */
const shapes = new Map();

/**
 * Why `file` has not the corpus's shape (a non-empty `[{ name, files: [{ path, source }] }]`), or `null`: it has it,
 * or is not read here. By shape, not by a digest: the corpus's file changes with the corpus.
 */
function shapeProblem(file) {
  if (shapes.has(file)) return shapes.get(file);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // (not read here: not checked here)
    shapes.set(file, null);
    return null;
  }
  let problem;
  try {
    problem = casesProblem(JSON.parse(text));
  } catch (error) {
    problem = `it is no JSON (${error.message})`;
  }
  shapes.set(file, problem);
  return problem;
}

/** Why parsed `cases` are not the corpus's, or `null`: the first case that is not `{ name, files }` named. */
function casesProblem(cases) {
  if (!Array.isArray(cases)) return "it is no JSON array";
  if (cases.length === 0) return "it holds no case";
  for (const [index, item] of cases.entries()) {
    if (typeof item?.name !== "string") return `case ${index} has no name`;
    const files = item.files;
    if (
      !Array.isArray(files) ||
      files.length === 0 ||
      !files.every((one) => typeof one?.path === "string" && typeof one?.source === "string")
    )
      return `case ${index} (${JSON.stringify(item.name)}) has no files of { path, source }`;
  }
  return null;
}

export const casesExport = (file) => `export CASES_JSON=${quoted(file)}; `;

/**
 * `use(folder)`'s result, `folder` a new temporary folder of this invocation (under `os.tmpdir()`: a queue job's own
 * `TMPDIR`), removed by its path once `use` returns or throws (#2433); a signal that ends the process leaves it.
 */
export function inTemporaryFolder(use) {
  const folder = mkdtempSync(path.join(tmpdir(), "compiler-replay-"));
  try {
    return use(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** `sx-job` with `args`: its job ids, or a usage error naming its output. */
export function queue(args) {
  const run = spawnSync("sx-job", args, { encoding: "utf8" });
  if (run.status !== 0)
    throw new Usage(`sx-job ${args[0]} failed: ${run.stderr.trim() || run.stdout.trim()}`);
  return idsIn(run.stdout);
}

/** The job ids `sx-job` printed, one a line. */
export const idsIn = (text) =>
  text.split("\n").filter((line) => /^[0-9a-f]{14}$/u.test(line.trim()));

/** The states `sx-job status` gives a job that has ended. */
export const ENDED = ["done", "failed", "cancelled"];

/**
 * `sx-job submit`'s options for a job that `who` (`--for`) waits for, none where nobody is named. The queue refuses a
 * READY run of a checkout that does not say why it is not merged with its base.
 */
export const forWhom = (who) => [
  ...(who === undefined ? [] : ["--for", who]),
  ...(who === "ready" ? ["--unmerged", "it compares the two trees it names"] : []),
];

/**
 * Raises the queued jobs `ids`, `owner`'s reading of the replay `prefix`, to the level landing where `owner` queued that
 * replay at it, as a landing then waits for them (Q-819). Where the queue refuses, as while another owner's landing holds
 * the level, they stay as they are, and its words are printed.
 */
export function raiseReading(prefix, owner, ids) {
  const sxJob = (...args) => spawnSync("sx-job", args, { encoding: "utf8" });
  const of = ["--owner", owner, "--campaign", `${prefix}-plan`];
  try {
    const plans = JSON.parse(sxJob("status", ...of, "--json", "--fields", "level").stdout);
    if (!plans.some(({ level }) => level === "landing")) return;
  } catch {
    return;
  }
  const raised = sxJob("priority", "landing", ...ids);
  if (raised.status !== 0) process.stderr.write(`not raised to landing: ${raised.stderr}`);
}

/** The seconds of a job's limit that its last step (`facts.mjs`, `package-messages.mjs`) leaves to the rest (#2729). */
export const FACTS_MARGIN = 900;

/** How a dry run's line of job counts begins (`printDry`), by which `landing-submit` finds it. */
export const DRY_COUNTS = "dry, nothing queued: ";

/**
 * A dry run's jobs, each the arguments `sx-job submit` would get: the count of each campaign, with the level its jobs
 * name where they name one, one command whole, and a file that holds every one, a JSON array a line beginning
 * `["submit"`.
 */
export function printDry(jobs) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "compiler-replay-dry-")), "jobs.jsonl");
  writeFileSync(file, jobs.map((args) => `${JSON.stringify(["submit", ...args])}\n`).join(""));
  const counts = new Map();
  for (const args of jobs) {
    const valueOf = (option) => (args.includes(option) ? args[args.indexOf(option) + 1] : null);
    const level = valueOf("--priority");
    const of = JSON.stringify([valueOf("--campaign"), level === null ? "" : ` at ${level}`]);
    counts.set(of, (counts.get(of) ?? 0) + 1);
  }
  const counted = [...counts].map(([of, count]) => {
    const [campaign, level] = JSON.parse(of);
    return `${campaign} ${count}${level}`;
  });
  process.stdout.write(
    `${DRY_COUNTS}${counted.join(", ")}\n` +
      `the last of them: sx-job submit ${jobs.at(-1).map(quoted).join(" ")}\n` +
      `each job's arguments, one a line: ${file}\n`,
  );
}

/** Git in the checkout `root`, its output trimmed; a `Usage` where it fails. */
export const gitIn = (root, ...args) => {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (run.status !== 0) throw new Usage(`git ${args.join(" ")}: ${run.stderr.trim()}`);
  return run.stdout.trim();
};

export const git = (...args) => gitIn(ROOT, ...args);

/** The patch of `--patch`: its file, and the sha256 the queue records of it. */
function patchOf(option) {
  const file = path.resolve(option);
  try {
    return { file, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
  } catch (error) {
    throw new Usage(`--patch: ${error.message}`);
  }
}

/**
 * The two trees a step was asked for as `<base> <head>` or `[<base>] --patch <file> --onto <commit>`, that commit being
 * the base too where none is named: their `commits`, those a job's record must name (`recorded`: a patched head is none
 * of them, its `campaign` names it), the `args` that ask for them again, and what ran, as a `line` and as `named` in JSON.
 */
export function treesAsked(step, [from, to, ...rest], { owner, onto, patch: option }) {
  const patched = option !== undefined;
  if (
    patched !== (onto !== undefined) ||
    patched !== (to === undefined) ||
    rest.length > 0 ||
    owner === undefined
  )
    throw usage(step);
  const [base, head] = [from ?? onto, to ?? onto].map((ref) =>
    git("rev-parse", "--verify", `${ref}^{commit}`),
  );
  if (!patched)
    return {
      commits: { base, head },
      recorded: { base, head },
      campaign: head.slice(0, 10),
      args: `${base} ${head}`,
      line: `base ${base} | head ${head}`,
      named: { base, head },
    };
  const patch = patchOf(option);
  return {
    commits: { base, head, patch },
    recorded: { base },
    campaign: `${head.slice(0, 10)}-p${patch.sha256.slice(0, 8)}`,
    args: `${base} --patch ${quoted(patch.file)} --onto ${head}`,
    line: `base ${base} | head ${head} WITH THE PATCH ${patch.file} (sha256 ${patch.sha256.slice(0, 16)}), not the commit's own`,
    named: { base, onto: head, patch },
  };
}

/**
 * That a change raises the plan's version between the commits `base` and `head`, in one line, or null: the comparisons
 * leave that field out (#8593), so no source tells it. Null too where this clone lacks a commit.
 */
export function planVersionText({ base, head }) {
  const [was, is] = [base, head].map((commit) => {
    const args = ["show", `${commit}:src/plan/model.ts`];
    const { stdout } = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
    return /INSTRUCTION_PLAN_VERSION = (\d+)/u.exec(stdout ?? "")?.[1];
  });
  return was === undefined || is === undefined || was === is
    ? null
    : `the plan's version moved, ${was} → ${is}: plans are compared without it`;
}

/**
 * The tree of commit `at` with the checkout `root`'s `tests/families/` in its place, and its files `also`, tracked,
 * untracked and ignored files alike, written through a scratch index: the checkout's own index and refs are not touched.
 */
export function familiesTree(at, root = ROOT, also = []) {
  const scratch = mkdtempSync(path.join(tmpdir(), "families-tree-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
  const step = (...args) => {
    const run = spawnSync("git", args, { cwd: root, encoding: "utf8", env });
    if (run.status !== 0) throw new Usage(`git ${args.join(" ")}: ${run.stderr.trim()}`);
    return run.stdout.trim();
  };
  try {
    step("read-tree", at);
    step("add", "--all", "--force", "--", path.join("tests", "families"), ...also);
    return step("write-tree");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The name of a commit's baseline, as `identityOf` keys it in `tests/families/baseline-key.mjs`: the id of the inputs
 * its `INPUTS_LIST` names, each by its blob in the commit, or, without the list, its `src/` tree; `null` where the
 * clone has neither.
 */
export function baselineNameOf(commit) {
  const list = spawnSync("git", ["show", `${commit}:${INPUTS_LIST}`], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (list.status !== 0) {
    const src = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${commit}:src`], {
      cwd: ROOT,
      encoding: "utf8",
    });
    return src.status === 0 ? src.stdout.trim() : null;
  }
  // (every blob of the commit by its path, from one listing)
  const blobs = new Map(
    git("ls-tree", "-r", "-z", "--full-tree", commit)
      .split("\0")
      .filter((entry) => entry !== "")
      .map((entry) => {
        const [meta, file] = entry.split("\t");
        return [file, meta.split(" ")[2]];
      }),
  );
  return listedId(list.stdout, (file) => {
    const blob = blobs.get(file);
    if (blob === undefined)
      throw new Usage(
        `${commit} lacks ${file}, which its ${INPUTS_LIST} lists: write the list there with node tests/families/baseline-inputs.mjs`,
      );
    return blob;
  });
}

/** The set's modes as the runner names them, in `HELD_MODES`' order (shared first, forward then reversed). */
export const MODES = ["src-on", "rev-on", "src-off", "rev-off"];
/** The runner's name of a set record's mode, by its `HELD_MODES` name. */
const LABEL_OF = {
  forward: "src-on",
  reversed: "rev-on",
  "forward, unshared": "src-off",
  "reversed, unshared": "rev-off",
};
export const labelOf = (mode) => LABEL_OF[mode];
export const MODE_OF = {
  "src-on": { reversed: false, unshared: false },
  "src-off": { reversed: false, unshared: true },
  "rev-on": { reversed: true, unshared: false },
  "rev-off": { reversed: true, unshared: true },
};

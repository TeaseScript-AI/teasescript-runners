#!/usr/bin/env node
// long-comment -- a repository tool's header states its contract (IMPLEMENTATION-AND-REVIEW.md "Report what cost a wrong turn")
// A set of mutants run in this worktree as it is, uncommitted edits included, as `sx-job mutants` runs one on the queue:
//
//   node tools/run-mutants.mjs --patches PATH [--build CMD | --build none] [--each SECONDS] [--out DIR] -- TEST...
//   node tools/run-mutants.mjs --restore    (puts back the mutant a run ended by SIGKILL or a crash left applied)
//
// A set builds and tests, so it is a heavy run: where `focused-run` refuses it, `sx-job mutants` runs it on the queue.
// - PATH is one mutant or a folder of them in `sx-job mutants`' forms: NAME.patch or NAME.diff, a unified diff, or
//   NAME.edit, anchored edits (`sx-job mutants --help`). Before anything, every mutant must apply to the tree as it is
//   (`git apply --check`; a diff is not moved to another place, a rename is refused): else each refusal is printed and
//   nothing is changed.
// - The build: `pnpm run build:focused` (`dist/` for compiled tests, the Playroom test bundle included), or --build CMD
//   (one bash command), or none. The control first: the build, then TEST on the tree as it is; a control that does not
//   build, fails or changes a file `git status` lists stops the set.
// - Then each mutant in name order: applied, built (with the default build, only when it touches a file that build
//   reads, as `sx-job mutants` decides, or `dist/` holds an earlier mutant's build), then TEST runs with SX_MUTANT=NAME
//   (empty for the control), stdin empty.
//   Verdicts: killed (TEST exited nonzero), survived (0), not played (77: TEST failed nothing and did not play all of
//   itself, as the browser smoke on a changed build, #7911), did not build (TEST not run), timed out (past --each, by
//   default 3 times the control's seconds and at least 60), ended by SIGNAL, and "not built and no failing test named":
//   with --build none, TEST exited nonzero on a mutant of a file the default build reads and its output names no failing
//   test, so it may have refused to run, as the browser smoke does beside an older build (#8097). Only killed is a kill.
// - Restore, after each mutant whatever happened: each file it touched is put back by reversing the mutant's own hunks
//   (`git apply -R`), never from Git, so other edits in it stay and a new or intent-to-add file keeps its content; then
//   that file must be as before (type, executable bit, content), and so must each file `git status` lists (tracked
//   changes and untracked files, ignored files apart). Else the set stops, naming what is left. The applied mutant is
//   recorded in the Git folder (`run-mutants/`) until it is restored: SIGINT, SIGTERM and SIGHUP stop the running
//   command and restore before the exit; a run ended otherwise leaves the record, and no run starts until --restore has
//   put the files back.
// - `dist/` is rebuilt after a built mutant, by the next mutant's build or after the set; where it is not (a stop, an
//   interrupt, a failed rebuild), a line says so.
// - Output: one line per mutant (verdict, seconds, the first failing test where TEST's output names one, the SHA-256 of
//   the applied diff), then a summary; each command's output and each applied diff in --out (default: a new folder in
//   the system's temporary folder). Exit 0 only when the control passed and every mutant was killed, 1 otherwise, 2 when
//   refused before anything ran, 128 plus the signal's number when interrupted.
// - Plants (#7185): with PATH a folder holding `claims.tsv`, a line each `NAME<tab>CLAIM` (NAME a mutant's, with or
//   without its extension), `plants.tsv` in --out, the form docs/agents/BUILDER.md names and `sx-job mutants` writes:
//   a line a mutant in name order, its claim, name and verdict (`not run` where the set stopped first), and for a kill
//   the tests (`; ` apart) and suites, their test files (`, ` apart), its output names (the test filter's failing tests
//   list, else TAP's first failure and its `location:`, else the first `✖` test, else the browser smoke's failed
//   scenarios). A mutant with no claim, a claim naming no mutant, a name given twice or a malformed line writes
//   `plants-refused.txt` there in its place, naming each, said at the start and the end; the set runs all the same. A
//   run removes either file an earlier one left.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

const MUTANT = /\.(?:patch|diff|edit)$/u;
const CLAIMS = "claims.tsv";
/** `sx-job mutants`' rule for when a mutant is built: what the TypeScript and Playroom builds read. */
const COMPILED = /\.(?:ts|tsx|mts|cts|vue|json|css)$/u;
const AS_IS = /\.(?:mjs|cjs|js|sh|py|md|txt)$/u;
const DEFAULT_BUILD = "pnpm run --silent build:focused";
/** The verdict where TEST may have refused to run beside an older build (the header). */
const UNBUILT = "not built and no failing test named";
const EDIT_FIND = "<<<<<<< SEARCH";
const EDIT_SPLIT = "=======";
const EDIT_END = ">>>>>>> REPLACE";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
/** The status of a TEST that failed nothing but did not play all of itself (`player-smoke/changed-build.mjs`). */
const NOT_PLAYED = 77;
/** Seconds between a command's SIGTERM and its process group's SIGKILL. */
const GRACE = 5;

class Refusal extends Error {}

let root = "";
let record = "";
/** The output folder's path from the top folder, when it is in the worktree: its files are the run's own. */
let ownOutput = null;
let interrupted = null;
let running = null;

const say = (line) => process.stdout.write(`${line}\n`);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const lastLine = (bytes) => bytes.toString("utf8").trim().split("\n").at(-1) ?? "";

function git(args, input) {
  const result = spawnSync("git", args, { cwd: root, input, maxBuffer: 1 << 30 });
  if (result.error) throw result.error;
  return result;
}

function parseArguments(argv) {
  const options = {
    patches: null,
    build: DEFAULT_BUILD,
    each: null,
    out: null,
    restore: false,
    test: [],
  };
  for (let k = 0; k < argv.length; k++) {
    const name = argv[k];
    if (name === "--") {
      options.test = argv.slice(k + 1);
      break;
    }
    if (name === "--restore") options.restore = true;
    else if (["--patches", "--build", "--each", "--out"].includes(name) && k + 1 < argv.length)
      options[name.slice(2)] = argv[++k];
    else throw new Refusal(`unknown or incomplete argument ${name}`);
  }
  if (options.restore) {
    if (argv.length !== 1) throw new Refusal("--restore takes no other argument");
    return options;
  }
  if (options.patches === null || options.test.length === 0)
    throw new Refusal("--patches PATH and -- TEST are needed");
  if (options.each !== null) {
    options.each = Number(options.each);
    if (!(options.each > 0)) throw new Refusal("--each takes a number of seconds above 0");
  }
  if (options.build === "none") options.build = null;
  return options;
}

/** The state of `path` (from the top folder) that a restore must give back: its type, executable bit and content. */
function describe(path) {
  const full = join(root, path);
  let stat;
  try {
    stat = lstatSync(full);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return "absent";
    throw error;
  }
  if (stat.isSymbolicLink()) return `link ${readlinkSync(full)}`;
  if (stat.isFile()) return `file ${stat.mode & 0o111 ? "x" : "-"} ${sha256(readFileSync(full))}`;
  return stat.isDirectory() ? "folder" : "other";
}

/** Each path `git status` lists (tracked changes and untracked files, not ignored ones), with its status and state. */
function treeState() {
  const status = git([
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
  ]);
  if (status.status !== 0) throw new Error(`git status failed: ${lastLine(status.stderr)}`);
  const state = new Map();
  for (const entry of status.stdout.toString("utf8").split("\0")) {
    const path = entry.slice(3);
    if (entry !== "" && (ownOutput === null || !`${path}/`.startsWith(ownOutput)))
      state.set(path, `${entry.slice(0, 2)} ${describe(path)}`);
  }
  return state;
}

function changedPaths(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .sort();
}

/** Whether git writes `path` unquoted, with no space at an end, as `sx-job mutants` requires of an edit's path. */
function plainPath(path) {
  if (path === "" || path.trim() !== path) return false;
  return [...path].every(
    (char) => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) !== 0x7f && !`"\\`.includes(char),
  );
}

/** An anchored edit's blocks, [{path, find, replacement}], else why it is malformed, as `sx-job mutants` reads them. */
function editBlocks(text) {
  const blocks = [];
  let path = null;
  let part = null;
  let find = [];
  let replacement = [];
  const joined = (lines) => lines.join("\n").replace(/\r$/u, "");
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    const mark = line.replace(/\r$/u, "");
    if (part === "find") {
      if (mark === EDIT_SPLIT) part = "replacement";
      else find.push(line);
    } else if (part === "replacement") {
      if (mark === EDIT_END) {
        blocks.push({ path, find: joined(find), replacement: joined(replacement) });
        path = null;
        part = null;
      } else replacement.push(line);
    } else if (mark === EDIT_FIND) {
      if (path === null)
        return `line ${index + 1}: ${EDIT_FIND} without the file's path on the line before`;
      part = "find";
      find = [];
      replacement = [];
    } else if (mark === EDIT_SPLIT || mark === EDIT_END)
      return `line ${index + 1}: ${mark} outside a block`;
    else if (mark.trim() !== "") {
      if (path !== null)
        return `line ${index + 1}: a second line after the path ${path}, before its ${EDIT_FIND}`;
      path = mark;
    }
  }
  if (part !== null)
    return `it ends inside a block, before its ${part === "find" ? EDIT_SPLIT : EDIT_END}`;
  if (path !== null) return `the path ${path} has no block after it`;
  return blocks.length > 0 ? blocks : "it holds no block";
}

/** The unified diff from `before` to `after` of `path`, both byte strings, as `git diff` writes it. */
function fileDiff(path, before, after) {
  const folder = mkdtempSync(join(tmpdir(), "run-mutants-edit-"));
  try {
    for (const [side, text] of [
      ["a", before],
      ["b", after],
    ]) {
      mkdirSync(dirname(join(folder, side, path)), { recursive: true });
      writeFileSync(join(folder, side, path), text, "latin1");
    }
    const diff = spawnSync(
      "git",
      [
        "diff",
        "--no-index",
        "--no-prefix",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--",
        `a/${path}`,
        `b/${path}`,
      ],
      { cwd: folder, maxBuffer: 1 << 30 },
    );
    if (diff.status !== 1) throw new Error(`git diff --no-index failed: ${lastLine(diff.stderr)}`);
    return diff.stdout.toString("latin1");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** An anchored edit's diff, as `sx-job mutants` makes it: each find text once in its file, a file's blocks apart. */
function anchoredDiff(text) {
  const blocks = editBlocks(text);
  if (typeof blocks === "string") throw new Refusal(`malformed edit: ${blocks}`);
  const files = new Map();
  for (const [index, block] of blocks.entries()) {
    const number = index + 1;
    if (!plainPath(block.path))
      throw new Refusal(
        `block ${number}'s path has a space at an end, a control character, a quote or a backslash`,
      );
    const path = posix.normalize(block.path);
    const first = path.split("/")[0];
    if (
      block.path.startsWith("/") ||
      path.split("/").includes("..") ||
      first === "node_modules" ||
      first === ".git"
    )
      throw new Refusal(
        `block ${number} names ${block.path}, outside the worktree or in its node_modules or .git`,
      );
    if (!files.has(path)) files.set(path, []);
    files.get(path).push({ ...block, number });
  }
  let diff = "";
  for (const [path, edits] of files) {
    const full = join(root, path);
    if (
      !existsSync(full) ||
      !statSync(full).isFile() ||
      realpathSync(full) !== join(realpathSync(root), path)
    )
      throw new Refusal(`${path} is no file of the worktree, or is reached through a link`);
    const content = readFileSync(full, "latin1");
    const spans = [];
    for (const { find, replacement, number } of edits) {
      if (find === "") throw new Refusal(`block ${number}'s find text is empty`);
      const starts = [];
      for (let at = content.indexOf(find); at !== -1; at = content.indexOf(find, at + 1))
        starts.push(at);
      if (starts.length !== 1)
        throw new Refusal(
          `block ${number}'s find text is ${starts.length === 0 ? "not" : "more than once"} in ${path}`,
        );
      spans.push({ start: starts[0], end: starts[0] + find.length, replacement, number });
    }
    spans.sort((a, b) => a.start - b.start);
    for (let k = 1; k < spans.length; k++)
      if (spans[k - 1].end > spans[k].start)
        throw new Refusal(
          `blocks ${spans[k - 1].number} and ${spans[k].number} overlap in ${path}`,
        );
    let changed = content;
    for (const { start, end, replacement } of spans.toReversed())
      changed = changed.slice(0, start) + replacement + changed.slice(end);
    if (changed !== content) diff += fileDiff(path, content, changed);
  }
  if (diff === "") throw new Refusal("its blocks leave every file as it is");
  return Buffer.from(diff, "latin1");
}

/** The mutants at `path`, each {name, diff, paths}, after checking that each applies to the tree as it is. */
function prepareMutants(path) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) throw new Refusal(`${path} does not exist`);
  const files = stat.isDirectory()
    ? readdirSync(path)
        .filter((name) => MUTANT.test(name) && statSync(join(path, name)).isFile())
        .sort()
        .map((name) => join(path, name))
    : [path].filter((file) => MUTANT.test(file));
  if (files.length === 0) throw new Refusal(`no *.patch, *.diff or *.edit at ${path}`);
  const mutants = [];
  const refusals = [];
  const names = new Set();
  for (const file of files) {
    const name = basename(file).replace(MUTANT, "");
    try {
      if (names.has(name)) throw new Refusal("a second mutant of this name");
      names.add(name);
      const text = readFileSync(file);
      if (text.toString("utf8").trim() === "") throw new Refusal("it is empty");
      const diff = file.endsWith(".edit") ? anchoredDiff(text.toString("latin1")) : text;
      const check = git(["apply", "--check", "--whitespace=nowarn", "-"], diff);
      if (check.status !== 0) throw new Refusal(`does not apply: ${lastLine(check.stderr)}`);
      // git apply names a rename or a copy by its new side alone, so its old path would go unrecorded.
      const summary = git(["apply", "--summary", "-"], diff).stdout.toString("utf8");
      if (/^ (?:rename|copy) /mu.test(summary))
        throw new Refusal("it renames or copies a file: write it as a deletion and an addition");
      const numstat = git(["apply", "--numstat", "-z", "-"], diff)
        .stdout.toString("utf8")
        .split("\0");
      const paths = numstat
        .filter((field) => field.includes("\t"))
        .map((field) => field.split("\t")[2]);
      mutants.push({ name, diff, paths });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      refusals.push(`${name}: ${error.message}`);
    }
  }
  if (refusals.length > 0)
    throw new Refusal(`${refusals.join("\n")}\nrefused: no mutant was applied`);
  return mutants;
}

function needsBuild(paths) {
  return paths.some(
    (path) =>
      !path.startsWith("dist/") &&
      (COMPILED.test(path) || path.startsWith("player/") || !AS_IS.test(path)),
  );
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

const recordFile = () => join(record, "mutant.json");

/** Refuses while another live run holds this worktree's record. */
function refuseHeld() {
  let pid;
  try {
    ({ pid } = JSON.parse(readFileSync(join(record, "run.json"), "utf8")));
  } catch {
    return;
  }
  if (pid !== process.pid && alive(pid))
    throw new Refusal(
      `a run (pid ${pid}) holds ${record} (when no run is live there, remove ${join(record, "run.json")})`,
    );
}

/** Takes this worktree's run record, refusing while another run holds it or a mutant it recorded is still applied. */
function takeRecord() {
  for (;;) {
    // Made whole beside it and renamed into place, so that no run reads a record without its run.json.
    const staging = `${record}.${process.pid}`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging);
    writeFileSync(join(staging, "run.json"), JSON.stringify({ pid: process.pid }));
    try {
      renameSync(staging, record);
      return;
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
    }
    refuseHeld();
    if (existsSync(recordFile())) {
      const { name } = JSON.parse(readFileSync(recordFile(), "utf8"));
      throw new Refusal(
        `an earlier run left mutant ${name} applied: \`node tools/run-mutants.mjs --restore\``,
      );
    }
    rmSync(record, { recursive: true, force: true });
  }
}

/** Reverses the recorded mutant's hunks in each file not as before; the files still not as before, each with why. */
function restore(applied) {
  const diff = Buffer.from(applied.diff, "base64");
  const left = [];
  for (const file of applied.files) {
    if (describe(file.path) === file.before) continue;
    const include = file.path.replace(/[[\]*?\\]/gu, "\\$&");
    const reversed = git(["apply", "-R", "--whitespace=nowarn", `--include=${include}`, "-"], diff);
    const now = describe(file.path);
    // git apply recreates a deleted file with the umask's mode, an executable without its executable bit.
    if (
      typeof file.mode === "number" &&
      now.replace(/^file [x-]/u, "") === file.before.replace(/^file [x-]/u, "")
    )
      chmodSync(join(root, file.path), file.mode);
    if (describe(file.path) === file.before) continue;
    const why =
      reversed.status === 0
        ? "differs from before the mutant after its hunks were reversed"
        : `its hunks do not reverse (${lastLine(reversed.stderr)})`;
    left.push({
      path: file.path,
      line: `${file.path}: ${why}${file.copy === null ? "" : `; as it was before the mutant: ${file.copy}`}`,
    });
  }
  return left;
}

const leftLines = (left) => left.map((file) => file.line).join("\n");

function stopGroup(child, signal) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/** Runs `command` in its own process group, output to `log`: {status, signal, timedOut, seconds, error}. */
function runLogged(command, args, log, env, bound = null) {
  const output = openSync(log, "w");
  const started = performance.now();
  return new Promise((done) => {
    const child = spawn(command, args, {
      cwd: root,
      env,
      detached: true,
      stdio: ["ignore", output, output],
    });
    running = child;
    let timedOut = false;
    let failure = null;
    const timers = [];
    const stop = () => {
      stopGroup(child, "SIGTERM");
      timers.push(setTimeout(() => stopGroup(child, "SIGKILL"), GRACE * 1000));
    };
    child.stop = stop;
    if (interrupted !== null) stop();
    if (bound !== null)
      timers.push(
        setTimeout(() => {
          timedOut = true;
          stop();
        }, bound * 1000),
      );
    child.on("error", (error) => (failure = error));
    child.on("close", (status, signal) => {
      for (const timer of timers) clearTimeout(timer);
      stopGroup(child, "SIGKILL");
      closeSync(output);
      running = null;
      const seconds = Math.round((performance.now() - started) / 100) / 10;
      done({ status, signal, timedOut, seconds, error: failure });
    });
  });
}

const passed = (result) => result.status === 0 && result.error === null;

function how(result) {
  if (result.error !== null) return `could not start: ${result.error.message}`;
  if (result.timedOut) return "timed out";
  return result.signal !== null ? `ended by ${result.signal}` : `exit ${result.status}`;
}

/** The first failing test the output names: the test runner's `✖ title (duration)` line. */
function firstFailing(log) {
  const text = stripVTControlCharacters(readFileSync(log, "utf8"));
  const line = text
    .split("\n")
    .find((item) => /^\s*✖ /u.test(item) && !/✖ failing tests:/u.test(item));
  return line === undefined
    ? ""
    : line
        .trim()
        .replace(/^✖ /u, "")
        .replace(/ \([\d.]+m?s\)$/u, "");
}

/**
 * The tests and suites a kill's output names, `{ tests, suites }`: the test filter's list after its last `✖ failing
 * tests:` heading, each `✖ NAME (time)` at a line's start under its `test at FILE:L:C` line, else the first failing test
 * alone (`tapFailure`, else `firstFailing`), else the browser smoke's failed scenarios (`player-smoke/scenario-run.mjs`),
 * as the queue's runner reads them (`sx-job mutants --help`); an error naming no test names none.
 */
function failingTests(log) {
  const lines = stripVTControlCharacters(readFileSync(log, "utf8")).split("\n");
  const head = lines.findLastIndex((line) => line.trimEnd() === "✖ failing tests:");
  const tests = [];
  const suites = [];
  let where = null;
  for (const line of head < 0 ? [] : lines.slice(head + 1)) {
    const at = /^test at (.+?):\d+:\d+\s*$/u.exec(line);
    if (at !== null) where = at[1];
    const failed = /^✖ (.+?)(?: \(\d+(?:\.\d+)?m?s\))?$/u.exec(line);
    if (at !== null || failed === null) continue;
    tests.push(failed[1].trim());
    if (where !== null && !suites.includes(where)) suites.push(where);
    where = null;
  }
  if (tests.length > 0) return { tests, suites };
  const tap = tapFailure(lines);
  if (tap !== null) return tap;
  const first = firstFailing(log);
  if (first !== "") return { tests: [first], suites: [] };
  const scenarios = lines.flatMap(
    (line) => /^player-browser-smoke: FAIL ([a-z][a-z0-9]*): /iu.exec(line)?.[1] ?? [],
  );
  return { tests: scenarios, suites: [] };
}

/**
 * TAP's first `not ok N - NAME` (`\#` an escaped `#`, an unescaped `#` its directive) without one of the two directives
 * under which Node counts the test as passed, and the file its YAML block's `location: 'FILE:L:C'` gives, relative to
 * the tree when inside it; null without such a line.
 */
function tapFailure(lines) {
  const failure = /^\s*not ok \d+ - ((?:[^#\\]|\\.)*)(?:#(?!\s*(?:TODO|SKIP)\b)|$)/iu;
  const at = lines.findIndex((line) => failure.test(line));
  if (at < 0) return null;
  const name = failure.exec(lines[at])[1].replace(/\\(.)/gu, "$1").trim();
  const suites = [];
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(?:\.\.\.|(?:not )?ok \d+)/u.test(line)) break;
    const where = /^\s*location: '(.+):\d+:\d+'\s*$/u.exec(line);
    if (where === null) continue;
    const file = where[1].replaceAll("''", "'");
    const inside = relative(root, file);
    suites.push(isAbsolute(file) && !inside.startsWith("..") ? inside : file);
    break;
  }
  return { tests: name === "" ? [] : [name], suites };
}

/**
 * The claims of `folder`'s `claims.tsv` (the header) for the mutants `names`: `{ claims, why }`, `why` the reasons it
 * is refused, by name, or `null`; `null` without the file.
 */
function readClaims(folder, names) {
  const file = join(folder, CLAIMS);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const claims = new Map();
  const why = [];
  readFileSync(file, "utf8")
    .split(/\r?\n/u)
    .forEach((line, index) => {
      if (line.trim() === "") return;
      const tab = line.indexOf("\t");
      const name = tab < 0 ? "" : line.slice(0, tab).trim().replace(MUTANT, "");
      const claim = tab < 0 ? "" : line.slice(tab + 1).trim();
      if (name === "" || claim === "") why.push(`${CLAIMS}:${index + 1} is no NAME<tab>CLAIM line`);
      else if (claims.has(name)) why.push(`${CLAIMS}:${index + 1} names ${name} a second time`);
      else claims.set(name, claim);
    });
  const missing = names.filter((name) => !claims.has(name));
  const stray = [...claims.keys()].filter((name) => !names.includes(name));
  if (missing.length > 0) why.push(`no claim for ${missing.join(", ")}`);
  if (stray.length > 0) why.push(`a claim names no mutant: ${stray.join(", ")}`);
  return { claims, why: why.length > 0 ? why.join("; ") : null };
}

/**
 * Writes the set's `plants.tsv` in `out` from `plants` (`readClaims`), each mutant's result in `results` (`not run`
 * without one), or `plants-refused.txt` with why not, and says which; nothing without claims.
 */
function writePlants(out, plants, mutants, results) {
  if (plants === null) return;
  if (plants.why !== null) {
    writeFileSync(join(out, "plants-refused.txt"), `plants.tsv not written: ${plants.why}\n`);
    say(`plants.tsv not written: ${plants.why}`);
    return;
  }
  const field = (text) => text.replace(/[\t\r\n]/gu, " ");
  const lines = mutants.map(({ name }) => {
    const result = results.get(name) ?? { verdict: "not run", named: { tests: [], suites: [] } };
    const { tests, suites } = result.named ?? { tests: [], suites: [] };
    return [plants.claims.get(name), name, result.verdict, tests.join("; "), suites.join(", ")]
      .map(field)
      .join("\t");
  });
  writeFileSync(join(out, "plants.tsv"), lines.map((line) => `${line}\n`).join(""));
  say(`plants.tsv: ${lines.length} lines, from ${CLAIMS}, in ${join(out, "plants.tsv")}`);
}

function firstBuildError(log) {
  return (
    readFileSync(log, "utf8")
      .split("\n")
      .find((line) => /error TS\d+/u.test(line))
      ?.trim() ?? ""
  );
}

function verdictOf(result, log) {
  if (result.error !== null) return { verdict: "did not run", detail: how(result) };
  if (result.timedOut) return { verdict: "timed out" };
  if (result.signal !== null) return { verdict: `ended by ${result.signal}` };
  if (result.status === NOT_PLAYED)
    return {
      verdict: "not played",
      detail: `exit ${NOT_PLAYED}: TEST did not play all of itself; its output names what: ${log}`,
    };
  return { verdict: result.status === 0 ? "survived" : "killed" };
}

function interruptedExit(during) {
  say(`interrupted by ${interrupted} during ${during}`);
  return 128 + constants.signals[interrupted];
}

/** Says so where `dist/` holds a mutant's build, whole or cut short, which no build after it replaced. */
function distNote(context) {
  if (context.distFrom !== null)
    say(`dist/ holds ${context.distFrom}'s build: \`${context.build}\` rebuilds it`);
}

/** Applies, builds and runs one mutant, then restores its files: {verdict, detail, seconds, left}, a kill's with named. */
async function runMutant(mutant, context) {
  const { build, out, test, bound } = context;
  const copies = join(record, "copies");
  mkdirSync(copies, { recursive: true });
  const files = mutant.paths.map((path, index) => {
    const before = describe(path);
    const copy = before.startsWith("file ") ? join(copies, String(index)) : null;
    if (copy !== null) copyFileSync(join(root, path), copy);
    const mode = copy === null ? null : lstatSync(join(root, path)).mode & 0o7777;
    return { path, before, copy, mode };
  });
  const applied = {
    name: mutant.name,
    diff: mutant.diff.toString("base64"),
    build,
    built: false,
    files,
  };
  writeFileSync(recordFile(), JSON.stringify(applied));
  const result = { verdict: "not run", detail: "", seconds: 0, left: [] };
  try {
    const apply = git(["apply", "--whitespace=nowarn", "-"], mutant.diff);
    if (apply.status !== 0) {
      result.verdict = "did not apply";
      result.detail = lastLine(apply.stderr);
      return result;
    }
    writeFileSync(join(out, `${mutant.name}.diff`), mutant.diff);
    const needed = build !== null && (build !== DEFAULT_BUILD || needsBuild(mutant.paths));
    if (needed || (build !== null && context.distFrom !== null)) {
      const log = join(out, `${mutant.name}.build.out`);
      applied.built = true;
      writeFileSync(recordFile(), JSON.stringify(applied));
      context.distFrom = mutant.name;
      const built = await runLogged("bash", ["-c", build], log, process.env);
      if (interrupted !== null) return result;
      result.seconds = built.seconds;
      if (!passed(built)) {
        result.verdict = "did not build";
        result.detail = firstBuildError(log) || `${how(built)}; ${log}`;
        return result;
      }
      context.distFrom = needed ? mutant.name : null;
    }
    const log = join(out, `${mutant.name}.out`);
    const ran = await runLogged(
      test[0],
      test.slice(1),
      log,
      { ...process.env, SX_MUTANT: mutant.name },
      bound,
    );
    if (interrupted !== null) return result;
    Object.assign(result, verdictOf(ran, log), { seconds: ran.seconds });
    if (result.verdict === "killed") {
      const named = failingTests(log);
      const read = mutant.paths.filter((path) => needsBuild([path]));
      if (build === null && named.tests.length === 0 && read.length > 0) {
        result.verdict = UNBUILT;
        result.detail = `${how(ran)}; a build reads ${read.join(", ")}: leave out --build none; ${log}`;
      } else {
        result.detail = firstFailing(log) || (named.tests[0] ?? "");
        result.named = named;
      }
    }
    return result;
  } finally {
    result.left = restore(applied);
    if (result.left.length === 0) {
      rmSync(recordFile());
      rmSync(copies, { recursive: true, force: true });
    }
  }
}

async function rebuildAfter(build, out, distFrom) {
  const log = join(out, "after.build.out");
  const built = await runLogged("bash", ["-c", build], log, process.env);
  if (interrupted !== null) return false;
  if (passed(built)) return true;
  say(
    `dist/ does not match the source: it holds ${distFrom}'s build, and its rebuild failed (${how(built)}; ${log})`,
  );
  return false;
}

async function runSet(options) {
  const mutants = prepareMutants(resolve(options.patches));
  const plants = statSync(resolve(options.patches)).isDirectory()
    ? readClaims(
        resolve(options.patches),
        mutants.map(({ name }) => name),
      )
    : null;
  if (plants?.why) say(`plants.tsv not written: ${plants.why}`);
  const results = new Map();
  const out =
    options.out === null ? mkdtempSync(join(tmpdir(), "run-mutants-")) : resolve(options.out);
  mkdirSync(out, { recursive: true });
  const fromRoot = relative(root, realpathSync(out));
  if (fromRoot === "") throw new Refusal("--out is the worktree's top folder");
  if (fromRoot !== ".." && !fromRoot.startsWith("../") && !isAbsolute(fromRoot))
    ownOutput = `${fromRoot}/`;
  // (an earlier run's in a reused --out would read as this one's, the more so where this one stops first; a refused
  // --out keeps them)
  for (const name of ["plants.tsv", "plants-refused.txt"]) rmSync(join(out, name), { force: true });
  const { build, test } = options;
  const before = treeState();
  if (build !== null) {
    const log = join(out, "control.build.out");
    const built = await runLogged("bash", ["-c", build], log, process.env);
    if (interrupted !== null) return interruptedExit("the control's build");
    if (!passed(built)) {
      say(`control: did not build (${how(built)}; ${log}): the set stops`);
      writePlants(out, plants, mutants, results);
      return 1;
    }
  }
  const log = join(out, "control.out");
  const control = await runLogged(test[0], test.slice(1), log, { ...process.env, SX_MUTANT: "" });
  if (interrupted !== null) return interruptedExit("the control");
  if (!passed(control)) {
    say(
      control.status === NOT_PLAYED
        ? `control: did not play all of itself (${how(control)}; ${log}): the set stops; run it on a tree without local changes, or leave out what was not played`
        : `control: failed (${how(control)}; ${log}): the set stops`,
    );
    writePlants(out, plants, mutants, results);
    return 1;
  }
  const edited = changedPaths(before, treeState());
  if (edited.length > 0) {
    say(`control: its build or TEST changed ${edited.join(", ")}: the set stops`);
    writePlants(out, plants, mutants, results);
    return 1;
  }
  const bound = options.each ?? Math.max(60, Math.round(3 * control.seconds));
  say(`control: passed in ${control.seconds} s; each mutant's bound ${bound} s; output in ${out}`);
  const context = { build, out, test, bound, distFrom: null };
  const counts = new Map();
  let stopped = false;
  for (const mutant of mutants) {
    const result = await runMutant(mutant, context);
    if (interrupted !== null) {
      const status = interruptedExit(mutant.name);
      if (result.left.length > 0)
        say(`not restored, the record kept in ${record}:\n${leftLines(result.left)}`);
      else say(`${mutant.name}'s files are restored`);
      distNote(context);
      return status;
    }
    counts.set(result.verdict, (counts.get(result.verdict) ?? 0) + 1);
    results.set(mutant.name, result);
    const detail = result.detail === "" ? "" : `: ${result.detail}`;
    say(
      `${mutant.name}: ${result.verdict}, ${result.seconds} s${detail} (diff ${sha256(mutant.diff)})`,
    );
    const changed = changedPaths(before, treeState()).filter(
      (path) => !result.left.some((file) => file.path === path),
    );
    if (result.left.length > 0 || changed.length > 0) {
      if (result.left.length > 0)
        say(`not restored, the record kept in ${record}:\n${leftLines(result.left)}`);
      if (changed.length > 0)
        say(`changed since the set began, by TEST or the build: ${changed.join(", ")}`);
      say("the set stops");
      stopped = true;
      break;
    }
  }
  let rebuilt = context.distFrom === null;
  if (!rebuilt && stopped) distNote(context);
  else if (!rebuilt) rebuilt = await rebuildAfter(build, out, context.distFrom);
  if (interrupted !== null) {
    const status = interruptedExit("the rebuild after the set");
    distNote(context);
    return status;
  }
  const tally = [...counts].map(([verdict, count]) => `${count} ${verdict}`).join(", ");
  const run = [...counts.values()].reduce((sum, count) => sum + count, 0);
  say(
    `${mutants.length} mutant${mutants.length === 1 ? "" : "s"}, ${run} run: ${tally || "none"}; control passed in ${control.seconds} s`,
  );
  writePlants(out, plants, mutants, results);
  return !stopped && rebuilt && counts.get("killed") === mutants.length ? 0 : 1;
}

function restoreLeftover() {
  refuseHeld();
  if (!existsSync(recordFile())) {
    say("run-mutants: no mutant is recorded as applied in this worktree");
    rmSync(record, { recursive: true, force: true });
    return 0;
  }
  const applied = JSON.parse(readFileSync(recordFile(), "utf8"));
  const left = restore(applied);
  if (left.length > 0) {
    say(
      `not restored:\n${leftLines(left)}\nonce they are settled, run --restore again, or remove ${record}`,
    );
    return 1;
  }
  say(`run-mutants: ${applied.name}'s files are restored`);
  if (applied.built) say(`dist/ holds ${applied.name}'s build: \`${applied.build}\` rebuilds it`);
  rmSync(record, { recursive: true, force: true });
  return 0;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const top = spawnSync("git", ["rev-parse", "--show-toplevel", "--absolute-git-dir"], {
    encoding: "utf8",
  });
  if (top.status !== 0) throw new Refusal("not in a Git worktree");
  const [toplevel, gitFolder] = top.stdout.trim().split("\n");
  root = toplevel;
  record = join(gitFolder, "run-mutants");
  for (const signal of SIGNALS)
    process.on(signal, () => {
      interrupted ??= signal;
      running?.stop();
    });
  if (options.restore) return restoreLeftover();
  takeRecord();
  try {
    return await runSet(options);
  } finally {
    if (!existsSync(recordFile())) rmSync(record, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  process.stderr.write(`run-mutants: ${error.message}\n`);
  process.exitCode = 2;
}

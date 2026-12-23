// What each test file of a run took in, and which files a later run could leave out because all of that is the same.
//
// A record belongs to one tree: `states`, each input's state there by its name, and `tests`, for each test file that
// passed the numbers of its inputs in `states`, a run of numbers as `[first, last]`. An input is what stands at a path
// (a file by its content and mode, a link by its text and what it leads to, a folder, or nothing), each link on the way
// to it, a folder's list of names and kinds, and what the whole job fixes: Node, cores, memory, the environment, the
// installed packages (by the files that decide them), and this recorder itself. A test file fits a tree when each of its
// inputs has the recorded state there; then the run that passed it would do the same again. One without a record always
// runs.
//
// `recorder.c` sees the inputs, in the test file's process and each child. A test file gets no record where that is not
// all: it started a program other than Node, changed the checkout, asked another machine for something, read what each
// machine has of its own, or made a call the recorder does not know; or where an input changed since the run began, so
// that its state now is not what the test saw. Not seen, and left to the daily run that leaves nothing out: the clock and
// times of files, load, chance, the processor's model, the machine's name, which of the runner's slots a test file had,
// which Node tells it, and how many of the machine's cores a job may use at that moment: our queue changes that while a
// job runs, so two looks within one job would differ; GitHub's machines, where landings run, always give all of them.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const sha = (data) => createHash("sha256").update(data).digest("hex").slice(0, 32);

/**
 * The variables that differ from job to job (the last two between the clouds that GitHub's machines stand in), or tell
 * the test runner alone something: no test file gets them.
 */
const OF_ONE_JOB =
  /^(?:GITHUB_|RUNNER_|ACTIONS_|SYSTEMD_|INPUT_|STATE_|(?:INVOCATION_ID|JOURNAL_STREAM|JOB|JOB_OUT|RECORD|TEST_RECORD|TEST_RECORD_THERE|TEST_FITS|TEST_LEAVE_OUT|TEST_INPUTS|TEST_FILE_SECONDS|TEST_FILES_AT_ONCE|TEST_IN_FLIGHT_LATE_SECONDS|HCA_CLOUD_PROVIDER|SGX_AESM_ADDR)$)/u;
/** One that says only what the runner has checked, and which a shard without a Playroom test does not set. */
const SAYS_CHECKED = "PLAYER_BUNDLE_CHECKED";

/** The environment for the test files of a run whose record counts: `env` without what differs from job to job. */
export function testEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !OF_ONE_JOB.test(name)));
}

/** Compiles the recorder with the machine's C compiler, and gives the variables that load it into a test file's process. */
export function recorderEnvironment() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "test-inputs-")));
  const library = join(folder, "recorder.so");
  const source = join(import.meta.dirname, "recorder.c");
  execFileSync("cc", ["-O2", "-shared", "-fPIC", "-o", library, source, "-ldl"], { stdio: "pipe" });
  const logs = realpathSync(mkdtempSync(join(tmpdir(), "test-inputs-log-")));
  // (its time is when the run begins: `recordOf`)
  writeFileSync(join(logs, BEGAN), "");
  return { LD_PRELOAD: library, INPUTS_TO: logs, INPUTS_ID: "new" };
}
const BEGAN = "began";

const inside = (folder, path) =>
  path === folder || path.startsWith(folder === sep ? sep : folder + sep);

/** The files that decide what an install puts in `node_modules`. */
const INSTALL = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", ".nvmrc"];
const JOB = ["job environment", "job node", "job machine", "job install", "job recorder"];

/** What the machine tells a Node process of itself as it starts, which `job machine` and `job node` stand for. */
const OF_THE_MACHINE =
  /^\/(?:proc\/(?:self|\d+)\/(?:cgroup|exe|maps|stat|statm|status|cmdline)|proc\/(?:meminfo|cpuinfo|stat|version|version_signature|loadavg|uptime)|sys\/(?:fs\/cgroup|devices\/system)(?:\/.*)?|dev\/(?:null|tty|urandom|random|pts\/\d+))$/u;
/** Anything else there, and the network a machine stands in (a link into `/run` on some): each may have its own. */
const OF_ONE_MACHINE = /^\/(?:(?:proc|sys|dev|run)(?:\/|$)|etc\/resolv\.conf$)/u;

/** What `fitting` takes to be `there` as the record has it: the machine, its environment and all outside the checkout. */
const OF_THERE = /^(?:job (?:environment|node|machine)$|(?:at|list) \/)/u;

/**
 * Reads what stands in the tree at `root` now, each input once: its state as a text. gitModes: a mode is what git and a
 * build give it on GitHub's machines, whatever this one has made of it.
 */
function treeReader(root, env, gitModes = false) {
  const contents = new Map();
  const content = (path) => {
    if (!contents.has(path)) contents.set(path, sha(readFileSync(path)));
    return contents.get(path);
  };
  const at = (path) => {
    let own;
    try {
      own = lstatSync(path);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return "nothing";
      throw error;
    }
    if (own.isSymbolicLink()) {
      const target = statSync(path, { throwIfNoEntry: false });
      const leads = target === undefined ? "nothing" : at(realpathSync(path));
      return `link ${JSON.stringify(readlinkSync(path))} to ${leads}`;
    }
    const runs = own.isDirectory() || (own.mode & 0o100) !== 0;
    const mode = gitModes ? (runs ? "755" : "644") : (own.mode & 0o7777).toString(8);
    if (own.isDirectory()) return `folder ${mode}`;
    return own.isFile() ? `file ${mode} ${content(path)}` : "neither a file nor a folder";
  };
  const kind = (item) =>
    item.isDirectory() ? "/" : item.isSymbolicLink() ? "@" : item.isFile() ? "" : "?";
  const read = {
    at,
    list: (path) =>
      sha(
        readdirSync(path, { withFileTypes: true })
          .map((item) => `${item.name}${kind(item)}`)
          .sort()
          .join("\n"),
      ),
    job: (what) =>
      ({
        node: () => `${process.version} ${statSync(process.execPath).size}`,
        // (rounded down: GitHub's machines of 16 GB have 15.3 or 15.6 GiB, and Node the same heap limit)
        machine: () =>
          `${process.arch}, ${cpus().length} cores, ${Math.floor(totalmem() / 2 ** 30)} GiB`,
        install: () => sha(INSTALL.map((name) => `${name} ${at(join(root, name))}`).join("\n")),
        // (a record that another recorder made may lack an input this one sees)
        recorder: () =>
          sha(
            [import.meta.filename, join(import.meta.dirname, "recorder.c")].map(content).join("\n"),
          ),
        environment: () =>
          sha(
            JSON.stringify(
              Object.entries(env)
                .filter(([name]) => name !== SAYS_CHECKED)
                .sort(([a], [b]) => (a < b ? -1 : 1)),
            ),
          ),
      })[what](),
  };
  const known = new Map();
  return (input) => {
    if (!known.has(input)) {
      const [, how, name] = /^(at|list|job) (.*)$/su.exec(input);
      let state;
      try {
        state = read[how](how === "job" ? name : resolve(root, name));
      } catch (error) {
        state = `unreadable ${error.code ?? error.message}`;
      }
      known.set(input, state);
    }
    return known.get(input);
  };
}

/**
 * Whether what stands at `path`, or nothing, may have come there since `began` (milliseconds): a change of a file's
 * content or mode, or of a folder's names, sets its `ctime`, also where it was changed back.
 */
function changedSince(began, input, path) {
  const time = (of) => lstatSync(of).ctimeMs;
  if (input.startsWith("list ")) return time(path) >= began;
  for (let here = path; ; here = dirname(here)) {
    let own;
    try {
      own = lstatSync(here);
    } catch {
      continue; // (the folder that would hold it, by its names)
    }
    if (here === path && own.isDirectory()) return false; // (only that it is one counts)
    if (own.ctimeMs >= began) return true;
    if (here !== path || !own.isSymbolicLink()) return false;
    const target = realpathSync(path);
    return changedSince(began, input, target);
  }
}

/**
 * Gives a path without `.` and `..`, each `..` taken from where the folder before it really stands, and the links among
 * the folders on its way; each path and folder is looked at once.
 */
function pathReader() {
  const links = new Map();
  const isLink = (path) => {
    if (!links.has(path))
      links.set(path, lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true);
    return links.get(path);
  };
  const known = new Map();
  return (path) => {
    if (known.has(path)) return known.get(path);
    let here = sep;
    const crossed = [];
    const parts = path.split(sep).filter((part) => part !== "" && part !== ".");
    for (const [index, part] of parts.entries()) {
      here = part === ".." ? dirname(realpathSync(here)) : join(here, part);
      if (index < parts.length - 1 && isLink(here)) crossed.push(here);
    }
    known.set(path, { plain: here, crossed });
    return known.get(path);
  };
}

/** The inputs one test file's logs name, or why they are not all known. */
function inputsOf(logs, { root, node, skipped, pathOf }) {
  const inputs = new Set(JOB);
  const lines = logs.flatMap(({ pid, lines: own }) => own.map((line) => [pid, line]));
  const began = new Set(lines.filter(([, line]) => line[0] === "S").map(([pid]) => pid));
  const name = lines
    .filter(([, line]) => line[0] === "S")
    .flatMap(([, line]) => line.split("\t").slice(1))
    .find((word) => word.endsWith(".test.js"));
  const unclear = (why) => ({ name, unclear: why });
  // (what the test files made themselves outside the checkout, and the links they made there, for the paths through them)
  const own = [];
  const links = [];
  const calls = [];
  for (const [, line] of lines) {
    const [, letter, error, text] = /^(.)(\d+) (.*)$/su.exec(line) ?? [];
    if (letter === undefined || letter === "?") return unclear(text ?? "a line that is none");
    if (letter === "n") return unclear(`it asked ${text}`);
    if (letter === "P" && !began.has(text))
      return unclear("a program the recorder did not see begin");
    if (letter === "S" && text.split("\t")[0] !== node)
      return unclear(`it started ${text.split("\t")[0]}`);
    if (letter === "P" || letter === "S") continue;
    const [target, path] = letter === "t" ? text.split("\t") : [undefined, text];
    if ((letter === "w" || letter === "t") && error === "0") {
      const made = pathOf(path).plain;
      if (inside(root, made)) return unclear(`it changed ${relative(root, made)} in the checkout`);
      own.push(made);
      if (target !== undefined) links.push([made, resolve(dirname(made), target)]);
    } else calls.push([letter, Number(error), path]);
  }
  const made = new Set(own);
  const isOwn = (path) => {
    for (let here = path; here !== sep; here = dirname(here)) if (made.has(here)) return true;
    return false;
  };
  const packages = join(root, "node_modules");
  const named = (path) => (inside(root, path) ? relative(root, path) || "." : path);
  const through = (text) => {
    for (let more = 0; more < 40; more += 1) {
      const { plain, crossed } = pathOf(text);
      for (const link of crossed)
        // (`/proc/self` leads each process elsewhere: what is read there is judged by its own path, below)
        if (!isOwn(link) && !inside(packages, link) && !OF_ONE_MACHINE.test(link))
          inputs.add(`at ${named(link)}`);
      const link = links.find(([own]) => plain.startsWith(own + sep));
      if (link === undefined) return plain;
      text = link[1] + plain.slice(link[0].length);
    }
    throw new Error(`${text}: a circle of links`);
  };
  for (const [letter, error, text] of calls) {
    let path;
    try {
      path = through(text);
    } catch (problem) {
      return unclear(problem.message);
    }
    // (`job node` stands for the program itself, 150 MB to read)
    if (path === node || OF_THE_MACHINE.test(path)) continue;
    if (skipped.some((folder) => inside(folder, path))) continue;
    if (OF_ONE_MACHINE.test(path)) return unclear(`it read ${path}`);
    if (isOwn(path)) continue;
    if (inside(packages, path)) {
      // (`job install` stands for it, but not for a link in it that leads into the checkout)
      const real = statSync(path, { throwIfNoEntry: false }) && realpathSync(path);
      if (!real || !inside(root, real) || inside(packages, real)) continue;
      path = real;
    }
    inputs.add(`at ${named(path)}`);
    if (letter === "l" && error === 0) inputs.add(`list ${named(path)}`);
    if (letter !== "w" && [0, 2, 20].includes(error)) {
      const there = lstatSync(path, { throwIfNoEntry: false }) !== undefined;
      if (there !== (error === 0) && (error === 0 || statSync(path, { throwIfNoEntry: false })))
        return unclear(`${path} is not as it was`);
    }
  }
  return { name, inputs };
}

/** Numbers in rising order, each run of them as `[first, last]`: a tenth of the size, as tests share their modules. */
function runsOf(numbers) {
  const runs = [];
  for (const number of numbers.sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last !== undefined && last[1] === number - 1) last[1] = number;
    else runs.push([number, number]);
  }
  return runs.map(([first, last]) => (first === last ? first : [first, last]));
}

/** The numbers of `runs`, each below `count`; undefined where they are none or not in rising order. */
function numbersOf(runs, count) {
  const numbers = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (Array.isArray(run) && run.length !== 2) return undefined;
    const [first, last] = Array.isArray(run) ? run : [run, run];
    if (![first, last].every(Number.isInteger) || last < first || first <= (numbers.at(-1) ?? -1))
      return undefined;
    if (last >= count) return undefined;
    for (let number = first; number <= last; number += 1) numbers.push(number);
  }
  return numbers.length > 0 ? numbers : undefined;
}

/**
 * The record of the run whose logs lie in `folder` (`recorderEnvironment`), for the test files `passed` names, in the tree
 * at `root`, and why each other test file has none (`unclear`, by name).
 */
export function recordOf(folder, passed, { root = process.cwd(), env = process.env } = {}) {
  root = realpathSync(root);
  const began = lstatSync(join(folder, BEGAN)).ctimeMs;
  const text = new TextDecoder("utf-8", { fatal: true });
  const byTest = new Map();
  const [states, tests, unclear] = [[], {}, {}];
  for (const file of readdirSync(folder)) {
    if (file === BEGAN) continue;
    const [id, pid] = file.split(".");
    let lines;
    try {
      lines = text
        .decode(readFileSync(join(folder, file)))
        .split("\n")
        .filter(Boolean);
    } catch {
      lines = ["?0 a path that is no text"];
    }
    if (!byTest.has(id)) byTest.set(id, []);
    byTest.get(id).push({ pid, lines });
  }
  const given = {
    root,
    node: realpathSync(process.execPath),
    pathOf: pathReader(),
    // (Node's own cache of compiled modules, each checked against the module's source, which it reads)
    skipped: [env.NODE_COMPILE_CACHE].filter(Boolean).map((path) => resolve(root, path)),
  };
  const stateOf = treeReader(root, env);
  const numbers = new Map();
  const changed = new Map();
  const isChanged = (input) => {
    if (input.startsWith("job ")) return false;
    if (!changed.has(input))
      changed.set(
        input,
        changedSince(began, input, resolve(root, input.slice(input.indexOf(" ") + 1))),
      );
    return changed.get(input);
  };
  for (const logs of byTest.values()) {
    const { name, inputs, unclear: why } = inputsOf(logs, given);
    if (name === undefined) continue; // (no test file's)
    const test = relative(join(root, "dist/tests"), resolve(root, name));
    if (!passed.has(test)) continue;
    const other = [...(inputs ?? [])].find(
      (input) => stateOf(input).startsWith("unreadable") || isChanged(input),
    );
    if (why !== undefined || other !== undefined) {
      unclear[test] = why ?? `${other} changed during the run`;
      continue;
    }
    tests[test] = runsOf(
      [...inputs].map((input) => {
        if (!numbers.has(input)) numbers.set(input, states.push([input, stateOf(input)]) - 1);
        return numbers.get(input);
      }),
    );
  }
  for (const test of passed)
    if (!(test in tests) && !(test in unclear)) unclear[test] = "no log of it";
  return { states, tests, unclear };
}

/**
 * `record`, and what `earlier` holds of the test files `left` out of the run it is of, each of which `earlier` fits in
 * that tree; one with an input that `record` has in another state is not taken along.
 */
export function carried(record, earlier, left) {
  const states = [...record.states];
  const tests = { ...record.tests };
  const at = new Map(states.map(([input], number) => [input, number]));
  for (const file of left) {
    const own = (numbersOf(earlier.tests[file], earlier.states.length) ?? []).map(
      (number) => earlier.states[number],
    );
    if (own.some(([input, state]) => at.has(input) && states[at.get(input)][1] !== state)) continue;
    tests[file] = runsOf(
      own.map(([input, state]) => {
        if (!at.has(input)) at.set(input, states.push([input, state]) - 1);
        return at.get(input);
      }),
    );
  }
  return { ...record, states, tests };
}

/**
 * The test files among `files` that `record` fits in the tree at `root`, for each other recorded one a changed input
 * (`changed`), and what the whole job fixes that differs, so that none fits (`shared`: a text, or null).
 *
 * there: the record is of GitHub's jobs, and this machine asks which files such a job would leave out in this tree. Then
 * only what the tree itself holds is compared. A file that fits passed there, whether or not it would pass here.
 */
export function fitting(
  record,
  files,
  { root = process.cwd(), env = process.env, there = false } = {},
) {
  const stateOf = treeReader(realpathSync(root), env, there);
  const same = record.states.map(
    ([input, state]) => (there && OF_THERE.test(input)) || stateOf(input) === state,
  );
  const names = record.states.map(([input]) => input);
  const shared = record.states
    .filter(([input], number) => input.startsWith("job ") && !same[number])
    .map(([input, state]) => `${input} (${state}, now ${stateOf(input)})`);
  const [fits, changed] = [[], {}];
  for (const file of files) {
    if (record.tests[file] === undefined) continue;
    const numbers = numbersOf(record.tests[file], names.length);
    const own = new Set((numbers ?? []).map((number) => names[number]));
    // (each names at least what the job fixes and the test file itself, or it is no record)
    const other = [...JOB, `at dist/tests/${file}`].some((input) => !own.has(input))
      ? "its record is not whole"
      : names[numbers.find((number) => !same[number])];
    if (other === undefined) fits.push(file);
    else changed[file] = other;
  }
  return { fits, changed, shared: shared.join(", ") || null };
}

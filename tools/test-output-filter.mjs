import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { stalePlayerBundle } from "./test-runner/stale-player-bundle.mjs";
import { staleCompiledTests } from "./test-runner/stale-compiled-tests.mjs";
import {
  asks,
  focusedRunEnvironment,
  focusedRunFor,
  waitOptions,
} from "./test-runner/focused-run-route.mjs";
import { earlierJob, keepPending, leftJob, pendingLine } from "./test-runner/queue-pending.mjs";
import { filesOf, testPathArguments } from "./test-runner/test-arguments.mjs";
import { TEST_LIMIT_MS } from "./test-runner/test-in-flight.mjs";
import { filesAtOnce } from "./test-runner/test-files-at-once.mjs";
import { filesNaming, filesToAdd, namingWords } from "./test-runner/test-naming.mjs";
import { listedSwitch } from "./test-runner/listed-outcomes.mjs";
import { fitting, testEnvironment } from "./test-runner/inputs/record.mjs";
import {
  EVEN,
  leftOutTestFiles,
  refusalEntries,
  shardFiles,
  shardOption,
  suiteTestFiles,
} from "./test-runner/test-shards.mjs";

// oxlint-disable-next-line no-control-regex -- EVIDENCE: fixture: the pattern matches the ESC character that starts an ANSI escape sequence.
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const DATA_URL = /\b(data:[\w.!~*%;/?:@&=+$#-]*,)[\w.!~*%;/?:@&=+$,#-]+/giu;
// A frame's line and column bound its URL even when the encoded body contains parentheses or quotes.
const DATA_URL_FRAME = /\b(data:[^,\s]*,)\S+(?=:\d+:\d+\b)/iu;
// A diagnostic (`ℹ`) line of over `LONG_DIAGNOSTIC_BYTES` keeps its first `CUT_HEAD_BYTES`: the bound lies between the
// longest summary line the suite prints and the dumps it also prints. A failing run writes the cut lines whole to a
// file it names at its end, since they are a passing test's dumps as often as a failing one's: in a queue job, under
// `$SX_OUT`, which the queue copies back, else under the temporary folder; `--full-output` cuts none.
const LONG_DIAGNOSTIC_BYTES = 2000;
const CUT_HEAD_BYTES = 200;
const cutLines = [];

/** The held lists' whole files by what holds them (#7288), as `R refused, D differs`. */
function heldWhole() {
  const whole = (refusalEntries("tests") ?? []).filter(({ test }) => test === "*");
  const differs = whole.filter(({ kind }) => kind === "differs").length;
  return `${whole.length - differs} refused, ${differs} differs`;
}

function elideDataUrls(line, pattern) {
  return line.replace(pattern, (url, prefix, offset) => {
    if (line[offset + url.length] === "…") return url;
    const length = url.length.toLocaleString("en-US");
    const shortened = `${prefix}… (${length} characters)`;
    return shortened.length < url.length ? shortened : url;
  });
}

function cutDiagnostic(line) {
  const plain = line.replace(ANSI_ESCAPE_PATTERN, "");
  const ending = /\r?\n$/u.exec(plain)?.[0] ?? "";
  const bytes = Buffer.from(plain.slice(0, plain.length - ending.length));
  if (bytes.length <= LONG_DIAGNOSTIC_BYTES) return line;
  cutLines.push(ending === "" ? `${line}\n` : line);
  // (`stream` holds back a character the cut splits instead of decoding it as U+FFFD)
  const head = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    bytes.subarray(0, CUT_HEAD_BYTES),
    { stream: true },
  );
  const cut = (bytes.length - Buffer.byteLength(head)).toLocaleString("en-US");
  return `${head}… (test-output-filter: ${cut} bytes cut; whole in a file a failing run names, or with --full-output)${ending || "\n"}`;
}

async function refuse(text) {
  // Exiting at once could cut off diagnostics that a pipe has not taken yet.
  await new Promise((resolve) => process.stderr.write(text, resolve));
  process.exit(1);
}

const usage =
  "test-output-filter: this tool runs the tests itself and takes no standard input, so do not pipe into it.\n" +
  "Usage: node tools/test-output-filter.mjs [--full-output] [--local] [--shard=i/N[:even] | [--naming word ...] test file ...]\n" +
  "On the LXC a run of more than 5 test files, a folder or the suite goes to focused-run, --local or not; --local keeps a\n" +
  "smaller run here, as without it.\n" +
  "Outside a queue job, a named compiled test file older than its TypeScript source is refused; `pnpm run build:focused` builds it.\n";
// (else Node would take it, naming no test file, and run the whole suite)
if (process.argv.slice(2).some((argument) => argument === "--help" || argument === "-h")) {
  await new Promise((resolve) => process.stdout.write(usage, resolve));
  process.exit(0);
}
// Set for a run this filter hands to focused-run, whose refusal of piped data this filter says; a name with
// focused-run's own prefix, which it counts as a plain shell's, so that the queue still takes the run.
const SAYS_REFUSAL = "FOCUSED_RUN_FROM_TEST_FILTER";

// The filter runs tests and never filters its standard input, so data piped in, most likely another command's output,
// would be ignored while the tests ran, without arguments the whole suite. Only data counts: a GitHub Actions step's
// standard input is a pipe that ends at once, and one from ssh or from a parent's default `spawn` can stay open without
// data.
function standardInput() {
  try {
    const stats = fstatSync(0);
    if (stats.isFile()) return stats.size > 0 ? "data" : "none";
    return stats.isFIFO() || stats.isSocket() ? "stream" : "none";
  } catch {
    // Standard input is closed.
    return "none";
  }
}
const input = standardInput();
if (input === "data") await refuse(usage);

const arguments_ = process.argv.slice(2);
// `TEST_FULL_OUTPUT=1` asks the same as `--full-output`: `pnpm run check:full-output` sets it for every test run of the
// stages it shares with `pnpm run check`.
let fullOutput = process.env.TEST_FULL_OUTPUT === "1";
// (`--local`: kept for the callers that give it; a larger run goes through focused-run all the same,
// `tools/test-runner/focused-run-route.mjs`)
let local = false;
while (arguments_[0] === "--full-output" || arguments_[0] === "--local") {
  if (arguments_.shift() === "--local") local = true;
  else fullOutput = true;
}
// (what a run through focused-run gets: --full-output, also from TEST_FULL_OUTPUT, and the rest without --local)
const passedOn = [...(fullOutput ? ["--full-output"] : []), ...arguments_];
// (`TEASESCRIPT_LISTED=plain`, `tests/helpers/core-refusals.ts`: the full suite also runs the list's whole files, and
// named files get the listed tests' outcome lines; a refused switch ends the run before any file is chosen)
let plainListed = false;
try {
  plainListed = listedSwitch(process.env, arguments_);
} catch (error) {
  await refuse(`test-output-filter: ${error.message}.\n`);
}
// (`--naming word ...`: also every test file whose source names a word, `tools/test-runner/test-naming.mjs`)
let naming = null;
if (arguments_[0] === "--naming") {
  try {
    const { words, rest } = namingWords(arguments_.slice(1));
    if (rest.some((argument) => argument.startsWith("--shard")))
      throw new Error(
        "--naming does not run with --shard, which runs the full suite's shard alone",
      );
    naming = filesNaming(words);
    arguments_.splice(0, arguments_.length, ...rest);
  } catch (error) {
    await refuse(`test-output-filter: ${error.message}.\n${usage}`);
  }
}
// (`--shard=i/N`: the full suite's shard i of N, as CI's test jobs run it, `tools/test-runner/test-shards.mjs`)
let shard = null;
if (arguments_.some((argument) => argument.startsWith("--shard"))) {
  if (arguments_.length > 1)
    await refuse(
      "test-output-filter: --shard=i/N divides the full suite, alone; to divide the files you name, give --test-shard=i/N before them.\n",
    );
  try {
    shard = shardOption(arguments_[0]);
  } catch (error) {
    await refuse(`test-output-filter: ${error.message}.\n${usage}`);
  }
  arguments_.shift();
}
// (without `TEST_FULL_OUTPUT`: a test that runs this filter itself chooses its own output)
// (nor the listed run's own variables, which a listed body's child processes inherit: `watched` in the held list)
// (nor the earlier run's record, by which this filter alone leaves files out)
const {
  TEST_FULL_OUTPUT: _,
  [SAYS_REFUSAL]: _says,
  PLAYER_BUNDLE_CHECKED: _checked,
  TEASESCRIPT_LISTED_SINK: _sink,
  TEASESCRIPT_LISTED_IDS: _ids,
  TEST_RECORD: _record,
  TEST_RECORD_THERE: _there,
  TEST_FITS: _fits,
  TEST_LEAVE_OUT: _leave,
  ...environment
} = process.env;
// (#1072 R21, R28: every test process imports the retained-state instrument's preload, which installs it in the
// `tests/type-core/` files of the frozen subset, or in every one with
// `RETAINED_FREEZE=all`; `tests/type-core-production/` runs the subset's pinning suites again without it)
const instrument = join(
  import.meta.dirname,
  "..",
  "dist",
  "tests",
  "helpers",
  "retained-instrument-preload.js",
);
// (each test file's process keeps one V8 helper thread, not one per CPU: with a file per core the helpers would
// otherwise leave more threads runnable than the cores the run may use)
environment.NODE_OPTIONS = [environment.NODE_OPTIONS, "--v8-pool-size=1"].filter(Boolean).join(" ");
if (existsSync(instrument))
  environment.NODE_OPTIONS = [
    environment.NODE_OPTIONS,
    `--import=${pathToFileURL(instrument).href}`,
  ]
    .filter(Boolean)
    .join(" ");
// (`TEASESCRIPT_LISTED=refusals`: every test process loads the held list's wrapper first, so that it sees a refusal
// at its file's load too, #7288)
if (plainListed === "refusals")
  environment.NODE_OPTIONS = [
    environment.NODE_OPTIONS,
    `--import=${pathToFileURL(join(import.meta.dirname, "..", "dist", "tests", "helpers", "core-refusals.js")).href}`,
  ]
    .filter(Boolean)
    .join(" ");
const fullSuite = arguments_.length === 0 && naming === null;
let testFiles = arguments_;
// (said after the run where the shard given holds no test file; its exit stays 0, as an automatic split may leave one
// empty: `shardFiles` shares by seconds, and `sx-job submit --shards N` gives Node's own `--test-shard` over any files)
let emptyShard = null;
const emptyShardOf = (given, files) =>
  `shard ${given} is empty: it holds none of the ${files} test file${files === 1 ? "" : "s"}, and NO TEST RAN`;
if (fullSuite) {
  const whole = leftOutTestFiles("dist/tests", ".test.js");
  const files = [...suiteTestFiles("dist/tests", ".test.js"), ...(plainListed ? whole : [])].sort();
  // (the shards divide the whole suite, whatever is left out of it: each file has one shard, which alone decides on it)
  let own = shardFiles(files, shard?.index ?? 1, shard?.count ?? 1, shard?.even ? EVEN : undefined);
  if (shard !== null && own.length === 0)
    emptyShard = `${emptyShardOf(`${shard.index}/${shard.count}`, files.length)}; give --shard=i/N with a smaller N`;
  // (`TEST_FITS` takes which of the suite's files the earlier run's record `TEST_RECORD` fits here, by the environment
  // they get, and which of this shard's are left out for it: with `TEST_LEAVE_OUT=1` those that fit, else none. With
  // `TEST_RECORD_THERE=1` those that a job on GitHub would leave out. All run where the two cannot be compared)
  if (process.env.TEST_RECORD !== undefined && process.env.TEST_FITS !== undefined)
    try {
      const record = JSON.parse(readFileSync(process.env.TEST_RECORD, "utf8"));
      const { fits, changed, shared } = fitting(record, files, {
        env: testEnvironment(environment),
        there: process.env.TEST_RECORD_THERE === "1",
      });
      const fit = new Set(process.env.TEST_LEAVE_OUT === "1" ? fits : []);
      const left = own.filter((file) => fit.has(file));
      writeFileSync(
        process.env.TEST_FITS,
        JSON.stringify({ run: record.run, of: files.length, fits, changed, shared, left }),
      );
      console.log(
        `ℹ ${fits.length} of ${files.length} test files passed before with the same inputs, by the record of run ${record.run}; ` +
          `left out: ${left.length} of this shard's ${own.length}` +
          (shared === null ? "" : `; none can fit, as this differs for all: ${shared}`),
      );
      own = own.filter((file) => !fit.has(file));
    } catch (error) {
      console.error(`test-output-filter: the earlier record is not compared: ${error.message}`);
    }
  testFiles = own.map((file) => join("dist/tests", file));
  if (whole.length > 0)
    console.log(
      `${plainListed ? "runs" : "left out"} ${whole.length} test files held whole (${heldWhole()}; tests/helpers/core-refusals.ts, #5692)`,
    );
}

// (a path that matches no file is refused before any test runs: `tools/test-runner/test-arguments.mjs`)
let paths = [];
try {
  paths = testPathArguments(arguments_);
} catch (error) {
  await refuse(`test-output-filter: ${error.message}.\n${usage}`);
}
const matches = paths.map(filesOf);
const unmatched = paths.filter((_, index) => matches[index].length === 0);
if (unmatched.length > 0) {
  await refuse(
    unmatched.map((path) => `test-output-filter: no test file matches '${path}'.\n`).join(""),
  );
}
// The arguments stay as given, so Node reads them as it would without `--naming`; the selected files they do not
// already match go after them, where Node reads them as paths.
let added = [];
if (naming !== null) {
  try {
    added = filesToAdd(paths, matches.flat(), naming.files);
    testFiles = [...arguments_, ...added];
  } catch (error) {
    await refuse(`test-output-filter: ${error.message}.\n${usage}`);
  }
  for (const [word, count] of naming.counts)
    process.stdout.write(`ℹ test-output-filter: test files naming ${word}: ${count}\n`);
}
// (what a run here would run, as `focused-run-route.mjs` counts it)
const named = new Set([...matches.flat(), ...added]);
// (Node gives file k of its sorted files to shard k mod N, so a shard past the files' number gets none; it reads the last
// `--test-shard` given)
const nodeShard = [...arguments_.join("\n").matchAll(/^--test[-_]shard[=\n](\d+)\/(\d+)$/gmu)].at(
  -1,
);
if (nodeShard !== undefined && named.size > 0 && Number(nodeShard[1]) > named.size)
  emptyShard = `${emptyShardOf(`${nodeShard[1]}/${nodeShard[2]}`, named.size)}; give --test-shard=i/N with N at most ${named.size}`;
// (an option alone names no test file: Node then finds every one in the checkout, a run of the whole suite)
const unnamed = !fullSuite && named.size === 0;
const route = focusedRunFor(process.env, { whole: fullSuite || unnamed, paths: [...named] });
let focusedRun;
let focusedRunEnv;
if (route !== undefined) {
  const run = unnamed
    ? "a run that names no test file"
    : !fullSuite
      ? `a run of ${named.size} test paths`
      : shard === null
        ? "the suite"
        : "a shard";
  const given = focusedRunEnvironment(process.env, process.cwd());
  if (given.problem !== undefined)
    await refuse(
      `test-output-filter: ${run} goes through focused-run on the LXC, and cannot: ${given.problem}; run \`node tools/test-output-filter.mjs …\` itself, not through pnpm\n`,
    );
  focusedRun = route;
  focusedRunEnv = { ...given.env, [SAYS_REFUSAL]: "1" };
  process.stdout.write(
    `ℹ test-output-filter: ${run} goes to focused-run, which says where it runs${local ? " (--local keeps only up to 5 test files here)" : ""}\n`,
  );
}
// (a run whose job an earlier run left pending checks that job first, and queues none beside it while it runs)
const pendingKey = JSON.stringify(passedOn);
const earlier = focusedRun === undefined ? undefined : earlierJob(process.cwd(), pendingKey);
if (earlier?.problem !== undefined)
  await refuse(`test-output-filter: ${earlier.problem}; nothing queued\n`);
if (earlier?.ended !== undefined) {
  try {
    keepPending(process.cwd(), pendingKey, undefined);
  } catch {
    // (still kept, the ended job is found ended again by the next run)
  }
  process.stdout.write(
    `ℹ test-output-filter: queue job ${earlier.job}, which an earlier run of this left pending, has ended (${earlier.ended}): \`sx-job wait ${earlier.job}\` gives its result; this run queues a new one\n`,
  );
} else if (earlier !== undefined) {
  await new Promise((resolve) => process.stdout.write(pendingLine(earlier.job), resolve));
  process.exit(3);
}
// (not in a queue job, whose tree is built for its own commit or patch, but checked out with newer times than that build)
const staleTests =
  focusedRun === undefined && !fullSuite && !asks(process.env.SX_JOB)
    ? staleCompiledTests([...matches.flat(), ...added])
    : null;
if (staleTests !== null) await refuse(staleTests);
// (before any test file starts, so that a stale bundle fails the run once, not in each file that loads a Playroom module)
const staleBundle =
  focusedRun === undefined
    ? await stalePlayerBundle(fullSuite ? testFiles : [...matches.flat(), ...added])
    : undefined;
if (staleBundle) await refuse(`test-output-filter: ${staleBundle.message}\n`);
// (a named file that `tests/helpers/core-refusals.ts` holds whole fails here until its issue lands, #6187)
if (focusedRun === undefined && !fullSuite) {
  const held = new Map();
  try {
    for (const { file, test, issue, list } of refusalEntries("tests") ?? [])
      if (test === "*") held.set(file, { issue, list });
  } catch (error) {
    await refuse(`test-output-filter: ${error.message}.\n`);
  }
  for (const path of named) {
    const { issue, list } =
      held.get(
        `tests/${relative("dist/tests", path).split(sep).join("/")}`.replace(/\.js$/u, ".ts"),
      ) ?? {};
    if (issue !== undefined)
      process.stdout.write(
        `ℹ test-output-filter: ${path} is held whole under #${issue} by ${list}: the suite leaves it out, and it fails here until #${issue} lands\n`,
      );
  }
}

// Node's command line sorts the files it runs, so the full suite goes through a runner that keeps the costly files
// first: started late, one of them would run alone at the end.
// A test or hook that waits past `TEST_LIMIT_MS` fails (`test-in-flight.mjs`), also for named files, where a `--test-timeout` given to the
// filter replaces the limit. Beside the spec reporter, `test-in-flight.mjs` names on
// standard error a stall that limit does not end.
// Compact output of named files ends with one line per file and its tests' counts, the passing tests it leaves out among
// them; a file that failed outside its tests (it threw while loading, or its process ended non-zero) says so beside
// them. A file that ran no test (a suite alone is none) fails the run, unless the tests may be selected (a name or
// skip pattern, or `--test-only`, in any spelling Node takes, as an argument or anywhere in `NODE_OPTIONS`): then its
// line says the selection matched no test in it. A selection's spelling given as another option's value, or joined by
// a stray `"` or `\` in `NODE_OPTIONS`, reads as a selection too. A selection the filter does not read (from
// `--config-file`, from an `--env-file` given after the filter, or `--experimental-test-tag-filter`) fails the run; one
// in the environment must be in the filter's own. The per-file counts, and with them this check, need Node's default
// process isolation (under `--test-isolation=none` a passing test counts as none), and a watch run is not checked per
// cycle. There `test-file-counts.mjs` counts, and names a test in flight in that reporter's place.
const countsFolder =
  fullSuite || fullOutput || focusedRun !== undefined
    ? null
    : mkdtempSync(join(tmpdir(), "test-file-counts-"));
const countsFile = countsFolder === null ? null : join(countsFolder, "counts.json");
// (the arguments are tokens. `NODE_OPTIONS` selects when it names a selection anywhere once every `"` and `\` is
// removed: Node only ever removes those two characters when it reads it, and no selection's name holds either, so any
// selection Node applies stands whole in what is left. A selection's spelling inside another option's value, or one
// that a stray `"` or `\` joins, then reads as one too, which only spares that file the failure)
const selection = /--test[-_](?:(?:name|skip)[-_]pattern|only)/u;
const selected =
  arguments_.some((option) => new RegExp(`^${selection.source}(?:=|$)`, "u").test(option)) ||
  selection.test((process.env.NODE_OPTIONS ?? "").replaceAll(/["\\]/gu, ""));
// The folder is removed when the run ends or the filter exits. The filter installs no signal handler, so a signal that
// ends it leaves the folder in the system's temporary directory, where no run reads it: one counts file, empty until
// the run ends, then one JSON entry per named file: its absolute path and five counts.
const removeCounts = () => countsFolder && rmSync(countsFolder, { recursive: true, force: true });
if (countsFolder !== null) process.once("exit", removeCounts);
const nodeArguments = fullSuite
  ? [join(import.meta.dirname, "test-runner/run-test-files.mjs"), ...testFiles]
  : [
      "--test",
      // (a listed run's spec output shows a whole-file entry's expected failure as such, `listed-spec.mjs`)
      `--test-reporter=${plainListed ? join(import.meta.dirname, "test-runner/listed-spec.mjs") : "spec"}`,
      "--test-reporter-destination=stdout",
      ...(countsFile === null
        ? [
            `--test-reporter=${join(import.meta.dirname, "test-runner/test-in-flight.mjs")}`,
            "--test-reporter-destination=stderr",
          ]
        : [
            `--test-reporter=${join(import.meta.dirname, "test-runner/test-file-counts.mjs")}`,
            `--test-reporter-destination=${countsFile}`,
          ]),
      ...(plainListed
        ? [
            `--test-reporter=${join(import.meta.dirname, "test-runner/listed-outcomes.mjs")}`,
            "--test-reporter-destination=stdout",
          ]
        : []),
      `--test-timeout=${TEST_LIMIT_MS}`,
      `--test-concurrency=${filesAtOnce({ limitMib: null })}`,
      ...testFiles,
    ];
// (the Playroom loader compares the bundle with the whole checkout, once in each test file's process, unless this run
// has: `tests/helpers/player-modules.ts`)
if (staleBundle === null)
  environment.PLAYER_BUNDLE_CHECKED = realpathSync(join(import.meta.dirname, ".."));
// (the suite of a queue job's own tree names its files in the job's results, `test-runner/run-test-files.mjs`; one that
// a test runs, in a folder of its own, does not)
const { SX_OUT, SX_CHECKOUT, SX_TREE } = process.env;
const ownTree = [SX_CHECKOUT, SX_TREE].some(
  (tree) => tree && existsSync(tree) && realpathSync(tree) === realpathSync(process.cwd()),
);
if (fullSuite && SX_OUT && ownTree)
  environment.TEST_FILES_NAMED = join(
    SX_OUT,
    `test-files${shard === null ? "" : `-${shard.index}-of-${shard.count}`}.txt`,
  );
// (focused-run runs this filter again, which compacts its own output; a pipe on standard input reaches it through this
// one, below)
const compact = !fullOutput && focusedRun === undefined;
// (a survey carries the type-core files of the checkout it ran in, for its count: `tools/retained-survey.mjs`)
const { RETAINED_SURVEY } = process.env;
if (RETAINED_SURVEY && focusedRun === undefined) {
  const suite = suiteTestFiles("tests", ".test.ts").filter((path) => path.startsWith("type-core/"));
  mkdirSync(RETAINED_SURVEY, { recursive: true });
  writeFileSync(join(RETAINED_SURVEY, "suite.json"), `${JSON.stringify({ suite })}\n`);
}
const child =
  focusedRun === undefined
    ? spawn(process.execPath, nodeArguments, {
        env: environment,
        stdio: compact ? ["inherit", "pipe", "inherit"] : "inherit",
      })
    : spawn(
        focusedRun,
        [...waitOptions(process.env), process.execPath, import.meta.filename, ...passedOn],
        { env: focusedRunEnv, stdio: [input === "stream" ? "pipe" : "ignore", "inherit", "pipe"] },
      );
// (focused-run's standard error relayed, its end kept: where it exits 3, it names the job it left there)
let focusedRunTail = "";
child.stderr?.setEncoding("utf8").on("data", (chunk) => {
  process.stderr.write(chunk);
  focusedRunTail = (focusedRunTail + chunk).slice(-8192);
});

// Data can arrive on a pipe at any time, so it also stops a run that has started: both runners cancel on SIGTERM and
// stop the files' processes (Windows ends one at once on any signal, before it can cancel: there the tree is ended).
// A run through focused-run gets the data too, as this filter run there stops its own run, which focused-run's end
// leaves going (a queue job focused-run cancels); its exit status is focused-run's, a signal's end there 128 + N.
let refused = false;
if (input === "stream") {
  process.stdin.once("data", (data) => {
    refused = true;
    process.exitCode = 1;
    if (process.env[SAYS_REFUSAL] !== "1") process.stderr.write(usage);
    if (child.stdin !== null) child.stdin.end(data);
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  });
  // Neither a read error nor a pipe that stays open keeps the filter from ending with its tests.
  process.stdin.on("error", () => {}).unref();
  // (focused-run's run may have ended and closed the pipe)
  child.stdin?.on("error", () => {});
}

let pending = "";
let inFailureDetails = false;
function writeCompactLine(line) {
  const plain = line.replace(ANSI_ESCAPE_PATTERN, "").trimStart();
  if (/^✔(?:\s|$)/u.test(plain)) return;
  if (plain.trimEnd() === "✖ failing tests:") inFailureDetails = true;
  const isFailure = inFailureDetails || /^✖(?:\s|$)/u.test(plain);
  if (!isFailure && plain.startsWith("ℹ ")) {
    process.stdout.write(cutDiagnostic(line));
    return;
  }
  const pattern = plain.startsWith("at ") ? DATA_URL_FRAME : DATA_URL;
  process.stdout.write(isFailure ? elideDataUrls(line, pattern) : line);
}

if (compact) {
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (refused) return;
    pending += chunk;

    let newline;
    while ((newline = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, newline + 1);
      pending = pending.slice(newline + 1);
      writeCompactLine(line);
    }
  });

  child.stdout.on("end", () => {
    if (!refused && pending.length > 0) writeCompactLine(pending);
  });
}

child.on("error", (error) => {
  console.error(`Unable to start ${focusedRun ?? "Node tests"}: ${error.message}`);
  process.exitCode = 1;
});

/**
 * Each file's counts line, `ℹ <file>: N passed[, N failed][, N cancelled][, N skipped][, N todo][; the file failed
 * outside any test][; <why it ran no test>]`, or why there are none; and whether a file ran no test without a selection
 * to explain it.
 */
function fileCounts() {
  let counts;
  try {
    counts = JSON.parse(readFileSync(countsFile, "utf8"));
  } catch (error) {
    return {
      lines: `ℹ test-output-filter: no counts per file: ${error.message}\n`,
      ranNothing: false,
      files: "unknown",
    };
  }
  let ranNothing = false;
  const lines = Object.entries(counts)
    .map(([file, { passed, failed, cancelled, skipped, todo, fileFailed }]) => {
      const others = Object.entries({ failed, cancelled, skipped, todo })
        .filter(([, count]) => count > 0)
        .map(([word, count]) => `, ${count} ${word}`)
        .join("");
      const own = fileFailed ? "; the file failed outside any test" : "";
      let none = "";
      // (a file that failed outside its tests already fails the run, and says so)
      if (passed + failed + cancelled + skipped + todo === 0 && !fileFailed) {
        if (selected) none = "; the selection matched no test in it";
        else {
          ranNothing = true;
          none = "; it ran no test, which fails the run";
        }
      }
      return `ℹ ${relative(process.cwd(), file)}: ${passed} passed${others}${own}${none}\n`;
    })
    .join("");
  return { lines, ranNothing, files: Object.keys(counts).length };
}

child.on("close", (code, signal) => {
  let ranNothing = false;
  let countLines = "";
  if (countsFolder !== null) {
    if (!refused && signal === null) {
      const counts = fileCounts();
      countLines = counts.lines;
      if (naming !== null) countLines += `ℹ test-output-filter: test files run: ${counts.files}\n`;
      ranNothing = counts.ranNothing;
    }
    removeCounts();
  }
  if (refused) return;
  if (signal !== null) {
    process.kill(process.pid, signal);
    return;
  }
  // (a run through focused-run has the filter there say so)
  if (emptyShard !== null && focusedRun === undefined)
    countLines += `ℹ test-output-filter: ${emptyShard}\n`;
  process.exitCode = code === 0 && ranNothing ? 1 : (code ?? 1);
  const left = focusedRun !== undefined && code === 3 ? leftJob(focusedRunTail) : undefined;
  if (left !== undefined) {
    try {
      keepPending(process.cwd(), pendingKey, left);
    } catch (error) {
      process.stdout.write(
        `ℹ test-output-filter: queue job ${left} is not kept for a rerun to check (${error.message}): a rerun queues another\n`,
      );
    }
    process.stdout.write(pendingLine(left));
  }
  if (process.exitCode !== 0 && cutLines.length > 0) {
    const out = process.env.SX_OUT;
    const file = join(
      mkdtempSync(join(out || tmpdir(), "test-output-filter-cut-")),
      "cut-lines.txt",
    );
    writeFileSync(file, cutLines.join(""));
    const named = out
      ? `the job's out/${relative(out, file)} (sx-job log ${process.env.SX_JOB} --file ${relative(out, file)}, its last 50 lines)`
      : file;
    process.stdout.write(
      `ℹ test-output-filter: the run failed; the lines it cut are whole in ${named}\n`,
    );
  }
  if (countLines !== "") process.stdout.write(countLines);
});

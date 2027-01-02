#!/usr/bin/env node
// Compiles one TeaseScript source, or a project of several files, with this checkout's build and prints its
// diagnostics. A folder is a project of every .tease file in it and its subfolders, at its path from that folder;
// several files are a project of those files, at their paths from the deepest folder that holds them all. A project
// runs from its main.tease, so files without one give TSC009; to compile files each on its own, give one per call, or
// each as a case of --route's case file. A project's diagnostics and runtime failures name their file by its path (a
// runtime warning names none: the runtime gives it no file). With --run it also plays the script as a page does: as
// generated code (`generateJavaScript`, `loadBuild`, `createFreshGeneratedSession`); a form the generator or the build
// load does not admit yet is named, and the script is not run. Default reading time is zero, and the
// script's clock moves forward to the next moment something is due (a `wait`, an authored reading time, a timer), one
// moment at a time, so a timer's button or ask appears at its own time.
// The run stops when the script ends, fails, waits for the player (an answer, a button, also a timed button), after
// 10,000 clock moves, or when it has run 2 s without stopping: generated code counts no steps (ADR 0027 §2), so a busy
// loop runs on, and what the script said since it last stopped is not shown, as a page shows nothing of it.
// It also stops where a play waits for its media, which no host loads, unless --media-loaded reports each running
// media item loaded, 10 s long, before anything else, then its progress on by each clock move while it runs, at most 1 s
// a move and never past its end, through the session's host interface (`reportMediaLoad`, `observeTime`), as #5783's
// copied driver did; a report the session refuses ends the run and is named in its summary.
// --clock gives the run a wall clock, a UTC date and time such as 2026-10-04T18:30:00Z (seconds and milliseconds are
// optional), which moves with the script's clock; without one, reading the current time fails with TSR064. --zone gives
// the player's IANA time zone, such as Europe/Amsterdam, instead of UTC. Dates and times keep their locale-neutral text.
// --player-profile gives the player's profile: a JSON file with the person fields a host gives, such as
// {"firstName": "Alex", "gender": "male", "petNames": ["puppy", "pet"]}; without one, playerProfile has no fields, so
// reading one fails with TSR017.
// --route compiles each case with the candidate route in each of its four held modes, and
// prints one JSON line per case (the fields: `probe-route.mjs`'s header): one source or project as above, its lone
// source as main.tease, or each case of a case file (--cases), with the package images and host functions it names
// (a domain input's host functions too). With --run it plays
// each plan as above, saved and continued from its save at every wait, over each input of a domain file (--domain), an
// ask, a button, a capture, a lock's step or dialog or a file store taking the input's next answer, and a permanent
// button pressed by one (`probe-route.mjs`' header gives both forms); with --at, each
// mode's answer also gives the items the analysis gives at that place, their `tested` and `proved` marks and the route
// query's answer for each kind, and a case with compile errors or warnings elsewhere writes an `elsewhere:` line to
// standard error.
// --every-path plays each input of --route --run once per build of the generated code (release, and its debug form)
// and continuation at every wait (restore from the run's own save, as without it; live; fork), each run naming its
// build and continuation (`probe-route.mjs`' header); without it a run costs and reads as before.
// --stepped plays each input of --route --run in the debug form with Debug's Step and with its Step to event, each live
// and restored at every stop and wait (`probe-route.mjs`' header), after --every-path's runs where both are given. Only
// such a run stops between statements, and so meets what the runtime refuses at a stop.
// --message-times writes each message of a --route --run run with the script time it was said at, `say at 1500 ms: Hi`
// for `say: Hi` (`probe-route.mjs`' header).
// --work-limit gives each --route compile the type analysis's work limit, a whole number from 1, unless its case gives
// its own (`workLimit`, `probe-route.mjs`' header), so that a short allowance's stop reads as any other answer.
// --limits prints, in place of the answers of --route, what each case, which gives no `workLimit`, gives over its work
// limits in each mode, as intervals of limits with equal answers (`probe/limits.mjs`' header).
// --json changes nothing there. It judges nothing.
// --summary prints each case's line as `probe/summary.mjs`' header says, one per group of agreeing answers, in place of
// the JSON. Without --route it prints those lines of record files (--route's, or `tests/families/differential.mjs`'),
// or of summary lines, with no build.
// --compare-route compares two --route outputs of one case file, base and head, per case and mode, and fails on a mode
// the head no longer plans, a refusal that moved (any field of it changed), a mode with errors at the base that the head
// plans, a check it loses, a run whose status, summary or threw changed, or a case, mode or run one side lacks
// (`probe/compare.mjs`' header); it needs no build. With --pairs it compares pairs of cases within one output, or with
// two outputs each pair's first case in the first and its second in the second, a pairs file's first case of each as
// the base and its second as the head, spans allowing the second source's length shift, or a twin that moves code with
// its checks paired at the places the pairs file makes correspond.
// --by-outcome only lists a moved refusal and an error turned plan, for a caller that compares refused cases by outcome.
// --reasons also compares a refusal's reason (`because`), otherwise not compared, so that an output written without
// reasons compares with one written with them.
// --plans-kept counts the case-modes the base plans that the head keeps identical, each it does not with what moved,
// and fails only where one moved; a moved refusal and a refusal turned plan are not read.
// --warnings lists, of each case and mode both outputs plan, the warnings the head adds or drops, by code, place and
// the message's first words, then counts them by code and first words and in all (`probe/warnings.mjs`' header).
// --judge judges a --route output against the answers a file gives per case, written before the run, and prints per
// case and mode whether the record gives them (`probe/judge.mjs`' header); it needs no build.
// --compare-route --judge judges two --route outputs of one case file, base and head, against one such file and prints
// per case and mode each side's verdict, the misses the head inherits apart from those it makes
// (`probe/judge-join.mjs`' header), with --by-case one line per case; it needs no build.
// --shard I/N gives --route --cases every Nth case from the Ith, from 0, so that N jobs share a long file: their outputs
// joined hold the records of one run, in another order, which --judge, --compare-route and --matrix read as that run's.
//   sx-job submit --owner O --campaign C --shards 4 --checkout SHA --in cases.json -- bash -c 'cd "$SX_CHECKOUT" && \
//     node tools/probe.mjs --route --run --cases "$SX_IN/cases.json" --shard "$1/$2" > "$SX_OUT/part.jsonl"' \
//     probe '{i}' '{n}'
// and the shards' files joined: `cat <results>/*/out/part.jsonl > all.jsonl`.
// --syntax reads each case of a --route case file (--cases) through the parser and the name pass, loaded from the
// source with no build, so it runs on the LXC before a queue job, and names each case's syntax errors, TSV001, a name
// protected or already in use, as a parameter named like a global, and TSV052, a case that can run past its end, where
// a run stops (`probe/syntax.mjs`' header); it names no other error.
// --follow does what the messages of each case of a --route case file (--cases) say to write, a `}` below a line, one
// token at the error's place, a whole line, or a part of one where the case says how to put it in, says whether the
// project then compiles, with the source and no build, or --tree's build, and names and counts each error and warning it
// did not follow; --into writes the cases that compile then to a case file for --route (`probe/follow.mjs`' header).
// --matrix lays a --route output out by its case file's (--cases) named axes, a row per value of the ROWS axes and a
// column per value of the COLUMNS axes, a short code per case and mode in each cell, and names with its code each case
// it leaves out for lacking an axis (`probe/matrix.mjs`' header); it needs no build.
// --time times one source or project as above as generated code, per input of a domain file (--domain), the lowest of
// --runs runs (3 without it), and prints a table under its conditions; `probe/time.mjs`'s header says what it measures
// and what it does not, and gives the queue job, the only place it runs.
// --play compiles and plays the cases of files made for it, answered as a player answers, each in at most 40 s, and says
// what each gave: the form for many small questions (`probe/play.mjs`' header gives it). It takes its own options.
// With --check it plays nothing, needs no build without --tree, and names each malformed line and each name that is
// protected or in use.
// With --saves-from it goes on with the saves another commit's build made, and says where the two plays part.
// --tree compiles, plays and times with the built tree at its path (its `dist/`, the test helpers' included) in place
// of this checkout's, so that this probe plays a commit that lacks it, as a prototype or a build begun before the probe
// changed; a module or export the probe reads that the tree's build lacks is named, with exit 2 (`probe/tree.mjs`).
// On the queue, main's probe on commit SHA, judged by main's judge (another commit's probe: `--commit` it instead),
// its lines as they stand here, its exit status the judge's:
//   sx-job submit --owner O --commit main --commit OLD=SHA --in cases.json --in expected.json -- bash -c \
//     'cd "$SX_TREE" && node tools/probe.mjs --route --run --every-path --tree "$SX_TREE_OLD" \
//     --cases "$SX_IN/cases.json" > "$SX_OUT/old.jsonl" &&
//     node tools/probe.mjs --judge "$SX_IN/expected.json" "$SX_OUT/old.jsonl"'
// (two such trees, base and head, give --compare-route its two outputs in one job).
// Usage: pnpm run probe [--run [--media-loaded] [--clock <UTC date-time>] [--zone <IANA time zone>]
//   [--player-profile <file.json>]] [--json] [--tree <folder>] <file.tease | - | folder | file.tease...>
//   pnpm run probe --route [--summary] [--globals NAME,NAME...] [--work-limit N] [--at <path:line:column>] [--run
//   [--domain <file.json>] [--every-path] [--stepped] [--message-times] [--media-loaded] [--clock ...] [--zone ...]
//   [--player-profile ...]]
//   [--tree <folder>] <--cases <file.json> [--shard I/N] | file.tease | - | folder | file.tease...>
//   pnpm run probe --route --limits [--globals NAME,NAME...] [--tree <folder>] <--cases <file.json> [--shard I/N] |
//   file.tease...>
//   pnpm run probe --play [--tree <folder>] [--only NAME[,NAME...]] [--full] [--json] [--limit <seconds>] <cases.txt...>
//   pnpm run probe --play --saves-from <folder> [--tree <folder>] [the options above] <cases.txt...>
//   pnpm run probe --play --check [--tree <folder>] <cases.txt...>
//   pnpm run probe --summary <file.jsonl... | ->
//   pnpm run probe --compare-route [--by-outcome] [--reasons] <base.jsonl> <head.jsonl>
//   pnpm run probe --compare-route [--by-outcome] [--reasons] --pairs <pairs.json> <file.jsonl> [<head.jsonl>]
//   pnpm run probe --compare-route --plans-kept <base.jsonl> <head.jsonl>
//   pnpm run probe --compare-route --warnings <base.jsonl> <head.jsonl>
//   pnpm run probe --judge <expected.json> [<file.jsonl> | -]
//   pnpm run probe --compare-route --judge <expected.json> [--by-case] <base.jsonl> <head.jsonl>
//   pnpm run probe --syntax --cases <file.json>
//   pnpm run probe --follow [--tree <folder>] --cases <file.json> [--shard I/N] [--into <file.json>]
//   pnpm run probe --promises [--tree <folder>] [--part I/N] <sources.json>
//   pnpm run probe --matrix ROWS:COLUMNS --cases <file.json> [<file.jsonl> | -]
//   pnpm run probe --time [--runs N] [--domain <file.json>] [--clock ...] [--zone ...] [--player-profile ...] [--json]
//   [--tree <folder>] <file.tease | - | folder | file.tease...>
// (- or no file reads standard input; a folder or several files are one project, from its main.tease)
// For JSON consumers, call `node tools/probe.mjs --json …` or `pnpm --silent run probe --json …`, so pnpm prints no
// banner. Needs `pnpm run build:typescript` first: the probe loads dist/, so rebuild after changing the source.
// Exit status: 0 no error (also when the run stops waiting or still running), 1 compile errors, 3 runtime failure,
// 4 not run: generated code does not admit a form of the script yet, 2 usage, missing build (or a module or export of
// it the probe reads), or unreadable source.
// With --route: 0 once every case is printed, whatever the route gives; 2 usage, missing build, unreadable
// source, or a case or domain file of another form.
// With --play: 0 once every case is printed, 1 where --limit ended it or --check found a name protected or in use, 2
// usage, a malformed cases file or missing build.
// With --summary alone: 0 once printed, whatever the files hold; 2 usage, or a file unreadable or of another form.
// With --compare-route: 0 when nothing fails, 1 when something does, 2 usage, or a file unreadable or of another form;
// with --plans-kept, 1 where a plan of the base moved; with --warnings, 0 once printed, whatever the outputs hold.
// With --judge: 0 when every case and mode is as expected, 1 when one is not or an expected case has no record, 2
// usage, or a file unreadable or of another form.
// With --compare-route --judge: 0 when no case and mode is newly missed or newly wrong and each is judged at both, 1
// otherwise or when an expected case has no record, 2 usage, or a file unreadable or of another form.
// With --syntax: 0 when no case has a syntax error, TSV001 or TSV052, 1 when one has, 2 usage, or a case file
// unreadable or of another form.
// With --follow: 0 when each project of which a hint is followed compiles then, also when none is followed, 1 when one
// does not, its message says another repair than the compiler's or names no place, or none says the advice that the case
// names, 2 usage, or a case file unreadable or of another form. What is not followed is counted, and fails nothing.
// With --promises (whether each check and its warning have each other: `probe/promises/command.mjs`' header): 0 once
// printed, whatever breaks; 2 usage, or a sources file unreadable or of another form.
// With --matrix: 0 once printed, whatever the output holds; 2 usage, a file unreadable or of another form, or two
// cases laid out with equal axes.
// With --time: 0 once the table is printed, whatever the runs give, 1 compile errors, 2 usage, missing build,
// unreadable source, a domain file of another form, or a run on the LXC outside a queue job.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, Script } from "node:vm";

import { timesWithin } from "./probe/message-times.mjs";

const usage =
  "Usage: pnpm run probe [--run [--media-loaded] [--clock <UTC date-time>] [--zone <IANA time zone>] [--player-profile <file.json>]] [--json] [--tree <folder>] <file.tease | - | folder | file.tease...>\n" +
  "  pnpm run probe --route [--summary] [--globals NAME,NAME...] [--work-limit N] [--at <path:line:column>] [--run [--domain <file.json>] [--every-path] [--stepped] [--message-times] [--media-loaded] [--clock ...] [--zone ...] [--player-profile ...]] [--tree <folder>] <--cases <file.json> [--shard I/N] | file.tease | - | folder | file.tease...>\n" +
  "  pnpm run probe --route --limits [--globals NAME,NAME...] [--tree <folder>] <--cases <file.json> [--shard I/N] | file.tease...>\n" +
  "  pnpm run probe --play [--tree <folder>] [--only NAME[,NAME...]] [--full] [--json] [--limit <seconds>] <cases.txt...>\n" +
  "  pnpm run probe --play --saves-from <folder> [--tree <folder>] [the options above] <cases.txt...>\n" +
  "  pnpm run probe --play --check [--tree <folder>] <cases.txt...>\n" +
  "  pnpm run probe --summary <file.jsonl... | ->\n" +
  "  pnpm run probe --compare-route [--by-outcome] [--reasons] <base.jsonl> <head.jsonl>\n" +
  "  pnpm run probe --compare-route [--by-outcome] [--reasons] --pairs <pairs.json> <file.jsonl> [<head.jsonl>]\n" +
  "  pnpm run probe --compare-route --plans-kept <base.jsonl> <head.jsonl>\n" +
  "  pnpm run probe --compare-route --warnings <base.jsonl> <head.jsonl>\n" +
  "  pnpm run probe --judge <expected.json> [<file.jsonl> | -]\n" +
  "  pnpm run probe --compare-route --judge <expected.json> [--by-case] <base.jsonl> <head.jsonl>\n" +
  "  pnpm run probe --syntax --cases <file.json>\n" +
  "  pnpm run probe --follow [--tree <folder>] --cases <file.json> [--shard I/N] [--into <file.json>]\n" +
  "  pnpm run probe --promises [--tree <folder>] [--part I/N] <sources.json>\n" +
  "  pnpm run probe --matrix ROWS:COLUMNS --cases <file.json> [<file.jsonl> | -]\n" +
  "  pnpm run probe --time [--runs N] [--domain <file.json>] [--clock ...] [--zone ...] [--player-profile ...] [--json] [--tree <folder>] <file.tease | - | folder | file.tease...>\n" +
  "(a folder or several files are one project, from its main.tease)";
const maxClockMoves = 10_000;
const runLimitMs = 2_000;
// The commands (`step`, `stepToEvent`) a --stepped run gives at most: Step stops in a loop too, before `runLimitMs`.
const maxSteps = 2_000;
// --media-loaded's reports: each media item's length, and the most progress one clock move reports.
const mediaLengthMs = 10_000;
const mediaStepMs = 1_000;
const limitScript = new Script("operate()");
const limitContext = createContext({ operate: null });
// Any media reference or stored file an answer names counts as held (route mode's answers).
const anyMedia = { capturedMedia: { holds: () => true } };
// The actions route mode's answers complete, in the order the script waits for them.
const ANSWERED_KINDS = new Set(["interaction", "capture", "lock", "fileStore"]);
const options = {
  run: false,
  everyPath: false,
  stepped: false,
  messageTimes: false,
  mediaLoaded: false,
  json: false,
  clock: undefined,
  zone: undefined,
  playerProfile: undefined,
  route: false,
  limits: false,
  cases: undefined,
  shard: undefined,
  domain: undefined,
  globals: [],
  workLimit: undefined,
  at: undefined,
  time: false,
  runs: undefined,
  summary: false,
  compareRoute: false,
  byOutcome: false,
  reasons: false,
  plansKept: false,
  warnings: false,
  pairs: undefined,
  judge: undefined,
  byCase: false,
  syntax: false,
  follow: false,
  matrix: undefined,
  tree: undefined,
};
const files = [];
// (the options given, so that --summary alone, --compare-route, --judge, --syntax and --matrix can refuse any other)
const given = new Set();
const args = process.argv.slice(2);
if (args[0] === "--play") {
  const { playCommand } = await import("./probe/play.mjs");
  const status = await playCommand(args.slice(1));
  await printed([]);
  // (what it refuses too: `sx-ask` reads it through a pipe)
  await new Promise((resolve) => process.stderr.write("", resolve));
  process.exit(status);
}
if (args[0] === "--promises") {
  const { promisesCommand } = await import("./probe/promises/command.mjs");
  const status = await promisesCommand(args.slice(1));
  await printed([]);
  process.exit(status);
}
while (args.length > 0) {
  const arg = args.shift();
  if (arg.startsWith("--")) given.add(arg);
  if (arg === "--run") options.run = true;
  else if (arg === "--every-path") options.everyPath = true;
  else if (arg === "--stepped") options.stepped = true;
  else if (arg === "--message-times") options.messageTimes = true;
  else if (arg === "--media-loaded") options.mediaLoaded = true;
  else if (arg === "--json") options.json = true;
  else if (arg === "--clock") options.clock = args.shift() ?? fail("--clock needs a value.");
  else if (arg === "--zone") options.zone = args.shift() ?? fail("--zone needs a value.");
  else if (arg === "--player-profile")
    options.playerProfile = args.shift() ?? fail("--player-profile needs a value.");
  else if (arg === "--route") options.route = true;
  else if (arg === "--limits") options.limits = true;
  else if (arg === "--cases") options.cases = args.shift() ?? fail("--cases needs a value.");
  else if (arg === "--shard") options.shard = args.shift() ?? fail("--shard needs a value.");
  else if (arg === "--domain") options.domain = args.shift() ?? fail("--domain needs a value.");
  else if (arg === "--globals")
    options.globals.push(...(args.shift() ?? fail("--globals needs a value.")).split(","));
  else if (arg === "--work-limit")
    options.workLimit = args.shift() ?? fail("--work-limit needs a value.");
  else if (arg === "--at") options.at = args.shift() ?? fail("--at needs a value.");
  else if (arg === "--time") options.time = true;
  else if (arg === "--runs") options.runs = args.shift() ?? fail("--runs needs a value.");
  else if (arg === "--summary") options.summary = true;
  else if (arg === "--compare-route") options.compareRoute = true;
  else if (arg === "--by-outcome") options.byOutcome = true;
  else if (arg === "--reasons") options.reasons = true;
  else if (arg === "--plans-kept") options.plansKept = true;
  else if (arg === "--warnings") options.warnings = true;
  else if (arg === "--pairs") options.pairs = args.shift() ?? fail("--pairs needs a value.");
  else if (arg === "--judge") options.judge = args.shift() ?? fail("--judge needs a value.");
  else if (arg === "--by-case") options.byCase = true;
  else if (arg === "--syntax") options.syntax = true;
  else if (arg === "--follow") options.follow = true;
  else if (arg === "--into") options.into = args.shift() ?? fail("--into needs a value.");
  else if (arg === "--matrix") options.matrix = args.shift() ?? fail("--matrix needs a value.");
  else if (arg === "--tree") options.tree = args.shift() ?? fail("--tree needs a value.");
  else if (arg === "-h" || arg === "--help") {
    console.log(usage);
    process.exit(0);
  } else if (arg.startsWith("--")) fail(`Unknown option ${arg}`);
  else files.push(arg);
}
if (options.time && (options.run || options.route)) fail("--time goes without --run and --route.");
if (
  !options.run &&
  !options.time &&
  (options.clock !== undefined || options.zone !== undefined || options.playerProfile !== undefined)
)
  fail("--clock, --zone, and --player-profile apply to --run and --time only.");
if (options.mediaLoaded && !options.run) fail("--media-loaded applies to --run only.");
if (options.everyPath && !(options.route && options.run))
  fail("--every-path applies to --route --run only.");
if (options.stepped && !(options.route && options.run))
  fail("--stepped applies to --route --run only.");
if (options.messageTimes && !(options.route && options.run))
  fail("--message-times applies to --route --run only.");
if (!options.route && (options.globals.length > 0 || options.at !== undefined))
  fail("--globals and --at apply to --route only.");
if (options.limits) {
  const others = [...given].filter(
    (option) =>
      !["--limits", "--route", "--cases", "--shard", "--globals", "--tree"].includes(option),
  );
  if (!options.route || others.length > 0)
    fail("--limits applies to --route, with --cases, --shard, --globals and --tree only.");
}
if (
  options.shard !== undefined &&
  !((options.route || options.follow) && options.cases !== undefined)
)
  fail("--shard applies to --route --cases and --follow --cases only.");
if (options.into !== undefined && !options.follow) fail("--into applies to --follow only.");
if (options.workLimit !== undefined && !options.route)
  fail("--work-limit applies to --route only.");
if (
  options.workLimit !== undefined &&
  !(/^[1-9]\d*$/.test(options.workLimit) && Number.isSafeInteger(Number(options.workLimit)))
)
  fail(`--work-limit takes a whole number from 1, not ${options.workLimit}.`);
if (
  options.cases !== undefined &&
  !options.route &&
  !options.syntax &&
  !options.follow &&
  options.matrix === undefined
)
  fail("--cases applies to --route, --syntax, --follow and --matrix only.");
if (options.domain !== undefined && !(options.route && options.run) && !options.time)
  fail("--domain applies to --route --run and to --time only.");
if (options.runs !== undefined && !options.time) fail("--runs applies to --time only.");
if (
  options.runs !== undefined &&
  !(/^[1-9]\d*$/.test(options.runs) && Number.isSafeInteger(Number(options.runs)))
)
  fail(`--runs takes a whole number from 1, not ${options.runs}.`);
if (options.at !== undefined && !/^.+:\d+:\d+$/.test(options.at))
  fail(`--at takes a place such as main.tease:3:5, not ${options.at}.`);
if (options.cases !== undefined && options.matrix === undefined && files.length > 0)
  fail("--cases takes no source files beside it.");
if (options.summary && !options.route && given.size > 1)
  fail("--summary goes alone or with --route.");
if (options.byOutcome && !options.compareRoute)
  fail("--by-outcome applies to --compare-route only.");
if (options.reasons && !options.compareRoute) fail("--reasons applies to --compare-route only.");
if (options.plansKept && !options.compareRoute)
  fail("--plans-kept applies to --compare-route only.");
if (options.warnings && !options.compareRoute) fail("--warnings applies to --compare-route only.");
if (options.pairs !== undefined && !options.compareRoute)
  fail("--pairs applies to --compare-route only.");
if (options.byCase && !(options.compareRoute && options.judge !== undefined))
  fail("--by-case applies to --compare-route --judge only.");
if (options.compareRoute && options.judge !== undefined) {
  if (given.size !== 2 + Number(options.byCase) || files.length !== 2)
    fail(
      "--compare-route --judge takes a file of answers and two outputs, base and head, and no other option but --by-case.",
    );
  const { UnreadableOutput } = await import("./probe/compare.mjs");
  const { judgeJoined } = await import("./probe/judge-join.mjs");
  let joined;
  try {
    joined = judgeJoined(read(options.judge), read(files[0]), read(files[1]), options.byCase);
  } catch (error) {
    if (!(error instanceof UnreadableOutput)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  await printed(joined.lines);
  process.exit(joined.failed ? 1 : 0);
}
if (options.compareRoute && options.plansKept) {
  if (given.size !== 2 || files.length !== 2)
    fail("--compare-route --plans-kept takes two outputs, base and head, and no other option.");
  const { plansKept, UnreadableOutput } = await import("./probe/compare.mjs");
  let kept;
  try {
    kept = plansKept(read(files[0]), read(files[1]));
  } catch (error) {
    if (!(error instanceof UnreadableOutput)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  await printed(kept.lines);
  process.exit(kept.failed ? 1 : 0);
}
if (options.compareRoute && options.warnings) {
  if (given.size !== 2 || files.length !== 2)
    fail("--compare-route --warnings takes two outputs, base and head, and no other option.");
  const { UnreadableOutput } = await import("./probe/compare.mjs");
  const { warningsChanged } = await import("./probe/warnings.mjs");
  let lines;
  try {
    lines = warningsChanged(read(files[0]), read(files[1]));
  } catch (error) {
    if (!(error instanceof UnreadableOutput)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  await printed(lines);
  process.exit(0);
}
if (
  options.compareRoute &&
  (given.size >
    1 + Number(options.byOutcome) + Number(options.reasons) + Number(options.pairs !== undefined) ||
    !(files.length === 2 || (files.length === 1 && options.pairs !== undefined)))
)
  fail(
    "--compare-route takes two files, base and head, or with --pairs one or two, and no other option but --by-outcome and --reasons.",
  );
if (options.compareRoute) {
  const { compareRoute, comparePairs, UnreadableOutput } = await import("./probe/compare.mjs");
  let compared;
  try {
    compared =
      options.pairs === undefined
        ? compareRoute(read(files[0]), read(files[1]), options.byOutcome, options.reasons)
        : comparePairs(
            read(options.pairs),
            read(files[0]),
            options.byOutcome,
            options.reasons,
            files.length === 2 ? read(files[1]) : undefined,
          );
  } catch (error) {
    if (!(error instanceof UnreadableOutput)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  await printed(compared.lines);
  process.exit(compared.failed ? 1 : 0);
}
if (options.judge !== undefined && (given.size > 1 || files.length > 1))
  fail("--judge takes one file of answers and at most one output, and no other option.");
if (options.judge !== undefined) {
  const { UnreadableOutput } = await import("./probe/compare.mjs");
  const { judgeRoute } = await import("./probe/judge.mjs");
  let judged;
  try {
    judged = judgeRoute(read(options.judge), read(files[0] ?? "-"));
  } catch (error) {
    if (!(error instanceof UnreadableOutput)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  await printed(judged.lines);
  process.exit(judged.failed ? 1 : 0);
}
if (options.syntax && (given.size !== 2 || options.cases === undefined))
  fail("--syntax takes --cases <file.json> and no other option.");
if (options.syntax) {
  const { syntaxOf } = await import("./probe/syntax.mjs");
  const checked = await syntaxOf(read(options.cases), fail);
  await printed(checked.lines);
  process.exit(checked.failed ? 1 : 0);
}
if (options.follow) {
  const others = [...given].filter(
    (option) => !["--follow", "--cases", "--shard", "--tree", "--into"].includes(option),
  );
  if (options.cases === undefined || others.length > 0)
    fail("--follow takes --cases <file.json>, --shard, --tree and --into, and no other option.");
  const { followOf } = await import("./probe/follow.mjs");
  const followed = await followOf(read(options.cases), options.shard, options.tree, fail);
  await printed(followed.lines);
  if (options.into !== undefined)
    try {
      writeFileSync(options.into, JSON.stringify(followed.into));
    } catch (error) {
      console.error(`Cannot write ${options.into}: ${error.message}`);
      process.exit(2);
    }
  process.exit(followed.failed ? 1 : 0);
}
if (
  options.matrix !== undefined &&
  (given.size !== 2 || options.cases === undefined || files.length > 1)
)
  fail(
    "--matrix takes ROWS:COLUMNS, --cases <file.json> and at most one output, and no other option.",
  );
if (options.matrix !== undefined) {
  const { UnreadableOutput } = await import("./probe/compare.mjs");
  const { matrixOf } = await import("./probe/matrix.mjs");
  let lines;
  try {
    lines = matrixOf(options.matrix, read(options.cases), read(files[0] ?? "-"), fail);
  } catch (error) {
    if (!(error instanceof UnreadableOutput)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  await printed(lines);
  process.exit(0);
}
const summary = options.summary ? await import("./probe/summary.mjs") : null;
if (options.summary && !options.route) {
  const linesIn = (path) => {
    const lines = summary.linesOf(read(path));
    if (lines === null) {
      console.error(
        `${path === "-" ? "Standard input" : path} holds neither records nor summary lines.`,
      );
      process.exit(2);
    }
    return lines;
  };
  await printed((files.length === 0 ? ["-"] : files).flatMap(linesIn));
  process.exit(0);
}
if (options.time) {
  const { timeRefusal } = await import("./probe/time.mjs");
  const refusal = timeRefusal(process.env);
  if (refusal !== undefined) {
    console.error(refusal);
    process.exit(2);
  }
}
const dist =
  options.tree === undefined
    ? join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "src")
    : resolve(options.tree, "dist", "src");
const entry = join(dist, "index.js");
if (!existsSync(entry)) {
  console.error(`No build at ${entry}. Run pnpm run build:typescript first.`);
  process.exit(2);
}
const { builtModule } = await import("./probe/tree.mjs");
const { buildOf } = await import("./generated-comparison/load-build.mjs");
const distModule = (path) => builtModule(dist, path);
const {
  captureTemporalContext,
  compileProject,
  compileSource,
  DEFAULT_TEMPORAL_CONTEXT,
  runtimeTimedWork,
} = await distModule("index.js");
const { generateJavaScript } = await distModule("compiler/javascript/generate.js");
const { GenerationRefused } = await distModule("compiler/javascript/refusal.js");
const { GeneratedBuildRefused, loadBuild } = await distModule("runtime/chain/build.js");
const { createFreshGeneratedSession, restoreGeneratedSession } = await distModule(
  "runtime/chain/session.js",
);
const { createFreshGeneratedState } = await distModule("runtime/snapshot/snapshot-construction.js");
// Zero reading time, so a `say` does not wait for the player's reading.
const sessionOptions = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
if (options.clock !== undefined) sessionOptions.wallClockMs = clockMs(options.clock);
if (options.zone !== undefined) sessionOptions.temporalContext = zoneContext(options.zone);
if (options.playerProfile !== undefined)
  sessionOptions.playerProfile = playerProfileInput(options.playerProfile);
const file = files[0] ?? "-";
const project = files.length > 1 || (file !== "-" && isFolder(file));
const name = file === "-" ? "<stdin>" : file;

if (options.limits) {
  const { caseList, shardOf } = await import("./probe/cases.mjs");
  const { probeLimits } = await import("./probe/limits.mjs");
  const cases =
    options.cases === undefined
      ? [{ name, files: project ? projectSources() : [{ path: "main.tease", source: read(file) }] }]
      : shardOf(caseList(read(options.cases), fail), options.shard, fail);
  const limited = cases.find((each) => each.workLimit !== undefined);
  if (limited !== undefined)
    fail(
      `--limits gives each work limit itself: take 'workLimit' from the case '${limited.name}'.`,
    );
  await probeLimits({
    dist,
    cases,
    globals: options.globals.filter((each) => each !== ""),
    print: (lines) => console.log(lines),
  });
} else if (options.route) {
  const { hostBuiltins, PATHS, probeRoute, STEPPED_PATHS } = await import("./probe-route.mjs");
  const paths = [...(options.everyPath ? PATHS : []), ...(options.stepped ? STEPPED_PATHS : [])];
  await probeRoute({
    dist,
    caseFile: options.cases === undefined ? undefined : read(options.cases),
    shard: options.shard,
    one:
      options.cases === undefined
        ? { name, files: project ? projectSources() : [{ path: "main.tease", source: read(file) }] }
        : undefined,
    domain: options.domain === undefined ? undefined : read(options.domain),
    globals: options.globals.filter((each) => each !== ""),
    workLimit: options.workLimit === undefined ? undefined : Number(options.workLimit),
    at: options.at,
    play: options.run
      ? (plan, input, path) =>
          runScript(
            plan,
            freshFor(input),
            input.answers ?? [],
            options.mediaLoaded,
            hostBuiltins(input.hostFunctions),
            path,
          )
      : null,
    paths: paths.length === 0 ? null : paths,
    print: options.summary
      ? (record) => {
          for (const line of summary.summaryOf(record)) console.log(line);
        }
      : (record) => console.log(JSON.stringify(record)),
    fail,
  });
} else if (options.time) {
  const { domainInputs } = await import("./probe/cases.mjs");
  const { conditionsOf, probeTime } = await import("./probe/time.mjs");
  const inputs =
    options.domain === undefined ? [{}] : domainInputs(read(options.domain), "--domain", fail);
  const globals = [...new Set(inputs.flatMap((input) => Object.keys(input.globals ?? {})))];
  const compiled = compileProject(
    project ? projectSources() : [{ path: "main.tease", source: read(file) }],
    { globals },
  );
  const errors = compiled.diagnostics.filter((d) => d.severity === "error");
  if (compiled.plan === null || errors.length > 0) {
    for (const d of errors)
      console.log(`${where(d.span, d.path)} ${d.severity} ${d.code} ${d.message}`);
    console.log(`not timed: the ${project ? "project" : "source"} has compile errors`);
    process.exitCode = 1;
  } else {
    const runs = Number(options.runs ?? 3);
    const { text, json } = await probeTime({
      plan: compiled.plan,
      inputs,
      runs,
      build: {
        prepare: generatedBuild,
        start: (build, fresh) => createFreshGeneratedSession(build, fresh),
        advance: (session) => session.run().events,
      },
      fresh: freshFor,
      play: { nextDueMs, describe, submitAnswer, maxClockMoves },
      conditions: conditionsOf(join(dist, "..", ".."), process.env, runs),
    });
    console.log(options.json ? JSON.stringify(json, null, 2) : text);
  }
} else {
  const compiled = project ? compileProject(projectSources()) : compileSource(read(file));
  const diagnostics = compiled.diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    message: d.message,
    at: where(d.span, d.path),
  }));
  const compileFailed = compiled.plan === null || diagnostics.some((d) => d.severity === "error");
  const run =
    options.run && !compileFailed
      ? await runScript(compiled.plan, sessionOptions, null, options.mediaLoaded)
      : null;

  if (options.json) {
    console.log(JSON.stringify({ diagnostics, run }, null, 2));
  } else {
    for (const d of diagnostics) console.log(`${d.at} ${d.severity} ${d.code} ${d.message}`);
    if (diagnostics.length === 0) console.log("no diagnostics");
    if (compileFailed && options.run)
      console.log(`not run: the ${project ? "project" : "source"} has compile errors`);
    if (run !== null) {
      for (const line of run.events) console.log(line);
      console.log(run.summary);
    }
  }
  // exitCode, not exit(): a forced exit can cut off output still being written to a pipe.
  process.exitCode = compileFailed
    ? 1
    : run?.status === "failed"
      ? 3
      : run?.status === "not admitted"
        ? 4
        : 0;
}

/** A run's fresh session options for a domain file's `input`: the probe's, with its reading time and host values. */
function freshFor(input) {
  return {
    ...sessionOptions,
    ...(input.readingMs === undefined ? {} : { baseDelayMs: input.readingMs }),
    ...(input.globals === undefined ? {} : { globals: input.globals }),
    ...(input.storage === undefined ? {} : { scriptStorage: input.storage }),
  };
}

// A run of `plan` from `fresh` with the host's functions `builtins`. With `answers` (route mode), the session is also
// continued as `path` says (`probe-route.mjs`' header; by default from its save at every wait, one the runtime refuses
// going on live) and takes the answers. With `mediaLoaded`, media is reported (the header).
async function runScript(
  plan,
  fresh = sessionOptions,
  answers = null,
  mediaLoaded = false,
  builtins = undefined,
  { build: form = "release", continuation = "restore" } = {},
) {
  const stepped = form === "step" || form === "event";
  const build = await generatedBuild(plan, stepped ? "debug" : form);
  if (typeof build === "string") {
    const refused = {
      status: "not admitted",
      scriptTimeMs: 0,
      events: [],
      summary: `not run: ${build}`,
    };
    return answers === null ? refused : { ...refused, checkpoints: 0, answered: 0, storage: null };
  }
  let session = createFreshGeneratedSession(build, fresh, builtins);
  let checkpoints = 0;
  let answered = 0;
  const events = [];
  let clockMoves = 0;
  let steps = 0;
  let view = session.view();
  // What the probe stopped the run after, `""` where it did not.
  let stopped = "";
  let refusedAnswer = "";
  let refusedMedia = "";
  let unsaved = "";
  // The messages said within a step of playing media, by sequence (`timesWithin`); any other operation is of one time,
  // as the clock never moves past what is due.
  const times = new Map();
  const take = (result) => {
    view = session.view();
    for (const event of result.events)
      events.push(describe(event, times.get(event.sequence) ?? view.currentSessionTimeMs));
  };
  const held = () => session.statementStop() !== null || session.eventStop() !== null;
  // (a save does not hold that Step is armed; away from a stop, `step` arms it and runs nothing)
  const arm = () => {
    if (form === "step" && !held()) session.step();
  };
  const continued = () => {
    if (answers === null || continuation === "live") return;
    if (continuation === "fork") {
      session = session.fork();
      checkpoints += 1;
    } else
      try {
        session = restoreGeneratedSession(build, session.exportSave(), builtins);
        arm();
        checkpoints += 1;
      } catch (error) {
        if (error?.name !== "SaveNotAdmitted") throw error;
        unsaved ||= `, not saved: ${error.message}`;
      }
    view = session.view();
  };
  const operate = (command) => {
    const result = withinRunLimit(command);
    if (result === null) {
      stopped = `${runLimitMs / 1000} s`;
      return;
    }
    take(result);
  };
  const command = () => {
    if (form === "event") return session.stepToEvent();
    return form === "step" && held() ? session.step() : session.run();
  };
  // On to the next wait or the end. Step to event can also end with nothing held: running on after a settlement, or at
  // a wait with a block ready to start (`runnable`), which a host runs before time moves.
  const turn = () => {
    if (!stepped) return operate(command);
    for (;;) {
      if (steps === maxSteps) {
        stopped = `${maxSteps} steps`;
        return;
      }
      steps += 1;
      operate(command);
      if (stopped !== "") return;
      if (view.status !== "running" && !view.runnable) return;
      continued();
    }
  };
  arm();
  for (;;) {
    turn();
    if (stopped !== "") break;
    if (view.status === "waiting") continued();
    const playing = mediaLoaded
      ? session.mediaPlaybackProjection().filter(({ state }) => state === "running")
      : [];
    const unloaded = playing.find(({ loaded }) => !loaded);
    if (view.status === "waiting" && unloaded !== undefined) {
      const reported = session.reportMediaLoad(unloaded.mediaId, {
        kind: "loaded",
        durationMs: mediaLengthMs,
      });
      take(reported);
      if (reported.outcome.kind === "accepted") continue;
      refusedMedia = `, media ${unloaded.mediaId} load refused: ${reported.outcome.kind}`;
      break;
    }
    const next = view.status === "waiting" ? nextDueMs(view, playing.length > 0) : null;
    const now = view.currentSessionTimeMs;
    const press = pressOf(answers?.[answered]);
    const pressAt = press === undefined ? 0 : (answers[answered].at ?? 0);
    const early = view.status === "waiting" && now < pressAt;
    const button =
      view.status === "waiting" && press !== undefined && !early
        ? session.permanentButtonProjection().find(({ text, busy }) => text === press && !busy)
        : undefined;
    if (button !== undefined) {
      const pressed = session.pressPermanentButton(button.buttonId);
      take(pressed);
      if (pressed.outcome.kind === "pressed") {
        answered += 1;
        continue;
      }
      // (due work must run first: the clock moves on, and the press is made again at the next wait)
      if (pressed.outcome.kind !== "executionPending") {
        answered += 1;
        refusedAnswer = `, answer ${answered} refused: ${pressed.outcome.kind}`;
        break;
      }
    }
    const done = submitAnswer(session, view.foregroundAction, next, answers?.[answered]);
    if (done) {
      answered += 1;
      take(done);
      if (done.outcome.kind === "completed") continue;
      const why = done.outcome.message === undefined ? "" : ` (${done.outcome.message})`;
      refusedAnswer = `, answer ${answered} refused: ${done.outcome.kind}${why}`;
      break;
    }
    // (running media moves the clock on by at most a step of its progress, as a page's playback does, while the script
    // waits by time or for that playback; a stop for the player or another host stays one)
    const foreground = view.foregroundAction;
    const step =
      view.status === "waiting" &&
      playing.length > 0 &&
      (early || next !== null || foreground === null || foreground.kind === "mediaPlayback")
        ? now + mediaStepMs
        : null;
    // (a press still to come moves the clock on to its time, past an open ask too)
    const known = early ? Math.min(earliestDueMs(view), pressAt) : next;
    const due = step === null ? known : Math.min(known ?? Infinity, step);
    if (due === null || clockMoves === maxClockMoves) break;
    clockMoves += 1;
    // Only up to the earliest due moment: a timer due before a long `wait` runs first, and a button or ask it shows
    // stops the probe before any later deadline (such as that button's own timeout) passes.
    const progress = playing.map(
      ({ mediaId, segment, reportedProgressMs, terminalProgressMs }) => ({
        mediaId,
        segment,
        progressMs: Math.min(reportedProgressMs + due - now, terminalProgressMs ?? Infinity),
      }),
    );
    if (options.messageTimes && playing.length > 0)
      timesWithin(session, playing, now, due, progress, withinRunLimit, times);
    const observed = session.observeTime(due, progress);
    take(observed);
    if (observed.outcome.kind !== "observed") {
      refusedMedia = `, media progress refused: ${observed.outcome.kind}`;
      break;
    }
  }
  const unpressed = refusedAnswer !== "" ? undefined : pressOf(answers?.[answered]);
  if (unpressed !== undefined) {
    answered += 1;
    // (a session the probe stopped mid-run is not read)
    const shown =
      stopped !== ""
        ? undefined
        : session.permanentButtonProjection().find(({ text }) => text === unpressed);
    const why =
      stopped !== ""
        ? "not pressed"
        : shown === undefined
          ? "not shown"
          : shown.busy
            ? "busy"
            : "not pressed";
    refusedAnswer = `, answer ${answered} refused: button ${JSON.stringify(unpressed)} ${why}`;
  }
  const status = stopped !== "" ? "running" : view.status;
  const waiting = status === "waiting" ? `, waiting for ${actionKind(view.foregroundAction)}` : "";
  const limit =
    clockMoves === maxClockMoves && status === "waiting"
      ? ` (stopped after ${maxClockMoves} clock moves)`
      : "";
  const still = stopped !== "" ? `, stopped by the probe after ${stopped}` : "";
  const clock =
    view.currentSessionTimeMs > 0 ? `, script time ${view.currentSessionTimeMs} ms` : "";
  const run = {
    status,
    scriptTimeMs: view.currentSessionTimeMs,
    events,
    summary: `${status}${clock}${waiting}${refusedAnswer}${refusedMedia}${unsaved}${limit}${still}`,
  };
  if (answers === null) return run;
  // (a session the probe stopped mid-run is not read)
  const storage = stopped !== "" ? null : session.inspectState().state.scriptStorage;
  return { ...run, checkpoints, answered, storage };
}

// The plan's generated build in `form` (`release`, or `debug` for the debug form), as a page's development server
// writes it and its Worker loads it (`playground/published-script.ts`, `player/engine-bridge/build-source.ts`), or why
// generated code refuses it.
async function generatedBuild(plan, form = "release") {
  try {
    const program = generateJavaScript(plan, form === "debug" ? { form: "debug" } : {});
    const module = await import(
      `data:text/javascript;charset=utf-8,${encodeURIComponent(program.module)}`
    );
    return buildOf(loadBuild, plan, program, module.default);
  } catch (error) {
    if (error instanceof GenerationRefused || error instanceof GeneratedBuildRefused)
      return error.message;
    throw error;
  }
}

// `operate()`'s result, or null when it has not returned after runLimitMs, which leaves the session mid-run.
function withinRunLimit(operate) {
  limitContext.operate = operate;
  try {
    return limitScript.runInContext(limitContext, { timeout: runLimitMs });
  } catch (error) {
    if (error?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw error;
    return null;
  }
}

// Completes the foreground action of `ANSWERED_KINDS` with `answer` when nothing comes due by time first (`next` null);
// null when no answer is left or nothing asks for one.
function submitAnswer(session, action, next, answer) {
  if (next !== null || answer === undefined || pressOf(answer) !== undefined) return null;
  if (!ANSWERED_KINDS.has(action?.kind)) return null;
  return session.completeAction(
    {
      actionId: action.actionId,
      actionKind: action.kind,
      ...(action.kind === "interaction" ? { interactionKind: action.interactionKind } : {}),
      payload: answer,
    },
    anyMedia,
  );
}

// The text of the permanent button an answer presses (`{ "press": TEXT }`), or undefined for any other answer.
function pressOf(answer) {
  return answer !== null && typeof answer === "object" && Object.hasOwn(answer, "press")
    ? answer.press
    : undefined;
}

// The next moment the script waits for by time alone, or null when it waits for the player or the host. The engine
// says what comes due by time; a foreground interaction (an ask, a button with or without a timeout) stops the run
// unless route mode answers it, and a foreground wait that nothing timed settles stops it, but with `mediaPlays`
// (--media-loaded's running media) a play's, whose media the probe moves on.
function nextDueMs(view, mediaPlays = false) {
  const foreground = view.foregroundAction;
  if (
    foreground !== null &&
    (foreground.kind === "interaction" ||
      (!runtimeTimedWork(view).some((work) => work.actionId === foreground.actionId) &&
        !(mediaPlays && foreground.kind === "mediaPlayback")))
  )
    return null;
  const earliest = earliestDueMs(view);
  return earliest === Infinity ? null : earliest;
}

// The first moment something comes due by time, now where it is due already, `Infinity` where nothing does.
function earliestDueMs(view) {
  // A running loop, not Math.min(...): a script may start any number of timers.
  let earliest = Infinity;
  for (const { deadlineMs } of runtimeTimedWork(view))
    if (deadlineMs < earliest) earliest = deadlineMs;
  return Math.max(earliest, view.currentSessionTimeMs);
}

function describe(event, timeMs) {
  switch (event.kind) {
    case "say":
      return `say${options.messageTimes ? ` at ${Math.round(timeMs)} ms` : ""}: ${event.text}`;
    case "messageUpdated":
      return `message updated: ${event.text}`;
    case "runtimeFailure":
      return `runtime failure ${event.code} at ${where(event.span, event.path)}: ${event.message}`;
    case "developerWarning":
      return `warning ${event.code} at ${where(event.span)}: ${event.message}`;
    case "actionRequested":
      return `requested: ${actionKind(event.action)}`;
    default:
      return event.kind;
  }
}

function actionKind(action) {
  if (action === null || action === undefined) return "the host";
  return action.interactionKind ?? action.kind ?? "an action";
}

// The epoch milliseconds of a UTC date and time such as 2026-10-04T18:30:00Z, with seconds and milliseconds optional.
function clockMs(value) {
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(value)
    ? Date.parse(value)
    : NaN;
  // Date.parse moves an impossible date or time, such as February 30, on to a later one, so the fields must read back.
  if (Number.isNaN(ms) || !new Date(ms).toISOString().startsWith(value.slice(0, -1)))
    fail(`--clock takes a UTC date and time such as 2026-10-04T18:30:00Z, not ${value}.`);
  return ms;
}

// The zone's rules from this host's time-zone data. Dates and times keep their locale-neutral text, as without --zone,
// so the locale the capture is given does not matter.
function zoneContext(timeZone) {
  try {
    return { ...DEFAULT_TEMPORAL_CONTEXT, zone: captureTemporalContext(timeZone, "en").zone };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    fail(`--zone: ${error.message}`);
  }
}

// The player profile in the JSON file, checked as a fresh session checks the profile its host gives, which names the
// first field the file gives wrongly. The check needs a plan, and any compiled plan will do, so a wrong profile is
// refused before the source is read, as a wrong --clock or --zone is.
function playerProfileInput(file) {
  let playerProfile;
  try {
    playerProfile = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`--player-profile ${file}: ${error.message}`);
  }
  try {
    createFreshGeneratedState(compileSource("exit\n").plan, { playerProfile });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    fail(`--player-profile ${file}: ${error.message}`);
  }
  return playerProfile;
}

// The project's files with their package paths: a folder's .tease files, or the given files.
function projectSources() {
  if (files.length === 1) {
    let paths;
    try {
      paths = readdirSync(file, { recursive: true });
    } catch (error) {
      console.error(`Cannot read ${file}: ${error.message}`);
      process.exit(2);
    }
    return paths
      .filter((path) => path.endsWith(".tease") && !isFolder(join(file, path)))
      .map((path) => ({ path: path.split(sep).join("/"), source: read(join(file, path)) }));
  }
  if (files.some((each) => each === "-" || isFolder(each)))
    fail("Several sources are files: give standard input or a folder on its own.");
  const paths = files.map((each) => resolve(each));
  let root = dirname(paths[0]);
  // Up to the folder that holds them all; a root folder is its own parent.
  while (
    paths.some((path) => relative(root, path).split(sep)[0] === "..") &&
    dirname(root) !== root
  )
    root = dirname(root);
  return files.map((each, index) => ({
    path: relative(root, paths[index]).split(sep).join("/"),
    source: read(each),
  }));
}

// A path that cannot be read is no folder; reading it as a file reports why.
function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function read(path) {
  try {
    return readFileSync(path === "-" ? 0 : path, "utf8");
  } catch (error) {
    console.error(`Cannot read ${path === "-" ? "standard input" : path}: ${error.message}`);
    process.exit(2);
  }
}

/** Writes `lines` whole, before an exit that would otherwise cut off what a pipe has not taken yet. */
function printed(lines) {
  return new Promise((resolve) =>
    process.stdout.write(lines.map((line) => `${line}\n`).join(""), resolve),
  );
}

// Spans count lines and columns from 0; editors count from 1. A project, and route mode, name the file by its package
// path.
function where(span, path) {
  const at = project || options.route ? path : name;
  const position = span?.start ? `${span.start.line + 1}:${span.start.column + 1}` : undefined;
  return [at, position].filter((part) => part !== undefined).join(":");
}

function fail(message) {
  console.error(`${message}\n${usage}`);
  process.exit(2);
}

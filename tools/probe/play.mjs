// `probe.mjs --play`: compiles and plays many small cases, answered as a player answers, and prints per case what it gave
// beside what its author expected. It judges nothing. The compile is the product's (`compileProject`), the play its
// generated code. Each case plays twice: live, and saved and restored at every wait. `RESTORE DIFFERS` marks a case
// whose two plays are not equal: a finding of its own, unless the script reads something a restore may change.
//
//   pnpm run probe --play [--tree FOLDER] [--only NAME[,NAME...]] [--full] [--json] [--limit SECONDS] CASES.txt...
//   pnpm run probe --play --saves-from FOLDER [--tree FOLDER] [the options above] CASES.txt...
//   pnpm run probe --play --check [--tree FOLDER] CASES.txt...
//
// --saves-from shows whether a session kept before a change goes on after it. The built tree at its FOLDER, the first,
// compiles each case and plays it whole; then, for each of its first 20 waits (fewer in a slow case; it names those left
// out), plays it to there and saves it, and the engine of --tree (this checkout's without it), the second, goes on with
// that save over the first's generated code, as a published update continues a running session. Both the release and the
// Debug build do so. Per case it prints the first engine's play, then of each save, neighbouring waits with one answer
// together, whether it goes on the same, parts (the line, what each engine gives from there, and whether the first
// engine's own restore of that save gives just what the second's does: then the restore parts them, not the change), or
// DOES NOT GO ON, with the refusal; a last line counts them. It judges nothing: exit 0 does not say that every save goes
// on, so read that count. A case that the first commit does not compile has no save. On the queue, commits FIRST and
// SECOND, both pushed:
//   sx-job submit --owner O --campaign C --name N --class light --timeout 10m --commit first=FIRST \
//     --commit second=SECOND --in cases.txt -- bash -c 'cd "$SX_TREE_second" && node tools/probe.mjs --play \
//     --saves-from "$SX_TREE_first" "$SX_IN/cases.txt" > "$SX_OUT/saves.txt"'
// (where SECOND lacks --saves-from: `--commit main` too, `cd "$SX_TREE_main"`, and `--tree "$SX_TREE_second"`).
//
// A cases file:
//   === case-name
//   @@ expect what should happen, in words (repeat the line for more)
//   @@ answers ["4", "Go", {"press": "Menu"}, {"waitMs": 5000}, {"kind": "skip"}]
//   @@ answers ["lead", "Bo", "size", "4", "OK"]   (a form: its labels as they are shown, small letters too; its button
//                                    is OK unless the script names another)
//   @@ clock 2026-10-04T18:30:00Z
//   @@ zone Europe/Amsterdam
//   @@ locale nl-NL                 (dates and times as that player sees them; without it a neutral form)
//   @@ profile {"firstName": "Alex", "gender": "male"}
//   @@ storage [{"key": "score", "value": 4}]
//   (a list there is {"kind": "list", "items": [...]}, an object {"kind": "object", "properties": [{"name": "rounds",
//   "value": 5}]}, a dict {"kind": "dict", "entries": [{"key": "a", "value": 1}]}, in `@@ globals` too; for another kind
//   save the value in a case first, and copy what that case says it stored)
//   @@ globals {"hostValue": 4}     (host globals and their values; `@@ globals auto` declares every unknown name as a
//                                    host global with the value 4)
//   @@ hostFunctions {"pick": "argument", "score": {"value": 4}}   (gives its first argument, or a value)
//   @@ images [{"path": "a.jpg", "keywords": ["bedroom", "punishment: 4"]}]
//   @@ media                                      (every item loads, 10 s long)
//   @@ media {"a.mp3": "failed", "b.mp3": 4000}   (that one fails to load, that one is 4 s long)
//   @@ workLimit 200000             (the type analysis's work limit)
//   @@ time                         (also gives the compile's time, best of 3)
//   @@ checks                       (also gives the run-time checks in the plan)
//   (the script's lines, up to the next `===`)
//   @@ file part2.tease
//   (a second file's lines; without `@@ file` the script is main.tease)
// Every `@@` line but `@@ file` may stand anywhere in the case. Lines count from the script's first line, `@@` left out.
//
// The answers come in the order the script asks. A string is what the player types or the text of the button they press:
// a form's field label steps or opens that field, the next string fills an opened one, the submit label sends the form.
// At `importText` it is the text to import, whatever it says: `{"kind": "cancel"}` cancels. A picture, for `askImage` or
// `takePhoto`, is given as a payload, which the refusal of a string there names.
// `{"press": TEXT}` presses a permanent button; `{"waitMs": N}` lets N ms pass with the player doing nothing; any other
// object is handed over as a raw completion payload (docs/runtime/INTERACTIONS.md, docs/runtime/VALUES-AND-STORAGE.md).
// Reading time is zero, so only waits, timers and written reading times move the clock. A play stops where no answer is
// left, at the end, at a failure, after 5 s of work, or after 600 steps.
//
// --only plays the cases it names. --full cuts no line and leaves none out. --tree plays with the built tree there, as
// the probe's own --tree.
// --check plays nothing, so it runs before a queue job (`sx-ask play` runs it first): it names each line that is not as
// above, then each name a script may not declare, protected or already in use (`TSV001`), as `probe --syntax` says it,
// whatever commit plays the case. The rules are those of the built tree --tree names, or without it of this checkout's
// source, which needs no build and takes some 1 s more to load. It passes a case with `TSV001` in an `@@ expect`
// line, which asks about that error or is for a commit that changes the rule, and says nothing of other compile errors.
// The cases play in a process of their own (`play-child.mjs`): one that takes 40 s, or ends that process, is said to and
// the next goes on. With --limit the whole call ends after that many seconds, and says so.
// --json prints one JSON line per case instead, for a program: `name`, `index`, `ms`, then `stopped` (why the case did not
// end), or `diagnostics`, `plan` (a hash of it), `lines`, `end` and `stored`, and `threw`, `limited` (too much work to play
// whole) or `restore` (where the two plays differ) where there is something to say.
// With --saves-from `lines`, `end` and `stored` are empty, and `builds` gives per `form` the first engine's play, its
// `waits` and its `saves`: `from` and `to`, their waits; `answer`, `same`, `parts` (with `line`, `first`, `second` and
// `own`), `refused`, `threw`, `unsaved` (the first engine makes no save there) or `limited`; and `why`.
// Exit status: 0 once every case is printed, whatever it gave; 1 where --limit ended the call, or --check found a name;
// 2 usage, a file not as above, a missing build, or a module or export the player reads that the build lacks.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { keptCount, keptLines } from "./play-kept.mjs";
import { optionsOf as compileOptionsOf, readCases } from "./play-cases.mjs";

const usage =
  "Usage: pnpm run probe --play [--tree <folder>] [--only NAME[,NAME...]] [--full] [--json] [--limit <seconds>] <cases.txt...>\n" +
  "  pnpm run probe --play --saves-from <folder> [--tree <folder>] [the options above] <cases.txt...>\n" +
  "  pnpm run probe --play --check [--tree <folder>] <cases.txt...>\n" +
  "(the form of a cases file: tools/probe/play.mjs' header)";
const caseLimitMs = 40_000;
const loadLimitMs = 60_000;

/** Runs `probe.mjs --play` with the arguments after it and gives its exit status. */
export async function playCommand(args) {
  const { options, files, wrong } = optionsOf(args);
  if (wrong !== undefined) return refused(`${wrong}\n${usage}`);
  const cases = [];
  const faults = [];
  for (const path of files) {
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      return refused(`Cannot read ${path}: ${error.message}`);
    }
    const read = readCases(text, path);
    cases.push(...read.cases.map((one) => ({ ...one, from: path })));
    faults.push(...read.faults);
  }
  if (faults.length > 0) return refused(faults.join("\n"));
  const absent = options.only?.filter((name) => !cases.some((one) => one.name === name)) ?? [];
  if (absent.length > 0) return refused(`No case is named ${absent.join(", ")}.`);
  if (options.check && options.tree === undefined) return checkedNames(cases);
  const tree = resolve(options.tree ?? fileURLToPath(new URL("../..", import.meta.url)));
  const saved = options["saves-from"];
  // (the tree that compiles and plays the cases, then the one whose engine goes on with its saves)
  const trees = saved === undefined ? [tree] : [resolve(saved), tree];
  for (const each of trees)
    if (!existsSync(join(each, "dist/src/index.js")))
      return refused(`No build at ${join(each, "dist/src")}. Run pnpm run build:typescript first.`);
  if (options.check) return checkedNames(cases, tree);
  const chosen = cases.filter(({ name }) => options.only?.includes(name) ?? true);
  const seen = new Set();
  const builds = [];
  const status = await playAll(chosen, trees, options.limit, (record) => {
    const one = chosen[record.index];
    if (options.json) return console.log(JSON.stringify({ name: one.name, ...record }));
    builds.push(...(record.builds ?? []));
    const twice = seen.has(one.name) ? " (NAME USED TWICE)" : "";
    seen.add(one.name);
    console.log([`=== ${one.name}${twice}`, ...linesOf(one, record, options.full)].join("\n"));
  });
  if (saved !== undefined && !options.json) console.log(keptCount(builds));
  return status;
}

function optionsOf(args) {
  const options = { full: false, json: false, check: false };
  const files = [];
  const left = [...args];
  while (left.length > 0) {
    const arg = left.shift();
    if (["--full", "--json", "--check"].includes(arg)) options[arg.slice(2)] = true;
    else if (["--tree", "--saves-from", "--only", "--limit"].includes(arg)) {
      const value = left.shift();
      if (value === undefined) return { wrong: `${arg} needs a value.` };
      options[arg.slice(2)] = value;
    } else if (arg.startsWith("--")) return { wrong: `Unknown option ${arg}` };
    else files.push(arg);
  }
  if (options.check && options["saves-from"] !== undefined)
    return { wrong: "--check plays nothing: leave --saves-from out." };
  options.only = options.only?.split(",");
  if (options.limit !== undefined && !(Number(options.limit) > 0))
    return { wrong: `--limit takes a number of seconds above 0, not ${options.limit}.` };
  return files.length === 0 ? { wrong: "Give a cases file." } : { options, files };
}

function refused(message) {
  console.error(message);
  return 2;
}

/**
 * Names on standard error each name the `cases` may not declare, by cases file and case, and gives --check's status; the
 * rules are those of the built `tree`, or without one of the source.
 */
async function checkedNames(cases, tree) {
  const asked = cases.filter(({ expect }) => !expect.some((line) => line.includes("TSV001")));
  const { protectedNamesOf } = await import("./syntax.mjs");
  const named = await protectedNamesOf(
    asked.map((one) => ({ name: one.name, files: one.files, options: compileOptionsOf(one) })),
    tree,
  );
  const lines = named.flatMap((found, index) =>
    found.map((line) => `${asked[index].from}: ${line}`),
  );
  if (lines.length === 0) return 0;
  console.error(lines.join("\n"));
  console.error(
    "Rename it; or, to play the case for this error or on a commit that allows the name, put TSV001 in an @@ expect line of it.",
  );
  return 1;
}

/** Plays `cases` in order, each record given to `print` as it comes; a child that ends early is followed by another. */
async function playAll(cases, trees, limit, print) {
  const until = limit === undefined ? Infinity : performance.now() + Number(limit) * 1000;
  let next = 0;
  while (next < cases.length) {
    const from = next;
    const ended = await playFrom(cases.slice(from), trees, until, (record) => {
      next = from + record.index + 1;
      print({ ...record, index: from + record.index });
    });
    if (next === cases.length) break;
    const { name } = cases[next];
    if (ended.whole) {
      console.error(
        `STOPPED at the call's limit of ${limit} s, at the case ${name}: it and ${cases.length - next - 1} after it did not play.`,
      );
      return 1;
    }
    if (!ended.loaded)
      return refused(`The player did not load the build at ${trees.join(" or ")}.`);
    // (`tree.mjs` has named the module or export the build lacks)
    if (ended.code === 2) return 2;
    // (a case that ended the process is tried once more, first in the next one, before it is blamed)
    if (ended.why === undefined && next > from) continue;
    print({ index: next, stopped: ended.why ?? "ended the player's process" });
    next += 1;
  }
  return 0;
}

/** One child over `cases`, until it ends or a limit ends it: `why` a case's own, `whole` the call's. */
function playFrom(cases, trees, until, print) {
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("play-child.mjs", import.meta.url)), ...trees],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const ended = {};
    let timer;
    const allow = (ms, why) => {
      clearTimeout(timer);
      const left = Math.max(0, until - performance.now());
      timer = setTimeout(
        () => {
          if (left <= ms) ended.whole = true;
          ended.why = why;
          child.kill("SIGKILL");
        },
        Math.min(ms, left),
      );
    };
    allow(loadLimitMs);
    createInterface({ input: child.stdout }).on("line", (line) => {
      // (a line given at the output's end has no line end: a child ended halfway it, so its case gave no record)
      if (child.stdout.readableEnded) return;
      const said = JSON.parse(line);
      ended.loaded = true;
      if (said.index !== undefined) print(said);
      allow(caseLimitMs, `took ${caseLimitMs / 1000} s`);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      done({ ...ended, code });
    });
    // (a child that ended early takes no more input; its end says why)
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(cases));
  });
}

/** A record as text, for a reader: long lines cut and at most 40 of the play's, unless `full` (`sx-ask` reads it too). */
export function linesOf(one, record, full) {
  const cut = (text, most) => (full || text.length <= most ? text : `${text.slice(0, most)}…`);
  const lines = one.expect.map((line) => `expect: ${line}`);
  if (record.stopped !== undefined) lines.push(`STOPPED: ${record.stopped}`);
  else {
    lines.push(...(record.notes ?? []));
    for (const [severity, code, at, message] of record.diagnostics)
      lines.push(`${severity} ${code} at ${at}: ${message}`);
    lines.push(...(record.refusal ?? []).map((line) => cut(line, 300)));
    if (record.plan !== null && record.diagnostics.length === 0) lines.push("compiles clean");
    if (record.checks !== undefined) {
      lines.push(`run-time checks in the plan: ${record.checks.length || "none"}`);
      const shown = full ? record.checks : record.checks.slice(0, 20);
      lines.push(...shown.map((check) => `  ${cut(check, 240)}`));
    }
    const told = (play) => playLines(play, full, cut);
    lines.push(...told(record));
    if (record.builds !== undefined) lines.push(...keptLines(record.builds, told));
    if (record.restore !== undefined) lines.push(`RESTORE DIFFERS: ${cut(record.restore, 300)}`);
    if (record.threw !== undefined) lines.push(`THREW: ${record.threw}`);
  }
  return lines.map((line) => `  ${line}`);
}

/** The lines a play gave, its end and what it stored, as `linesOf` cuts them. */
function playLines({ lines, end, stored, limited }, full, cut) {
  const shown = full ? lines : lines.slice(0, 40);
  // (what the script says is read whole more often than the settings of a request or a stage)
  const told = shown.map((line) => cut(line, /^(requested|stage)/.test(line) ? 300 : 600));
  if (shown.length < lines.length)
    told.push(`… ${lines.length - shown.length} more lines (--full)`);
  if (end !== "" && end !== undefined)
    told.push(`end: ${end}${stored === "" ? "" : `; stored ${cut(stored, 300)}`}`);
  if (limited !== undefined) told.push(`NOT PLAYED WHOLE: ${limited}`);
  return told;
}

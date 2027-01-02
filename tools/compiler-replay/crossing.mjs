// `crossing <file.mjs>... (<base> <head> | [<base>] --patch <file> --onto <commit>) --owner <owner>
// [--for review|ready|lead] [--json <file>] [--jobs <id,id,…>] [--dry]` (#9086): right scripts crossed with mistakes, and
// whether the parser of the head tells of each script exactly the errors of its mistakes, beside the base's. The trees,
// `--patch`, `--for`, `--jobs` and `--dry` are as for `messages` (`messages.mjs`). Run it as a background command.
//
// Several files, as `crossings/*.mjs` for a change to the parser, are one campaign and one wait (#9508): every file is
// read before anything is queued. No two may have one name, by which their jobs are told apart. The last two words are the
// commits; with `--patch` the last word is the base, unless it ends in `.mjs`: then it is a file.
//
// The wait ends after 50 minutes, which a busy queue can outlast: exit 3, and what it prints begins with `PARTIAL:`, how
// many of its jobs it read and how many have not ended (`apart.mjs`' `partialLines`); each count of scripts that lacks
// some says `partial` too. The others run on. For those, run the same command with `--jobs`, which the next line gives,
// also as a background command: it queues nothing, waits for the jobs that still run and reads theirs too. A job that
// ended badly is named and stays short, so the counts are whole only after a new run without `--jobs`.
//
// The crossing is a module without imports of its own, as those in `crossings/`, whose scripts and `told` depend on nothing
// but the module, so that it gives the same list each time (no `Math.random()` without a seed of its own):
//   braces.mjs     the `{` of a block lost or doubled, alone or beside a second mistake (#9052, #9062)
//   heads.mjs      a mistake in brackets in a block's head, above it or in the branch before it (#9049)
//   clauses.mjs    the same before every clause of an `if` or a `switch`, by the layout of the clauses (#9049)
//   brackets.mjs   a bracket not closed, or closed by a `}`, in a block with or without its `{` (#9065)
//   first-cue.mjs  the `{` of a play block's first cue lost, and calls that look like such a cue (#9055)
// Its default export is a generator that takes `mistake` and yields `{ group, name, script }`: a right script as text, in
// which `mistake({ right, wrong, told })` stands wherever a mistake is. The script is right with every `right` in place
// and has all its mistakes with every `wrong`. A script without a mistake counts too, as one that has to stay as it is.
//   told   the error of this mistake, by what it has of `{ code, message, at, line, column, rest }`, as
//          `{ code: "TSP012", at: 4 }`, or a function of these that says whether it is the one; for several errors a list,
//          one for each. `at` and `line` count from where the mistake starts, `column` from 0, and `rest` is the script
//          from the error on. Without `told` the errors of the mistake are those that the head gives for the script with
//          this mistake alone: for a second mistake, whose own errors are not in question.
// The generator's second argument gives the errors of a mistake in braces, which depend on the script behind it: `BRACES`
// in `crossing-play.mjs`.
// Refused before anything is queued: a mistake whose `right` or `wrong` is no text (a number), that changes nothing, or
// that was made and does not stand in the script.
// Refused when the jobs are read: a list that is not this checkout's. The jobs share the scripts by number, each from a
// list it writes itself, so with another list in one of them some scripts would count twice and others never.
//
// Where the error of a mistake without a `told` stands beside another mistake is worked out from the length of the other,
// which is certain only where the words around it, each up to a blank, are the same as without the other. Elsewhere the
// script is `unclear` (#9186): the other mistake touches the text from this one to its error, or changes the word before
// or behind that text or the blanks up to it; or such a word may stand in a comment, as its line has a comment's sign, one
// in a text (`"https://a"`) too.
//
// It prints the trees and per group how many scripts, and of these how many
//   right        have exactly the errors of their mistakes, one for each `told`, on the head, and on the base
//   told         have an error for each `told`, whatever else they have, on the head, and on the base
//   worse        are right on the base and not on the head
//   lost         have errors of their mistakes that the base's errors meet together, one each, and the head's do not
//   new          have an error on the head that is of none of their mistakes, and that the base does not give there
//   more, fewer  have more errors than on the base, or fewer
//   same         have the base's errors, letter for letter; `other words`: at the same places, in other words
// Two kinds are in none of these counts, nor in the exit, so whoever gives a count names their number beside it:
//   left out     the right form has an error on the head: a fault of the crossing, or of the head
//   unclear      the place of an error is not certain (above): give that mistake a `told`, or put a word between the two
// Then the shortest scripts that are worse, lost, new, more or unclear. With several files each has these lines of its own,
// and at the end stand how many scripts of all were played and, where any was, their counts together. `--json` holds the
// counts and every script that is unclear, not right or not the same, whole, with the errors it should have (without those
// of a `told`; of an unclear one, by the guess), the base's and the head's; with several files that of each by its path.
//
// What it does not see: errors of the type checker, as it reads each script with `parse` alone; whether an error's words
// help, or its hint compiles (`probe.mjs --follow`); a mistake without a `told` that the head tells wrongly on its own,
// which it takes for right; and any form that is not in the crossing. A script counts as not right too where the head
// tells a mistake without a `told` with another code or at another place than alone, as a parser may that lost its way at
// the other one: its row in `--json` shows both, and a `told` can take either.
//
// The modules in `crossings/` have a `told` for every mistake, each naming the place where `main`'s parser told it when it
// was written, not what a specification says (#9313). So a mistake that the parser tells with knock-on errors on its own
// counts as not right there, on the base too; and a parser change that moves or renames one of these errors on purpose
// changes it in the module, or in `BRACES`, in the same pull request.
//
// Exit 0 when no script of any file is worse, lost, new or more, 1 when one is, 2 on a usage error, a wrong crossing or a
// refused submit, 3 where a job did not end, or not well (as where more than ten of the errors looked for in a script vie
// for the same), or left no counts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { treesOf } from "../count-run.mjs";
import { endedOf, ranOn } from "./apart.mjs";
import { queueBatch } from "./base-records.mjs";
import { Usage, forWhom, jsonWriter, printDry, quoted, treesAsked, usage } from "./common.mjs";
import { WRONG, listed } from "./crossing-play.mjs";
import { lines } from "./results.mjs";

const PLAY = fileURLToPath(new URL("crossing-play.mjs", import.meta.url));
/** The scripts of one job, and the most jobs: 550,000 take about two minutes in each of 16 (2026-12-29). */
const [PER_JOB, MOST_JOBS] = [10_000, 16];
/** How many scripts of each kind that is wrong are shown. */
const SHOWN = 2;

/** How many scripts the crossing at `file` has, its `jobs`, and the sha256 of its `list`: a wrong mistake stops here. */
async function listOf(file) {
  try {
    let size = 0;
    const { scripts, digest } = listed(await import(pathToFileURL(file).href));
    for (const _ of scripts) size += 1;
    if (size === 0) throw new Error("it yields no script");
    return { file, size, jobs: Math.min(MOST_JOBS, Math.ceil(size / PER_JOB)), list: digest() };
  } catch (error) {
    throw new Usage(`crossing: ${file}: ${error.message}`);
  }
}

function submissions(campaign, owner, commits, { file, jobs }) {
  const { trees, headTree } = treesOf(
    { ...commits, "head-patch": commits.patch?.file },
    "a head named by its patch, file and sha256",
  );
  const given = (at) => `"$SX_IN"/${quoted(path.basename(at))}`;
  const of = ["--owner", owner, "--campaign", campaign, ...trees, "--in", file, "--in", PLAY];
  return Array.from({ length: jobs }, (_, i) => [
    "--name",
    `${path.basename(file, ".mjs")}-${i}of${jobs}`,
    ...of,
    "--class",
    "light",
    "--timeout",
    "10m",
    "--",
    "bash",
    "-c",
    `node ${given(PLAY)} --play "$SX_TREE_base" ${headTree} ${given(file)} ${i}/${jobs} "$SX_OUT/rows.jsonl" > "$SX_OUT/counts.jsonl"`,
  ]);
}

const add = (sum, counts) => {
  for (const [key, count] of Object.entries(counts)) sum[key] = (sum[key] ?? 0) + count;
  return sum;
};

/** The counts of a file's jobs together, by group. They have to be the parts of one run, each once, of this `list`. */
function together(parts, { jobs, list }) {
  const shares = parts.map(({ share }) => share);
  if (new Set(shares).size < shares.length || shares.some((one) => !one.endsWith(`/${jobs}`)))
    throw new Usage(`--jobs: not the parts of one run, each once: ${shares.join(", ")}`);
  const others = parts.filter((part) => part.list !== list).map(({ share }) => share);
  if (others.length > 0)
    throw new Usage(
      `crossing: part ${others.join(", ")} wrote another list of scripts than this checkout: the module has to give the same each time`,
    );
  const groups = Object.create(null);
  for (const part of parts)
    for (const [group, counts] of Object.entries(part.groups)) add((groups[group] ??= {}), counts);
  return groups;
}

/** A group's counts, which say so where they may lack some of its scripts. */
const lineOf = ([group, counts], isWhole) =>
  [
    [
      `${group}: ${counts.scripts}${isWhole ? "" : " (partial)"} scripts`,
      ...(counts.invalid > 0 ? [`${counts.invalid} left out`] : []),
      ...(counts.unclear > 0 ? [`${counts.unclear} unclear`] : []),
    ].join(", "),
    `right ${counts.right}, on the base ${counts.baseRight}`,
    `told ${counts.told}, on the base ${counts.baseTold}`,
    [...WRONG, "fewer"].map((key) => `${key} ${counts[key]}`).join(", "),
    `same ${counts.same}, other words ${counts.words}`,
  ].join(" | ");

function shownOf(rows, key) {
  const found = rows
    .filter(({ kinds }) => kinds.includes(key))
    .sort((a, b) => a.script.length - b.script.length);
  return found.slice(0, SHOWN).flatMap(({ group, name, script, wanted, base, head }) => [
    `${key}: ${group}: ${name}`,
    script.trimEnd().replace(/^/gmu, "    "),
    `  other mistakes: ${wanted.join(", ") || "none"}`,
    ...[
      ["base", base],
      ["head", head],
    ].map(([tree, errors]) => `  ${tree}: ${errors.join(" · ") || "no error"}`),
  ]);
}

/** The counts of all groups together, and how many scripts were `played`, those in no count included. */
function totalOf(groups) {
  const all = Object.values(groups).reduce(add, {});
  const { scripts = 0, invalid = 0, unclear = 0 } = all;
  return { all, played: scripts + invalid + unclear };
}

/** How many scripts of all were played, which says so where some were not. */
const playedOf = (played, size) =>
  `${played}${played === size ? "" : " (partial)"} of ${size} scripts`;

export async function crossing({ positional, options }) {
  const last = positional.length > 1 && !positional.at(-1).endsWith(".mjs") ? 1 : 0;
  const commits = options.patch === undefined ? 2 : last;
  const files = positional.slice(0, positional.length - commits).map((file) => path.resolve(file));
  if (files.length === 0) throw usage("crossing");
  const { owner } = options;
  const trees = treesAsked("crossing", positional.slice(files.length), options);
  const json = jsonWriter(options.json);
  const names = files.map((file) => path.basename(file));
  const twin = names.find((name, at) => names.indexOf(name) !== at);
  if (twin !== undefined) throw new Usage(`crossing: two files are named ${twin}`);
  const crossings = [];
  for (const file of files) crossings.push(await listOf(file));
  const labels = files.map((file) => path.basename(file, ".mjs"));
  const campaign = `crossing-${labels.join("-")}-${trees.campaign}`;
  const jobs = crossings
    .flatMap((one) => submissions(campaign, owner, trees.commits, one))
    .map((args) => [...forWhom(options.for), ...args]);
  if (options.jobs === undefined && options.dry) {
    printDry(jobs);
    return 0;
  }
  const ids = options.jobs?.split(",") ?? queueBatch(jobs, (text) => process.stderr.write(text));
  if (ids.length !== jobs.length)
    throw new Usage(`--jobs: ${ids.length} jobs, where a run of this has ${jobs.length}`);
  const size = crossings.reduce((sum, one) => sum + one.size, 0);
  const again = `node tools/compiler-replay.mjs crossing ${files.map(quoted).join(" ")} ${trees.args} --owner ${owner} ${options.json === undefined ? "" : `--json ${quoted(options.json)} `}--jobs ${ids.join(",")}`;
  const { ended, short, partial } = endedOf(campaign, owner, ids, { length: size }, again);
  const results = crossings.map((one) => {
    const own = ended.splice(0, one.jobs);
    ranOn(own, trees.recorded, {
      [path.basename(one.file)]: readFileSync(one.file),
      [path.basename(PLAY)]: readFileSync(PLAY),
    });
    const made = own.filter(Boolean);
    const read = (name) => made.flatMap(({ out }) => lines(path.join(out, name)));
    const groups = together(read("counts.jsonl"), one);
    return { ...one, groups, rows: read("rows.jsonl") };
  });
  const { all, played } = totalOf(results.flatMap(({ groups }) => Object.values(groups)));
  process.stdout.write(
    [
      ...partial,
      trees.line,
      ...results.flatMap(({ file, size: ofFile, groups, rows }) => [
        `${playedOf(totalOf(groups).played, ofFile)} of ${file}`,
        ...Object.entries(groups).map((group) => lineOf(group, totalOf(groups).played === ofFile)),
        ...[...WRONG, "unclear"].flatMap((key) => shownOf(rows, key)),
      ]),
      ...(results.length > 1 ? [`${playedOf(played, size)} of ${results.length} files`] : []),
      ...(results.length > 1 && played > 0 ? [lineOf(["all", all], played === size)] : []),
    ]
      .map((line) => `${line}\n`)
      .join(""),
  );
  const kept = results.map(({ file, groups, rows }) => [
    file,
    { crossing: file, ...trees.named, groups, rows },
  ]);
  json(kept.length === 1 ? kept[0][1] : Object.fromEntries(kept));
  if (short.length > 0 || played !== size) return 3;
  return WRONG.some((key) => all[key] > 0) ? 1 : 0;
}

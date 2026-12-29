// `crossing <file.mjs> (<base> <head> | [<base>] --patch <file> --onto <commit>) --owner <owner> [--json <file>]
// [--jobs <id,id,…>] [--dry]` (#9086): right scripts crossed with mistakes, and whether the parser of the head tells of each
// script exactly the errors of its mistakes, beside the base's. The trees, `--patch`, `--jobs` and `--dry` are as for
// `messages` (`messages.mjs`). Run it as a background command.
//
// The crossing is a module without imports of its own, as those in `crossings/`, whose scripts and `told` may depend on
// nothing but the module:
//   braces.mjs     the `{` of a block lost or doubled, alone or beside a second mistake (#9052, #9062)
//   heads.mjs      a mistake in brackets in a block's head, above it or in the branch before it (#9049)
//   clauses.mjs    the same before every clause of an `if` or a `switch`, by the layout of the clauses (#9049)
//   brackets.mjs   a bracket not closed, or closed by a `}`, in a block with or without its `{` (#9065)
//   first-cue.mjs  the `{` of a play block's first cue lost, and calls that look like such a cue (#9055)
// Its default export is a generator that takes `mistake` and yields `{ group, name, script }`: a right script as text, in
// which `mistake({ right, wrong, told })` stands wherever a mistake is. The script is right with every `right` in place
// and has all its mistakes with every `wrong`. A script without a mistake counts too, as one that has to stay as it is.
//   told   `({ code, message, at, line, column }) => boolean`, whether an error is this mistake's: `at` and `line` count
//          from where the mistake starts, `column` from 0. Without it the errors of the mistake are those that the head
//          gives for the script with this mistake alone: for a second mistake, whose own errors are not in question.
// Refused before anything is queued: a mistake that changes nothing, or that was made and does not stand in the script.
//
// Two things are only for these five, which were read for them in review and give their recorded counts (`REVIEWED`). In
// another module, one put beside them included, either could give a wrong count without a word, so it is refused, with the
// reason (#9186):
//   parts        the jobs share the scripts by number, so each has to write the same list; another module is one job
//   no `told`    for a mistake beside another: where its error stands is worked out from the length of the other, which
//                is a guess where the two touch, and a script with a wrong guess counts as not right. Another module
//                gives a `told` to each mistake of a script that has more than one
//
// It prints the trees and per group how many scripts, and of these how many
//   right        have exactly the errors of their mistakes, one for each `told`, on the head, and on the base
//   told         have an error for each `told`, whatever else they have, on the head, and on the base
//   worse        are right on the base and not on the head
//   lost         have errors of their mistakes that the base's errors meet together, one each, and the head's do not
//   new          have an error on the head that is of none of their mistakes, and that the base does not give there
//   more, fewer  have more errors than on the base, or fewer
//   same         have the base's errors, letter for letter; `other words`: at the same places, in other words
// `left out` are those whose right form has an error on the head: a fault of the crossing, or of the head. Then the
// shortest scripts that are worse, lost, new or more. `--json` holds the counts and every script that is not right or not
// the same, whole, with the errors it should have (without those of a `told`), the base's and the head's.
//
// What it does not see: errors of the type checker, as it reads each script with `parse` alone; whether an error's words
// help, or its hint compiles (`probe.mjs --follow`); a second mistake that the head tells wrongly on its own, which it
// takes for right; and any form that is not in the crossing.
//
// Exit 0 when no script is worse, lost, new or more, 1 when one is, 2 on a usage error, a wrong crossing or a refused
// submit, 3 where a job did not end, or not well (as where more than ten mistakes of a script vie for the same errors), or
// left no counts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { treesOf } from "../count-run.mjs";
import { endedOf, ranOn } from "./apart.mjs";
import { queueBatch } from "./base-records.mjs";
import { Usage, jsonWriter, printDry, quoted, treesAsked, usage } from "./common.mjs";
import { WRONG, scriptsOf } from "./crossing-play.mjs";
import { lines } from "./results.mjs";

const PLAY = fileURLToPath(new URL("crossing-play.mjs", import.meta.url));
const REVIEWED = ["braces", "heads", "clauses", "brackets", "first-cue"].map((name) =>
  fileURLToPath(new URL(`crossings/${name}.mjs`, import.meta.url)),
);
/** The scripts of one job, and the most jobs: 550,000 take about two minutes in each of 16 (2026-12-29). */
const [PER_JOB, MOST_JOBS] = [10_000, 16];
/** How many scripts of each kind that is wrong are shown. */
const SHOWN = 2;

export const isReviewed = (file) => REVIEWED.includes(file);

/** How many scripts the crossing at `file` has: a wrong mistake stops here, and in a module not `reviewed`, one untold. */
async function sizeOf(file, reviewed) {
  try {
    let size = 0;
    for (const { group, name, mistakes } of scriptsOf(await import(pathToFileURL(file).href))) {
      if (!reviewed && mistakes.length > 1 && mistakes.some(({ told }) => told === undefined))
        throw new Error(
          `${group}, ${name}: a mistake beside another needs its \`told\`: where its error stands there is not certain`,
        );
      size += 1;
    }
    if (size === 0) throw new Error("it yields no script");
    return size;
  } catch (error) {
    throw new Usage(`crossing: ${file}: ${error.message}`);
  }
}

function submissions(campaign, owner, commits, file, count) {
  const { trees, headTree } = treesOf(
    { ...commits, "head-patch": commits.patch?.file },
    "a head named by its patch, file and sha256",
  );
  const given = (at) => `"$SX_IN"/${quoted(path.basename(at))}`;
  const of = ["--owner", owner, "--campaign", campaign, ...trees, "--in", file, "--in", PLAY];
  // (a light job may take ten minutes at most, too short for all scripts of a large module at once)
  const how = count > 1 ? ["--class", "light", "--timeout", "10m"] : ["--timeout", "60m"];
  return Array.from({ length: count }, (_, i) => [
    "--name",
    `crossing-${i}of${count}`,
    ...of,
    ...how,
    "--",
    "bash",
    "-c",
    `node ${given(PLAY)} --play "$SX_TREE_base" ${headTree} ${given(file)} ${i}/${count} "$SX_OUT/rows.jsonl" > "$SX_OUT/counts.jsonl"`,
  ]);
}

/** The counts of the jobs together, by group. `jobs` jobs have to be the parts of one run, each once. */
function together(parts, jobs) {
  const shares = parts.map(({ share }) => share);
  if (new Set(shares).size < shares.length || shares.some((one) => !one.endsWith(`/${jobs}`)))
    throw new Usage(`--jobs: not the parts of one run, each once: ${shares.join(", ")}`);
  const groups = Object.create(null);
  for (const part of parts)
    for (const [group, counts] of Object.entries(part.groups)) {
      const sum = (groups[group] ??= {});
      for (const [key, count] of Object.entries(counts)) sum[key] = (sum[key] ?? 0) + count;
    }
  return groups;
}

const lineOf = ([group, counts]) =>
  [
    `${group}: ${counts.scripts} scripts${counts.invalid > 0 ? `, ${counts.invalid} left out` : ""}`,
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

export async function crossing({ positional: [given, ...asked], options }) {
  if (given === undefined) throw usage("crossing");
  const { owner } = options;
  const trees = treesAsked("crossing", asked, options);
  const json = jsonWriter(options.json);
  const file = path.resolve(given);
  const reviewed = isReviewed(file);
  const size = await sizeOf(file, reviewed);
  const campaign = `crossing-${path.basename(file, ".mjs")}-${trees.campaign}`;
  let ids = options.jobs?.split(",");
  if (!reviewed && ids?.length > 1)
    throw new Usage(
      `--jobs: ${file} runs as one job: only the five reviewed crossings are known to write the same scripts in each`,
    );
  if (ids === undefined) {
    const count = reviewed ? Math.min(MOST_JOBS, Math.ceil(size / PER_JOB)) : 1;
    const jobs = submissions(campaign, owner, trees.commits, file, count);
    if (options.dry) {
      printDry(jobs);
      return 0;
    }
    ids = queueBatch(jobs, (text) => process.stderr.write(text));
  }
  const again = `node tools/compiler-replay.mjs crossing ${quoted(file)} ${trees.args} --owner ${owner} ${options.json === undefined ? "" : `--json ${quoted(options.json)} `}--jobs ${ids.join(",")}`;
  const { ended, short } = endedOf(campaign, owner, ids, { length: size }, again);
  ranOn(ended, trees.recorded, {
    [path.basename(file)]: readFileSync(file),
    [path.basename(PLAY)]: readFileSync(PLAY),
  });
  const made = ended.filter(Boolean);
  const read = (name) => made.flatMap(({ out }) => lines(path.join(out, name)));
  const groups = together(read("counts.jsonl"), ids.length);
  const rows = read("rows.jsonl");
  const played = Object.values(groups).reduce(
    (n, { scripts, invalid }) => n + scripts + invalid,
    0,
  );
  process.stdout.write(
    [
      trees.line,
      `${played} of ${size} scripts of ${file}`,
      ...Object.entries(groups).map(lineOf),
      ...WRONG.flatMap((key) => shownOf(rows, key)),
    ]
      .map((line) => `${line}\n`)
      .join(""),
  );
  json({ crossing: file, ...trees.named, groups, rows });
  if (short.length > 0 || played !== size) return 3;
  return Object.values(groups).some((counts) => WRONG.some((key) => counts[key] > 0)) ? 1 : 0;
}

// A compiler pull request's replay of its base against its head, through the queue, in these steps:
//
//   node tools/compiler-replay.mjs submit <base> <head> --owner <owner> [--campaign <prefix>]
//     [--baseline [--store [--capped [--github]]] [--fill] | --baseline --computed | --two-trees] [--full-sizes]
//     [--costs <results folder>]
//     [--target <seconds>] [--priority <level>] [--dry]
//     (it reads the base's store where one holds the sizes asked, as --baseline does, and says so first; with
//     --two-trees, or where the base has no store, it runs both trees; --baseline is refused there, as the queue would
//     fill a full store for it, unless given --fill, #7764;
//     its set reads the base from an earlier run's results where they fit, but with --two-trees, --store or --computed,
//     #7779;
//     --baseline stores the head's runs for sx-fill adopt, capped: up to 256, none of copies' heap shards, #5829, nor
//     of the runs tests/families/daily-runs.json names, #7282;
//     every size with --full-sizes, or with --store without --capped; --store, a landing's, queues at the queue's
//     level landing unless --priority names another;
//     --github, landing-submit's: the head's capped store is made on GitHub's free runners where sx-fill landing takes
//     it, and the area jobs, which run nothing, wait for it and compare it with the base's; else as without it;
//     --computed, the daily full run, compares the base's full store with the head's, every size, and runs no area
//     again: refused where either store is not complete; its set runs both trees, at the queue's level background
//     unless --priority names another)
//     e.g. CASES_JSON=/path/to/corpus-cases.json node tools/compiler-replay.mjs submit main 9f3c2e1 --owner o4-i4321 --campaign i4321-replay --dry
//   node tools/compiler-replay.mjs collect <prefix> --owner <owner> [--results <folder>] [--json <file>] [--full-sizes]
//     [--replace <job>=<job>]...
//     reads a campaign `submit` queued
//     e.g. node tools/compiler-replay.mjs collect i4321-replay --owner o4-i4321
//   node tools/compiler-replay.mjs rerun-shard <prefix> <base> <head> <job> --owner <owner> [--baseline] [--host <host>] [--dry]
//     e.g. CASES_JSON=/path/to/corpus-cases.json node tools/compiler-replay.mjs rerun-shard i4321-replay main 9f3c2e1 5f0c1a2b3c4d5e --owner o4-i4321 --dry
//   node tools/compiler-replay.mjs rerun-stalls <prefix> <base> <head> --owner <owner> [--memory <MB>] [--host <host>]
//     e.g. node tools/compiler-replay.mjs rerun-stalls i4321-replay main 9f3c2e1 --owner o4-i4321
//   node tools/compiler-replay.mjs aside <prefix> <base> <head> --owner <owner> --declare <file>
//     e.g. CASES_JSON=/path/to/corpus-cases.json node tools/compiler-replay.mjs aside i4321-replay main 9f3c2e1 --owner o4-i4321 --declare /path/to/aside.json
//   node tools/compiler-replay.mjs plan-checks <plan.json>...
//     e.g. node tools/compiler-replay.mjs plan-checks /path/to/plan.json
//   node tools/compiler-replay.mjs evidence <base> <head> --owner <owner> [--areas set|""] [--packages <folder>]...
//     [--two-trees] [--no-checks] [--priority <level>] …
//     (the set and the packages read the base from an earlier run's results where they fit, but with --two-trees, #7779)
//     (--packages current: the current set of the converted Teases, tools/compiler-replay/current-set.mjs)
//     e.g. CASES_JSON=/path/to/corpus-cases.json node tools/compiler-replay.mjs evidence main 9f3c2e1 --owner o4-i4321 --campaign i4321-evidence --dry
//   node tools/compiler-replay.mjs evidence-report <prefix> --owner <owner> [--json <file>] [--by-change [--jobs <id,id,…>] [--dry]]
//     reads a campaign `evidence` queued: also which errors and warnings of the packages are new, gone or reworded, by
//     code and package, their places in a file beside the report
//     (--by-change: also at which change of a list each moves; it makes those packages again in queue jobs and waits
//     for those: run it as a background command)
//     e.g. node tools/compiler-replay.mjs evidence-report i4321-evidence --owner o4-i4321
//   node tools/compiler-replay.mjs facts area|set <record> --head <tree> (--base <tree> | area's --base-commit <sha>) --out <file>
//     [--memory <MB>] [--timeout <seconds>] [--within <seconds>]
//     e.g. node tools/compiler-replay.mjs facts area /path/to/copies.work.jsonl --head /path/to/head --base /path/to/base --out facts.jsonl
//   node tools/compiler-replay.mjs sources <prefix> --owner <owner> --part <part> (--class <classes> | --place <place>)
//     [--json <file>] [--replace <job>=<job>]...
//     reads a campaign `submit` queued, its classes as `collect` prints them
//     e.g. node tools/compiler-replay.mjs sources i4321-replay --owner o4-i4321 --part joins --class "base plan | head compile error"
//   node tools/compiler-replay.mjs apart <prefix> --owner <owner> [[--part <part>] [--class <classes> | --place <place>] | --sources <file>]
//     [--results <folder>] [--kind <kinds> | --by-change] [--json <file>] [--dry]
//     (what differs in each differing source, base beside head, and how many differ in what a creator would notice or in
//     the analysis alone, --kind for those of one line of these, as printed; or with --by-change at which change of a
//     landing's stack each moves. --sources: those of a file that --json wrote. It makes them again in queue jobs and
//     waits for those; run it as a background command)
//     e.g. CASES_JSON=/path/to/corpus-cases.json node tools/compiler-replay.mjs apart i4321-replay --owner o4-i4321
//   node tools/compiler-replay.mjs apart-packages <prefix> --owner <owner> [--place <package>] [--results <folder>]
//     [--json <file>] [--jobs <id,id,…>] [--dry]
//     (what differs in each package that the evidence of a replay names: which answer, and each work counter, base beside
//     head, with nothing of the package's text. It makes them again in queue jobs and waits for those; run it as a
//     background command)
//     e.g. node tools/compiler-replay.mjs apart-packages i4321-evidence --owner o4-i4321
//   node tools/compiler-replay.mjs messages (<base> <head> | [<base>] --patch <file> --onto <commit>) --owner <owner>
//     [--for review|ready|lead] [--json <file>] [--jobs <id,id,…>] [--dry]
//     (the published errors and warnings, whole and by kind, that differ over every script of the corpus and of the
//     checkout; with --patch the head is that commit with the patch on it, not pushed; --for, here and for crossing,
//     goes to each job it submits: who waits for it, as `sx-job submit` takes it; run it as a background command)
//     e.g. node tools/compiler-replay.mjs messages origin/main HEAD --owner o4-i4321
//   node tools/compiler-replay.mjs crossing <file.mjs>... (<base> <head> | [<base>] --patch <file> --onto <commit>)
//     --owner <owner> [--for review|ready|lead] [--json <file>] [--jobs <id,id,…>] [--dry]
//     (right scripts crossed with mistakes: whether the head's parser tells of each exactly the errors of its mistakes,
//     beside the base's, for each file and for all together; the crossings of earlier changes:
//     tools/compiler-replay/crossings/; run it as a background command; where it ends 3 as jobs outlast its wait, what it
//     prints begins with PARTIAL and what to run: the command with --jobs for those, a new run for a job that failed)
//     e.g. node tools/compiler-replay.mjs crossing tools/compiler-replay/crossings/*.mjs origin/main HEAD --owner o4-i4321
//   node tools/compiler-replay.mjs landing-submit LIST --owner <owner> --out <folder> [--packages <folder>]...
//     [--campaign <prefix>] [--remote <remote>] [--dry]
//     (a builder's too, before the approval: LIST's changes may have no "approval" yet, Q-790;
//     where the batch changes tests/families/, it submits from a checkout of the batch it makes; it prints the
//     sx-job wait, bound at 55m, to start again in a new background command on NOT ENDED; it can take over ten minutes
//     itself: run it as a background command too; --packages current: the current set of the converted Teases)
//     e.g. CASES_JSON=/path/to/corpus-cases.json node tools/compiler-replay.mjs landing-submit /path/to/list.json --owner o4-227 --out ~/work/evidence/o4-227/landing --remote forgejo --dry
//   node tools/compiler-replay.mjs landing-read <folder> [--ledger '#N'=<owner>/<prefix>|<collect.json>]...
//     [--packages-ledger '#N'=<owner>/<prefix>|<evidence-report.json>]... [--notes '#N'=<markdown ledger>]...
//     [--no-difference '#N']...
//     (<folder>, here and for landing-cleanup: the --out of a landing-submit run without --dry, which writes its record)
//     (a replay that shows no difference ends 0, and says for changes given no ledger where it found none, #9851.
//     --notes: a ledger to read by hand, which the reading names and nothing is held against. --no-difference: that
//     change is to change nothing, so it has no ledger: a replay that shows any that no ledger holds names it and ends
//     1, #9656)
//     e.g. node tools/compiler-replay.mjs landing-read <folder> --ledger '#4942'=o4-i2660/i2660-replay
//   node tools/compiler-replay.mjs landing-cleanup <folder> [--voided <prefix>]... [--remote <remote>] [--dry]
//     (--voided: a recorded replay voided or whose submit failed, cleaned up with no landing)
//     e.g. node tools/compiler-replay.mjs landing-cleanup <folder> --remote forgejo --dry
//   node tools/compiler-replay.mjs landing-compare <base> <head> [--recorded <folder>] [--out <folder>]
//     (whether landing-read says the same at two commits, over every recorded landing replay under <folder>, else under
//     ~/work/evidence, and over made-up reports: for a change to the landing read-out; it ends 1 at a difference, and
//     --out keeps both read-outs of a replay that differs)
//     e.g. node tools/compiler-replay.mjs landing-compare origin/main HEAD
//
// `CASES_JSON` is the corpus's cases file, the set `corpus`, `~/work/evidence/replay-corpus/cases.json`
// (tests/families/README.md), which a refusal of it unset names: a JSON array of
// `{ name, files: [{ path, source }] }`. `submit`, `rerun-shard` of a set shard, `aside`, `evidence` with the set,
// and `landing-submit` and `landing-read` read it (`casesFile`), and refuse before they queue anything a file
// read here whose shape is another's, such as a build's own case file of `{ name, source }` rows: that one goes to
// `node tools/probe.mjs --route --run --cases` (#5319).
//
// A usage error prints its step's lines above, the `e.g.` line included. A step takes the options of its row in `STEPS`,
// those its lines above leave out included, and no other: one it does not know, or another step's, is a usage error that
// names it and those the step takes, before the step runs (#9499). So is a word past those the row counts.
//
// Sizes: a source named `…@<n>` runs only up to n = 256 (`tests/families/run.mjs`), except in `submit --full-sizes`,
// `submit --baseline` with `--computed`, or with `--store` without `--capped` (every size), and in a `rerun-shard` of
// a job that ran every size and a `rerun-stalls` of a plan that did; `collect --full-sizes` refuses a part run short
// of them. A `submit --baseline`
// otherwise, `landing-submit`'s too, runs capped (#5829): no case of copies' heap shards either, whose jobs it does not
// queue, nor the runs `tests/families/daily-runs.json` leaves to the daily run (#7282), its head stored as a capped
// store; `collect` names the cap and those runs in its first lines. Shards: `submit` shares
// each area out among shards of about `--target` seconds (900) by recorded seconds, from the work records under
// `--costs`, else the base's fill, else an areas campaign's (`compiler-replay/campaign-records.mjs`), and an area no
// record times in 16 shards by index; `submit --baseline` runs the base baseline's PLAN shards whatever the
// records; `rerun-shard` runs its job's shard. `submit` refuses, before it queues anything, a shard its records
// estimate past the job's 5-hour limit; `submit --baseline` holds an area whose sources need a build here to it by the
// area's total recorded seconds, and is refused where this checkout's `tests/families/` is not the head's, as is a
// capped one's `rerun-shard` (#5829); a capped replay's records time only the places the head lists and it runs, so an
// area whose places need a build here to list is timed by none: there the gate may estimate too little, and it never
// refuses on a place the head does not have. Not held (states no tool writes, 80799): an apart shard's file added to a
// seed by hand, `tools/corpus/baseline.sh` reading a seed's PLAN before its import, a sparse checkout of the areas.
// Memory: a two-tree replay runs copies at 6,144 MB on both trees; a replay against the store (`--baseline`) runs each
// area at its stored PLAN's heap, as the store ran it, and each case its generator names a heap for at that heap, in
// the PLAN's last shards (#5561); a source a run of which both sides left unanswered for memory is not compared, so
// `collect`'s verdict fails on it and `landing-read` holds it in its remainder (#5429, #5561).
//
// A landing replay (`docs/DEVELOPMENT-WORKFLOW.md`, "Merge") runs on a `main` commit whose baseline store is complete;
// the `landing-*` steps (`landing.mjs`) run steps 1 to 3, read the result against the changes' own replays, and remove
// its branches after the landing, or a voided replay's before it:
//   1. The batch head, of one change or several, is the one `node tools/issues/integration.mjs assemble LIST --local`
//      builds: each approved head squashed onto the one before, as they land. A head merged in by a merge commit
//      instead fails `check-changed`'s merge-commits step. The `main` it prints is to be that `main`. Pushed as a
//      branch; the batch's ready job runs from it.
//   2. Check the corpus file's sha256 against the coordinator's digest. Then
//      `CASES_JSON=<the corpus's cases file> … submit <main> <batch head> --owner <owner> --campaign <prefix>
//      --baseline --store`, with `--dry` first, and one `sx-job wait` on its campaigns.
//   3. `collect` counts each area's standing shards. Check the digest again, and classify each changed baseline input
//      against the store's commit.
//   The result is equal everywhere, or each difference is accounted for by area and count. A comparison job that ends
//   0 may still hold differences (`submit.mjs`' `resultEnding`): `collect` is where they show.
//
// The replay steps live in `tools/compiler-replay/` (`submit.mjs`, `collect.mjs`, `reruns.mjs`, `aside.mjs`,
// the step each comparison job ends with, `facts.mjs`, the sources of a class of its places, `class-sources.mjs`, what
// differs in each, `apart.mjs` with its job's `apart-compile.mjs`, `by-change.mjs` and `noticed.mjs`, and in each package,
// `apart-packages.mjs` with its job's `apart-packages-compile.mjs` and `record-names.mjs` (both jobs' comparison:
// `places-apart.mjs`), the messages of every script, `messages.mjs`, the crossings of right scripts with mistakes,
// `crossing.mjs` with its job's
// `crossing-play.mjs`, and the evidence command for a change meant to keep behaviour, `evidence.mjs`,
// `evidence-inputs.mjs` and `evidence-report.mjs`, with `package-messages.mjs`, `package-changes.mjs` and `told.mjs` for the
// packages' errors and warnings, and the landing replay's, `landing.mjs` and, for a change to its read-out,
// `landing-compare.mjs`, whose headers give their options and exit status); `plan-checks` remains here.
//
// `apart`, `apart-packages`, `messages`, `crossing` and `evidence-report --by-change` wait for their jobs up to 50 minutes.
// Where some have not ended by then, or ended badly, the first line is `PARTIAL: N of M jobs read`, with how many of
// each, and the exit status 3: every count below leaves those jobs out (#9657). The lines after it say what to run: for
// jobs that have not ended the same command with `--jobs`, for one that ended badly a new run without it, and for one of
// which the queue gives no state `sx-job status` first.
//
// `plan-checks` prints each plan file's checks (`tests/helpers/plan-checks.ts`'s `planChecks`, from the built `dist/`).
//
// Exit status: 0 when the step did what it says and, for `collect`, every shard ran and nothing differs, stalls or
// stays uncompared, or what differs is only route text that `aside`'s rows set aside; 1 when something differs, stalls
// or fails to compare (listed); 2 on a usage error, a refused replacement or input it cannot read; 3 for `collect` where
// `verdict` finds a part short. `evidence-report`'s and `sources`' are in their modules' headers.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, Usage, usage } from "./compiler-replay/common.mjs";
import { submit } from "./compiler-replay/submit.mjs";
import { collect } from "./compiler-replay/collect.mjs";
import { runShards } from "./compiler-replay/bundles.mjs";
import { rerunShard, rerunStalls } from "./compiler-replay/reruns.mjs";
import { apart } from "./compiler-replay/apart.mjs";
import { apartPackages } from "./compiler-replay/apart-packages.mjs";
import { aside, asideRun } from "./compiler-replay/aside.mjs";
import { evidence } from "./compiler-replay/evidence.mjs";
import { evidenceReportStep } from "./compiler-replay/evidence-inputs.mjs";
import { facts, factsCompile } from "./compiler-replay/facts.mjs";
import { classSources } from "./compiler-replay/class-sources.mjs";
import { messages } from "./compiler-replay/messages.mjs";
import { crossing } from "./compiler-replay/crossing.mjs";
import { packageMessages, packageMessagesCompile } from "./compiler-replay/package-messages.mjs";
import { landingCleanup, landingRead, landingSubmit } from "./compiler-replay/landing.mjs";
import { landingCompare } from "./compiler-replay/landing-compare.mjs";

/** The options that may be given more than once, each a list. */
const REPEATED = [
  "--packages",
  "--ledger",
  "--packages-ledger",
  "--notes",
  "--voided",
  "--no-difference",
  "--root",
  "--tree",
];
/** The options that take no value. */
const FLAGS = [
  "--dry",
  "--baseline",
  "--two-trees",
  "--fill",
  "--store",
  "--computed",
  "--github",
  "--full-sizes",
  "--capped",
  "--no-checks",
  "--by-change",
];
/** Whom `--for` names; the queue's `landing` is for the landing steps, at their own level. */
const FOR_WHOM = ["review", "ready", "lead"];

/** `argv` of `step` read, only with the options its row of `STEPS` names and no more words than it counts. */
export function parse(step, argv) {
  const { words, takes: named } = STEPS[step];
  const takes = named.split(" ").filter(Boolean);
  const positional = [];
  const options = { replace: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (argument.startsWith("--") && !takes.includes(argument))
      throw usage(
        step,
        `${step} takes no ${argument}; ${takes.length === 0 ? "it takes no option" : `its options: ${takes.join(" ")}`}`,
      );
    if (FLAGS.includes(argument)) options[argument.slice(2)] = true;
    else if (argument.startsWith("--")) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--"))
        throw usage(step, `${argument} needs a value`);
      const value = argv[(i += 1)];
      if (argument === "--for" && !FOR_WHOM.includes(value))
        throw usage(step, `--for takes ${FOR_WHOM.join(", ")}, not ${value}`);
      if (REPEATED.includes(argument))
        options[argument.slice(2)] = [...(options[argument.slice(2)] ?? []), value];
      else if (argument !== "--replace") options[argument.slice(2)] = value;
      else if (/^[0-9a-f]{14}(?:\/[\w-]+)?=[0-9a-f]{14}(?:\/[\w-]+)?$/u.test(value))
        options.replace.push(value.split("="));
      else throw usage(step, `--replace takes <failed job>=<rerun job>, not ${value}`);
    } else positional.push(argument);
  }
  if (positional.length > words)
    throw usage(
      step,
      `${step} takes no ${positional[words]}; words beside its options: at most ${words}`,
    );
  return { positional, options };
}

async function planChecksStep({ positional }) {
  if (positional.length === 0) throw usage("plan-checks");
  const helper = path.join(ROOT, "dist/tests/helpers/plan-checks.js");
  if (!existsSync(helper))
    throw new Usage(`no built ${path.relative(ROOT, helper)}: build the tree first`);
  const { planChecks } = await import(pathToFileURL(helper).href);
  for (const file of positional)
    process.stdout.write(`${file}: ${planChecks(JSON.parse(readFileSync(file, "utf8")))}\n`);
  return 0;
}

/** Each step: what runs it, the most words it takes beside its options, and every option, a space between two. */
export const STEPS = {
  submit: {
    run: submit,
    words: 2,
    takes:
      "--owner --campaign --baseline --store --capped --github --fill --computed --two-trees --full-sizes --costs --target --priority --dry",
  },
  collect: { run: collect, words: 1, takes: "--owner --results --json --full-sizes --replace" },
  "run-shards": { run: runShards, words: Infinity, takes: "" },
  "rerun-shard": { run: rerunShard, words: 4, takes: "--owner --results --baseline --host --dry" },
  "rerun-stalls": {
    run: rerunStalls,
    words: 3,
    takes: "--owner --results --replace --memory --host",
  },
  aside: { run: aside, words: 3, takes: "--owner --declare --results --replace" },
  "aside-run": { run: asideRun, words: 7, takes: "" },
  "plan-checks": { run: planChecksStep, words: Infinity, takes: "" },
  evidence: {
    run: evidence,
    words: 2,
    takes:
      "--owner --campaign --areas --packages --package-shards --timeout --memory --tests --two-trees --no-checks --priority --dry",
  },
  "evidence-report": {
    run: evidenceReportStep,
    words: 1,
    takes: "--owner --results --manifest --json --by-change --jobs --dry",
  },
  facts: {
    run: facts,
    words: 2,
    takes: "--head --base --base-commit --out --memory --timeout --within",
  },
  "facts-compile": { run: factsCompile, words: 0, takes: "" },
  "package-messages": {
    run: packageMessages,
    words: 1,
    takes: "--root --tree --memory --timeout --within",
  },
  "package-messages-compile": { run: packageMessagesCompile, words: 0, takes: "" },
  sources: {
    run: classSources,
    words: 1,
    takes: "--owner --results --part --class --place --json --replace",
  },
  apart: {
    run: apart,
    words: 1,
    takes:
      "--owner --results --part --class --place --sources --kind --by-change --json --replace --jobs --dry",
  },
  "apart-packages": {
    run: apartPackages,
    words: 1,
    takes: "--owner --results --place --json --jobs --dry",
  },
  messages: { run: messages, words: 2, takes: "--owner --patch --onto --for --json --jobs --dry" },
  crossing: {
    run: crossing,
    words: Infinity,
    takes: "--owner --patch --onto --for --json --jobs --dry",
  },
  "landing-submit": {
    run: (step) => landingSubmit(step),
    words: 1,
    takes: "--owner --out --packages --campaign --remote --dry",
  },
  "landing-read": {
    run: (step) => landingRead(step),
    words: 1,
    takes: "--ledger --packages-ledger --notes --no-difference",
  },
  "landing-cleanup": {
    run: (step) => landingCleanup(step),
    words: 1,
    takes: "--voided --remote --dry",
  },
  "landing-compare": { run: landingCompare, words: 2, takes: "--recorded --out" },
};

if (import.meta.main) {
  try {
    const [, , step, ...argv] = process.argv;
    if (!Object.hasOwn(STEPS, step)) throw usage();
    process.exitCode = (await STEPS[step].run(parse(step, argv))) ?? 0;
  } catch (error) {
    if (!(error instanceof Usage)) throw error;
    process.stderr.write(`compiler-replay: ${error.message}\n`);
    process.exitCode = 2;
  }
}

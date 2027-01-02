#!/usr/bin/env node
// long-comment -- a repository tool's header states its contract (IMPLEMENTATION-AND-REVIEW.md "Report what cost a wrong turn")
// The armed test: does a value slip past the type checker? It needs no right answer, since it holds the checker to its
// own. It puts a check wherever the checker left one out, made of what the checker itself says there, plays the script and
// reports:
//
// - `store 4`: the store on line 4 brings a kind its place, by the checker's answer, does not take;
// - `read 5 x`: on line 5, `x` holds a kind the checker does not know of there, or a run comes where it says none can;
// - `untold 4`: the script as written stops on a wrong kind on line 4, where no error or warning stands (V30 §13).
//
//   node tools/armed-test.mjs --cases FILE         scripts in the form of `probe.mjs --play` (its header); repeatable
//   node tools/armed-test.mjs --repository         every script of the repository's cells, examples and tests
//   node tools/armed-test.mjs --fresh FROM-TO      random scripts, two for each seed from FROM to before TO
//     [--shard I/N]                                every Nth of them, from the Ith (from 0)
//     [--tree DIR]                                 judges the built checkout DIR, not this one
//
// When to run it: CI holds the three lists of `tests/fixtures/armed-test/` with every change
// (`tests/language-tooling/armed-test-*.test.ts`). Run `--repository` and `--fresh` yourself, on your base and your head,
// when you change what the checker says of a value or which stores it checks. Both take minutes, so give them to the queue:
//
//   sx-job submit --owner O --class light --timeout 10m --shards 8 --worktree-onto SHA -- bash -c \
//     'cd "$SX_CHECKOUT" && node tools/armed-test.mjs --repository --shard {i}/{n}'
//
// A script with a find is printed with its inputs, ready for `--cases` and `probe.mjs --play`; a random one is made smaller
// first, with the values that showed the find. The same seed gives the same script on every tree, so the outputs of two
// trees compare with `diff`. The last line counts what was armed, what a run reached and, as `missed`, each script not
// played, or not whole, by its reason. A script at which the compiler, the play or this test throws is printed in the same
// way with the message, its stack on stderr, and the run goes on; its printed inputs are the script's own or first ones, not
// always those at which it threw. Exit 0: no find; 1: finds, or a script that throws; 2: a wrong use, or a run that proves
// nothing, as it watched nothing or did not see one of the faults it plants in itself at every run
// (`armed-test/faults.mjs`).
//
// What a script plays: its own inputs, then each kind of host value in every global and every key it loads by a written
// name, mixed; a random script, five drawings of such values. A case may give `globals`, `storage`, `profile`, `clock`,
// `images` and `answers` that are texts; one that gives anything else is missed. `--repository` takes each cell, each example,
// and each script of several lines that a test file writes out as one string, with no part the test puts in.
//
// The lists. A script of `tests/fixtures/armed-test/` names each stop known today and its issue, as in
// `@@ expect store 4 (#7978)`. The test fails on a stop that is not listed and on a listed one that no longer comes:
// - a new stop is a check your change lost: repair it. List one only where its issue is open and says so;
// - a stop that is gone is a repair: take its `@@ expect` line out, and keep the script, which now guards that repair;
// - a planted fault nobody sees is a fault of this test, not of your change to the checker, unless that changed what the
//   fault takes away: then plant another in `armed-test/faults.mjs`.
// A listed stop may move with a change of its script alone.
//
// `of a call's own type`, in the counts, are finds at a variable of a script's function that is called from several places,
// or at one that holds what it gave (`armed-test/calls.mjs`). Its type is each call's (V30 §11) while the checker's answer
// is their sum, so they may be right: they are counted and not printed. In the lists they count as any other.
//
// What it cannot see:
// - past a script's first 400 added reads, a run's first 200 moves (an answer, a press, a wait) or a move that does not
//   end in 20 seconds, which ends the script's runs: `missed` says so, and what was seen before stays;
// - a read the checker calls unknown, and a store into a place nothing decides (V30 §12): counted, not armed;
// - arguments, returned values, adds and the parts of a list or object, but where a store or a read shows them later;
// - an error or a stop that is wrong itself, and a script the compiler refuses by name (`TSC014`), about half the random ones;
// - two calls with unlike kinds, but in the lists and in the `pairs` half of the random scripts;
// - what no run reaches: a run ends at its first real stop, though never at one of this test's own checks;
// - a wrong answer the checker gives both for the value and for its place.
// A find is no verdict: where a place holds an outside value beside a known one, V30 §12 may let the value in.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { unseenFaults } from "./armed-test/faults.mjs";
import { unwatched } from "./armed-test/fixture.mjs";
import { lookOver, nameOf, newCounts } from "./armed-test/look.mjs";
import { KINDS_OF_SCRIPT, madeScript, madeSmall, sourceOf } from "./armed-test/maker.mjs";
import { repositoryScripts } from "./armed-test/repository.mjs";
import { readCases } from "./probe/play-cases.mjs";

const USAGE = `usage: node tools/armed-test.mjs (--cases FILE | --repository | --fresh FROM-TO) [--shard I/N] [--tree DIR]`;

function fail(message) {
  console.error(message);
  process.exit(2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let options;
try {
  options = parseArgs({
    options: {
      cases: { type: "string", multiple: true },
      repository: { type: "boolean" },
      fresh: { type: "string" },
      shard: { type: "string", default: "0/1" },
      tree: { type: "string", default: root },
    },
  }).values;
} catch (error) {
  fail(`${error.message}\n${USAGE}`);
}
const { cases, repository, fresh, shard, tree } = options;
const [index, shards] = /^\d+\/\d+$/.test(shard) ? shard.split("/").map(Number) : [];
const range = fresh === undefined ? null : /^(\d+)-(\d+)$/.exec(fresh)?.slice(1).map(Number);
if (
  [cases, repository, fresh].filter((each) => each !== undefined).length !== 1 ||
  range === undefined ||
  range?.[0] >= range?.[1] ||
  !(index < shards)
)
  fail(USAGE);

const inShard = (_, at) => at % shards === index;
function givenScripts() {
  if (repository) return repositoryScripts(root).filter(inShard);
  if (range !== null) {
    const [from, to] = range;
    return Array.from({ length: to - from }, (_, at) => from + at)
      .flatMap((seed) => KINDS_OF_SCRIPT.map((kind) => ({ kind, seed })))
      .filter(inShard)
      .map(({ kind, seed }) => {
        const { script, runs } = madeScript(kind, seed);
        const files = filesOf(script);
        return { name: `fresh ${kind} ${seed}`, files, inputs: runs[0], runs, script };
      });
  }
  return cases
    .flatMap((path) => {
      const { cases: read, faults } = readCases(readFileSync(path, "utf8"), path);
      if (read.some(({ globals }) => globals === "auto"))
        faults.push(`${path}: name each global: "@@ globals auto" gives none a value`);
      if (faults.length > 0) fail(faults.join("\n"));
      return read.map(({ name, files, expect: _, ...inputs }) => ({ name, files, inputs }));
    })
    .filter(inShard);
}
const listed = (find) => `${nameOf(find)} (#0)`;
const filesOf = (script) => [{ path: "main.tease", source: sourceOf(script) }];

const look = await lookOver(resolve(tree, "dist"));
const THROWS = "it throws";
/** `look`, where a script that throws is missed, as is one of a form the tree's runtime says it does not play yet. */
function looked(files, inputs, options) {
  try {
    return look(files, inputs, options);
  } catch (error) {
    if (error.name === "GeneratedBuildRefused") return { finds: [], missed: [error.message] };
    return { finds: [], missed: [THROWS], thrown: error };
  }
}
const counts = newCounts();
const missed = new Map();
const tally = { store: 0, read: 0, untold: 0, "of a call's own type": 0 };

for (const given of givenScripts()) {
  const options = { counts, runs: given.runs };
  const { finds, missed: why, thrown } = looked(given.files, given.inputs, options);
  if (thrown) {
    console.error(thrown);
    const [message] = thrown.message.split("\n");
    printCase(given.name, given.files, [`throws: ${message}`], given.inputs);
  }
  for (const each of why) missed.set(each, (missed.get(each) ?? 0) + 1);
  for (const find of finds) tally[find.perCall ? "of a call's own type" : find.question] += 1;
  const own = finds.filter(({ perCall }) => !perCall);
  if (given.script === undefined) {
    if (own.length > 0) printCase(given.name, given.files, own.map(listed), given.inputs);
  } else
    // (the first of each question: what follows from a wrong value is no find of its own)
    for (const question of ["store", "read", "untold"]) {
      const first = own.find((each) => each.question === question);
      if (first === undefined) continue;
      const { script, shown } = madeSmall(given.script, first, (less) => {
        const { finds } = looked(filesOf(less), first.run, { runs: [first.run] });
        return finds.find((each) => each.question === question && !each.perCall);
      });
      printCase(given.name, filesOf(script), [listed(shown)], first.run);
    }
}
const faults = [...unseenFaults(looked), ...unwatched(counts)];
console.log(JSON.stringify({ finds: tally, missed: Object.fromEntries(missed), ...counts }));
for (const fault of faults) console.log(fault);
const found = tally.store + tally.read + tally.untold > 0 || missed.has(THROWS);
process.exitCode = faults.length > 0 ? 2 : found ? 1 : 0;

/** A script with what it `shows` and the inputs whose runs show it, in the form `--cases` takes. */
function printCase(name, files, shows, inputs) {
  const lines = [`=== ${name}`, ...shows.map((each) => `@@ expect ${each}`)];
  for (const [word, value] of Object.entries(inputs))
    lines.push(`@@ ${word} ${typeof value === "string" ? value : JSON.stringify(value)}`);
  for (const [at, { path, source }] of files.entries())
    lines.push(...(at === 0 && path === "main.tease" ? [] : [`@@ file ${path}`]), source.trimEnd());
  console.log(lines.join("\n"));
}

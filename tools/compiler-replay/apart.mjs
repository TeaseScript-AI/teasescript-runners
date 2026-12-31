// `apart <prefix> --owner <owner> [[--part <part>] [--class <classes> | --place <place>] | --sources <file>]
// [--results <folder>] [--jobs <id,id,…>] [--kind <kinds> | --by-change] [--json <file>] [--dry]` (#8680): what differs,
// base beside head, in each source a replay's records name as differing, part by part: the plan, the published errors
// and warnings, the checks, and an area's answers, record and occurrences. Without `--part` it takes every part, without
// `--class` or `--place` (as `sources` takes them) every source. A set source apart in its work or its questions alone
// has no answer that differs: it is counted and left out, but where `--place` or `--sources` asks for it. `--results`
// names another owner's replay; the jobs are `--owner`'s own.
// `--sources` takes those of a file, JSON rows with a `part` and a `place` as `--json` writes them here and in `sources`
// (Q-777); one that is no differing source of the replay is named, and counts against the exit status.
// `--by-change`: at which change of a landing's stack each source moves, in place of what differs (`by-change.mjs`).
//
// The records hold hashes alone, so it makes the differing runs again: it queues jobs of `apart-<prefix>`, each with
// both built trees of the replay's plan job, which run `apart-compile.mjs` (its header: how a run is made and what its
// line holds), raises them with the landing they are for (`raiseReading`), waits for them, and prints. One run stands
// for a source's others of the same check and the same two recorded hashes (an area's four modes), and names their
// modes. Run it as a background command with a timeout of 55 minutes: it waits up to 50. Cut off, or at NOT ENDED, its
// jobs go on: the `--jobs` command it prints first reads them.
//
// First it prints in how many sources each part differs, and how many differ in each way that a creator would notice, or
// in the analysis alone (`noticed.mjs`), an example of each and the command that lists one. `--kind` prints, and writes
// to `--json`, only the sources of the kinds given, each as its line there names it, a comma between two; the counts and
// the exit status stay those of all. Per source it prints `<part> <place>: <outcome>` (`base <outcome> | head <outcome>`
// where they differ) with its run and what the replay recorded, then each part: a line of errors and warnings with `-` on
// the base alone, `+` on the head alone, and so a check; any other place as `<path>: <base> | <head>`. What it cannot
// show it says, and counts against the exit status: a source whose runs come out alike now (`ALIKE`), one that shows
// other parts than the replay recorded (`NOT SHOWN`), and one whose oracle left nodes unanswered (`NOT COMPARED WHOLE`).
// Of packages that differ in the replay's evidence, it says how many and names the step that shows them
// (`apart-packages`), but where `--part` or `--sources` is given.
// A part of the replay that did not run whole is named; the sources of its standing shards are read. The sources that
// the replay itself did not compare are no differing ones: it counts them by why, and names those that threw on one tree
// alone, as a throw can be what changed.
//
// Exit 0 when every source asked was made again and shows what differs, or none differs in an answer; 1 where one could
// not be shown or made, one threw on one tree alone in the replay (of any class), or `--class`, `--place`, `--kind` or
// a row of `--sources` matches none; 2 on a usage error or a refused submit; 3 where a job did not end, or not well (the
// other jobs' sources are printed), or a part of the replay did not run whole.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { coverageText, ranWhole } from "../../tests/families/coverage.mjs";
import { unitResolver } from "../../tests/families/units.mjs";
import { treesOf } from "../count-run.mjs";
import { queueBatch } from "./base-records.mjs";
import { changesOf, linesByChange, madeIn, movesOf, queuedByChange } from "./by-change.mjs";
import { differingIn, uncomparedIn, unitFiles } from "./class-sources.mjs";
import {
  ENDED,
  ROOT,
  Usage,
  forWhom,
  inTemporaryFolder,
  jsonWriter,
  printDry,
  quoted,
  raiseReading,
  usage,
} from "./common.mjs";
import { fieldsShown, kindName, kindsOf, linesNoticed } from "./noticed.mjs";
import { campaignCoverage, jobsOf, lastLine, lines, ranOut, resultsOf } from "./results.mjs";

const COMPILE = fileURLToPath(new URL("apart-compile.mjs", import.meta.url));
const PLACES = fileURLToPath(new URL("places-apart.mjs", import.meta.url));
/**
 * The sources a job aims at; the most jobs, since a job can wait an hour for its place; and the sources of one process.
 * In one job 194 sources took 119 s at 40 a process and 725 s at one, most of it loading two compilers (#9638).
 */
const [PER_JOB, MOST_JOBS, AT_ONCE] = [100, 16, 40];
/** The wait's bound, which leaves time to say its end before a background command's 55-minute timeout stops it. */
const WAIT = "50m";
/** What the set records where no answer differs (`setDifference`). */
const WORK_ALONE = new Set(["work", "questions"]);

/** The heap in MB each process gets, the replay's (`copies` at 6144, `submit.mjs`), and its job's memory. */
const ROOM = { copies: [6144, "7G"], other: [2048, "3G"] };

/** Their stack in KB: about what a Worker has, in which the set's replay compiles; Node's main thread has a quarter. */
const STACK = 3900;
/** How many sources a line about `--sources` names. */
const NAMED = 12;

/** The runs that stand for a source's, each with the `modes` it stands for: the first of each check and its hashes. */
export function standing(runs) {
  const by = new Map();
  for (const { hashes, ...run } of runs) {
    const key = JSON.stringify([run.check, hashes]);
    if (!by.has(key)) by.set(key, { ...run, modes: [] });
    by.get(key).modes.push(run.mode);
  }
  return [...by.values()];
}

/** The places that the file of `--sources` names, by part. */
function placesIn(file) {
  let rows;
  try {
    rows = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Usage(`--sources ${file}: ${error.message}`);
  }
  const named = (row) => typeof row?.part === "string" && typeof row.place === "string";
  if (!Array.isArray(rows) || !rows.every(named))
    throw new Usage(`--sources ${file}: no list of { part, place }, as apart --json writes it`);
  const by = Map.groupBy(rows, ({ part }) => part);
  return new Map([...by].map(([part, of]) => [part, new Set(of.map(({ place }) => place))]));
}

/**
 * The sources asked, each `{ part, place, files, globals, runs }`, with notes on what is left out, whether one threw on
 * one tree alone or one of `--sources` is not among them (`open`), and whether each part ran whole.
 */
async function sourcesOf(campaign, { part, class: wanted, place, sources: file }) {
  const parts = Object.keys(campaign.coverage);
  const listed = file === undefined ? undefined : placesIn(file);
  const named = listed === undefined ? [part ?? []].flat() : [...listed.keys()];
  const unknown = named.find((name) => !parts.includes(name));
  if (unknown !== undefined)
    throw new Usage(`apart: no part ${unknown}; the replay's parts: ${parts.join(", ")}`);
  // (in the replay's order, whatever the file's, so that `--jobs` reads the same sources)
  const read = parts.filter((name) => (part ?? listed) === undefined || named.includes(name));
  // (a source asked by its place, not one of all or of a class)
  const byPlace = place !== undefined || listed !== undefined;
  const asked = (name, at) => (listed === undefined ? at === place : listed.get(name).has(at));
  const [chosen, notes] = [[], []];
  let open = false;
  const resolve = unitResolver(ROOT);
  for (const name of read) {
    if (!ranWhole(campaign.coverage[name]))
      notes.push(`not whole: ${name}: ${coverageText(campaign.coverage[name])}`);
    const uncompared = [...uncomparedIn(campaign, name)]
      .map(([why, places]) => [why, [...places].filter((at) => !byPlace || asked(name, at))])
      .filter(([, places]) => places.length > 0);
    if (uncompared.length > 0)
      notes.push(
        `${name}: sources not compared: ${uncompared.map(([why, places]) => `${why} ${places.length}`).join(", ")}`,
      );
    for (const [why, places] of uncompared)
      if (why.endsWith(" alone")) {
        open = true;
        notes.push(...places.map((at) => `${name} ${at}: ${why}`));
      }
    let [alone, unclassed] = [0, 0];
    for (const source of differingIn(campaign, name)) {
      if (byPlace && !asked(name, source.place)) continue;
      listed?.get(name).delete(source.place);
      if (wanted !== undefined && source.classes === null) unclassed += 1;
      if (wanted !== undefined && source.classes !== wanted) continue;
      const apart = source.runs.filter(
        ({ check, recorded }) => check !== null || !WORK_ALONE.has(recorded),
      );
      if (apart.length === 0) alone += 1;
      if (apart.length === 0 && !byPlace) continue;
      const { files, globals } =
        source.unit === undefined ? source : await unitFiles(resolve, source);
      const runs = standing(apart.length === 0 ? source.runs : apart);
      chosen.push({ part: name, place: source.place, files, globals, runs });
    }
    if (alone > 0) notes.push(`${name}: ${alone} sources apart in their work or questions alone`);
    if (unclassed > 0) notes.push(`${name}: ${unclassed} sources without facts, so of no class`);
  }
  const absent = [...(listed ?? [])].flatMap(([name, places]) =>
    [...places].map((at) => `  ${name} ${at}`),
  );
  if (absent.length > 0)
    notes.push(
      `NOT AMONG THE DIFFERING SOURCES, of ${file}: ${absent.length}:`,
      ...absent.slice(0, NAMED),
      ...(absent.length > NAMED ? [`  and ${absent.length - NAMED} more`] : []),
    );
  return {
    chosen,
    notes,
    open: open || absent.length > 0,
    whole: read.every((name) => ranWhole(campaign.coverage[name])),
  };
}

/**
 * The submissions of campaign `campaign` that make the `sources` of `file` on the two commits of `commits`, or its one:
 * `perJob` to a job, `atOnce` to a process. With `commits.patch`, `{ file, sha256 }`, the head is that commit's tree with
 * the patch on it.
 */
function submissions(campaign, owner, commits, sources, file, perJob, atOnce) {
  const count = Math.min(MOST_JOBS, Math.ceil(sources.length / perJob));
  const [heap, memory] = ROOM[sources.some(({ part }) => part === "copies") ? "copies" : "other"];
  const { cut, patch } = commits;
  const { trees, headTree } =
    cut === undefined
      ? treesOf(
          { ...commits, "head-patch": patch?.file },
          "a head named by its patch, file and sha256",
        )
      : { trees: ["--commit", `cut=${cut}`], headTree: "-" };
  return Array.from({ length: count }, (_, i) => [
    "--name",
    `${campaign.split("-", 1)[0]}-${i}of${count}`,
    "--owner",
    owner,
    "--campaign",
    campaign,
    ...trees,
    "--in",
    file,
    "--in",
    COMPILE,
    "--in",
    PLACES,
    "--mem",
    memory,
    "--timeout",
    "2h",
    "--",
    "bash",
    "-c",
    `node --max-old-space-size=${heap} --stack-size=${STACK} --expose-gc "$SX_IN/${path.basename(COMPILE)}" "$SX_TREE_${cut === undefined ? "base" : "cut"}" ${headTree} ` +
      `"$SX_IN/${path.basename(file)}" ${i}/${count} ${atOnce} > "$SX_OUT/apart.jsonl"`,
  ]);
}

/** The file of `sources` that the jobs read: a line for each. */
export const linesFile = (sources) =>
  sources.map((source) => `${JSON.stringify(source)}\n`).join("");

/** Queues `sources` in `campaign` (`submissions`), for `who`: the jobs' ids, or null where `dry` only prints them. */
export function queued(
  campaign,
  owner,
  commits,
  sources,
  { dry, for: who, perJob = PER_JOB, atOnce = AT_ONCE },
) {
  return inTemporaryFolder((folder) => {
    const file = path.join(folder, "sources.jsonl");
    writeFileSync(file, linesFile(sources));
    const jobs = submissions(campaign, owner, commits, sources, file, perJob, atOnce).map(
      (args) => [...forWhom(who), ...args],
    );
    if (dry) {
      printDry(jobs);
      return null;
    }
    return queueBatch(jobs, (text) => process.stderr.write(text));
  });
}

/**
 * The first lines of a step that read `ids` without those in `short` (#9657): that what follows is partial, how many jobs
 * have not ended, with `again`, the command that waits for them, and which ended badly, which no wait helps, both as the
 * queue says it: a job cancelled before it started, or whose results were lost, has no record of its own.
 */
function partialLines(ids, short, states, again) {
  if (short.length === 0) return [];
  const [bad, unknown] = [(state) => ENDED.includes(state), (state) => state === undefined].map(
    (are) => short.filter((id) => are(states.get(id))),
  );
  const open = short.length - bad.length - unknown.length;
  return [
    `PARTIAL: ${ids.length - short.length} of ${ids.length} jobs read` +
      (open > 0 ? `, ${open} not ended` : "") +
      (bad.length > 0 ? `, ${bad.length} ended badly` : "") +
      (unknown.length > 0 ? `, ${unknown.length} of which the queue gives no state` : "") +
      "; what follows leaves theirs out",
    ...(open > 0
      ? [
          `once ${bad.length + unknown.length > 0 ? `the ${open} have ended, this reads theirs too` : "they have ended, this waits for them and reads all"}: ${again}`,
        ]
      : []),
    ...(bad.length > 0
      ? [
          `ended badly: ${bad.join(", ")}: run the step again without --jobs, after their cause is gone (sx-job status ID says it)`,
        ]
      : []),
    ...(unknown.length > 0
      ? [`no state: ${unknown.join(", ")}: ask sx-job status before a new run without --jobs`]
      : []),
  ];
}

/** The queue's state of each of `ids`, those it does not give left out. */
function statesOf(ids) {
  const asked = ["status", ...ids, "--json", "--fields", "id,state"];
  try {
    const jobs = JSON.parse(spawnSync("sx-job", asked, { encoding: "utf8" }).stdout);
    return new Map(jobs.map(({ id, state }) => [id, state]));
  } catch {
    return new Map();
  }
}

/**
 * Waits for the jobs `ids` of `campaign`, which make `sources`: `ended`, each one's record and folder or undefined where
 * it did not end well; `short`, those; and `partial`, the lines that say so (`partialLines`), which each step prints
 * first. Ids of another campaign, whose name says what they ran on, are a usage error: `again` would never read them.
 */
export function endedOf(campaign, owner, ids, sources, again) {
  process.stderr.write(
    `${sources.length} sources in ${ids.length} jobs; cut off, read them with: ${again}\n`,
  );
  spawnSync("sx-job", ["wait", ...ids, "--max", WAIT], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  // (asked before the results are read, so that one that ends meanwhile is not taken for one without a result)
  const states = statesOf(ids);
  // (a job the queue ran again keeps its earlier attempts beside it, named after it: its own folder comes first)
  const results = resultsOf(campaign, { owner });
  const own = jobsOf(results, campaign);
  const strays = ids.filter((id) => !own.some((job) => job.id === id));
  const other = (strays.length > 0 && existsSync(results) ? readdirSync(results) : []).find(
    (name) => name !== campaign && strays.some((id) => existsSync(path.join(results, name, id))),
  );
  if (other !== undefined)
    throw new Usage(
      `--jobs: they ran as ${other}, not as ${campaign}: for another head or replay, or a patch that has changed since`,
    );
  const ended = ids
    .map((id) => own.find((job) => job.id === id))
    .map((job) => (job !== undefined && ranOut(job.record, [0]) ? job : undefined));
  const short = ids.filter((_, i) => ended[i] === undefined);
  return { ended, short, partial: partialLines(ids, short, states, again) };
}

/** Refuses a job of `ended` that ran on others than `commits` or was given another text than `inputs` has by file name. */
export function ranOn(ended, commits, inputs) {
  for (const { id, record } of ended.filter(Boolean)) {
    const other = Object.keys(commits).find((name) => record.commits?.[name] !== commits[name]);
    if (other !== undefined)
      throw new Usage(
        `job ${id} ran with the ${other} ${record.commits?.[other]}, not ${commits[other]}`,
      );
    const changed = Object.keys(inputs).find(
      (name) => record.inputs?.[name] !== createHash("sha256").update(inputs[name]).digest("hex"),
    );
    if (changed !== undefined)
      throw new Usage(
        `job ${id} ran with another ${changed} than this checkout and the corpus give now: read it in a checkout as it was then, or run the step again without --jobs`,
      );
  }
}

/**
 * Waits for the jobs `ids` of `campaign` and gives each of `sources` its row; a source without one `{ part, place,
 * failed }`. `short` and `partial` are `endedOf`'s, `again` the command that reads the jobs later.
 * `given`: whether the ids are the caller's (`--jobs`), which can have run for another selection; with `commits`, one
 * that ran on others than those, or on other sources than all of these, is a usage error.
 */
export function rowsOf(campaign, owner, ids, sources, { again, given, commits }) {
  const { ended, short, partial } = endedOf(campaign, owner, ids, sources, again);
  if (given && commits !== undefined)
    ranOn(ended, commits, { "sources.jsonl": linesFile(sources) });
  const made = new Map(
    ended.flatMap((job) =>
      job === undefined
        ? []
        : lines(path.join(job.out, "apart.jsonl")).map((row) => [
            JSON.stringify([row.part, row.place]),
            row,
          ]),
    ),
  );
  // (source k is in job k modulo their count, `apart-compile.mjs`' i/N)
  const rows = sources.map(({ part, place }, k) => {
    const job = ids[k % ids.length];
    const failed = given
      ? "in no job of these that ended well"
      : short.includes(job)
        ? `job ${job} not ended well`
        : "no line in its job";
    return made.get(JSON.stringify([part, place])) ?? { part, place, failed };
  });
  return { rows, short, partial };
}

const outcomes = ({ base, head }) => (base === head ? base : `base ${base} | head ${head}`);
const isAlike = ({ base, head, apart }) => base === head && Object.keys(apart).length === 0;

/**
 * Whether a run shows a difference in the part the replay recorded, by each value `differingIn` gives. A run that threw
 * on a tree where it did not in the replay, or the other way round, shows something else.
 */
function showsRecorded({ check, recorded, base, head, ended, threw, apart }) {
  const some = (...names) => names.some((name) => Object.hasOwn(apart, name));
  const otherwise = base !== head;
  const throws = ended.map((word) => word === "threw" || word === "refused");
  if (throws.some((now, tree) => now !== threw[tree])) return false;
  const unparsed = ended.filter((word) => word === "unparsed").length;
  if (check === null) {
    if (WORK_ALONE.has(recorded)) return true;
    return recorded === "plan"
      ? otherwise || some("plan", "checks")
      : some("errors and warnings", "diagnostics");
  }
  if (recorded === "a refusal at a limit") return otherwise && ended.includes("refused");
  if (recorded === "whether it parses") return unparsed === 1;
  if (check !== "publication") return some("stops") || unparsed === 1;
  if (recorded === "answers" || recorded === "record") return some(recorded);
  if (recorded === "route")
    return (
      (otherwise && unparsed === 0) || some("plan", "checks", "errors and warnings", "diagnostics")
    );
  // (an occurrence: the first place that differs is the one recorded, but in lists of two lengths, `itemsApart`)
  const [first] = apart.occurrences?.places[0] ?? [];
  const number = /^occurrence (\d+)$/u.exec(recorded)?.[1];
  return (
    first === ".length" || (number !== undefined && first?.startsWith(`[${number - 1}]`) === true)
  );
}
/** Whether a run made again leaves something of what the replay recorded unsaid. */
const lacks = (run) => isAlike(run) || run.unasked !== undefined || !showsRecorded(run);

const unasked = ({ unasked: left }) =>
  left === undefined ? [] : [`  NOT COMPARED WHOLE: base ${left[0]} | head ${left[1]}`];

/** The lines of one source made again. */
function linesOf({ part, place, runs, failed }) {
  if (failed !== undefined) return [`${part} ${place}: not made again: ${failed}`];
  return runs.flatMap((run) => {
    const which = `${run.modes.join(" and ")}${run.check === null ? "" : ` ${run.check}`}, recorded: ${run.recorded}`;
    const first = `${part} ${place}: ${outcomes(run)} (${which})`;
    if (isAlike(run))
      return [
        first,
        ...unasked(run),
        "  ALIKE when made again: the difference the replay recorded is not shown",
      ];
    return [
      first,
      ...unasked(run),
      ...(showsRecorded(run)
        ? []
        : [
            `  NOT SHOWN: the replay recorded ${run.recorded}, and what differs here is no part of that`,
          ]),
      ...Object.entries(run.apart).flatMap(
        ([name, { lost = [], gained = [], places = [], more, fields }]) => [
          `  ${name}:`,
          ...lost.map((text) => `    - ${text}`),
          ...gained.map((text) => `    + ${text}`),
          ...places.map(([at, base, head]) => `    ${at}: ${base} | ${head}`),
          ...(more > 0
            ? [
                `    and ${more} more places` +
                  (fields === undefined ? "" : `; the fields of all: ${fieldsShown(fields)}`),
              ]
            : []),
        ],
      ),
    ];
  });
}

/** The step's `--by-change` (`by-change.mjs`), over what `sourcesOf` gave. */
function changesStep(
  prefix,
  owner,
  commits,
  { chosen, notes, open, whole },
  { options, again, json, print },
) {
  const [changes, campaign] = [changesOf(commits), `changes-${prefix}`];
  const cuts = [commits.base, ...changes.map(({ commit }) => commit)];
  const ids =
    options.jobs?.split(",") ??
    queuedByChange(campaign, cuts, chosen, linesFile(chosen), {
      dry: options.dry,
      submissions: (of, ...rest) => submissions(of, owner, ...rest),
    });
  if (ids === null) return 0;
  if (options.jobs === undefined) raiseReading(prefix, owner, ids);
  if (ids.length !== cuts.length)
    throw new Usage(`--jobs: ${ids.length} jobs for the base and ${changes.length} changes`);
  const { ended, short, partial } = endedOf(campaign, owner, ids, chosen, again(ids));
  const inputs = { "sources.jsonl": linesFile(chosen) };
  for (const [k, job] of ended.entries()) ranOn([job], { cut: cuts[k] }, inputs);
  const rows = movesOf(changes, chosen, ended.map(madeIn));
  const names = ["base", ...changes.map(({ name }) => name)];
  const absent = names.filter((_, k) => ended[k] === undefined);
  print([...partial, ...linesByChange(prefix, changes, rows, absent), ...notes]);
  json(rows);
  if (short.length > 0 || !whole) return 3;
  const sure = ({ moves, missing, unasked: left }) =>
    moves.length > 0 && missing.length + left.length === 0;
  return rows.every(sure) && !open ? 0 : 1;
}

/** That packages differ in the evidence of the replay `prefix`, which this step does not read, with what shows them. */
function packagesNote(prefix, owner, { results }) {
  for (const campaign of [prefix, `${prefix}-evidence`]) {
    const shards = jobsOf(resultsOf(prefix, { owner, results }), `${campaign}-packages`);
    const differing = shards
      .filter(({ record }) => ranOut(record, [0, 1]))
      .reduce(
        (sum, { out }) => sum + (lastLine(path.join(out, "packages.log"))?.differing ?? 0),
        0,
      );
    if (differing > 0)
      return [
        `packages: ${differing} differ, not shown here: node tools/compiler-replay.mjs apart-packages ${campaign} --owner ${owner}${results === undefined ? "" : ` --results ${quoted(results)}`}`,
      ];
  }
  return [];
}

export async function apart({ positional: [prefix], options }) {
  const { owner, part, class: wanted, place, sources: file, kind } = options;
  if (
    prefix === undefined ||
    owner === undefined ||
    (wanted !== undefined && place !== undefined) ||
    (file !== undefined && (part ?? wanted ?? place) !== undefined) ||
    (kind !== undefined && options["by-change"])
  )
    throw usage("apart");
  const json = jsonWriter(options.json);
  const campaign = campaignCoverage(prefix, resultsOf(prefix, options), options.replace);
  const sources = await sourcesOf(campaign, options);
  const { chosen, notes, open, whole } = sources;
  if ((part ?? file) === undefined) notes.push(...packagesNote(prefix, owner, options));
  // (what was asked by name and is not there is no agreement, as `sources` says it)
  const [how, named] =
    file !== undefined ? ["in", file] : place !== undefined ? ["at", place] : ["of class", wanted];
  const print = (list) => process.stdout.write(list.map((line) => `${line}\n`).join(""));
  if (chosen.length === 0) {
    print([
      named === undefined
        ? `no source asked of ${prefix} differs in an answer`
        : `no differing source of ${prefix} ${how} ${named}`,
      ...notes,
    ]);
    json([]);
    return whole ? (named === undefined && !open ? 0 : 1) : 3;
  }
  const cases = process.env.CASES_JSON;
  const command = (jobs, names) =>
    [
      ...(cases === undefined ? [] : [`CASES_JSON=${quoted(cases)}`]),
      `node tools/compiler-replay.mjs apart ${prefix} --owner ${owner}`,
      ...["part", "class", "place", "sources", "results", ...names].flatMap((name) =>
        options[name] === undefined ? [] : [`--${name}`, quoted(options[name])],
      ),
      ...(options["by-change"] ? ["--by-change"] : []),
      ...options.replace.flatMap((pair) => ["--replace", pair.join("=")]),
      `--jobs ${jobs.join(",")}`,
    ].join(" ");
  const again = (jobs) => command(jobs, ["json", "kind"]);
  const { commits } = campaign;
  let ids = options.jobs?.split(",");
  if ((ids === undefined || options["by-change"]) && !(commits.base && commits.head))
    throw new Usage(`apart: ${prefix}-plan's record names no base and head`);
  if (options["by-change"])
    return changesStep(prefix, owner, commits, sources, { options, again, json, print });
  ids ??= queued(`apart-${prefix}`, owner, commits, chosen, { dry: options.dry });
  if (ids === null) return 0;
  if (options.jobs === undefined) raiseReading(prefix, owner, ids);
  const made = rowsOf(`apart-${prefix}`, owner, ids, chosen, {
    again: again(ids),
    given: options.jobs !== undefined,
  });
  const rows = made.rows.map((row) => ({ ...row, kinds: kindsOf(row, lacks) }));
  const lacking = rows.filter(({ failed, runs }) => failed !== undefined || runs.some(lacks));
  const kinds = kind?.split(",");
  const listed = kinds === undefined ? rows : rows.filter((row) => kinds.includes(kindName(row)));
  const unmet = (kinds ?? []).filter((name) => !rows.some((row) => kindName(row) === name));
  const differ = new Map();
  for (const { runs = [] } of rows)
    for (const name of new Set(runs.flatMap((run) => Object.keys(run.apart))))
      differ.set(name, (differ.get(name) ?? 0) + 1);
  print([
    ...made.partial,
    `${rows.length} sources of ${prefix}, ${lacking.length} without the difference recorded, or not shown whole`,
    `sources by part that differs: ${[...differ].map(([name, n]) => `${name} ${n}`).join(", ") || "none"}`,
    ...linesNoticed(rows),
    `list those of one line, or of several with commas between (--json <file> keeps them for --sources): ${command(ids, [])} --kind ${quoted(kindName(rows[0]))}`,
    ...notes,
    ...unmet.map((name) => `NO SOURCE of the kind ${name}`),
    ...listed.flatMap(linesOf),
  ]);
  json(listed);
  if (made.short.length > 0 || !whole) return 3;
  return lacking.length + unmet.length === 0 && !open ? 0 : 1;
}

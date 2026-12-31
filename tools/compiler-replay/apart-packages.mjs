// `apart-packages <prefix> --owner <owner> [--place <package>] [--results <folder>] [--json <file>] [--jobs <id,id,…>]
// [--dry]` (#9506): what differs, base beside head, in each package that a replay's evidence names as differing: in its
// answers, its checked result, its plan or its diagnostics the paths that differ, and each work counter with both
// numbers. `<prefix>` is the campaign `evidence` queued, or the landing replay it was queued beside. A package is named by
// its label in the evidence report, 12 hex digits, or 64 where another folder has a package of that name, which `--place`
// takes. `--results` names another owner's evidence; the jobs are `--owner`'s own.
//
// The records hold hashes alone, so it makes again the runs that the report counts as differing or moved, on the files
// the replay read (a package of other files is not made): it queues jobs of `apart-packages-<prefix>` with
// both trees, which run `apart-packages-compile.mjs` (its header: how a run is made, what its line holds and how the
// package's text is kept out), raises them with the landing they are for (`raiseReading`), waits for them, and prints. One
// run stands for a package's others of the same role that the record has apart alike, and names their modes. Run it as a
// background command with a timeout of 55 minutes: it waits up to 50. Cut off, or at NOT ENDED, its jobs go on: the
// `--jobs` command it prints first reads them.
//
// First it prints each way in which the packages differ, a path without its indexes, with how many packages have it and
// in how many places, a package counted by its run that has the most; of a part's ways only the first 8 count. Then per
// run `<package>: <outcome>` (`base <outcome> | head <outcome>` where they differ) with its modes, its role in the record
// and the part recorded, and below it each part's ways, each with its first place, and the work: the units and counters
// that an analysis's record holds, and all charges of the run, those for its answers and its checked result with them,
// which its trace is of. What it cannot show it says, and counts against the exit status: a run that is not the one the
// replay recorded by its charges (`NOT AS RECORDED`), and one in which nothing differs of the kind that was recorded (`NOT
// SHOWN`), as where the questions asked alone differ.
//
// Exit 0 when every package asked was made again and shows what differs, or none differs; 1 where one could not be shown
// or made, one did not end in the replay, or `--place` is no differing package; 2 on a usage error or a refused submit; 3
// where a job did not end, or not well, or a shard or a record of the evidence is missing or not read.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { linesFile, rowsOf, standing } from "./apart.mjs";
import { queueBatch } from "./base-records.mjs";
import {
  Usage,
  inTemporaryFolder,
  jsonWriter,
  printDry,
  quoted,
  raiseReading,
  usage,
} from "./common.mjs";
import { loadInputs, manifestPath } from "./evidence-inputs.mjs";
import { assembled } from "./evidence-report.mjs";
import { WORK, apartAt } from "./outcome.mjs";
import { lines, resultsOf } from "./results.mjs";

const PROGRAMS = ["apart-packages-compile.mjs", "places-apart.mjs", "record-names.mjs"].map(
  (name) => fileURLToPath(new URL(name, import.meta.url)),
);
/** The most jobs, a package each while there are no more: one package can take ten minutes (2026-12-30). */
const MOST_JOBS = 16;

/**
 * The runs of a package's record that the report's `cells` have as differing or moved, each with its role as its `check`,
 * the part recorded and its traces.
 */
function runsOf({ modes }, cells) {
  return cells
    .filter(({ verdict }) => verdict === "differs" || verdict === "moved")
    .map(({ mode, role: check }) => {
      const { base, head } = modes.find((each) => each.mode === mode);
      const [was, is] = [base[check], head[check]];
      const differs = (field) => JSON.stringify(was[field]) !== JSON.stringify(is[field]);
      // (modes alike in all that differs differ alike, whatever both trees have in common there)
      const hashes = Object.keys({ ...was, ...is }).flatMap((field) =>
        differs(field) ? [[field, was[field], is[field]]] : [],
      );
      const recorded = apartAt(check, differs) ?? "outcome";
      return { mode, check, recorded, trace: [was.trace ?? null, is.trace ?? null], hashes };
    });
}

/** A shard's records, none where its file does not read, which the report's gaps say. */
function recordsIn(out) {
  try {
    return lines(path.join(out, "packages.jsonl"));
  } catch {
    return [];
  }
}

/** The packages that the evidence `prefix` under `results` has apart, what of it is not read, and how it was asked. */
function evidenceOf(prefix, results) {
  const campaign = [prefix, `${prefix}-evidence`].find((name) => existsSync(manifestPath(name)));
  if (campaign === undefined)
    throw new Usage(
      `apart-packages: no record of an evidence run ${prefix} or ${prefix}-evidence (${manifestPath(prefix)})`,
    );
  const file = manifestPath(campaign);
  const inputs = loadInputs(file, results);
  if (inputs.manifest === null) throw new Usage(`apart-packages: ${inputs.unavailable.join("; ")}`);
  const { packages } = inputs.parts;
  if (packages === undefined) throw new Usage(`apart-packages: ${campaign} asked no packages`);
  const { owed, names, shown, shards } = packages;
  // (the report's own coverage and verdicts, in its role for the packages)
  const { sources: read, gaps } =
    typeof owed === "string"
      ? { sources: [], gaps: [owed] }
      : assembled(
          owed,
          shards.filter(({ unavailable }) => unavailable === null),
          "analysis",
          packages.inputs,
          names,
          shown,
        );
  const notes = [
    ...packages.unavailable,
    ...shards.flatMap(({ unavailable }) => unavailable ?? []),
    ...gaps,
  ].map((why) => `not read: ${why}`);
  const whole = notes.length === 0;
  const uncompared = read.filter(({ cells }) =>
    cells.some(
      ({ verdict, exclusion }) =>
        verdict === "malformed" || (verdict === "uncompared" && exclusion === undefined),
    ),
  );
  if (uncompared.length > 0)
    notes.push(`not compared by the replay: ${uncompared.map(({ name }) => name).join(", ")}`);
  const cellsOf = new Map(read.map(({ name, cells }) => [name, cells]));
  const sources = packages.messages.outs.flatMap(recordsIn).flatMap((record) => {
    const { root, name, input } = record;
    const label = shown[JSON.stringify([root, name])];
    const runs = standing(runsOf(record, cellsOf.get(label) ?? []));
    if (runs.length === 0) return [];
    return [{ part: "packages", place: label.replace("package ", ""), root, name, input, runs }];
  });
  const { packages: folders, bound } = JSON.parse(readFileSync(file, "utf8"));
  const { base, head } = inputs.manifest;
  const open = uncompared.length > 0;
  return { campaign, sources, notes, whole, open, base, head, folders, bound };
}

/** Queues `sources` in `campaign`: the jobs' ids, or null where `dry` only prints them. */
function queued(campaign, owner, { sources, base, head, folders, bound }, dry) {
  const size = Math.min(MOST_JOBS, sources.length);
  return inTemporaryFolder((folder) => {
    const file = path.join(folder, "sources.jsonl");
    writeFileSync(file, linesFile(sources));
    const jobs = Array.from({ length: size }, (_, i) => [
      "--name",
      `packages-${i}of${size}`,
      "--owner",
      owner,
      "--campaign",
      campaign,
      "--commit",
      `base=${base}`,
      "--commit",
      `head=${head}`,
      ...folders.flatMap((data) => ["--data", data]),
      ...[file, ...PROGRAMS].flatMap((input) => ["--in", input]),
      // (both trees' answers are held whole, beside the analysis the replay's own process held)
      "--mem",
      "9G",
      "--timeout",
      "5h",
      "--",
      "bash",
      "-c",
      `node "$SX_IN/${path.basename(PROGRAMS[0])}" "$SX_TREE_base" "$SX_TREE_head" "$SX_IN/sources.jsonl" ${i}/${size} ` +
        `${bound.timeout} ${bound.memory} ${folders.map(quoted).join(" ")} > "$SX_OUT/apart.jsonl"`,
    ]);
    if (dry) {
      printDry(jobs);
      return null;
    }
    return queueBatch(jobs, (text) => process.stderr.write(text));
  });
}

/** Whether a run shows a difference of the kind the replay recorded. */
const isShown = (run) => {
  if (run.recorded === "counts") return run.work.ledger.length > 0;
  if (WORK.has(run.recorded)) return run.work.traced;
  return run.base !== run.head || Object.keys(run.apart).length > 0;
};
const lacks = ({ failed, runs }) =>
  failed !== undefined || runs.some((run) => run.unlike.length > 0 || !isShown(run));

const count = (n) => n.toLocaleString("en");
const some = (n, what) => `${count(n)} ${what}${n === 1 ? "" : "s"}`;
const wayText = ({ way, base, head }) => `${way}: ${base} | ${head}`;

const pairOf = (counts) => counts.map((n) => (n === null ? "none" : count(n))).join(" | ");
/** The counters that a run is said to differ in: its ledger's, as recorded, else those of all its charges. */
const countersOf = ({ work }) => (work.ledger.length > 0 ? work.ledger : work.charged.counters);
/** Whether a run's charges differ in neither their counters nor their number: only in their order or their sizes. */
const isTraceAlone = ({ work: { traced, charged } }) =>
  traced && charged.counters.length === 0 && charged.charges[0] === charged.charges[1];

/** The lines of a run's work: what its ledger counted, where that differs, and all its charges. */
function workLines(run) {
  const { units, ledger, charged, traced } = run.work;
  if (!traced) return [];
  const counters = countersOf(run).map(([name, ...counts]) => `    ${name}: ${pairOf(counts)}`);
  const isLedger = ledger.length > 0;
  return [
    ...(isLedger ? [`  work: ${pairOf(units)} units`, ...counters] : []),
    `  all charges: ${pairOf(charged.units)} units in ${pairOf(charged.charges)} charges${isTraceAlone(run) ? ", in another order or of other sizes" : ""}`,
    ...(isLedger ? [] : counters),
  ];
}

/** The lines of one package made again. */
function linesOf({ place, runs, failed }) {
  if (failed !== undefined) return [`${place}: not made again: ${failed}`];
  return runs.flatMap((run) => [
    `${place}: ${run.base === run.head ? run.base : `base ${run.base} | head ${run.head}`} (${run.check}, ${run.modes.length === 4 ? "all 4 modes" : run.modes.join(" and ")}, recorded: ${run.recorded})`,
    ...run.unlike.map(
      (tree) => `  NOT AS RECORDED: the ${tree}'s run charges otherwise than the replay's`,
    ),
    ...(isShown(run)
      ? []
      : [
          `  NOT SHOWN: the replay recorded ${run.recorded}, and nothing of that kind differs here`,
        ]),
    ...Object.entries(run.apart).flatMap(([part, { places, ways, more }]) => [
      `  ${part}: ${some(places, "place")}`,
      ...ways.map((way) => `    ${count(way.count)} × ${wayText(way)}, first at ${way.first}`),
      ...(more > 0 ? [`    and ${more} more ways`] : []),
    ]),
    ...workLines(run),
  ]);
}

/** Each way in which the packages of `rows` differ, the one in most packages first, as the header counts them. */
function waysLines(rows) {
  const ways = new Map();
  for (const { place, runs = [] } of rows)
    for (const run of runs) {
      const inRun = new Map();
      const add = (text, places = 0) => inRun.set(text, (inRun.get(text) ?? 0) + places);
      if (run.base !== run.head) add(`ends otherwise: ${run.base} | ${run.head}`);
      for (const [part, { ways: own }] of Object.entries(run.apart))
        for (const each of own) add(`${part} ${each.way}`, each.count);
      for (const [name] of countersOf(run)) add(`work ${name}`);
      if (isTraceAlone(run)) add("work in another order or of other sizes");
      for (const [text, places] of inRun) {
        const at = ways.get(text) ?? new Map();
        ways.set(text, at.set(place, Math.max(at.get(place) ?? 0, places)));
      }
    }
  return [...ways]
    .map(([text, at]) => [text, at.size, [...at.values()].reduce((sum, n) => sum + n, 0)])
    .sort(([, a, m], [, b, n]) => b - a || n - m)
    .map(
      ([text, packages, places]) =>
        `  ${text}: in ${some(packages, "package")}${places > 0 ? `, ${some(places, "place")}` : ""}`,
    );
}

export function apartPackages({ positional: [prefix], options }) {
  const { owner, place, results } = options;
  if (prefix === undefined || owner === undefined) throw usage("apart-packages");
  const json = jsonWriter(options.json);
  const evidence = evidenceOf(prefix, resultsOf(prefix, options));
  const { campaign, notes, whole, open } = evidence;
  const sources = evidence.sources.filter((each) => place === undefined || each.place === place);
  const print = (list) => process.stdout.write(list.map((line) => `${line}\n`).join(""));
  if (sources.length === 0) {
    print([
      place === undefined
        ? `no package of ${campaign}${whole && !open ? "" : " that was compared"} differs`
        : `no differing package ${place} in ${campaign}; those that differ: ${evidence.sources.map((each) => each.place).join(", ") || "none"}`,
      ...notes,
    ]);
    json([]);
    if (!whole) return 3;
    return place === undefined && !open ? 0 : 1;
  }
  const own = `apart-packages-${campaign}`;
  const ids = options.jobs?.split(",") ?? queued(own, owner, { ...evidence, sources }, options.dry);
  if (ids === null) return 0;
  // (a landing's evidence run is named after its replay, whose plan job tells the level)
  if (options.jobs === undefined) raiseReading(campaign.replace(/-evidence$/u, ""), owner, ids);
  const again = [
    `node tools/compiler-replay.mjs apart-packages ${campaign} --owner ${owner}`,
    ...Object.entries({ place, results, json: options.json }).flatMap(([name, value]) =>
      value === undefined ? [] : [`--${name} ${quoted(value)}`],
    ),
    `--jobs ${ids.join(",")}`,
  ].join(" ");
  const { rows, short, partial } = rowsOf(own, owner, ids, sources, {
    again,
    given: options.jobs !== undefined,
    commits: { base: evidence.base, head: evidence.head },
  });
  const lacking = rows.filter(lacks).length;
  print([
    ...partial,
    `${some(rows.length, "package")} of ${campaign}, ${lacking} not made again or not shown as recorded; what differs, a package counted by its run with the most places:`,
    ...waysLines(rows),
    ...notes,
    ...rows.flatMap(linesOf),
  ]);
  json(rows);
  if (short.length > 0 || !whole) return 3;
  return lacking === 0 && !open ? 0 : 1;
}

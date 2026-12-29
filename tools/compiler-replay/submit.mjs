// `submit` queues the set (`tests/families/plans.mjs corpus`, 16 shards) as `<prefix>-set` and every area
// (`tests/families/run.mjs`) as `<prefix>-areas`: the areas are the folders of `tests/families` that hold a generator
// and the fixture folder `tools/corpus/fixture`, as `baselines.mjs` takes them, each passed by its folder; copies at
// `--memory 6144` on both trees. `--baseline` runs the areas against the base's stored runs (`--needs-baseline`,
// `~/work/baselines/<base's baseline name, baselineNameOf>/<area>`, at the baseline's heap), never the set.
// With `--baseline` it also stores the head's runs in `$SX_OUT/head-store` (`run.mjs --baseline --store`), as
// the replay runs them (capped or full, below; `--store` marks a landing's replay), for `sx-fill adopt`
// (the queue's side) to take as a baseline at a landing: first one job
// (`<prefix>-head-seed`) seeds the head's baseline (`baselines.mjs seed`: its MANIFEST naming the build, every area's
// PLAN), and each area job adopts that seed (`--in-result seed=<its id>`, `import`, `compiled`) before it stores its
// shard, as `baseline.sh compute` does, so that every job's MANIFEST and PLANs are the seed's. Each area runs by the
// base baseline's PLAN where its folder is on this machine (else `shardsOf`'s count), its count of shards (refused
// where the seed plans another) and its shards as the PLAN shares them (`planBins`), never by recorded seconds; it prints each PLAN shard's seconds
// by the recorded costs and refuses one past the job's limit. Otherwise an area is shared out by its sources' recorded
// seconds (#2272, `tests/families/split.mjs`): from the `--work` records under `--costs` (a campaign's results folder)
// or else the base's baseline fill (`~/jobs/results/baseline/fill-<the base's baseline name, 9 digits>`) and, for each
// area it times none of, an areas campaign's at the sizes asked (`campaign-records.mjs`: the landing replay whose
// head store became the base's baseline, else the newest; #5429), each folder printed with its areas, a costs file
// is made and kept by its sha256 in `~/work/replay-costs/`; each area it holds runs `countOf`'s count of shards for
// `--target` seconds a shard (900 unless given) with `--split` by that file (`--in costs.json`). First the plan job
// (`<prefix>-plan`, `planSubmission`) writes the replay's plan, which every shard reads and runs only as its slot
// (`--plan`, #3304); then every shard is queued in one `sx-job submit-batch`, the areas' shards longest first by
// `countOf`'s estimate, and each of the areas' shards asks one `--mem` (`FIRST_RUN_MEM`'s). The costs
// are an estimate, never coverage: every record the decoder reads (`frames.mjs`) counts, each read once, and one it
// refuses or that cannot be read (cut short, a fill still running) is named and not counted. An area's count of shards,
// their order and the limit's check are all estimated over this checkout's places of the area (`assignedOf`; the head's
// own are shared out in its job): a measured source at what the costs file gives it (its seconds, or below `split.mjs`'
// `KEPT_MS` its area's short mean) and every other at the area's `rest` mean, the count of those printed; an area whose
// generators need this tree's build (the fixture's) where there is none, over the costs file's places of it; an area no
// record measures, or where none is found, runs 16 shards by index, as it prints. A shard whose estimate exceeds
// each job's time limit (`LIMIT`) is refused (2) before anything is queued. The prefix defaults to `replay-<head>`;
// `--priority` sets every job's level (`sx-job submit --priority`); without it, `--store` queues them at `landing`, the
// queue's level for the landing replay, one owner's at a time (its `README.md`). It prints each area's count of
// shards, the count of jobs before it queues them (`--dry` too) and each job's id. Each area and set job ends with the
// facts step (`factsStep`), which leaves the job its comparison's exit status, 0 where that is 1 for what differs alone
// (`resultEnding`); a head tree without the step leaves its sources without facts.
// A `--baseline` replay runs capped (#5829: `run.mjs --capped`, up to 256, no case of `copies`' heap shards, whose
// jobs are not queued, and none of the runs `tests/families/daily-runs.json` names, #7282), its head stored as a capped
// store and its jobs needing the base's store of either kind
// (`--needs-baseline … --capped`), unless it is given `--full-sizes`, or `--store` without `--capped`: it then needs
// the full store and stores one. Without `--baseline`, `submit` is that replay where the base has a
// store that holds the sizes asked (`storeOf`; #7764), and is refused where `--baseline` is: a `rerun-shard` of it takes
// `--baseline`. It runs both trees where no such store is confirmed, or with `--two-trees`. Its first line, on stderr,
// says which of the two it took and why (`firstLine`). `--baseline` itself is refused there, a dry run aside, as its
// area jobs would make the queue fill a full store; `--fill` with it queues them all the same. `--dry` prints the
// areas' counts of shards, then each campaign's count of jobs, one command, and the file with every one (`printDry`).
// The set's shards read their base from an earlier run's record where one fits (`base-records.mjs`, #7779), which a line
// says too; none does with `--two-trees`, or with `--store` or `--computed`, on whose verdict a landing or `main` rests.
// A base that is no commit of `main` and whose list of baseline inputs is stale (`staleList`) reads neither a store nor
// a record; with `--computed` such a head is refused too.
// `--baseline --computed`, the daily full run, compares the base's full store with the head's (`submitComputed`,
// `run.mjs --computed`): no head seed, no seconds to estimate, and only the set computes.
// `--github`, a landing's (`landing-submit`), asks `sx-fill landing` with the head seed's job to have the head's capped
// store made on GitHub's runners (`onGitHub`). Where it says yes, the area jobs are such comparisons, capped, each
// waiting for the head's store; where it says no, they run here as without the option. The set runs here either way.
// Comparisons of two stores go several shards to a job (`bundles.mjs`), in the areas' order, not the longest first; the
// job ends 1 where a shard did not end 0. Every other shard is a job of its own.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  costsHash,
  costsOf,
  countOf,
  msOf,
  parseCosts,
  workRecordsIn,
} from "../../tests/families/split.mjs";
import { decodeBytes } from "../../tests/families/frames.mjs";
import {
  APART,
  apartOf,
  areaShards,
  cappedRun,
  planBins,
  shardsOf,
} from "../../tests/families/baselines.mjs";
import { SIZE_CAP, generatorsOf, placeOf, placesOf } from "../../tests/families/sources.mjs";
import { sxFill } from "../issues/landing-steps.mjs";
import { bundled } from "./bundles.mjs";
import { campaignRecords } from "./campaign-records.mjs";
import { baseRecords, queueBatch, recordsLine, staleList, withRecord } from "./base-records.mjs";
import {
  FACTS_MARGIN,
  FIRST_RUN_MEM,
  ROOT,
  SHARDS,
  Usage,
  usage,
  areasOf,
  git,
  gitIn,
  familiesTree,
  baselineNameOf,
  casesExport,
  casesFile,
  printDry,
  queue,
} from "./common.mjs";

/** The seconds an area's shard is sized for where its sources' seconds are recorded (#2272). */
const TARGET = 900;
/** Each job's time limit, as the queue takes it and in seconds. */
const LIMIT = { text: "5h", seconds: 5 * 3600 };

/**
 * The facts step a comparison job ends with (`facts.mjs`, #2729), `--within` the seconds the job's limit leaves after
 * its comparison (bash's `SECONDS`) less `FACTS_MARGIN`, its status `$f`; then `ending` and the comparison's exit status
 * `$rc`. The limit is the one the queue runs the command under (`SX_TIMEOUT`, which `sx-job timeout` may have
 * shortened before the job started), else `LIMIT`.
 */
const factsStep = (facts, kind, record, base, options, ending) =>
  `w=$((\${SX_TIMEOUT:-${LIMIT.seconds}} - ${FACTS_MARGIN} - SECONDS)); ` +
  `${facts} ${kind} "${record}" --head "$SX_TREE_head" ${base}${options}` +
  ` --within "$w" --out "$SX_OUT/facts.jsonl" > "$SX_OUT/facts.log" 2>&1 < /dev/null; f=$?; ${ending}exit $rc`;

/**
 * `factsStep`'s budget, and the one jobs submitted before it wrote (at most the seconds their comparison took): it sets
 * only how long the step may run, so a job's script read without it (`rerun-shard`) is the same shard either way.
 */
export const FACTS_BUDGET =
  /w=\$\(\([^()]*\)\);(?: \[ "\$w" -gt "\$SECONDS" \] && w=\$SECONDS;)? /gu;

const SUMMARY_HOLDS = [
  'const fs = require("fs"); const [file, key, may, facts] = process.argv.slice(1);',
  'const lines = (at) => fs.readFileSync(at, "utf8").split("\\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));',
  'const failed = (v) => v !== null && typeof v === "object" && (Object.hasOwn(v, "failed") || v.result === "failed" || Object.values(v).some(failed));',
  'const counts = (v, at) => typeof v === "number" ? [[at, v]] : v !== null && typeof v === "object" ? Object.entries(v).flatMap(([k, w]) => counts(w, at === "" ? k : at + "." + k)) : [];',
  "const summary = lines(file).at(-1);",
  'const apart = summary[key] !== undefined && counts(summary, "").every(([at, n]) => n === 0 || may.split(",").includes(at));',
  "process.exit(apart && !(facts !== undefined && fs.existsSync(facts) && lines(facts).some(failed)) ? 0 : 1);",
].join(" ");

/**
 * Each runner's summary fields that may be non-zero where its 1 says only what differs: its difference counts, its totals
 * and settings, and counts its exit does not read (`run.mjs`, `plans.mjs`, `packages.mjs`' summaries). Every other number,
 * one a runner adds later included, must be 0.
 */
export const MAY_COUNT = {
  area:
    "differences,generators,sources,runs,modes,units,timeout,memory,heapLimit,nodeOptions.heapLimit,unparsed," +
    "unansweredAlike,nearCap.base,nearCap.head,retried",
  set: "differing,workOnly,unitsMoved,unitsUp,publication,questions,sources,resumed,runs,units,timeout,seconds",
  packages: "differing,sources,timeout,memory",
};

/**
 * Sets a comparison job's `$rc` 1 to 0 where its runner left its summary (`log`'s last JSON line, holding `key`, as
 * `results.mjs` reads it) with every number not in `MAY_COUNT` 0, and its facts step `$f` neither ended by a signal nor
 * recorded a failure in `facts` (a child killed or past its limits): the 1 says only what differs. Any other 1 stays.
 */
export const resultEnding = (log, key, facts = "") =>
  `if [ $rc -eq 1 ] && [ "\${f:-0}" -lt 128 ] && ` +
  `node -e '${SUMMARY_HOLDS}' "${log}" ${key} ${MAY_COUNT[key]}${facts && ` "${facts}"`} 2> /dev/null; then rc=0; fi; `;

const countFor = (name, split, stored) =>
  (stored === undefined ? split?.areas[name]?.count : undefined) ?? stored?.shards[name] ?? SHARDS;

/** The count of an area's shards queued: a capped replay's leaves its apart ones out, the last (`stored.kept`). */
const keptFor = (name, split, stored) => stored?.kept?.[name] ?? countFor(name, split, stored);

/**
 * Where the checkout `root`'s `tests/families/` is not the head's, tracked, untracked and ignored files alike, its first
 * file that differs, as "<file> differs" (or "is not in it", "is missing here"); else undefined.
 */
export function familiesDiffer(head, root = ROOT) {
  const folder = path.join("tests", "families");
  const [first] = gitIn(root, "diff", "--name-status", head, familiesTree(head, root), "--", folder)
    .split("\n")
    .filter(Boolean);
  if (first === undefined) return undefined;
  const [status, file] = first.split("\t");
  return `${file} ${{ A: "is not in it", D: "is missing here" }[status] ?? "differs"}`;
}

/**
 * Refuses (a `Usage`) where this checkout's `tests/families/` is not the head's (`familiesDiffer`): a stored replay's
 * submission and its reruns read the areas' generators here, its plan and seed jobs at the head (#5829).
 */
export function familiesAtHead(head, instead = "") {
  const differs = familiesDiffer(head);
  if (differs !== undefined)
    throw new Usage(
      `a stored replay reads this checkout's tests/families/, which is not ${head}'s (${differs}): run from a ` +
        `checkout whose tests/families/ is the head's${instead}`,
    );
}

/**
 * The count of the first shards of the area `name` (its `folder`, of `count` shards) a capped replay runs, its apart ones
 * left out (`apartOf`, over every size), read in this checkout, which must be the head's (`familiesAtHead`).
 */
export async function keptOf(name, folder, count, head) {
  familiesAtHead(head);
  return count - apartOf(name, await generatorsOf(path.join(ROOT, folder)), count).length;
}

/** `submit`'s plan job (`<prefix>-plan`, `tests/families/plan.mjs`): each area by `countFor`'s count. */
export function planSubmission(
  base,
  head,
  {
    owner,
    prefix,
    baseline,
    baseSrc,
    split,
    stored,
    cases,
    full,
    capped = false,
    areas: named = areasOf(ROOT),
  },
) {
  const areas = named.map(({ name }) => {
    const sized = stored === undefined && split?.areas[name] !== undefined;
    return ` --area ${name}=${countFor(name, split, stored)}${sized ? ':"$SX_IN/costs.json"' : ""}`;
  });
  return [
    "--name",
    "plan",
    "--owner",
    owner,
    "--campaign",
    `${prefix}-plan`,
    "--commit",
    `base=${base}`,
    "--commit",
    `head=${head}`,
    ...(cases === undefined ? [] : ["--data", cases]),
    ...(split?.file === undefined || stored !== undefined
      ? []
      : ["--in", `costs.json=${split.file}`]),
    "--timeout",
    "1h",
    "--",
    "bash",
    "-c",
    `${cases === undefined ? "" : casesExport(cases)}node "$SX_TREE_head/tests/families/plan.mjs" ` +
      `"$SX_TREE_base" "$SX_TREE_head" --out "$SX_OUT/plan.json"${baseline ? ` --baseline ${baseSrc}` : ""}` +
      `${cases === undefined ? "" : ` --set ${SHARDS}`}${full ? " --full-sizes" : ""}${capped ? " --capped" : ""}${areas.join("")}` +
      ' > "$SX_OUT/plan.log" 2>&1 < /dev/null',
  ];
}

/**
 * The queue submissions `submit` makes, one a campaign's area or set, each the arguments after `sx-job submit` with
 * `--shards`. `split` (`splitOf`), where given, is the costs file and each area's `countOf` it holds: those areas run
 * that count of shards by the file. Every shard of the areas' campaign asks one `--mem`, so that the queue, which places
 * one owner's alike jobs in their submission order, never passes over the longest for asking more.
 */
export function submissions(
  base,
  head,
  {
    owner,
    prefix,
    baseline,
    baseSrc,
    computed,
    split,
    stored,
    cases,
    plan,
    full,
    capped = false,
    areas: named = areasOf(ROOT),
  },
) {
  if (plan === undefined) throw new Usage("submissions: no plan job named (`plan`)");
  const planned = ["--in-result", `plan=${plan}`];
  const planOption = ' --plan "$SX_IN/plan/out/plan.json"';
  // (the set only with `cases`: an area's rerun builds no set)
  const set = () => [
    "--name",
    "set-{i}of{n}",
    "--owner",
    owner,
    "--campaign",
    `${prefix}-set`,
    "--shards",
    String(SHARDS),
    "--commit",
    `base=${base}`,
    "--commit",
    `head=${head}`,
    "--data",
    cases,
    ...planned,
    "--mem",
    FIRST_RUN_MEM.set,
    "--timeout",
    LIMIT.text,
    "--",
    "bash",
    "-c",
    `${casesExport(cases)}node "$SX_TREE_head/tests/families/plans.mjs" ` +
      `"$SX_TREE_base" "$SX_TREE_head" corpus --shard {i}/{n}${planOption} --out "$SX_OUT/plans.jsonl" > "$SX_OUT/plans.log" ` +
      '2>"$SX_OUT/plans.err" < /dev/null; rc=$?; tail -1 "$SX_OUT/plans.log"; ' +
      factsStep(
        'node "$SX_TREE_head/tools/compiler-replay.mjs" facts',
        "set",
        "$SX_OUT/plans.jsonl",
        '--base "$SX_TREE_base"',
        "",
        resultEnding("$SX_OUT/plans.log", "set", "$SX_OUT/facts.jsonl"),
      ),
  ];
  const areas = named.map(({ name, folder }) => {
    const copies = name === "copies" && !baseline;
    // (a capped replay queues no apart shard: its jobs are the first `keptFor`, each named and run of the whole count,
    // which an area with apart shards writes out)
    const count = countFor(name, split, stored);
    const kept = keptFor(name, split, stored);
    const of = capped && APART.has(name) ? String(count) : "{n}";
    // (with `--baseline`, the base baseline's PLAN shards, `stored.shards`, which a store publishes whole, into the
    // head seed `stored.seed` (`seedSubmission`) adopted first; with `computed`, the head's store, nothing is stored)
    const sized = stored === undefined && split?.areas[name] !== undefined;
    const stores = stored !== undefined && computed === undefined;
    const seeded = !stores
      ? ""
      : 'node tests/families/baselines.mjs import "$SX_OUT/head-store" "$SX_IN/seed/out" > "$SX_OUT/head-seed.log" 2>&1 && ' +
        'node tests/families/baselines.mjs compiled "$SX_TREE_head" "$SX_OUT/head-store" >> "$SX_OUT/head-seed.log" 2>&1 && ';
    const trees = baseline
      ? `"$SX_TREE_head" --baseline "$HOME/work/baselines/${baseSrc}/${name}"${stores ? ' --store "$SX_OUT/head-store"' : ""}` +
        `${computed === undefined ? "" : ` --computed "$HOME/work/baselines/${computed}/${name}"`}`
      : `"$SX_TREE_base" "$SX_TREE_head"`;
    return [
      "--name",
      `${name}-{i}of${of}`,
      "--owner",
      owner,
      "--campaign",
      `${prefix}-areas`,
      "--shards",
      String(kept),
      ...(baseline
        ? // (a landing's comparison waits for the head's store, still being made; the base's was complete before that)
          [
            "--needs-baseline",
            capped && computed !== undefined ? head : base,
            ...(capped ? ["--capped"] : []),
          ]
        : ["--commit", `base=${base}`]),
      ...(stores ? ["--in-result", `seed=${stored.seed}`] : []),
      ...planned,
      ...(sized ? ["--in", `costs.json=${split.file}`] : []),
      "--commit",
      `head=${head}`,
      // (its facts step compiles on the base's tree, which no command can make in its job)
      ...(baseline ? ["--commit", `base=${base}`] : []),
      "--mem",
      baseline ? FIRST_RUN_MEM.storedArea : FIRST_RUN_MEM.area,
      "--timeout",
      LIMIT.text,
      "--",
      "bash",
      "-c",
      `cd "$SX_TREE_head" && ${seeded}node tests/families/run.mjs "$SX_TREE_head/${folder}" ${trees} --shard {i}/${of}` +
        `${sized ? ' --split "$SX_IN/costs.json"' : ""}` +
        `${copies ? " --memory 6144" : ""}${full ? " --full-sizes" : ""}${capped ? " --capped" : ""}${planOption}` +
        ` --work "$SX_OUT/${name}.work.jsonl" --out "$SX_OUT/${name}.differences.jsonl"` +
        ` > "$SX_OUT/${name}.log" 2>"$SX_OUT/${name}.err" < /dev/null; rc=$?; tail -1 "$SX_OUT/${name}.log"; ` +
        factsStep(
          "node tools/compiler-replay.mjs facts",
          "area",
          `$SX_OUT/${name}.work.jsonl`,
          baseline ? `--base-commit ${base}` : '--base "$SX_TREE_base"',
          copies ? " --memory 6144" : "",
          resultEnding(`$SX_OUT/${name}.log`, "area", "$SX_OUT/facts.jsonl"),
        ),
    ];
  });
  return cases === undefined ? areas : [set(), ...areas];
}

/**
 * `submit --baseline`'s first job: the head's baseline seeded (`baselines.mjs seed`) in its `$SX_OUT`, its MANIFEST naming
 * the head's build and every area's PLAN, which each area job adopts (`submissions`' `stored.seed`); a capped one
 * (`--capped`) for a capped replay.
 */
export function seedSubmission(head, { owner, prefix, capped = false }) {
  return [
    "--name",
    "head-seed",
    "--owner",
    owner,
    "--campaign",
    `${prefix}-head-seed`,
    "--commit",
    `head=${head}`,
    "--timeout",
    LIMIT.text,
    "--",
    "bash",
    "-c",
    `cd "$SX_TREE_head" && node tests/families/baselines.mjs seed "$SX_TREE_head" "$SX_OUT"${capped ? " --capped" : ""}`,
  ];
}

/** Shard `i` of a submission with `--shards` (`submissions`): its own submission, `{i}` and `{n}` written in. */
export function shardOf(args, i) {
  const n = args[args.indexOf("--shards") + 1];
  return args
    .filter((_, k) => args[k] !== "--shards" && args[k - 1] !== "--shards")
    .map((a) => a.replaceAll("{i}", String(i)).replaceAll("{n}", n));
}

/**
 * `submit`'s batch: every shard of `all` (`submissions`) as its own submission, the areas' shards that `split` sizes
 * longest first by `countOf`'s estimate, then the others in `all`'s order. The estimate comes from the costs file, not
 * the shards the head fills, so a tie can order two shards the other way; the equality verdict never depends on order.
 * An area's name ends `-{i}of{n}`, or `-{i}of64` where a capped replay writes its count out.
 */
export function batchOf(all, split) {
  const shards = all.flatMap((args) => {
    const area = args[args.indexOf("--name") + 1].replace(/-\{i\}of(?:\{n\}|\d+)$/u, "");
    const n = Number(args[args.indexOf("--shards") + 1]);
    const isArea = args[args.indexOf("--campaign") + 1].endsWith("-areas");
    const seconds = isArea ? split?.areas[area]?.seconds : undefined;
    return Array.from({ length: n }, (_, i) => ({ args: shardOf(args, i), at: seconds?.[i] ?? 0 }));
  });
  return shards.sort((a, b) => b.at - a.at).map(({ args }) => args);
}

/**
 * An area's generators (`generatorsOf`) from its folder `folder` of this checkout; `null` where they import this tree's
 * build (`dist/`, the fixture's reader) and there is none, so that `submit` needs none.
 */
async function listedGenerators(folder, maxSize) {
  try {
    return await generatorsOf(path.join(ROOT, folder), undefined, maxSize);
  } catch (error) {
    if (
      error?.code === "ERR_MODULE_NOT_FOUND" &&
      String(error.url).startsWith(pathToFileURL(path.join(ROOT, "dist")).href + "/")
    )
      return null;
    throw error;
  }
}

/**
 * Each area of this checkout (`areasOf`) named in `names`, by its name: its places in their order, as its runner has
 * them, or `null` where they are not listed (`listedGenerators`).
 */
async function placesIn(names, maxSize) {
  const places = new Map();
  for (const { name, folder } of areasOf(ROOT).filter((area) => names.includes(area.name))) {
    const generators = await listedGenerators(folder, maxSize);
    places.set(
      name,
      generators?.flatMap(({ name: generator, sources }) =>
        sources.map((source) => placeOf(generator, source)),
      ) ?? null,
    );
  }
  return places;
}

/**
 * An area's costs (`parseCosts`') over the places `places` a runner shares out, as `binsOf` counts them: its recorded
 * sources among them, each other place (a repeat once) at the area's `rest` mean.
 */
const assignedOf = (area, places) => {
  const order = [...new Set(places)];
  const kept = order.filter((place) => area.sources[place] !== undefined);
  return {
    sources: Object.fromEntries(kept.map((place) => [place, area.sources[place]])),
    rest: { count: order.length - kept.length, ms: area.rest.ms },
  };
};

/**
 * `submit`'s split of the areas: the costs file of the records under `--costs`, else the base's fill's and, for an area
 * it times none of, a campaign's (`campaignRecords`), kept in `~/work/replay-costs/`, its areas (`costs`), the folders
 * read (`from`), the places measured (`measured`) and the records not read (`unread`); or `{ fellBack }`, where none
 * is found. Each record file is read once, by `read`.
 */
export function splitOf(base, { costs, full = false, admit }, read = (file) => readFileSync(file)) {
  let folder = costs;
  let name = null;
  if (folder === undefined) {
    name = baselineNameOf(base);
    if (name === null) return { fellBack: `this clone has no src/ tree of ${base}` };
    const fill = `fill-${name.slice(0, 9)}`;
    folder = path.join(homedir(), "jobs", "results", "baseline", fill);
  }
  const files = workRecordsIn(folder);
  if (files.length === 0 && costs !== undefined)
    throw new Usage(
      `--costs ${costs} holds no job's record with seconds (a comparison of two stores has none)`,
    );
  // (each record read once and whole, #2880: one that does not read so is named, never measured in part)
  const records = [];
  const unread = [];
  const readAll = (from, list) => {
    for (const file of list) {
      let bytes;
      try {
        bytes = read(file);
      } catch {
        unread.push(`${path.relative(from, file)} (missing)`);
        continue;
      }
      const record = decodeBytes(bytes, "work", file);
      // (`admit`: the samples a replay that runs only some sources reads, by area and place, #5829)
      if (record.fault === undefined)
        records.push(
          admit === undefined
            ? record
            : {
                ...record,
                rows: record.rows.filter((row) =>
                  admit(areaNameOf(record), JSON.stringify([row.generator, row.source, row.key])),
                ),
              },
        );
      else unread.push(`${path.relative(from, file)} (${record.fault})`);
    }
  };
  readAll(folder, files);
  const timed = new Set(
    records.filter(({ rows }) => rows.some((row) => msOf(row) !== null)).map(areaNameOf),
  );
  const from = [];
  if (timed.size > 0) from.push({ folder, areas: [...timed].sort() });
  if (costs === undefined) {
    const results = path.join(homedir(), "jobs", "results");
    const wanted = areasOf(ROOT)
      .map((area) => area.name)
      .filter((area) => !timed.has(area));
    const found = campaignRecords(results, wanted, { name, full });
    // (by folder and landing: a reused prefix's folder may give one area from the landing's plan and another not)
    const byFolder = new Map();
    for (const [area, { folder: campaign, files: list, landing }] of found) {
      const of = byFolder.get(`${campaign}\t${landing}`) ?? {
        folder: campaign,
        areas: [],
        landing,
      };
      byFolder.set(`${campaign}\t${landing}`, of);
      of.areas.push(area);
      readAll(campaign, list);
    }
    from.push(
      ...[...byFolder.values()]
        .sort((a, b) =>
          a.folder === b.folder
            ? Number(b.landing) - Number(a.landing)
            : a.folder < b.folder
              ? -1
              : 1,
        )
        .map((of) => ({ ...of, areas: of.areas.sort() })),
    );
  }
  if (records.length + unread.length === 0)
    return {
      fellBack: `no work record in ${folder}${costs === undefined ? `, nor an areas campaign that ran an area whole${full ? " at full sizes" : ""}` : ""}`,
    };
  const text = costsOf(records);
  const file = path.join(homedir(), "work", "replay-costs", `${costsHash(text)}.json`);
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const measured = new Map();
  for (const record of records) {
    const places = measured.get(areaNameOf(record)) ?? new Set();
    measured.set(areaNameOf(record), places);
    for (const row of record.rows)
      if (msOf(row) !== null) places.add(JSON.stringify([row.generator, row.source, row.key]));
  }
  return { file, from, unread, measured, costs: parseCosts(text).areas };
}

/** A decoded work record's area, by its folder's name. */
const areaNameOf = ({ header }) => path.basename(header.area);

/** `splitOf`'s costs file, each folder it read and the areas it timed there, and each record it could not read. */
function writeRecorded({ file, from, unread }) {
  process.stdout.write(`costs: ${file}\n`);
  for (const { folder, areas, landing } of from)
    process.stdout.write(
      `recorded: ${folder}${landing ? " (the landing replay that stored the base's baseline)" : ""}: ${areas.join(", ")}\n`,
    );
  for (const record of unread) process.stdout.write(`not measured: ${record}\n`);
}

/**
 * Each area of `costs` that `places` holds: `countOf` over its places there (`assignedOf`), or over the costs' own where
 * they are not listed here (`null`), on `trees` trees.
 */
const sizedOf = (costs, places, target, trees) =>
  Object.fromEntries(
    [...places].map(([name, held]) => [
      name,
      countOf(held === null ? costs[name] : assignedOf(costs[name], held), target, trees),
    ]),
  );

/**
 * What an area's line says of its places (`places`) that no record measures (`measured`): nothing where none is so,
 * and that they are not listed where they are not (`null`).
 */
const unmeasured = (places, measured = new Set()) => {
  if (places === null)
    return "; its sources not listed without this tree's build: by its records' places";
  const order = [...new Set(places)];
  const left = order.filter((place) => !measured.has(place)).length;
  return left === 0
    ? ""
    : `; ${left} of its ${order.length} sources unmeasured, each at the area's rest mean`;
};

/**
 * The area folders of commit `head`: `tests/families/<area>` holding a generator at `<area>/<file>.mjs` or
 * `<area>/<group>/<file>.mjs`, and `tools/corpus/fixture`. A tracked link there, which `areasOf` would follow or skip, is
 * refused.
 */
export function areasAt(root, head) {
  const listed = spawnSync(
    "git",
    ["-C", root, "ls-tree", "-r", "-z", head, "--", "tests/families", "tools/corpus/fixture"],
    { encoding: "utf8" },
  );
  if (listed.status !== 0) throw new Usage(`git ls-tree ${head}: ${listed.stderr.trim()}`);
  const entries = listed.stdout
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => /^(\d+) \S+ \S+\t(.*)$/su.exec(entry));
  const link = entries.find(([, mode]) => mode === "120000");
  if (link !== undefined)
    throw new Usage(`${head} tracks ${link[2]} as a link: its areas are not read`);
  return new Set(
    entries.flatMap(([, , file]) => {
      const parts = file.split("/");
      if (!file.endsWith(".mjs") || (parts.length !== 4 && parts.length !== 5)) return [];
      return [parts.slice(0, 3).join("/")];
    }),
  );
}

export function areasApart(root, head) {
  const there = areasAt(root, head);
  const here = areasOf(root).map(({ folder }) => folder);
  const apart = [
    ...here
      .filter((folder) => !there.has(folder))
      .map((folder) => `${folder} is no area of ${head}`),
    ...[...there]
      .filter((folder) => !here.includes(folder))
      .map((folder) => `${folder} is no area of this checkout`),
  ];
  return apart.length === 0 ? undefined : apart.join(", ");
}

/**
 * The store of the commit `base` that a replay reads, by `sx-fill baseline-status`' exit status alone, its words being
 * for people: `{ kind }`, the full store or, unless every size is asked, the capped one; else `{ why }`.
 */
function storeOf(base, every) {
  const ask = (...need) => sxFill(process.env, ["baseline-status", base, ...need]);
  let answer = ask();
  if (answer.status === 0) return { kind: "full" };
  if (!every) answer = ask("--capped");
  if (answer.status === 0) return { kind: "capped" };
  const ended = answer.status > 0 ? `exit ${answer.status} of` : "no answer from";
  return { why: `${ended} sx-fill baseline-status: ${answer.said.split("\n")[0]}` };
}

/**
 * `submit`'s first line: which replay it queues and why, by the base's store (`storeOf`). Where no store is confirmed,
 * a replay with `--baseline` (`baseline`) is refused unless `fill`; a `dry` one's line says so.
 */
function firstLine({ kind, why }, baseSrc, every, { baseline, fill, dry }) {
  if (why !== undefined) {
    const none = `no ${every ? "full store" : "store"} of the base is confirmed (${why})`;
    if (!baseline) return `running both trees for the areas: ${none}\n`;
    const shards = areasOf(ROOT).reduce((count, { name }) => count + shardsOf(name), 0);
    const cost = `the area jobs wait for a full fill, ${shards} shards of the base, which the queue starts unless one runs`;
    if (fill) return `${none}: ${cost}\n`;
    const refusal = `${none}: with --baseline ${cost}. Nothing queued: give --two-trees instead, or --fill beside --baseline`;
    if (dry) return `refused without --dry: ${refusal}\n`;
    throw new Usage(refusal);
  }
  if (kind === undefined) return "running both trees: --two-trees\n";
  const left = every
    ? "nothing to the daily run"
    : "copies' heap shards and the runs tests/families/daily-runs.json names to the daily run, and, as --two-trees " +
      `does, sizes above ${SIZE_CAP}`;
  return (
    `reading the base's ${kind} store (${baseSrc}) instead of running the base's areas again; --two-trees runs both ` +
    `trees. It leaves ${left}\n`
  );
}

/** The full SHA of `given`, or undefined where this clone has no such commit. */
function commitOf(given) {
  try {
    return git("rev-parse", "--verify", `${given}^{commit}`);
  } catch {
    return undefined;
  }
}

export async function submit({ positional: [given, head], options }) {
  if (head === undefined || options.owner === undefined) throw usage("submit");
  if (options["two-trees"] && options.baseline)
    throw usage("submit", "--two-trees runs the base, --baseline reads its store: give one");
  if (options.fill && !options.baseline)
    throw usage("submit", "--fill has a store filled for a replay against it: give --baseline");
  if (options.store && !options.baseline)
    throw usage("submit", "--store stores a replay against a baseline: give --baseline");
  if (options.capped && (!options.baseline || options["full-sizes"]))
    throw usage(
      "submit",
      "--capped runs against a baseline up to its cap: give --baseline, not --full-sizes",
    );
  if (
    options.computed &&
    (!options.baseline || options.store || options.capped || options.fill || options.costs)
  )
    throw usage(
      "submit",
      "--computed compares two full stores and runs no area: give --baseline, not --store, --capped, --fill or --costs",
    );
  if (options.github && !(options.store && options.capped))
    throw usage(
      "submit",
      "--github has a landing's capped store made on GitHub: give --baseline --store --capped",
    );
  if (options.github && options.fill)
    throw usage(
      "submit",
      "--github compares with the base's store, complete already: drop --fill, or --github",
    );
  const prefix = options.campaign ?? `replay-${head.slice(0, 9)}`;
  const cases = casesFile();
  const apart = areasApart(ROOT, head);
  if (apart !== undefined)
    throw new Usage(`submit queues this checkout's areas, which must be the head's: ${apart}`);
  if (options.computed) {
    submitComputed(given, head, { options, prefix, cases });
    return;
  }
  // (a replay against a baseline stores its head, as landing replays need for `sx-fill adopt`: capped unless it asks
  // for every size, `--full-sizes`, or `--store` without `--capped`, #5829)
  const full = options["full-sizes"] === true || (options.store === true && !options.capped);
  const commit = options.baseline
    ? git("rev-parse", "--verify", `${given}^{commit}`)
    : commitOf(given);
  const stale = options["two-trees"] || commit === undefined ? undefined : staleList(commit);
  if (stale !== undefined && options.baseline)
    throw new Usage(`${stale}. Nothing queued: give --two-trees instead of --baseline`);
  // (a list that names a file its commit lacks gives no key, which the areas' costs need: refused before any line)
  if (stale !== undefined) baselineNameOf(commit);
  const store = options["two-trees"]
    ? {}
    : commit === undefined
      ? { why: `this clone has no commit ${given}` }
      : stale !== undefined
        ? { why: stale }
        : storeOf(commit, full);
  const stored = options.baseline === true || store.kind !== undefined;
  // (a stored base's facts step names its commit, as `rerun-shard`'s submission does: a full SHA)
  const base = stored ? commit : given;
  const baseSrc = stored ? baselineNameOf(base) : null;
  const records =
    options["two-trees"] || options.store || commit === undefined || stale !== undefined
      ? undefined
      : baseRecords("set", SHARDS, {
          base: commit,
          head: git("rev-parse", `${head}^{commit}`),
          cases,
        });
  const line =
    stale !== undefined
      ? `running both trees: ${stale}\n`
      : firstLine(store, baseSrc, full, options) +
        (records === undefined ? "" : recordsLine("set", SHARDS, records));
  if (stored) {
    const instead = options.baseline ? "" : ", or give --two-trees to run both trees";
    const how = { options, prefix, baseSrc, cases, capped: !full, line, instead, records };
    await submitStored(base, head, how);
    return;
  }
  const target = Number(options.target ?? TARGET);
  if (!(target > 0))
    throw usage("submit", `--target ${options.target} is no positive count of seconds`);
  process.stderr.write(line);
  const split = splitOf(base, { costs: options.costs, full });
  // (the places of the areas the costs hold, by which they are sized: an area run by index loads none)
  const places = await placesIn(Object.keys(split.costs ?? {}), full ? null : SIZE_CAP);
  split.areas = sizedOf(split.costs ?? {}, places, target, 2);
  if (split.fellBack !== undefined)
    process.stdout.write(
      `no recorded seconds (${split.fellBack}): ${SHARDS} shards an area by index\n`,
    );
  else writeRecorded(split);
  const over = [];
  for (const { name } of areasOf(ROOT)) {
    const sized = split.areas[name];
    if (sized === undefined) {
      process.stdout.write(`${name}: ${SHARDS} shards by index (no recorded seconds)\n`);
      continue;
    }
    const largest = Math.max(...sized.seconds);
    if (largest > LIMIT.seconds) over.push(`${name} (about ${Math.round(largest)} s)`);
    process.stdout.write(
      `${name}: ${sized.count} shards by recorded seconds, the largest about ${Math.round(largest)} s` +
        `${unmeasured(places.get(name), split.measured.get(name))}\n`,
    );
  }
  // (a shard that cannot end within its limit is never queued: it would hold a worker until the limit stops it)
  if (over.length > 0)
    throw new Usage(
      `a shard of ${over.join(", ")} exceeds each job's limit of ${LIMIT.text} (${LIMIT.seconds} s) by recorded seconds: nothing queued`,
    );
  const sized = split.fellBack === undefined ? split : undefined;
  const settings = {
    owner: options.owner,
    prefix,
    baseline: false,
    baseSrc,
    split: sized,
    cases,
    full,
  };
  const dry = [];
  const plan = queuePlan(base, head, settings, options, dry);
  const jobs = submissions(base, head, { ...settings, plan });
  queueAll(jobs, sized, options, prefix, { records, dry });
}

/** Queues the plan's job and returns its id; with `--dry`, adds its arguments to `dry`. */
function queuePlan(base, head, settings, options, dry) {
  const args = [...levelOf(options), ...planSubmission(base, head, settings)];
  if (options.dry) {
    dry.push(args);
    return "<plan id>";
  }
  const [plan] = queue(["submit", ...args]);
  if (plan === undefined)
    throw new Usage("sx-job submit printed no id for the plan: nothing else queued");
  process.stdout.write(`plan: ${plan}\n`);
  return plan;
}

/**
 * `sx-job submit`'s level: `--priority`'s, else `landing` for `--store`, else `background` for the set of `--computed`,
 * whose areas take seconds, else none given (the campaign's).
 */
export function levelOf(options, isSet = false) {
  const own = options.computed && isSet ? "background" : undefined;
  const level = options.priority ?? (options.store === true ? "landing" : own);
  return level === undefined ? [] : ["--priority", level];
}

/**
 * The submissions' shards, in one batch, each at `levelOf`'s level, the set's with their `records`; with `--dry`,
 * printed after the jobs of `dry`. Areas that only compare two stores (`compares`) go several to a job (`bundled`).
 */
function queueAll(all, sized, options, prefix, { records, dry, compares = false }) {
  // (one batch, one process: the queue keeps its lines' order among one owner's jobs)
  const isSet = (args) => args[args.indexOf("--campaign") + 1] === `${prefix}-set`;
  const shards = batchOf(all, sized);
  const areas = compares ? shards.filter((args) => !isSet(args)) : [];
  const few = bundled(areas);
  const jobs = [...few, ...shards.filter((args) => !areas.includes(args))].map((args) => [
    ...levelOf(options, isSet(args)),
    ...withRecord(args, records),
  ]);
  const packed = compares ? `, ${few.length} of them for the areas' ${areas.length} shards` : "";
  process.stdout.write(`jobs: ${jobs.length} in one batch${packed}\n`);
  if (options.dry) printDry([...dry, ...jobs]);
  else
    for (const id of queueBatch(jobs, (text) => process.stderr.write(text)))
      process.stdout.write(`${id}\n`);
  process.stdout.write(`campaigns: ${prefix}-plan, ${prefix}-set, ${prefix}-areas\n`);
}

/**
 * The count of shards of the base baseline's PLAN of an area where its folder on this machine records it
 * (`~/work/baselines/<base>`, read as every reader reads one, `areaShards`), else the count a baseline first plans it in
 * (`shardsOf`); a store that does not read is refused.
 */
function planShards(baseSrc, name, instead) {
  const read = areaShards(path.join(homedir(), "work", "baselines", baseSrc), name);
  if (read.refused !== undefined) throw new Usage(`the base baseline: ${read.refused}${instead}`);
  return read.shards ?? shardsOf(name);
}

/**
 * `submit --baseline --computed`: each area's jobs compare the base's full store with the head's, by the base
 * baseline's PLAN shards, and run no source; the set runs both trees, as always. Refused where either store is not
 * confirmed. The queue holds an area job for the base's store alone (`--needs-baseline`); on a worker without the
 * head's, `run.mjs` refuses it.
 */
function submitComputed(given, givenHead, { options, prefix, cases }) {
  const [base, head] = [given, givenHead].map((ref) =>
    git("rev-parse", "--verify", `${ref}^{commit}`),
  );
  familiesAtHead(head);
  for (const commit of new Set([base, head])) {
    const stale = staleList(commit);
    if (stale !== undefined) throw new Usage(`${stale}. Nothing queued`);
  }
  for (const [tree, commit] of Object.entries({ base, head })) {
    const { why } = storeOf(commit, true);
    if (why === undefined) continue;
    const refusal = `no full store of the ${tree} is confirmed (${why}): \`sx-fill want ${commit}\` asks for one. Nothing queued`;
    if (!options.dry) throw new Usage(refusal);
    process.stderr.write(`refused without --dry: ${refusal}\n`);
  }
  const [baseSrc, computed] = [base, head].map(baselineNameOf);
  // (the folder is named by the listed inputs alone: commits apart in their lockfile or oracle library share it)
  if (baseSrc === computed)
    throw new Usage(
      `the stores of ${base} and ${head} are one folder on a worker (${baseSrc}), which holds one of them at a time: ` +
        `compare with a base of other inputs, or run the head's areas (--baseline --full-sizes)`,
    );
  const settings = {
    owner: options.owner,
    prefix,
    baseline: true,
    baseSrc,
    computed,
    stored: {
      shards: Object.fromEntries(
        areasOf(ROOT).map(({ name }) => [name, planShards(baseSrc, name, "")]),
      ),
    },
    cases,
    full: true,
  };
  process.stdout.write(`areas: two finished stores compared, base ${baseSrc}, head ${computed}\n`);
  const dry = [];
  const plan = queuePlan(base, head, settings, options, dry);
  const jobs = submissions(base, head, { ...settings, plan });
  queueAll(jobs, undefined, options, prefix, { dry, compares: true });
}

/**
 * `submit --baseline`: each area by `planShards`' count, a source to its shard as the store's PLAN shares them
 * (`planBins`), so that each job's head side is one PLAN shard a store publishes whole. Each shard's seconds on one tree are estimated from
 * the recorded costs (`splitOf`'s; an area whose sources need a build here, its total recorded seconds) and printed; a
 * shard past each job's limit is refused, nothing queued. `line` is printed first; `instead` ends each refusal.
 */
async function submitStored(
  base,
  head,
  { options, prefix, baseSrc, cases, capped, line, instead, records },
) {
  familiesAtHead(head, instead);
  process.stderr.write(line);
  // (a capped replay's places, each area's up to the cap, in no apart shard and with a run it does not leave to the
  // daily comparison: its costs time those alone, #5829, #7282)
  const admitted = new Map();
  if (capped)
    for (const { name, folder } of areasOf(ROOT)) {
      const generators = await listedGenerators(folder, null);
      if (generators === null) continue;
      admitted.set(name, new Set(placesOf(cappedRun(name, generators, SIZE_CAP).generators)));
    }
  // (an area whose places need a build here to list gives no costs: none of its samples is known to be the head's)
  const admit = (area, place) => admitted.get(area)?.has(place) === true;
  const recorded = splitOf(base, {
    costs: options.costs,
    full: true,
    ...(capped ? { admit } : {}),
  });
  const costs = recorded.fellBack === undefined ? { areas: recorded.costs } : null;
  if (costs === null) process.stdout.write(`no recorded seconds (${recorded.fellBack})\n`);
  else writeRecorded(recorded);
  const shards = {};
  const kept = {};
  const over = [];
  const unlike = [];
  // (each area's shard seconds, for `batchOf`'s order: the longest start first, #7710)
  const sized = { areas: {} };
  for (const { name, folder } of areasOf(ROOT)) {
    const count = planShards(baseSrc, name, instead);
    shards[name] = count;
    // (a capped replay runs none of an area's apart shards, its last)
    if (capped && APART.has(name)) kept[name] = await keptOf(name, folder, count, head);
    // (the head seed plans an area as a new baseline does, `shardsOf`: a store of another count is refused)
    if (count !== shardsOf(name)) unlike.push(`${name} (${count}, the seed ${shardsOf(name)})`);
    const area = costs?.areas[name];
    if (area === undefined) {
      process.stdout.write(`${name}: ${count} PLAN shards (no recorded seconds)\n`);
      continue;
    }
    const generators = await listedGenerators(folder, null);
    const held = generators === null ? null : [];
    const seconds = Array(count).fill(0);
    if (generators === null) {
      // (its sources not listed here, so no shard's own estimate: the whole area's bounds each)
      const all =
        (Object.values(area.sources).reduce((a, b) => a + b, 0) + area.rest.count * area.rest.ms) /
        1000;
      if (all > LIMIT.seconds) over.push(`${name} (about ${Math.round(all)} s in all)`);
      sized.areas[name] = { count, seconds: Array(count).fill(all / count) };
      process.stdout.write(
        `${name}: ${count} PLAN shards, about ${Math.round(all)} s in all${unmeasured(null)}\n`,
      );
      continue;
    }
    const bins = planBins(name, generators, count);
    for (const { name: generator, sources } of generators)
      for (const source of sources) {
        const place = placeOf(generator, source);
        if (!bins.has(place) || (capped && !admit(name, place))) continue;
        held.push(place);
        seconds[bins.get(place)] += (area.sources[place] ?? area.rest.ms) / 1000;
      }
    const late = seconds.flatMap((each, shard) =>
      each > LIMIT.seconds ? [`${shard}/${count} (about ${Math.round(each)} s)`] : [],
    );
    if (late.length > 0) over.push(`${name} ${late.join(", ")}`);
    sized.areas[name] = { count, seconds };
    process.stdout.write(
      `${name}: ${count} PLAN shards, about ${seconds.map((each) => Math.round(each)).join(", ")} s` +
        `${unmeasured(held, recorded.measured.get(name))}\n`,
    );
  }
  if (over.length > 0)
    throw new Usage(
      `a PLAN shard of ${over.join("; ")} would pass each job's limit of ${LIMIT.text} (${LIMIT.seconds} s) by recorded seconds: nothing queued${instead}`,
    );
  if (unlike.length > 0)
    throw new Usage(
      `the base baseline plans ${unlike.join(", ")} in another count of shards than the head seed: nothing queued${instead}`,
    );
  if (capped)
    process.stdout.write(
      `capped at ${SIZE_CAP}: ${Object.entries(kept)
        .map(([name, count]) => `${name} runs shards 0-${count - 1} of ${shards[name]}`)
        .join(", ")}\n`,
    );
  if (capped && !options.github)
    process.stdout.write(
      "areas: run on our workers; landing-submit has GitHub's runners make them, also before the approval\n",
    );
  const seeding = [
    ...levelOf(options),
    ...seedSubmission(head, { owner: options.owner, prefix, capped }),
  ];
  let seed = "<head-seed id>";
  const dry = [];
  if (options.dry) dry.push(seeding);
  else {
    [seed] = queue(["submit", ...seeding]);
    if (seed === undefined)
      throw new Usage("sx-job submit printed no id for the head seed: nothing else queued");
    process.stdout.write(`head seed: ${seed}\n`);
  }
  const settings = {
    owner: options.owner,
    prefix,
    baseline: true,
    baseSrc,
    computed: options.github ? onGitHub(seed, baseSrc, head, options.dry) : undefined,
    stored: { seed, shards, kept },
    cases,
    full: !capped,
    capped,
  };
  const plan = queuePlan(base, head, settings, options, dry);
  const jobs = submissions(base, head, { ...settings, plan });
  const compares = settings.computed !== undefined;
  // (comparisons in their plain order, not by seconds: each replay's jobs then hold the shards of the last one's, by
  // which the queue knows their memory)
  queueAll(jobs, compares ? undefined : sized, options, prefix, { records, dry, compares });
}
/**
 * `--github`: asks `sx-fill landing` with the head seed's job for the head's capped store from GitHub's runners. The
 * store's name, which the area jobs then compare, or undefined where they run here; it prints which, and why.
 */
function onGitHub(seed, baseSrc, head, dry) {
  let why = staleList(head);
  const computed = why === undefined ? baselineNameOf(head) : undefined;
  if (computed === baseSrc) why = "a worker holds one store of the two, which share a folder";
  // (a full store holds runs that a capped comparison leaves out, and `run.mjs` refuses it there)
  if (why === undefined && storeOf(head, true).kind === "full")
    why = "the head has a full store already, which a capped comparison does not read";
  if (why === undefined && !dry) {
    const asked = sxFill(process.env, ["landing", seed]);
    if (asked.status !== 0) why = asked.said;
    else process.stdout.write(`${asked.said}\n`);
  }
  process.stdout.write(
    why !== undefined
      ? `areas: run on our workers: ${why}\n`
      : dry
        ? "areas: asked of GitHub without --dry (sx-fill landing); below, as they run here where it refuses\n"
        : `areas: the head's store ${computed} from GitHub, compared with the base's ${baseSrc}\n`,
  );
  return why === undefined && !dry ? computed : undefined;
}

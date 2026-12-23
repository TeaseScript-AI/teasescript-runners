// node tests/families/plan.mjs <base tree> <head tree> --out <plan.json> [--baseline <name>] [--set <N>]
//   [--full-sizes | --capped]
//   [--area <name>=<N>[:<costs file>] | --area <name>=items]...
// A replay's plan (#3304; `tests/families/README.md`, "A replay's plan"), written once, by the plan job, before any
// shard runs: every area of the head tree (`areasOf`), each `--area` its count of shards, by index or by a costs file,
// and with `--set` the corpus (`CASES_JSON`) in that many shards; each part's trees as its jobs name them, the areas'
// base, with `--baseline`, as the store of the base tree is named (`storedName`), whose folder NAME must be, and each
// area's sources as `generatorsOf` selects them at its
// scope, the cap (`SIZE_CAP`) unless `--full-sizes`; with `--baseline`, an area's shards are its store's PLAN's
// (`planBins`, a costs file refused), the cases its generators leave out not among its places but listed with why
// (`leftOut`), #5561. Prints the plan's digest and each part's count of places; exit 2 refused. (A command apart from
// `coverage.mjs`, which `run.mjs` imports and so may not write, `writes.mjs`.)
// `--capped` (#5829, with `--baseline`): the capped run `run.mjs --capped` makes, its scope `{ maxSize, capped }`: the
// sources up to the cap, shared out by the full PLAN's shards, an area's apart shards (`apartOf`) and their cases none,
// nor the runs it leaves to the daily comparison (`cappedRun`, #7282), which its comparison names as `daily`.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { comparedOf, storedName } from "./baseline-key.mjs";
import { apartOf, areasOf, cappedRun, DEFAULTS, planBins } from "./baselines.mjs";
import { PLAN, planText } from "./coverage.mjs";
import { REPLAY_PLAN } from "./frame-forms.mjs";
import { misfit } from "./frames.mjs";
import { SIZE_CAP, comparisonOf, generatorsOf, inShard, placeOf, placesOf } from "./sources.mjs";
import { binsOf, costsHash, parseCosts } from "./split.mjs";
import { corpusRead, unitsOf } from "./units.mjs";

const slotsOf = (places, shards, holds) =>
  Array.from({ length: shards }, (_, shard) => ({
    slot: `${shard}/${shards}`,
    places: places.flatMap((_, at) => (holds(shard, at) ? [at] : [])),
  }));

/**
 * An area's part at its `scope`, its slots by `inShard`, none for a pool (`shards` `"items"`); against a store
 * (`stored`), by the store's PLAN, with the cases left out of it and why; capped, without the runs it leaves to the
 * daily comparison, each named in its comparison's `daily`.
 */
async function areaPart(folder, trees, { shards, costs }, scope, stored) {
  const scoped = await generatorsOf(folder, undefined, scope?.maxSize ?? null);
  const name = path.basename(folder);
  // (capped: shared out as the full PLAN shares its sources, its apart shards' cases left out, as `run.mjs --capped`)
  const every = scope?.capped ? await generatorsOf(folder, undefined, null) : scoped;
  const apart = scope?.capped && shards !== "items" ? apartOf(name, every, shards) : [];
  // (capped: what it runs and leaves to the daily comparison, `cappedRun`'s one answer, #7282)
  const run = scope?.capped ? cappedRun(name, every, scope.maxSize) : null;
  const all = run?.listed ?? scoped;
  const planned = stored && shards !== "items";
  const generators =
    run?.generators ??
    (stored
      ? all.map((generator) => ({
          ...generator,
          sources: generator.sources.filter(
            (source) => !Object.hasOwn(generator.leftOut, source.name),
          ),
        }))
      : all);
  const held = new Set(placesOf(generators));
  const places = placesOf(generators);
  const allowances = DEFAULTS.allowances
    .split(",")
    .map((text) => (text === "natural" ? null : Number(text)));
  let bins;
  let assignment =
    shards === "items" ? { by: "items" } : { by: planned ? "plan" : "index", shards };
  if (costs !== undefined) {
    const area = parseCosts(costs).areas[name];
    if (area === undefined) throw new Error(`the costs file holds no costs of ${name}`);
    bins = binsOf(places, area, shards);
    assignment = { by: "costs", costs: costsHash(costs), shards };
  } else if (planned) bins = planBins(name, every, shards);
  // (each source's index in its generator before any is left out, as the runner counts it)
  const indices = all.flatMap(({ name: generator, sources, leftOut }) =>
    sources.flatMap((source, index) =>
      (stored && Object.hasOwn(leftOut, source.name)) || !held.has(placeOf(generator, source))
        ? []
        : [index],
    ),
  );
  return {
    part: name,
    comparison: comparisonOf(all, { allowances, units: DEFAULTS.units, daily: run?.omitted }),
    trees,
    places,
    ...(stored
      ? {
          leftOut: every.flatMap(({ name: generator, leftOut }) =>
            Object.entries(leftOut).map(([named, why]) => ({ generator, name: named, why })),
          ),
        }
      : {}),
    assignment,
    slots:
      shards === "items"
        ? []
        : slotsOf(places, shards, (shard, at) =>
            inShard({ shard, shards, bins }, indices[at], places[at]),
          ).filter((_, shard) => !apart.includes(shard)),
    scope,
  };
}

/** The set's part: the corpus's units in order, by the digest of the bytes they were parsed from. */
async function setPart(baseRoot, headRoot, trees, shards) {
  const units = await unitsOf("corpus", baseRoot, headRoot);
  const places = units.map((unit) => JSON.stringify([unit.name, unit.key]));
  // (`plans.mjs` refuses a set shard of no unit before it writes)
  if (places.length < shards)
    throw new Error(`--set ${shards}: the corpus holds ${places.length} units`);
  return {
    part: "set",
    comparison: { cases: corpusRead().digest, units: 4, demands: [], stops: false },
    trees,
    places,
    assignment: { by: "index", shards },
    slots: slotsOf(places, shards, (shard, at) => at % shards === shard),
    scope: null,
  };
}

const args = process.argv.slice(2);
const refused = (why) => {
  console.error(`plan.mjs: ${why}`);
  process.exit(2);
};
const TAKES = new Set(["--out", "--baseline", "--set", "--area"]);
const valueless = args.find(
  (arg, at) => TAKES.has(arg) && (args[at + 1] === undefined || args[at + 1].startsWith("--")),
);
if (valueless !== undefined) refused(`${valueless} needs a value`);
const option = (name) => args.filter((_, at) => args[at - 1] === name);
const roots = args.filter((arg, at) => !arg.startsWith("--") && !TAKES.has(args[at - 1]));
const given = args.filter(
  (arg) => arg.startsWith("--") && !TAKES.has(arg) && arg !== "--full-sizes" && arg !== "--capped",
);
const [out] = option("--out");
if (roots.length !== 2 || out === undefined || given.length > 0)
  refused(
    "usage: plan.mjs <base tree> <head tree> --out <plan.json> [--baseline <name>] [--set <N>] [--full-sizes | --capped] [--area <name>=<N>[:<costs file>] | <name>=items]...",
  );
const capped = args.includes("--capped");
if (capped && (args.includes("--full-sizes") || option("--baseline").length === 0))
  refused("--capped plans a capped run against a store: give --baseline, without --full-sizes");
const [baseRoot, head] = roots.map((root) => path.resolve(root));
const [stored] = option("--baseline");
const asked = new Map();
for (const text of option("--area")) {
  const [, name, shards, costs] = /^([^=]+)=(?:items|([1-9]\d*)(?::(.+))?)$/u.exec(text) ?? [];
  if (name === undefined || asked.has(name))
    refused(`--area ${text} is no new <name>=items or <name>=<N>[:<costs file>]`);
  if (stored !== undefined && costs !== undefined)
    refused(`--area ${name}: a store's PLAN shares its shards, so no costs file with --baseline`);
  asked.set(name, {
    shards: shards === undefined ? "items" : Number(shards),
    costs: costs === undefined ? undefined : readFileSync(costs, "utf8"),
  });
}
const folders = areasOf(head);
const names = folders.map((folder) => path.basename(folder));
const apart = [
  ...names.filter((name) => !asked.has(name)).map((name) => `${name} not given`),
  ...[...asked.keys()]
    .filter((name) => !names.includes(name))
    .map((name) => `${name} is no area of it`),
];
if (apart.length > 0)
  refused(`the plan owes every area of the head tree once: ${apart.join(", ")}`);
// (the set always runs two built trees)
const built = { base: comparedOf(baseRoot), head: comparedOf(head) };
if (stored !== undefined && stored !== built.base.identity.src)
  refused(`--baseline ${stored}: ${baseRoot}'s store is ${built.base.identity.src}`);
const areaTrees =
  stored === undefined
    ? built
    : { base: { stored: storedName(built.base.identity) }, head: built.head };
const parts = [];
try {
  for (const folder of folders)
    parts.push(
      await areaPart(
        folder,
        areaTrees,
        asked.get(path.basename(folder)),
        args.includes("--full-sizes")
          ? null
          : { maxSize: SIZE_CAP, ...(capped ? { capped: true } : {}) },
        stored !== undefined,
      ),
    );
  const [set] = option("--set");
  if (set !== undefined) {
    if (!/^[1-9]\d*$/u.test(set)) refused(`--set ${set} is no count of shards`);
    parts.push(await setPart(baseRoot, head, built, Number(set)));
  }
} catch (error) {
  refused(error.message);
}
const plan = { plan: PLAN, parts };
const misfits = misfit(plan, REPLAY_PLAN, "plan");
if (misfits !== undefined) refused(`would write no plan: ${misfits}`);
const { text, digest } = planText(plan);
try {
  writeFileSync(out, text, { flag: "wx" });
} catch (error) {
  refused(`--out ${out}: ${error.message} (a new file)`);
}
console.log(
  JSON.stringify({ plan: digest, parts: parts.map(({ part, places }) => [part, places.length]) }),
);

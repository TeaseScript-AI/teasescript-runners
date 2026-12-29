// One queue job of `bytes.mjs` (#4373): every program of shard SHARD of SHARDS compiled on BASE's and HEAD's build, and
// what the generator gives for it compared between them. Run by `bytes.mjs run` from `$SX_IN`, so it imports only
// Node's modules, the two trees' `dist/` and, with `--families`, BASE's `tests/families/sources.mjs`.
//
//   node bytes-shard.mjs BASE_TREE HEAD_TREE (PACKAGES | --families) SHARD SHARDS RUN
//
// The programs are PACKAGES' packages, each a folder directly in it, compiled on each side as the Playroom compiles it
// (`PackageFolder.scan`, then `compilePlayerProject`); or, with `--families` (#6201), the families' recorded programs:
// every source of every generator of every area of BASE's `tests/families` at its own sizes (`generatorFolders`,
// `generatorsOf`), each compiled on each side with the host globals its generator gives it (`compileProject(files, {
// globals })`), as the families' differential and the replay compile one. The shard holds the programs whose index in
// the list sorted by name (a package's folder name; a family program's area and `placeOf`) is SHARD modulo SHARDS.
// Where there is a plan, the plan's JSON (`serializeValidatedRuntimeJson`, as a package build writes it), its resume
// places (`resumePlaces(plan, planWaits(plan))`, places and roles in order) and each form's output
// (`generateJavaScript`: the release form, and the debug form with `{ form: "debug" }`) are compared. A form's output
// is its module and its table, the table as its JSON text, with the generator's version
// as `N` in the module's first line (`// TeaseScript program[, debug form]. Generator N.`) and in the table's
// `generator` field; nothing else is normalized. A form the generator refuses (`GenerationRefused`) is compared by the
// refusal's form and instruction.
//
// A program adds to `counts`, each key once: `packages` (a family program: `programs`); `plan.` `equal`, `differs`,
// `neither` (no plan on either side), `baseOnly` or `headOnly` (a plan on that side alone); with a plan on both sides,
// `places.equal` or `places.differs`, and per form (`release`, `debug`) `<form>.module.equal|differs` and
// `<form>.table.equal|differs` where both generate, else `<form>.refused.` `alike`, `apart` (both refuse, at another
// form or instruction), `baseOnly` or `headOnly`. A program that throws anything else on either side counts `errors`
// instead, its message not kept. It writes `$SX_OUT/bytes.json`, `{ run, shard, shards, counts, planned, differing,
// errors }`, RUN the submission's token: `planned` counts the programs both sides compile to a plan, those that then
// throw included; `differing` holds each program with a count outside the equal ones (`SAME`) as `{
// package, apart }` (a family program: `{ program, apart }`), `apart` those counts; `errors` the programs that threw. A
// program is named only by its digest (`digestOf`, the first 16 hex digits of its name's SHA-256): no name, path,
// source, module or table text leaves the job. It prints `{ shard, shards, counts }`. Exit status 0 once the file is
// written, 2 on a usage error; another failure (a tree's module that does not load, PACKAGES not listable, a family
// generator that does not load) throws.
import { createHash } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const FORMS = { release: {}, debug: { form: "debug" } };
/** The counts of a package whose outputs are equal on both sides or refused alike. */
const SAME = new Set([
  "packages",
  "programs",
  "plan.equal",
  "plan.neither",
  "places.equal",
  ...Object.keys(FORMS).flatMap((form) => [
    `${form}.module.equal`,
    `${form}.table.equal`,
    `${form}.refused.alike`,
  ]),
]);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const digestOf = (name) => sha256(name).slice(0, 16);

const VERSION_LINE = /^(\/\/ TeaseScript program(?:, debug form)?\. Generator )\d+\./u;
const moduleText = (module) => module.replace(VERSION_LINE, "$1N.");
const tableText = (table) =>
  JSON.stringify(Object.hasOwn(table, "generator") ? { ...table, generator: "N" } : table);

/** What a tree's `dist/` gives the comparison. */
async function sideOf(tree) {
  const load = (file) => import(pathToFileURL(path.resolve(tree, "dist", file)).href);
  return {
    PackageFolder: (await load("playground/package-folder.js")).PackageFolder,
    compilePlayerProject: (await load("player/runtime/compile-project.js")).compilePlayerProject,
    compileProject: (await load("src/compiler.js")).compileProject,
    generateJavaScript: (await load("src/compiler/javascript/generate.js")).generateJavaScript,
    GenerationRefused: (await load("src/compiler/javascript/refusal.js")).GenerationRefused,
    planWaits: (await load("src/plan/waits.js")).planWaits,
    resumePlaces: (await load("src/plan/resume-rows.js")).resumePlaces,
    // (native JSON's text, and the iterative writer's where a plan is deeper than the stack, as a family program of
    // 30,000 guards is)
    planJson: (await load("src/runtime/snapshot/checkpoint-json.js")).serializeValidatedRuntimeJson,
  };
}

/** The plan a side compiles the package in `folder` to, as the Playroom compiles it. */
async function packagePlan(side, folder) {
  const catalog = await new side.PackageFolder(folder).scan();
  return side.compilePlayerProject({
    files: catalog.sources,
    images: catalog.images,
    unreadableFiles: catalog.unreadable,
  }).plan;
}

/**
 * One side's digests of its plan `plan`, its places and outputs, a refusal by its form and instruction; `null` without
 * a plan.
 */
function outcomeOf(side, plan) {
  if (!plan) return null;
  const outcome = {
    plan: sha256(side.planJson(plan)),
    places: sha256(JSON.stringify([...side.resumePlaces(plan, side.planWaits(plan))])),
  };
  for (const [form, options] of Object.entries(FORMS)) {
    try {
      const { module, table } = side.generateJavaScript(plan, options);
      outcome[form] = { module: sha256(moduleText(module)), table: sha256(tableText(table)) };
    } catch (error) {
      if (!(error instanceof side.GenerationRefused)) throw error;
      outcome[form] = { refused: JSON.stringify([error.form, error.instruction]) };
    }
  }
  return outcome;
}

/** A package's counts from both sides' outcomes. */
function keysOf(base, head) {
  if (base === null || head === null)
    return [`plan.${base === head ? "neither" : base === null ? "headOnly" : "baseOnly"}`];
  const same = (a, b) => (a === b ? "equal" : "differs");
  const keys = [`plan.${same(base.plan, head.plan)}`, `places.${same(base.places, head.places)}`];
  for (const form of Object.keys(FORMS)) {
    const [before, after] = [base[form], head[form]];
    if (before.refused === undefined && after.refused === undefined)
      keys.push(
        `${form}.module.${same(before.module, after.module)}`,
        `${form}.table.${same(before.table, after.table)}`,
      );
    else if (before.refused !== undefined && after.refused !== undefined)
      keys.push(`${form}.refused.${before.refused === after.refused ? "alike" : "apart"}`);
    else keys.push(`${form}.refused.${before.refused === undefined ? "headOnly" : "baseOnly"}`);
  }
  return keys;
}

/** The shard's `{ counts, planned, differing, errors }` over the packages `names` of `packages`. */
export const compareShard = (base, head, packages, names) =>
  compareUnits(
    base,
    head,
    "package",
    names.map((name) => ({ name, planOf: (side) => packagePlan(side, path.join(packages, name)) })),
  );

/** The shard's `{ counts, planned, differing, errors }` over the family programs `programs` (`familyPrograms`). */
export const compareFamilies = (base, head, programs) =>
  compareUnits(
    base,
    head,
    "program",
    programs.map(({ name, files, globals }) => ({
      name,
      planOf: (side) => side.compileProject(files, { globals }).plan,
    })),
  );

/**
 * The `{ counts, planned, differing, errors }` of `units`, each a `unit` (`package`, `program`) by its `name` and
 * `planOf`; `planned` counts those both sides compile to a plan, whatever their comparison then throws.
 */
async function compareUnits(base, head, unit, units) {
  const counts = {};
  let planned = 0;
  const differing = [];
  const errors = [];
  for (const { name, planOf } of units) {
    const digest = digestOf(name);
    let keys;
    try {
      const [before, after] = [await planOf(base), await planOf(head)];
      if (before && after) planned += 1;
      keys = keysOf(outcomeOf(base, before), outcomeOf(head, after));
    } catch {
      counts.errors = (counts.errors ?? 0) + 1;
      errors.push(digest);
      continue;
    }
    for (const key of [`${unit}s`, ...keys]) counts[key] = (counts[key] ?? 0) + 1;
    const apart = keys.filter((key) => !SAME.has(key));
    if (apart.length > 0) differing.push({ [unit]: digest, apart });
  }
  return { counts, planned, differing, errors };
}

/**
 * The families' recorded programs of the tree `tree` (`tests/families`), each `{ name, files, globals }` by its area
 * and `placeOf`, sorted by name.
 */
export async function familyPrograms(tree) {
  const families = path.resolve(tree, "tests", "families");
  const { generatorFolders, generatorsOf, placeOf } = await import(
    pathToFileURL(path.join(families, "sources.mjs")).href
  );
  const programs = [];
  for (const folder of generatorFolders(families))
    for (const generator of await generatorsOf(folder))
      for (const source of generator.sources)
        programs.push({
          name: `${path.relative(families, folder)}\n${placeOf(generator.name, source)}`,
          files: source.files,
          globals: source.globals,
        });
  return programs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const inShard = (shard, shards) => (_, index) => index % shards === shard;

/** The names of shard `shard` of `shards` of the folders directly in `packages`. */
const shardNames = (packages, shard, shards) =>
  readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .filter(inShard(shard, shards));

if (import.meta.main) {
  const [baseTree, headTree, packages, shardText, shardsText, run, ...rest] = process.argv.slice(2);
  const [shard, shards] = [Number(shardText), Number(shardsText)];
  if (
    rest.length > 0 ||
    run === undefined ||
    !Number.isInteger(shards) ||
    shards < 1 ||
    !Number.isInteger(shard) ||
    shard < 0 ||
    shard >= shards ||
    process.env.SX_OUT === undefined
  ) {
    console.error(
      "usage: SX_OUT=DIR node bytes-shard.mjs BASE_TREE HEAD_TREE (PACKAGES | --families) SHARD SHARDS RUN (0 <= SHARD < SHARDS)",
    );
    process.exit(2);
  }
  const [base, head] = [await sideOf(baseTree), await sideOf(headTree)];
  const result =
    packages === "--families"
      ? await compareFamilies(
          base,
          head,
          (await familyPrograms(baseTree)).filter(inShard(shard, shards)),
        )
      : await compareShard(base, head, packages, shardNames(packages, shard, shards));
  writeFileSync(
    path.join(process.env.SX_OUT, "bytes.json"),
    `${JSON.stringify({ run, shard, shards, ...result })}\n`,
  );
  console.log(JSON.stringify({ shard, shards, counts: result.counts }));
}

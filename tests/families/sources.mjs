// A generator's sources as the runner (`run.mjs`) runs them and the check (`check.mjs`) compares them, and the folders
// that hold generators, as the check and the baselines (`baselines.mjs`) find them. A stored baseline's tool: the
// families runner's test scans this file for writes and computed `import()` outside the gate (#1542), so a helper with
// either belongs in a module of its own (`units.mjs`).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The host globals a source may read, unless its case or its generator gives its own (`globals`). */
export const GLOBALS = ["hostValue", "hostOther", "hostInit", "otherHost"];

/**
 * A generator's sources: its fixed `cases` (`[name, source or files, globals?]`), and each of its `shapes` at each size
 * (`sizes`, else its own), each with the globals it runs with: its case's, else its generator's, else the default.
 */
export function sourcesOf(generator, sizes) {
  const files = (value) =>
    typeof value === "string" ? [{ path: "main.tease", source: value }] : value;
  const globals = generator.globals ?? GLOBALS;
  const cases = (generator.cases ?? []).map(([name, value, own]) => ({
    name,
    files: files(value),
    globals: own ?? globals,
  }));
  const shapes = generator.shapes ?? {};
  const sized = (sizes ?? generator.sizes ?? [4, 8]).flatMap((size) =>
    Object.entries(shapes).map(([name, shape]) => ({
      name: `${name}@${size}`,
      files: files(shape(size)),
      globals,
    })),
  );
  return [...cases, ...sized];
}

/** The largest size a pull request's comparison runs (the owner, 2026-11-18): the cap's default. */
export const SIZE_CAP = 256;

export const sizeOf = (source) => {
  const size = /@(\d+)$/u.exec(source.name)?.[1];
  return size === undefined ? null : Number(size);
};

/** A source's identity: the sha256 of its files' paths and texts, in their order, and of its globals. */
export function sourceKey({ files, globals }) {
  return createHash("sha256")
    .update(JSON.stringify([files.map((file) => [file.path, file.source]), globals]))
    .digest("hex");
}

/** A set of sources' identity: the sha256 of their sorted keys, one per line. */
export function setKey(keys) {
  return createHash("sha256")
    .update([...keys].sort().join("\n"))
    .digest("hex");
}

/** A source's place in a baseline: its generator, its name and its key, so that an edited source is a new one. */
export const placeOf = (generator, source) =>
  JSON.stringify([generator, source.name, sourceKey(source)]);

export const placesOf = (generators) =>
  generators.flatMap(({ name, sources }) => sources.map((source) => placeOf(name, source)));

/**
 * An area's comparison but its trees: its work record's `configuration`, which `slotFault` holds to the plan's and
 * `stalls.mjs` a rerun's to the replay's; capped, with the runs it leaves to the daily comparison (`daily`, #7282).
 */
export const comparisonOf = (generators, { sizes, allowances, units, daily = [] }) => ({
  sizes: sizes ?? null,
  plan: createHash("sha256").update(placesOf(generators).join("\n")).digest("hex"),
  allowances,
  units,
  checks: Object.fromEntries(generators.map(({ name, checks }) => [name, checks])),
  ...(daily.length > 0 ? { daily } : {}),
});

export const inShard = ({ shard, shards, bins }, index, place) =>
  bins === undefined ? index % shards === shard : bins.get(place) === shard;

/**
 * Why a generator's `heaps` or `leftOut` is not one a PLAN takes (#5561), else undefined: a heap a whole number of MB, a
 * reason a text; with `every` (its sources at every size), each name one of its cases.
 */
function namedFault({ name, sources, heaps, leftOut }, every) {
  const cases = new Set(sources.map((source) => source.name));
  for (const [named, heap] of Object.entries(heaps)) {
    if (every && !cases.has(named))
      return `${name} names a heap for ${named}, which it has no case of`;
    if (!Number.isInteger(heap) || heap <= 0)
      return `${name} gives ${named} a heap of ${heap}: a whole number of MB`;
  }
  for (const [named, why] of Object.entries(leftOut)) {
    if (every && !cases.has(named)) return `${name} leaves out ${named}, which it has no case of`;
    if (typeof why !== "string" || why.trim() === "")
      return `${name} leaves out ${named} without why`;
  }
  return undefined;
}

/** Why the generators' `heaps` or `leftOut` are not ones a PLAN takes (`namedFault`), else undefined. */
export const namesFault = (generators, every) =>
  generators.map((generator) => namedFault(generator, every)).find((why) => why !== undefined);

/**
 * An area's generator files, as paths relative to it: its top-level `.mjs` files; an area with none there holds groups,
 * and each subfolder's top-level `.mjs` files are its generators (`group/name.mjs`). A group's own subfolders are never
 * read, and neither are an area's subfolders beside a top-level generator, so `property/`'s tool modules under `lib/`,
 * `bin/` and the rest are no generators.
 */
export function generatorFiles(folder) {
  const modules = (dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory() && entry.name.endsWith(".mjs"))
      .map((entry) => entry.name);
  const top = modules(folder);
  if (top.length > 0) return top;
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((group) =>
      modules(path.join(folder, group.name)).map((name) => `${group.name}/${name}`),
    );
}

/** Whether `folder` holds a generator (`generatorFiles`). A folder of data only, or none, holds none. */
export const holdsGenerators = (folder) => existsSync(folder) && generatorFiles(folder).length > 0;

/**
 * The runner's areas under `families` (a tree's `tests/families`): each subfolder that holds a generator, in the order
 * the folder lists them. Every `.mjs` file `generatorFiles` lists is a generator (`generatorsOf`), so keep utility
 * modules outside the paths it discovers (#1786, #1865).
 */
export const generatorFolders = (families) =>
  (existsSync(families) ? readdirSync(families, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory() && holdsGenerators(path.join(families, entry.name)))
    .map((entry) => path.join(families, entry.name));

/**
 * An area folder's generators, each by its id (`name`): its file name without its group, so that a generator moved into
 * a group keeps its places (`placeOf`); a renamed one only through `renamedIn`. In id order, each with its file (its
 * path in the area), its checks, every source (`sourcesOf`) within `maxSize` and its `DAILY` rows (`daily`); an `id`
 * export (before #5556) and two generators with one id are refused, in one group or two.
 */
export async function generatorsOf(folder, sizes, maxSize = null) {
  const generators = [];
  for (const file of generatorFiles(folder)) {
    const generator = await import(pathToFileURL(path.join(folder, file)).href);
    if ("id" in generator)
      throw new Error(`${folder}: ${file} exports an id: a generator's id is its file name`);
    const name = path.basename(file);
    const checks = generator.checks ?? ["publication"];
    const sources = sourcesOf(generator, sizes).filter(
      (source) => maxSize === null || (sizeOf(source) ?? 0) <= maxSize,
    );
    // (`meant`: the cases it names meant not to parse or resolve, each with why; `heaps`: the heap in MB each case it
    // names needs; `leftOut`: the cases a store and a run against one leave out, each with why, #5561; `daily`: by
    // size, the checks a capped run leaves to the daily comparison, `DAILY`)
    generators.push({
      name,
      file,
      checks,
      sources,
      meant: generator.meantUnparsed ?? {},
      heaps: generator.heaps ?? {},
      leftOut: generator.leftOut ?? {},
      daily: {},
    });
  }
  for (const [name, size, check] of dailyIn(path.dirname(folder)).get(path.basename(folder)) ??
    []) {
    const generator = generators.find((each) => each.name === name);
    if (!generator.checks.includes(check))
      throw new Error(
        `${folder}: ${DAILY} leaves ${name}'s ${check} at ${size}, a check it has not`,
      );
    (generator.daily[size] ??= []).push(check);
  }
  generators.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const [index, generator] of generators.entries())
    if (index > 0 && generators[index - 1].name === generator.name)
      throw new Error(
        `${folder}: ${generators[index - 1].file} and ${generator.file} have one id, ${generator.name}`,
      );
  return generators;
}

/** The file beside a tree's areas (`tests/families`) that maps each renamed generator's old id to its id, by area. */
export const RENAMED = "renamed.json";

/**
 * The file beside a tree's areas that names, by area, the runs a capped run leaves to the daily full comparison on
 * `main` (#7282, #5829): a row `[generator, size, check]` each, its four modes and, for `stops`, every allowance.
 */
export const DAILY = "daily-runs.json";

/**
 * The rows under `families` (`DAILY`): each area's `[generator, size, check]` rows. The closed set of what a capped run
 * leaves out, checked where read: it throws unless each area is one `generatorFolders` finds, each generator an id of
 * it, each size a whole number up to `SIZE_CAP`, each check `publication` or `stops`, and no row given twice.
 */
export function dailyIn(families) {
  const file = path.join(families, DAILY);
  if (!existsSync(file)) return new Map();
  const map = JSON.parse(readFileSync(file, "utf8"));
  if (typeof map !== "object" || map === null || Array.isArray(map))
    throw new Error(`${file}: no object of areas`);
  const areas = new Map(
    generatorFolders(families).map((folder) => [path.basename(folder), folder]),
  );
  const daily = new Map();
  for (const [area, rows] of Object.entries(map)) {
    const folder = areas.get(area);
    if (folder === undefined) throw new Error(`${file}: ${area} is no area of ${families}`);
    if (!Array.isArray(rows)) throw new Error(`${file}: ${area} holds no list of rows`);
    const ids = new Set(generatorFiles(folder).map((name) => path.basename(name)));
    const seen = new Set();
    for (const row of rows) {
      const text = JSON.stringify(row);
      const [name, size, check] = Array.isArray(row) && row.length === 3 ? row : [];
      if (!ids.has(name)) throw new Error(`${file}: ${area}: ${text} names no generator's id`);
      if (!Number.isInteger(size) || size < 1 || size > SIZE_CAP)
        throw new Error(`${file}: ${area}: ${text} names no size up to ${SIZE_CAP}`);
      if (check !== "publication" && check !== "stops")
        throw new Error(`${file}: ${area}: ${text} names no check, publication or stops`);
      if (seen.has(text)) throw new Error(`${file}: ${area}: ${text} is given twice`);
      seen.add(text);
    }
    daily.set(area, rows);
  }
  return daily;
}

/** The checks a capped run runs of `source`, one of `generator`'s: its checks but those it leaves at its size (`daily`). */
export const checksOf = ({ checks, daily }, source) =>
  checks.filter((check) => !(daily[sizeOf(source)] ?? []).includes(check));

/** `generators`, each with the sources a capped run runs a check of (`checksOf`). */
export const withChecks = (generators) =>
  generators.map((generator) => ({
    ...generator,
    sources: generator.sources.filter((source) => checksOf(generator, source).length > 0),
  }));

/**
 * A capped run's generators (`generatorsOf` up to the cap, the heap shards' cases out), each source kept with a check
 * it runs (`checksOf`), and what they leave to the daily comparison: a row `{ generator, size, check, sources }` each.
 * Throws where a row leaves out no source of them, or where what they leave out is not exactly the rows'
 * (`droppedFault`).
 */
export function withoutDaily(generators) {
  const omitted = generators.flatMap(({ name, sources, daily }) =>
    Object.entries(daily).flatMap(([size, checks]) => {
      const count = sources.filter((source) => sizeOf(source) === Number(size)).length;
      if (count === 0)
        throw new Error(`${DAILY} leaves ${name} at ${size}, of which a capped run runs no source`);
      return checks.map((check) => ({
        generator: name,
        size: Number(size),
        check,
        sources: count,
      }));
    }),
  );
  const kept = withChecks(generators);
  const fault = droppedFault(generators, kept, omitted);
  if (fault !== undefined) throw new Error(fault);
  return { generators: kept, omitted };
}

/**
 * Why the runs `kept` holds of the generators `all` leave out other runs than the rows `omitted` name, each by its
 * generator, size and check and counting its sources, else undefined: what a capped run runs is read from `kept`
 * (its sources, each with its `checksOf`), not from the rows.
 */
export function droppedFault(all, kept, omitted) {
  const rows = new Map(
    omitted.map((row) => [JSON.stringify([row.generator, row.size, row.check]), row.sources]),
  );
  const ran = new Map(
    kept.flatMap((generator) =>
      generator.sources.map((source) => [
        placeOf(generator.name, source),
        checksOf(generator, source),
      ]),
    ),
  );
  const dropped = new Map();
  for (const { name, checks, sources } of all)
    for (const source of sources)
      for (const check of checks) {
        if (ran.get(placeOf(name, source))?.includes(check)) continue;
        const run = JSON.stringify([name, sizeOf(source), check]);
        if (!rows.has(run))
          return `a capped run leaves out ${name} ${source.name} ${check}, which no row of ${DAILY} names`;
        dropped.set(run, (dropped.get(run) ?? 0) + 1);
      }
  for (const [run, sources] of rows)
    if (dropped.get(run) !== sources)
      return `the row ${run} of ${DAILY} leaves out ${sources} sources, a capped run ${dropped.get(run) ?? 0}`;
  return undefined;
}

/**
 * A generator's sources as one key: the sha256 of each source's name and key (`sourceKey`), sorted. Over its sources at
 * every size (`generatorsOf` without a cap), it is the evidence a renames entry gives of the generator it renamed.
 */
export const sourcesKey = (sources) =>
  setKey(sources.map((source) => JSON.stringify([source.name, sourceKey(source)])));

/**
 * The renames under `families` (`RENAMED`): each area's `Map` of old id to its entry. A closed set, checked where read:
 * it throws unless each area is one `generatorFolders` finds, each old id one no generator of it holds and each id one
 * a generator of it holds, one to one. `sources` is the renamed generator's `sourcesKey` when written;
 * `verifiedRenames` holds an entry to it.
 */
export function renamedIn(families) {
  const file = path.join(families, RENAMED);
  if (!existsSync(file)) return new Map();
  const map = JSON.parse(readFileSync(file, "utf8"));
  const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isObject(map)) throw new Error(`${file}: no object of areas`);
  const areas = new Map(
    generatorFolders(families).map((folder) => [path.basename(folder), folder]),
  );
  const renamed = new Map();
  for (const [area, entries] of Object.entries(map)) {
    const folder = areas.get(area);
    if (folder === undefined) throw new Error(`${file}: ${area} is no area of ${families}`);
    if (!isObject(entries)) throw new Error(`${file}: ${area} maps no ids`);
    const ids = new Set(generatorFiles(folder).map((name) => path.basename(name)));
    const seen = new Set();
    for (const [old, entry] of Object.entries(entries)) {
      if (ids.has(old)) throw new Error(`${file}: ${area}: ${old} is a generator's id`);
      const { id, sources } = isObject(entry) ? entry : {};
      if (typeof id !== "string" || !ids.has(id))
        throw new Error(
          `${file}: ${area}: ${old} maps to ${JSON.stringify(id)}, no generator's id`,
        );
      if (typeof sources !== "string") throw new Error(`${file}: ${area}: ${old} names no sources`);
      if (seen.has(id)) throw new Error(`${file}: ${area}: two old ids map to ${id}`);
      seen.add(id);
    }
    renamed.set(area, new Map(Object.entries(entries)));
  }
  return renamed;
}

/**
 * The renames that a reader of places recorded before a rename may use: each area's `Map` of old id to id, holding an
 * entry only where the generator it names is the one generator of its area with the sources the renamed one had. An
 * entry naming another generator, a generator edited since, or one whose sources another generator also has is left
 * out, so that its places stay unmatched.
 */
export async function verifiedRenames(families) {
  const verified = new Map();
  for (const [area, entries] of renamedIn(families)) {
    const keys = new Map(
      (await generatorsOf(path.join(families, area))).map(({ name, sources }) => [
        name,
        sourcesKey(sources),
      ]),
    );
    const holders = new Map();
    for (const key of keys.values()) holders.set(key, (holders.get(key) ?? 0) + 1);
    verified.set(
      area,
      new Map(
        [...entries]
          .filter(([, { id, sources }]) => keys.get(id) === sources && holders.get(sources) === 1)
          .map(([old, { id }]) => [old, id]),
      ),
    );
  }
  return verified;
}

/**
 * A place recorded in `area` (`placeOf`'s JSON) under its generator's id by `renamed` (`renamedIn`); any other place,
 * one that does not parse included, as it is.
 */
export function renamedPlace(renamed, area, place) {
  const of = renamed.get(area);
  if (of === undefined) return place;
  let parsed;
  try {
    parsed = JSON.parse(place);
  } catch {
    return place;
  }
  if (!Array.isArray(parsed) || !of.has(parsed[0])) return place;
  return JSON.stringify([of.get(parsed[0]), ...parsed.slice(1)]);
}

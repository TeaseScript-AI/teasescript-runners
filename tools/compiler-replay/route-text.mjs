// Whether the route's own text differs for each area difference of a publication (#4908), where its first differing
// part may be an earlier answers part: a publication's last part is the route's text (its plans, diagnostics, checks
// and refusals, `partHashes` in `tests/families/run-results.mjs`), and a replay with `--baseline` stores each run's
// part hashes on both trees. The base's runs are its stored baseline's, read through `storedRuns`: the area folder the
// work record names, else that baseline's archive beside it (`~/work/baselines/<src>.….tar.zst`, unpacked into a
// temporary folder, `tar --zstd`), whichever has the MANIFEST identity the record names. The head's are the shard
// `run.mjs --store` wrote, under the job's results. A stored run counts only where its place (`placeOf`) and hash are
// the ones compared, a base's line stored before its generator was renamed under the id `tests/families/renamed.json`
// maps its old one to (`renamedIn`; the run's hash is the evidence that it is the run compared, #5556); a store that
// cannot be read leaves its runs unread, never the report unmade.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { archiveMembers, storedHeadOf, storedRuns } from "../../tests/families/baselines.mjs";
import { renamedIn, renamedPlace, sourceKey } from "../../tests/families/sources.mjs";
import { ROOT, Usage } from "./common.mjs";

const IDENTITY = ["version", "src", "oracles", "lock", "node"];
const sameIdentity = (a, b) => IDENTITY.every((field) => a?.[field] === b?.[field]);

/** A source's place as the runner compares it: two places may hold the same files. */
const placeOf = (source) => JSON.stringify([source.generator, source.source, source.key]);

/**
 * Of a store's source lines, each `wanted` place's runs, by `<mode> <check>`, a line's place read through `place`;
 * other lines are passed over.
 */
function runsOf(lines, wanted, place = placeOf) {
  const runs = new Map();
  for (const line of lines) {
    if (!line.startsWith("{")) continue;
    let source;
    try {
      source = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof source?.runs !== "object" || source.runs === null) continue;
    const at = place(source);
    if (wanted.has(at)) runs.set(at, source.runs);
  }
  return runs;
}

/**
 * The stored base's lines of the area folder `baseline` whose MANIFEST names `identity`: `{ lines }`, or `{ why }` none
 * is read, with what each place gave.
 */
export function storedBase(baseline, identity) {
  const tried = [];
  const of = (folder) => {
    let read;
    try {
      read = storedRuns(folder);
    } catch (error) {
      tried.push(`${folder}: ${error.message}`);
      return undefined;
    }
    if (read.refused !== undefined) tried.push(read.refused);
    else if (!sameIdentity(read.identity, identity))
      tried.push(`${folder}: its MANIFEST names another baseline`);
    else return { lines: read.lines };
    return undefined;
  };
  if (existsSync(baseline)) {
    const read = of(baseline);
    if (read !== undefined) return read;
  }
  const [store, area] = [path.dirname(path.dirname(baseline)), path.basename(baseline)];
  let archives = [];
  try {
    archives = readdirSync(store)
      .filter((name) => name.startsWith(`${identity.src}.`) && name.endsWith(".tar.zst"))
      .sort();
  } catch (error) {
    tried.push(`${store}: ${error.code ?? error.message}`);
  }
  for (const archive of archives) {
    let folder;
    try {
      folder = mkdtempSync(path.join(tmpdir(), "compiler-replay-route-"));
      const members = archiveMembers(identity.src, area);
      const run = spawnSync(
        "tar",
        ["--zstd", "-xf", path.join(store, archive), "-C", folder, ...members],
        { encoding: "utf8" },
      );
      if (run.status !== 0)
        tried.push(`${archive}: tar ${run.error?.message ?? run.stderr.trim().split("\n").at(-1)}`);
      else {
        const read = of(path.join(folder, identity.src, area));
        if (read !== undefined) return read;
      }
    } catch (error) {
      tried.push(`${archive}: ${error.message}`);
    } finally {
      if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
    }
  }
  if (archives.length === 0 && tried.length === 0)
    tried.push(`no archive of ${identity.src} in ${store}`);
  return { why: `no stored base of ${identity.src}'s ${area}: ${tried.join("; ")}` };
}

/** The head's stored shard of a work record `file` (`storedHeadOf`): `{ lines }`, or `{ why }` it is not read. */
function storedHead(file, header, closing) {
  // (`submit` stores them in `$SX_OUT/head-store`, beside the work record)
  const read = storedHeadOf(file, header, closing);
  return read.why === undefined || read.why === "the head's runs are not stored"
    ? read
    : { why: `the head's stored shard does not read (${read.why})` };
}

/**
 * One difference's route text from its two stored runs: `apart`, `alike`, or `{ unread }` with why not. A publication
 * on one tree only (the other's files did not parse) has its route apart.
 */
function routeOf(d, base, head) {
  const id = `${d.mode} ${d.check}`;
  const [b, h] = [base?.[id], head?.[id]];
  if (b === undefined || h === undefined)
    return { unread: `the ${b === undefined ? "base" : "head"}'s store holds no such run` };
  if (b.value?.hash?.slice(0, 16) !== d.base || h.value?.hash?.slice(0, 16) !== d.head)
    return { unread: "a stored run's hash is not the one compared" };
  if (b.value.unparsed !== h.value.unparsed) return "apart";
  if (!Array.isArray(b.value?.parts) || !Array.isArray(h.value?.parts))
    return { unread: "a stored run without parts" };
  return b.value.parts.at(-1) === h.value.parts.at(-1) ? "alike" : "apart";
}

/**
 * Sets `route` on each publication difference of `records` (work records, their differences as `collect` lists them):
 * `apart` where the route differs first (`routeOnly`, an unanswered tree's `route`) or a refusal stands for a tree's
 * whole publication (`refused`), else `routeOf`'s. Returns per area their count, apart, alike, unread by why, and each
 * source apart with its modes, in the records' order. The renames are those beside the areas under `families`.
 */
export function routeTexts(
  records,
  readBase = storedBase,
  families = path.join(ROOT, "tests", "families"),
) {
  const bases = new Map();
  for (const { file, header, closing, differences } of records) {
    const open = [];
    for (const d of differences.filter((each) => each.check === "publication"))
      if (d.routeOnly || d.part === "route" || d.refused !== undefined) d.route = "apart";
      else open.push(d);
    if (open.length === 0) continue;
    const identity = header.configuration?.trees?.[0]?.stored;
    const head =
      header.baseline === undefined || typeof identity?.src !== "string"
        ? undefined
        : storedHead(file, header, closing);
    const why =
      head === undefined
        ? "the base's runs are not stored (a replay without --baseline)"
        : head.why;
    if (why !== undefined) {
      for (const d of open) d.route = { unread: why };
      continue;
    }
    const places = open.map((d) => placeOf({ ...d, key: sourceKey(d) }));
    const heads = runsOf(head.lines, new Set(places));
    const at = JSON.stringify([header.baseline, identity]);
    if (!bases.has(at)) bases.set(at, { baseline: header.baseline, identity, open: [] });
    open.forEach((d, i) =>
      bases.get(at).open.push({ d, place: places[i], head: heads.get(places[i]) }),
    );
  }
  let renamed;
  if (bases.size > 0)
    try {
      renamed = new Map(
        [...renamedIn(families)].map(([area, entries]) => [
          area,
          new Map([...entries].map(([old, { id }]) => [old, id])),
        ]),
      );
    } catch (error) {
      throw new Usage(error.message);
    }
  for (const { baseline, identity, open } of bases.values()) {
    const read = readBase(baseline, identity);
    const area = path.basename(baseline);
    const runs =
      read.lines === undefined
        ? null
        : runsOf(read.lines, new Set(open.map((o) => o.place)), (source) =>
            renamedPlace(renamed, area, placeOf(source)),
          );
    for (const { d, place, head } of open)
      d.route = runs === null ? { unread: read.why } : routeOf(d, runs.get(place), head);
  }
  const areas = {};
  for (const { area, differences } of records)
    for (const d of differences.filter((each) => each.route !== undefined)) {
      const of = (areas[area] ??= { runs: 0, apart: 0, alike: 0, unread: {}, sources: new Map() });
      of.runs += 1;
      if (d.route === "alike") of.alike += 1;
      else if (d.route !== "apart")
        of.unread[d.route.unread] = (of.unread[d.route.unread] ?? 0) + 1;
      else {
        of.apart += 1;
        if (!of.sources.has(d.place)) of.sources.set(d.place, []);
        of.sources.get(d.place).push(d.mode);
      }
    }
  for (const of of Object.values(areas))
    of.sources = [...of.sources].map(([place, modes]) => ({ place, modes }));
  return areas;
}

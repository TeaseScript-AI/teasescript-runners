// The work records `submit` sizes an area by where its base's fill left none of it (#5429): a baseline a landing adopts
// (`sx-fill adopt`) leaves no fill folder, so the records that exist are the campaigns'. For each area, those of one
// areas campaign (`<results>/<owner>/<campaign>-areas`) that ran it whole at the sizes asked: every shard
// `<area>-<i>of<n>` of one count and one plan (`--in-result plan`, as a reused prefix may hold two) has an attempt that
// ran out (`ranOut`) and left `<area>.work.jsonl`, each such attempt at `--full-sizes` where full sizes are asked. Of
// those, the landing replay that stored the base's baseline (a job of that plan holds `out/head-store/<baseline name>`)
// first, then the newest by its attempts' latest `submitted`. A job whose `meta.json` does not read counts as one that
// did not run out. Records are taken, ranked and reported by their plan, never by their folder; a folder is only where
// they are found. A comparison of two stores (`run.mjs --computed`) ran nothing and times nothing: none of its is taken.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { areaOf, countIn, ranOut, scriptOf, slotIn } from "./results.mjs";

/** The exits of an area job that ran its comparison to its end (`run.mjs`' 0, 1 and 3). */
const AREA_EXITS = [0, 1, 3];

const folders = (folder) =>
  existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];

function recordOf(meta) {
  try {
    return JSON.parse(readFileSync(meta, "utf8"));
  } catch {
    return {};
  }
}

/**
 * Each area of `areas` that a campaign under `results` ran whole at the sizes asked (`full`), by its name: `{ folder,
 * files, landing }`, the campaign's folder, one record file a shard (its last attempt's that qualifies) and whether it
 * is the landing replay that stored the baseline `name` (null: none looked for).
 */
export function campaignRecords(results, areas, { name, full }) {
  const best = new Map();
  for (const owner of folders(results))
    for (const campaign of folders(path.join(results, owner)).filter((c) => c.endsWith("-areas"))) {
      const folder = path.join(results, owner, campaign);
      const jobs = folders(folder).map((id) => ({
        id,
        out: path.join(folder, id, "out"),
        record: recordOf(path.join(folder, id, "meta.json")),
      }));
      // (the plans whose jobs stored the baseline: a reused prefix may hold another plan beside the landing's)
      const stored = new Set(
        jobs
          .filter(({ out }) => name !== null && existsSync(path.join(out, "head-store", name)))
          .map(({ record }) => record.in_result?.plan ?? ""),
      );
      const shards = new Map();
      for (const { id, out, record } of jobs) {
        const job = typeof record.name === "string" ? record.name : "";
        const area = areaOf(job);
        const file = path.join(out, `${area}.work.jsonl`);
        if (
          !areas.includes(area) ||
          slotIn(job) === null ||
          !ranOut(record, AREA_EXITS) ||
          scriptOf(record)?.includes(" --computed ") === true ||
          (full && scriptOf(record)?.includes(" --full-sizes ") !== true) ||
          !existsSync(file)
        )
          continue;
        const at = typeof record.submitted === "number" ? record.submitted : 0;
        const key = `${area}\t${countIn(job)}\t${record.in_result?.plan ?? ""}`;
        const slots = shards.get(key) ?? new Map();
        shards.set(key, slots);
        const held = slots.get(job);
        if (held === undefined || held.at < at || (held.at === at && held.id < id))
          slots.set(job, { id, file, at });
      }
      for (const [key, slots] of shards) {
        const [area, n, plan] = key.split("\t");
        if (slots.size !== Number(n)) continue;
        const found = {
          folder,
          files: [...slots.values()].map(({ file }) => file).sort(),
          landing: stored.has(plan),
          at: Math.max(...[...slots.values()].map(({ at }) => at)),
        };
        const held = best.get(area);
        if (
          held === undefined ||
          (found.landing && !held.landing) ||
          (found.landing === held.landing && found.at > held.at)
        )
          best.set(area, found);
      }
    }
  return new Map(
    [...best].map(([area, { folder, files, landing }]) => [area, { folder, files, landing }]),
  );
}

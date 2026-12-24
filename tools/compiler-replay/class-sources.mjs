// `sources <prefix> --owner <owner> --part <part> (--class <classes> | --place <place>) [--json <file>]
// [--replace <job>=<job>]...` (#4801): the sources of a campaign's differing places in one part, from the campaign's
// own inputs, those of one class as `collect` prints it (`facts <part> <n>: <classes>`, `classesOf`) or the one place
// given. A part's differing places are `collect`'s: each once, of its standing attempts' records (an area's
// differences, the set's modes not `same`). An area's difference holds its source's files and globals; a set source is
// the unit of its name and key in the set its records read (`unitResolver`, a set but the corpus from this checkout),
// the corpus from `CASES_JSON`, which must be the file of the sha256 they name.
// A place is `rowPlace`'s: an area's `[generator, case, key]`, the set's `[name, key]`, `key` the source's `sourceKey`
// (`tests/families/sources.mjs`): the sha256 of the JSON of its files' paths and texts, in order, and its globals,
// never of a text alone. Each source printed is the one its key names: an area's key is computed from the files it
// prints, a set's unit is found by it.
// Prints a line counting the sources, then per source `<part> <place>: <classes>`, `globals: <JSON>` and each file as
// `--- <path>` and its text; `--json` writes `[{ part, place, classes, files, globals }]`, `[]` where none matches.
// Exit 0 when it printed a source; 1 when no differing source is of the class or the place, the part's classes then
// listed with their counts; 2 on a usage error, a part the campaign does not hold or did not run whole (as `collect`
// reads it: a refused slot, a record or its differences unread), or a set source its corpus does not hold.
import { coverageText, ranWhole, rowPlace } from "../../tests/families/coverage.mjs";
import { sourceKey } from "../../tests/families/sources.mjs";
import { corpusRead, unitResolver } from "../../tests/families/units.mjs";
import { classesOf, factsBeside, setDifference } from "./collect.mjs";
import { CORPUS_CASES, ROOT, Usage, jsonWriter, usage } from "./common.mjs";
import { campaignCoverage, resultsOf } from "./results.mjs";

/**
 * The part an area's difference is recorded at (`run-results.mjs`' `firstPart`), by its name in a publication, whose
 * route comes last: where one tree has more occurrences, the other's route can stand where its next one does.
 */
function recordedPart({ check, part, parts, refused }) {
  if (check !== "publication") return check;
  if (refused !== undefined) return "a refusal at a limit";
  if (part === undefined) return "whether it parses";
  if (part === "route") return part;
  if (part < 2) return ["answers", "record"][part];
  const occurrence = `occurrence ${part - 1}`;
  if (part < Math.min(...parts) - 1) return occurrence;
  return parts[0] === parts[1] ? "route" : `${occurrence} or route`;
}

/**
 * `part`'s differing sources, each once in its records' order: its `place`, `classes` (null without facts), and `files`
 * and `globals`, or a set's `unit` and `cases` (the sha256 of its corpus) for them. `runs`: its differing runs, each
 * `{ mode, check, recorded, hashes, threw }` (a set's check null), those of one check and `hashes` differing alike;
 * `threw`: whether it threw on each tree, an area's only where the analysis was refused at a limit.
 */
export function differingIn(campaign, part) {
  const facts = new Map();
  const sources = new Map();
  const add = (place, fields, runs) => {
    if (!sources.has(place)) sources.set(place, { place, ...fields, runs: [] });
    sources.get(place).runs.push(...runs);
  };
  for (const { id, file, read } of campaign.attempts.get(part) ?? []) {
    if (!campaign.coverage[part].slots.standing.includes(id)) continue;
    factsBeside(facts, part, file);
    if (part === "set") {
      for (const row of read.rows)
        if ((row.modes ?? []).some((m) => !m.same))
          add(
            rowPlace("set", row),
            {
              unit: { set: read.header.set, name: row.name, key: row.key },
              cases: read.header.cases,
            },
            row.modes
              .filter((m) => !m.same)
              .map((m) => ({
                mode: m.mode,
                check: null,
                recorded: setDifference(m),
                hashes: [m.base, m.head].map(({ plan, error, diagnostics }) => [
                  plan,
                  error,
                  diagnostics,
                ]),
                threw: [m.base, m.head].map(({ thrown }) => thrown !== null),
              })),
          );
      continue;
    }
    if (read.sidecar === null)
      throw new Usage(`sources: ${file} names no --out file: its differences are unread`);
    // (`SIDE`'s difference alone holds `base`, as `collect` reads it)
    for (const d of read.sidecar)
      if (d.base !== undefined)
        add(rowPlace(part, { ...d, key: sourceKey(d) }), { files: d.files, globals: d.globals }, [
          {
            mode: d.mode,
            check: d.check,
            recorded: recordedPart(d),
            hashes: [d.base, d.head],
            threw: ["base", "head"].map((tree) => (d.refused?.[tree] ?? null) !== null),
          },
        ]);
  }
  const placed = facts.get(part)?.places;
  return [...sources.values()].map((s) => ({ ...s, classes: classesOf(placed?.get(s.place)) }));
}

/**
 * The sources of `part` that the replay did not compare whole, by why: each reason's places. A throw on one tree alone
 * is told from one on both; the set's are among its differing sources.
 */
export function uncomparedIn(campaign, part) {
  const by = new Map();
  const add = (why, place) => by.set(why, (by.get(why) ?? new Set()).add(place));
  const { unresolved, slots } = campaign.coverage[part];
  for (const { id, read } of campaign.attempts.get(part) ?? []) {
    if (part === "set" || !slots.standing.includes(id)) continue;
    for (const d of read.sidecar ?? []) {
      const place = rowPlace(part, { ...d, key: sourceKey(d) });
      if (d.unanswered !== undefined && d.base === undefined) add("left unanswered", place);
      if (d.thrown === undefined) continue;
      const trees = ["base", "head"].filter((tree) => d.thrown[tree] !== undefined);
      add(
        trees.length === 1
          ? `threw on the ${trees[0]} alone`
          : trees.length === 2
            ? "threw on both trees"
            : "threw in the runner",
        place,
      );
    }
  }
  // (an area's exceptions are its lines above, each by its trees)
  for (const { place, why } of unresolved) if (why !== "exceptions") add(why, place);
  return by;
}

/** A set source's files and globals: the unit of its name and key in the set its record read. */
export async function unitFiles(resolve, { unit, cases }) {
  if (typeof cases === "string") {
    if (!process.env.CASES_JSON)
      throw new Usage(
        `sources: CASES_JSON is unset: set it to the cases file the set's records read, of sha256 ${cases}; the corpus's is ${CORPUS_CASES} (tests/families/README.md)`,
      );
    let digest;
    try {
      ({ digest } = corpusRead());
    } catch (error) {
      throw new Usage(`sources: CASES_JSON: ${error.message}; the set's records read ${cases}`);
    }
    if (digest !== cases)
      throw new Usage(
        `sources: CASES_JSON ${process.env.CASES_JSON} is of sha256 ${digest}, the set's records read ${cases}`,
      );
  }
  const found = (await resolve(unit)).unit;
  if (found === undefined)
    throw new Usage(`sources: the set ${unit.set} holds no unit ${unit.name} of key ${unit.key}`);
  return { files: found.files, globals: found.globals };
}

export async function classSources({ positional: [prefix], options }) {
  const { part, class: wanted, place } = options;
  if (
    prefix === undefined ||
    (options.owner === undefined && options.results === undefined) ||
    part === undefined ||
    (wanted === undefined) === (place === undefined)
  )
    throw usage("sources");
  const json = jsonWriter(options.json);
  const campaign = campaignCoverage(prefix, resultsOf(prefix, options), options.replace);
  if (!Object.hasOwn(campaign.coverage, part))
    throw new Usage(
      `sources: ${prefix} holds no part ${part}; its parts: ${Object.keys(campaign.coverage).join(", ")}`,
    );
  if (!ranWhole(campaign.coverage[part]))
    throw new Usage(`sources: ${part}: ${coverageText(campaign.coverage[part])}`);
  const differing = differingIn(campaign, part);
  const chosen = differing.filter((s) =>
    place === undefined ? s.classes === wanted : s.place === place,
  );
  const what = place === undefined ? `of class ${wanted}` : `at ${place}`;
  if (chosen.length === 0) {
    const counts = new Map();
    for (const { classes } of differing)
      counts.set(classes ?? "without facts", (counts.get(classes ?? "without facts") ?? 0) + 1);
    process.stdout.write(
      [
        `no differing source of ${part} ${what}; its ${differing.length} differing sources by class:`,
        ...[...counts].sort(([, m], [, n]) => n - m).map(([c, n]) => `${n}: ${c}`),
      ]
        .map((line) => `${line}\n`)
        .join(""),
    );
    json([]);
    return 1;
  }
  const resolve = unitResolver(ROOT);
  const shown = [];
  for (const s of chosen) {
    const { files, globals } = s.unit === undefined ? s : await unitFiles(resolve, s);
    shown.push({ part, place: s.place, classes: s.classes, files, globals });
  }
  const lines = [`${shown.length} differing sources of ${part} ${what}`];
  for (const s of shown) {
    lines.push(`${part} ${s.place}: ${s.classes ?? "without facts"}`);
    lines.push(`globals: ${JSON.stringify(s.globals)}`);
    for (const f of s.files) lines.push(`--- ${f.path}`, f.source);
  }
  process.stdout.write(lines.map((line) => `${line}\n`).join(""));
  json(shown);
  return 0;
}

// `collect` reads the campaigns' results (`~/jobs/results/<owner>/<campaign>/<job>/out`, or under `--results`, that
// owner level or a campaign's or a job's folder in it, `resultsOf`): each part's coverage value against the replay's
// plan (`campaignCoverage`) and, of the records that value admits, per area its runs, differences and what did not
// compare; the stall verdicts of `tests/families/stalls.mjs --plan`, with `<prefix>-rerun`'s records where
// `rerun-stalls` ran; each area difference by its first differing part (`routeOnly`), a stops run's by `apartText`, and
// a publication's by whether the route's own text differs too (`routeTexts`, `route-text.mjs`, #4908; no verdict
// reads it), each source apart named; each set difference by `setDifference`; and `<prefix>-aside`'s records of the replay's plan (`asideOf`).
// Per area it also counts the sources a run of which both sides left unanswered for memory (`memoryCut`, #5429): what
// such a replay did not compare, which the verdict fails (#5561); and names the cases its plan leaves out of a store
// (`leftOut`).
// Its exit is `verdict`'s; with `--full-sizes`, every part must be `full`. It prints a table and, with `--json`, writes
// the report.
// Each part's differing sources are also classed by the `facts.jsonl` beside its standing attempts' records (`factsOf`,
// counts; `classedOf`, each source's; `facts.mjs`, #2729), and those the base's route refuses and the head's answers are
// counted (`newlyOf`): `collect`'s verdict reads neither.
// Its first lines (#5829): a capped replay's cap, the shards it ran none of and the runs it left to the daily
// comparison, a line each by generator, size and check (`cappedOf`, `dailyLines`, #7282), then, of a part of full
// scope run against a store, under `newly at a limit:` each run the store answered and whose head now meets the cost limit
// (`TSC012`) or fails for memory, which fails the verdict, or comes near its memory cap, advisory as the store keeps no
// peak (`atLimitOf`), each with its work and peak heap on each tree.
// Before all of them, of a replay that compared two finished stores (`submit --computed`): that no area was run again,
// and both stores by their trees. Neither keeps a peak, so nothing there reads as near its memory cap.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { ROOT, Usage, jsonWriter, labelOf, planVersionText, usage } from "./common.mjs";
import { storedName } from "../../tests/families/baseline-key.mjs";
import { coverageText, ranWhole, rowPlace } from "../../tests/families/coverage.mjs";
import { readText } from "../../tests/families/base-record.mjs";
import { decode } from "../../tests/families/frames.mjs";
import { sourceKey } from "../../tests/families/sources.mjs";
import { areaOf, campaignCoverage, jobsOf, ranOut, resultsOf } from "./results.mjs";
import { ROLES } from "./outcome.mjs";
import { routeTexts, storedBase } from "./route-text.mjs";

/** Whether an area difference is the candidate route's alone: the last part, with as many parts on both trees. */
export const routeOnly = (d) => d.parts?.[0] === d.parts?.[1] && d.part === d.parts?.[0] - 1;

/**
 * A capped replay's cap and, by part, the shards of its PLAN it ran none of (#5829) and the runs it left to the daily
 * comparison (#7282), each its comparison's `daily` row with its count of runs (`dailyRuns`), from its plan: its parts
 * whose scope is capped, each slot it plans one run; null for a replay that is not capped.
 */
export function cappedOf(plan) {
  const parts = plan.parts.filter((part) => part.scope?.capped === true);
  if (parts.length === 0) return null;
  const apart = {};
  const daily = {};
  for (const { part, slots, assignment, comparison } of parts) {
    const ran = new Set(slots.map(({ slot }) => slot));
    const none = Array.from({ length: assignment.shards ?? 0 }, (_, at) => at).filter(
      (at) => !ran.has(`${at}/${assignment.shards}`),
    );
    if (none.length > 0) apart[part] = { first: none[0], last: none.at(-1), of: assignment.shards };
    if (comparison.daily !== undefined)
      daily[part] = comparison.daily.map((row) => ({
        ...row,
        runs: dailyRuns(row, comparison.allowances.length),
      }));
  }
  return { size: parts[0].scope.maxSize, apart, daily };
}

/** A daily row's runs: each of its sources in the four modes, a stops check at each of its part's `allowances`. */
export const dailyRuns = ({ sources, check }, allowances) =>
  sources * 4 * (check === "stops" ? allowances : 1);

/** `cappedOf`'s line, which a capped replay's read-out begins with: with the runs the daily comparison owes it. */
export const cappedText = ({ size, apart, daily = {} }) =>
  `capped at ${size}: no size above ${size} run` +
  Object.entries(apart)
    .map(
      ([part, { first, last, of }]) =>
        `, nor ${part}${part.endsWith("s") ? "'" : "'s"} shards ${first}-${last} of ${of} (its heap cases)`,
    )
    .join("") +
  (Object.keys(daily).length === 0
    ? ""
    : `, nor ${Object.values(daily)
        .flat()
        .reduce((sum, { runs }) => sum + runs, 0)} runs the daily comparison on main owes it`);

/** Each run the daily comparison owes a capped replay (`cappedOf`), a line by its part, generator, size and check. */
export const dailyLines = ({ daily = {} }) =>
  Object.entries(daily).flatMap(([part, rows]) =>
    rows.map(
      ({ generator, size, check, sources, runs }) =>
        `- ${part} ${generator} @${size} ${check}: ${sources} source${sources === 1 ? "" : "s"}, ${runs} runs`,
    ),
  );

/** V8's own words where a process ends for its heap (`facts.mjs` reads them so). */
const HEAP_END = /heap out of memory|Reached heap limit/u;

/**
 * The runs of the area source `row` (a work record's row against a stored base, with its `fact`) that the store answered
 * (`answeredBefore`) and that now meet a limit (#5829, 79509): the cost limit (`TSC012`, where its base's route planned)
 * or memory (its route failed for its heap there, each such run; its run ended the head's process for its heap; its oracle left
 * it unanswered for memory), which `fails`; near its memory cap, advisory. Each with its run's figures.
 */
function atLimitOf(area, row, fact) {
  const head = fact?.head?.route;
  const planned = fact?.base?.route?.plan === true;
  // (only a run whose stored answer the row names: no answer is ever inferred from a field absent or null)
  const before = new Set(row.answeredBefore ?? []);
  const answered = (run) => typeof run?.mode === "string" && before.has(`${run.mode} ${run.check}`);
  const each = [...before].map((id) => ({
    mode: id.split(" ")[0],
    check: id.split(" ").slice(1).join(" "),
  }));
  const hits = [];
  const limited = (head?.diagnostics ?? []).some(
    (d) => typeof d === "string" && d.startsWith("TSC012 "),
  );
  if (planned && head?.plan === false && limited)
    for (const run of each) hits.push({ why: "meets the cost limit (TSC012)", fails: true, run });
  if (planned && (head?.failed ?? "").startsWith("heap of "))
    for (const run of each)
      hits.push({ why: `fails for memory (${head.failed})`, fails: true, run });
  // (the head's crash for anything but its heap is no limit)
  const stall = row.stalled;
  if (
    stall !== null &&
    typeof stall === "object" &&
    HEAP_END.test(String(stall.head ?? "")) &&
    answered(row.at)
  )
    hits.push({ why: "fails for memory (its process ended)", fails: true, run: row.at });
  for (const { mode, check, by } of row.unanswered ?? [])
    if (by?.head?.reason === "memory" && answered({ mode, check }))
      hits.push({ why: "fails for memory (left unanswered)", fails: true, run: { mode, check } });
  if (stall === undefined)
    for (const run of (row.nearCap ?? []).filter((near) => near.tree === "head" && answered(near)))
      hits.push({
        why: "near its memory cap (advisory: the store keeps no peak of its base)",
        fails: false,
        run,
      });
  const runs = row.runs ?? [];
  const at = (values, tree) => (tree === "base" ? values?.[0] : values?.at(-1));
  const figure = (run, field, tree) => {
    const value = at(
      runs.find((ran) => ran.mode === run.mode && ran.check === run.check)?.[field],
      tree,
    );
    return typeof value === "number" ? value : null;
  };
  return hits.map(({ why, fails, run }) => ({
    area,
    generator: row.generator,
    source: row.source,
    mode: `${run.mode} ${run.check}`,
    why,
    fails,
    work: { base: figure(run, "work", "base"), head: figure(run, "work", "head") },
    peak: {
      base: figure(run, "peak", "base"),
      head: run.peak !== undefined && run.tree === "head" ? run.peak : figure(run, "peak", "head"),
    },
  }));
}

/** An `atLimitOf` entry's line: its source, run, reason, work and peak heap on both trees (`none` where none is kept). */
const atLimitText = ({ area, generator, source, mode, why, work, peak }) => {
  const n = (value, unit) => (value === null ? "none" : `${Math.round(value)}${unit}`);
  return (
    `${area} ${generator} ${source} ${mode}: ${why}; ` +
    `work ${n(work.base, "")} → ${n(work.head, "")} units, peak heap ${n(peak.base, " MB")} → ${n(peak.head, " MB")}`
  );
};

/** One tree's pass and ordinal of a stop, or `none`. */
const atText = (at) => (at === null ? "none" : `pass ${at[0]} ordinal ${at[1]}`);

/** Whether a work row holds a run its oracle left unanswered for memory on both sides (`run.mjs`'s `unanswered`). */
const cutByMemory = (row) =>
  (row.unanswered ?? []).some(
    ({ by }) => by?.base?.reason === "memory" && by?.head?.reason === "memory",
  );

/**
 * Where an area difference lies: a publication's first differing part; or a stops run's stops as `run.mjs` classified
 * them (#2355), each added, removed or moved stop by its place (`label:path`) and both trees' pass and ordinal, or why
 * they are unavailable; else its check apart.
 */
export function apartText(d) {
  if (Array.isArray(d.parts)) return `part ${d.part} of ${d.parts.join("/")}`;
  const { stops } = d;
  if (stops === undefined) return `${d.check} apart`;
  if (stops.unavailable !== undefined)
    return `${d.check} apart; which stops: unavailable (${stops.unavailable})`;
  if (stops.listsEqual)
    return `${d.check} apart; its stop lists equal, the stop set's other fields apart`;
  const kinds = ["added", "removed", "moved"].map((kind) => {
    const listed = stops[kind].map(
      ({ label, path, base, head }) =>
        `${label}:${path} (base ${atText(base)}, head ${atText(head)})`,
    );
    return `${kind} ${listed.length}${listed.length === 0 ? "" : `: ${listed.join(", ")}`}`;
  });
  return `${d.check} apart; stops ${kinds.join("; ")}`;
}

/** What differs in a set record's mode: `null` where nothing does. */
export function setDifference({ base: b, head: h, same }) {
  if (same) return null;
  if (b.plan !== h.plan || b.error !== h.error) return "plan";
  if (b.diagnostics !== h.diagnostics)
    return b.trace === h.trace && b.questions === h.questions
      ? "diagnostics only"
      : "diagnostics and work";
  return b.questions !== h.questions ? "questions" : "work";
}

/** Every recorded part a set record's mode differs in, which `setDifference`'s word can hide. */
const setFields = ({ base, head }) => ROLES.set.filter((part) => base[part] !== head[part]);

export function report(prefix, results, replace = [], readBase = storedBase) {
  const {
    plan,
    digest,
    file: planFile,
    commits,
    areaShards,
    setShards,
    attempts,
    coverage,
  } = campaignCoverage(prefix, results, replace);
  const admitted = (part) =>
    (attempts.get(part) ?? []).filter(({ id }) => coverage[part].slots.standing.includes(id));
  const areas = new Map(
    areaShards.map(({ name }) => [
      areaOf(name),
      {
        shards: 0,
        sources: 0,
        runs: 0,
        differences: 0,
        stalled: 0,
        exceptions: 0,
        unparsed: 0,
        unanswered: 0,
        uncompared: 0,
        uncharged: 0,
        retried: 0,
        memoryCut: 0,
      },
    ]),
  );
  const work = [];
  const differences = [];
  const records = [];
  const unread = [];
  const stored = new Map();
  // (the two stores a record's rows come from, `run.mjs --computed`, each pair once)
  const computed = new Map();
  const facts = new Map();
  // (of a part of full scope run against a store, each run that now meets a limit where the store answered it, #5829)
  const atLimit = [];
  const full = (area) => plan.parts.find(({ part }) => part === area)?.scope === null;
  // (each area's places cut by memory on both sides, once: a PLAN may name one place twice)
  const memoryCut = new Map([...areas.keys()].map((area) => [area, new Set()]));
  for (const [area, row] of areas)
    for (const { file, read: record } of admitted(area)) {
      row.shards += 1;
      factsBeside(facts, area, file);
      const [base] = record.header.configuration.trees;
      if (base.stored !== undefined) stored.set(area, base.stored);
      const { computed: stores } = record.header;
      if (stores !== undefined) computed.set(JSON.stringify(stores), stores);
      for (const key of Object.keys(row))
        if (key !== "shards" && key !== "memoryCut") row[key] += record.closing[key] ?? 0;
      for (const cut of record.rows.filter(cutByMemory))
        memoryCut.get(area).add(rowPlace(area, cut));
      if (full(area) && base.stored !== undefined)
        for (const row of record.rows)
          atLimit.push(...atLimitOf(area, row, facts.get(area)?.places.get(rowPlace(area, row))));
      row.memoryCut = memoryCut.get(area).size;
      work.push(file);
      if (record.sidecar === null) unread.push(file);
      const of = { area, file, header: record.header, closing: record.closing, differences: [] };
      records.push(of);
      for (const d of record.sidecar ?? []) {
        // (`SIDE`'s difference alone holds `base`)
        if (d.base === undefined) continue;
        const difference = {
          area,
          ...d,
          place: rowPlace(area, { ...d, key: sourceKey(d) }),
          routeOnly: routeOnly(d),
        };
        differences.push(difference);
        of.differences.push(difference);
      }
    }
  const set = { shards: 0, sources: 0, runs: 0, stalled: 0, uncharged: 0, differences: [] };
  // (each shard's base, where it was given an earlier run's record to read it from, `base-record.mjs`)
  const bases = [];
  for (const { file, read: record } of admitted("set")) {
    set.shards += 1;
    factsBeside(facts, "set", file);
    if (record.header.read)
      bases.push({ shard: record.header.shard, base: readText(record.header.read).base });
    for (const key of ["sources", "runs", "stalled", "uncharged"])
      set[key] += record.closing[key] ?? 0;
    for (const r of record.rows)
      for (const m of r.modes ?? []) {
        const what = setDifference(m);
        if (what !== null)
          set.differences.push({
            name: r.name,
            place: rowPlace("set", r),
            mode: m.mode,
            what,
            fields: setFields(m),
          });
      }
  }
  if (bases.length > 0) set.bases = bases;
  const reruns = jobsOf(results, `${prefix}-rerun`).flatMap(({ out }) =>
    existsSync(path.join(out, "rerun"))
      ? readdirSync(path.join(out, "rerun"))
          .filter((f) => f.endsWith(".work.jsonl"))
          .map((f) => path.join(out, "rerun", f))
      : [],
  );
  const stalls = { stalled: 0, candidate: 0, unknown: 0, unavailable: 0, unread: null };
  if (work.length > 0) {
    const run = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "tests/families/stalls.mjs"),
        ...work,
        "--plan",
        planFile,
        ...(reruns.length > 0 ? ["--rerun", ...reruns] : []),
      ],
      // (a line per stalled source of a whole replay passes the default's megabyte)
      { encoding: "utf8", maxBuffer: 1 << 28 },
    );
    const total = run.stdout
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l))
      .find((l) => l.total === true);
    // (`stalls.mjs` refuses records it cannot read or merge, a rerun of another configuration among them: no verdict)
    if (total === undefined || run.status === 2)
      stalls.unread = (run.stderr.trim() || run.stdout.trim()).split("\n").at(-1) ?? "no total";
    else
      for (const key of ["stalled", "candidate", "unknown", "unavailable"])
        stalls[key] = total[key] ?? 0;
  }
  // (each differing source once, by its part and place)
  const differing = [
    ...new Map(
      [
        ...differences.map(({ area, place }) => [area, place]),
        ...set.differences.map(({ place }) => ["set", place]),
      ].map(([part, place]) => [JSON.stringify([part, place]), [part, place]]),
    ).values(),
  ];
  return {
    prefix,
    plan: digest,
    planFile,
    stored,
    computed: [...computed.values()],
    coverage,
    capped: cappedOf(plan),
    planVersion: planVersionText(commits),
    atLimit,
    areas: Object.fromEntries(areas),
    set,
    stalls,
    reruns: reruns.length,
    differences,
    routes: routeTexts(records, readBase),
    unread,
    facts: factsOf(facts, differing),
    classed: classedOf(facts, differing),
    newly: newlyOf(facts, differing),
    aside: asideOf(prefix, results, { plan, digest }, stored),
    // (each part's cases its plan leaves out of a store, with why, #5561)
    leftOut: Object.fromEntries(
      plan.parts.filter((p) => p.leftOut !== undefined).map((p) => [p.part, p.leftOut]),
    ),
    attempts: [...areaShards, ...setShards]
      .filter(({ attempts }) => attempts.length > 1 || !attempts[0].stands)
      .map(({ name, attempts }) => ({ shard: name, attempts })),
  };
}

export function treesFault(plan, stored, [base, head]) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const part of plan.parts) {
    if (!same(part.trees.head, head)) return `the head tree is not the plan's ${part.part}'s`;
    const ran =
      part.trees.base.stored === undefined
        ? same(part.trees.base, base)
        : stored.has(part.part)
          ? same(stored.get(part.part), base.identity)
          : same(part.trees.base, { stored: storedName(base.identity) });
    if (!ran) return `the base tree is not the plan's ${part.part}'s`;
  }
  return undefined;
}

/** Whether `value` is a tree's outcome as `facts.mjs` writes it (`classOf` reads it). */
const isOutcome = (value) =>
  typeof value === "object" &&
  value !== null &&
  (typeof value.failed === "string" ||
    typeof value.threw === "string" ||
    typeof value.declined?.what === "string" ||
    typeof value.plan === "boolean");

/**
 * Whether a parsed line is a fact of `part` (`facts.mjs`): skipped, or each tree's route there. A line `facts.mjs`
 * wrote before #5759 also holds the head's `today`, which nothing reads.
 */
const isFact = (fact, part) =>
  fact?.part === part &&
  typeof fact.place === "string" &&
  (typeof fact.skipped === "string" ||
    (isOutcome(fact.head?.route) && isOutcome(fact.base?.route)));

/**
 * Each fact of `facts.jsonl` beside an attempt's record `file`, into `facts` by part and place. A file that cannot be
 * read counts one unread, as does each line that is not a fact of `part` (cut short, not JSON, or of another form).
 */
export function factsBeside(facts, part, file) {
  const at = path.join(path.dirname(file), "facts.jsonl");
  if (!existsSync(at)) return;
  const of = facts.get(part) ?? { places: new Map(), unread: 0 };
  facts.set(part, of);
  let text;
  try {
    text = readFileSync(at, "utf8");
  } catch {
    of.unread += 1;
    return;
  }
  for (const line of text.split("\n").filter((l) => l !== "")) {
    let fact;
    try {
      fact = JSON.parse(line);
    } catch {
      // (counted below)
    }
    if (isFact(fact, part)) of.places.set(fact.place, fact);
    else of.unread += 1;
  }
}

/** Why a tree could not be made, so that nothing ran on it, where the failure `failed` of `facts.mjs` is that. */
const unmadeOf = (failed) => /^sx-tree \S+: (.*)$/su.exec(failed ?? "")?.[1];
/** A tree's outcome as a class: a plan, a compile error, a decline by sentence, a throw, a failure, or no tree made. */
const classOf = (outcome) => {
  const unmade = unmadeOf(outcome.failed);
  if (unmade !== undefined) return `tree not made (${unmade})`;
  if (outcome.failed !== undefined) return `failed (${outcome.failed.split(":")[0]})`;
  if (outcome.threw !== undefined) return `threw ${outcome.threw.split(":")[0]}`;
  if (outcome.declined !== undefined)
    return `declined: ${outcome.declined.what}${outcome.declined.limit ? " (limit)" : ""}`;
  return outcome.plan ? "plan" : "compile error";
};

/** A differing source's classes, base and head: `null` with no fact, `skipped` past the step's time. */
export const classesOf = (fact) =>
  fact === undefined
    ? null
    : fact.skipped !== undefined
      ? `skipped (${fact.skipped})`
      : `base ${classOf(fact.base.route)} | head ${classOf(fact.head.route)}`;

/**
 * Each part's differing sources (`[part, place]` pairs, a place once) by their classes (`classesOf`), counted, most
 * first; those without a fact; each stored base's check by its result, `not made` where its tree could not be; and the
 * fact lines unread.
 */
function factsOf(facts, differing) {
  const parts = {};
  for (const [part, place] of differing) {
    const of = (parts[part] ??= {
      sources: 0,
      without: 0,
      classes: {},
      store: {},
      unread: facts.get(part)?.unread ?? 0,
    });
    const fact = facts.get(part)?.places.get(place);
    const classes = classesOf(fact);
    of.sources += 1;
    if (classes === null) of.without += 1;
    else of.classes[classes] = (of.classes[classes] ?? 0) + 1;
    if (typeof fact?.store?.result === "string") {
      const result = unmadeOf(fact.store.error) === undefined ? fact.store.result : "not made";
      of.store[result] = (of.store[result] ?? 0) + 1;
    }
  }
  for (const of of Object.values(parts))
    of.classes = Object.fromEntries(
      Object.entries(of.classes).sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1)),
    );
  return parts;
}

/** Each part's differing sources that have facts, by place, to their classes (`classesOf`). */
function classedOf(facts, differing) {
  const parts = {};
  for (const [part, place] of differing) {
    const classes = classesOf(facts.get(part)?.places.get(place));
    if (classes !== null) (parts[part] ??= {})[place] = classes;
  }
  return parts;
}

/**
 * Each part's differing sources the base's route refuses (declines) and the head's answers (a plan or a compile
 * error): their count and places; and the differing sources not known to be newly answered (`unclassed`): no fact,
 * skipped, or a route that failed or threw where it decides.
 */
function newlyOf(facts, differing) {
  const parts = {};
  const decided = (outcome) => outcome.declined !== undefined || typeof outcome.plan === "boolean";
  for (const [part, place] of differing) {
    const fact = facts.get(part)?.places.get(place);
    const of = (parts[part] ??= { sources: 0, places: [], unclassed: 0 });
    if (
      fact === undefined ||
      fact.skipped !== undefined ||
      !decided(fact.base.route) ||
      (fact.base.route.declined !== undefined && !decided(fact.head.route))
    ) {
      of.unclassed += 1;
      continue;
    }
    if (fact.base.route.declined === undefined || fact.head.route.declined !== undefined) continue;
    of.sources += 1;
    of.places.push(place);
  }
  return parts;
}

function asideOf(prefix, results, { plan, digest }, stored) {
  return jobsOf(results, `${prefix}-aside`).flatMap(({ id, out, record }) => {
    const file = path.join(out, "aside.jsonl");
    try {
      lstatSync(file);
    } catch (error) {
      if (error.code === "ENOENT" && !ranOut(record, [0])) return [];
      throw new Usage(`${prefix}-aside ${id}: ${error.message}`);
    }
    const read = decode(file, "aside");
    const why =
      read.fault !== undefined
        ? read.why
        : read.header.plan.digest !== digest
          ? `a record of another plan than ${prefix}-plan's`
          : treesFault(plan, stored, read.header.trees);
    if (why !== undefined) throw new Usage(`${prefix}-aside ${id}: ${why}`);
    return read.rows;
  });
}

/** The verdict of a report (`compiler-replay.mjs`' exit status), with each reason it is not 0. */
export function verdict(r, fullSizes = false) {
  const short = Object.values(r.coverage).filter((value) =>
    fullSizes ? value.state !== "full" : !ranWhole(value),
  );
  if (short.length > 0)
    return { status: 3, reasons: short.map((value) => `${value.part}: ${coverageText(value)}`) };
  const reasons = [];
  for (const entry of (r.atLimit ?? []).filter(({ fails }) => fails))
    reasons.push(`newly at a limit: ${atLimitText(entry)}`);
  for (const [name, a] of Object.entries(r.areas))
    for (const key of ["exceptions", "unanswered", "uncompared", "uncharged"])
      if (a[key] > 0) reasons.push(`${name}: ${a[key]} ${key}`);
  // (agreeing only on how far both got, not compared, #5561)
  for (const [name, a] of Object.entries(r.areas))
    if (a.memoryCut > 0)
      reasons.push(`${name}: ${a.memoryCut} sources cut by memory on both sides, not compared`);
  if (r.set.stalled + r.set.uncharged > 0)
    reasons.push(`set: ${r.set.stalled} stalled, ${r.set.uncharged} uncharged`);
  if (r.stalls.unread !== null) reasons.push(`stalls: not judged (${r.stalls.unread})`);
  for (const file of r.unread) reasons.push(`${file} names no --out file: its differences unread`);
  if (r.stalls.candidate + r.stalls.unknown + r.stalls.unavailable > 0)
    reasons.push(
      `stalls: ${r.stalls.candidate} candidate, ${r.stalls.unknown} unknown, ${r.stalls.unavailable} uncompared`,
    );
  const at = (part, place, mode) => JSON.stringify([part, place, mode]);
  const agreed = new Set(
    r.aside.filter((a) => a.planEqual && a.asideEqual).map((a) => at(a.part, a.place, a.mode)),
  );
  for (const d of r.differences)
    if (!(d.routeOnly && agreed.has(at(d.area, d.place, d.mode))))
      reasons.push(`${d.area} ${d.generator} ${d.source} ${d.mode}: ${apartText(d)}`);
  for (const d of r.set.differences)
    if (!(d.what === "diagnostics only" && agreed.has(at("set", d.place, labelOf(d.mode)))))
      reasons.push(`set ${d.name} mode ${d.mode}: ${d.what}`);
  for (const a of r.aside)
    if (!a.planEqual || !a.asideEqual)
      reasons.push(
        `aside ${a.part} ${a.place} ${a.mode}: plan ${a.planEqual ? "=" : "≠"}, text ${a.asideEqual ? "=" : "≠"} aside`,
      );
  return { status: reasons.length > 0 ? 1 : 0, reasons };
}

export function collect({ positional: [prefix], options }) {
  if (prefix === undefined || (options.owner === undefined && options.results === undefined))
    throw usage("collect");
  const json = jsonWriter(options.json);
  const results = resultsOf(prefix, options);
  const r = report(prefix, results, options.replace);
  const fullSizes = options["full-sizes"] === true;
  const { status, reasons } = verdict(r, fullSizes);
  for (const { base, head } of r.computed)
    process.stdout.write(
      `areas compared from two finished stores, no source run again: base ${base}, head ${head}\n`,
    );
  if (r.planVersion !== null) process.stdout.write(`${r.planVersion}\n`);
  // (first: a capped replay's cap, then what now meets a limit, apart from every other difference, #5829)
  if (r.capped !== null)
    process.stdout.write(`${[cappedText(r.capped), ...dailyLines(r.capped)].join("\n")}\n`);
  process.stdout.write(
    `newly at a limit: ${r.atLimit.length === 0 ? "none" : r.atLimit.length}\n` +
      r.atLimit.map((entry) => `- ${atLimitText(entry)}\n`).join(""),
  );
  for (const { shard, attempts } of r.attempts)
    process.stdout.write(
      `${shard}: ${attempts
        .map(
          (a) =>
            `${a.id} on ${a.host}, ${a.outcome}${a.summary ? "" : ", no summary"} (${a.stands ? "stands" : "replaced"})`,
        )
        .join("; ")}\n`,
    );
  const of = (part) => {
    const v = r.coverage[part];
    return `${v.slots.stand}/${v.slots.planned} shards ${v.recorded}/${v.planned} places`;
  };
  for (const [name, a] of Object.entries(r.areas))
    process.stdout.write(
      `${name.padEnd(10)} ${of(name)} ${a.runs} runs ${a.differences} differences ${a.stalled} stalled` +
        `${a.retried > 0 ? `; ${a.retried} sources run again past the safety net` : ""}` +
        `${a.memoryCut > 0 ? `; ${a.memoryCut} sources cut by memory on both sides` : ""}\n`,
    );
  if (r.coverage.set !== undefined)
    process.stdout.write(
      `${"set".padEnd(10)} ${of("set")} ${r.set.runs} runs ${r.set.differences.length} differing modes\n`,
    );
  for (const { shard, base } of r.set.bases ?? [])
    process.stdout.write(`set shard ${shard}'s base: ${base}\n`);
  process.stdout.write(`plan: ${r.plan}\n`);
  for (const v of Object.values(r.coverage)) {
    process.stdout.write(`coverage ${v.part}: ${coverageText(v)}\n`);
    for (const { place, why } of v.unresolved)
      process.stdout.write(`unresolved ${v.part} ${place}: ${why}\n`);
  }
  process.stdout.write(`stalls: ${JSON.stringify(r.stalls)}; aside rows: ${r.aside.length}\n`);
  for (const [part, of] of Object.entries(r.routes)) {
    process.stdout.write(
      `route ${part}: ${of.runs} differing runs of a publication, the route's text apart in ${of.apart} ` +
        `(${of.sources.length} sources), alike in ${of.alike}, unread in ${of.runs - of.apart - of.alike}\n`,
    );
    for (const [why, n] of Object.entries(of.unread))
      process.stdout.write(`route ${part} unread ${n}: ${why}\n`);
    for (const { place, modes } of of.sources)
      process.stdout.write(
        `route ${part} apart: ${JSON.parse(place).join(" ")}: ${modes.join(", ")}\n`,
      );
  }
  for (const [part, of] of Object.entries(r.facts)) {
    const store = Object.entries(of.store).map(([result, n]) => `${result} ${n}`);
    process.stdout.write(
      `facts ${part}: ${of.sources} differing sources, ${of.without} without facts` +
        `${store.length === 0 ? "" : `; stored base ${store.join(", ")}`}${of.unread === 0 ? "" : `; ${of.unread} lines unread`}\n`,
    );
    for (const [classes, n] of Object.entries(of.classes))
      process.stdout.write(`facts ${part} ${n}: ${classes}\n`);
  }
  for (const [part, of] of Object.entries(r.newly))
    process.stdout.write(
      `newly ${part}: ${of.sources} sources the base's route refuses and the head's answers; ` +
        `${of.unclassed} differing sources unclassed (no fact, skipped, a tree not made, or a route failed)\n`,
    );
  for (const reason of reasons) process.stdout.write(`${reason}\n`);
  process.stdout.write(
    status === 0
      ? "equal\n"
      : status === 3
        ? `incomplete: coverage not ${fullSizes ? "full" : "whole"}\n`
        : "apart\n",
  );
  json({ ...r, stored: [...r.stored], status, reasons });
  return status;
}

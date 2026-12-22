// The report of an `evidence` run (#2796), for the set and the packages: a pure function from plain data to the report
// and its lines. Its loader (`evidence-inputs.mjs`, the `evidence-report` step) reads the manifest, the owed lists, each
// shard's records through the one normalisation (`records.mjs`) and the checks, and hands them over as data, every
// value parsed and checked: this module, and those it imports, parse nothing (no `JSON.parse`, no `split`: an owed id's
// name is the loader's, a unit's id and mode are kept beside it), and it imports only `outcome.mjs` and `owed.mjs`.
// That is a rule on the text, not a sandbox.
//
// One path: each shard's rows against the units its part owes (`owed.mjs`, `assembled`): a part's owed list missing or
// not whole, a shard not read, or a unit missing, twice or foreign, or two records of one source, leaves the part not
// run and the source's modes observed as not received, received twice or foreign; a record that matches none of its
// raw forms, or a package compiled from another input than the one submitted, observed as malformed; a record that
// says the infrastructure failed its source observed as failed; every other mode by its facts (`observe`). Each source's cells
// by the one pair table (`compareSource`); every figure, class, exclusion and count below comes from those cells.
//
// It says what the run covered (the set or not, and no area; each part's owed and listed counts; the package folders,
// the bound and how many packages reached it; what was not run), then, per part: each tree's count of sources by class;
// the moves, each cell by mode and role with both observations; the malformed cells; the differences, each cell's part
// apart (`apartAt`: a result part before a work part), those in a work part alone apart; the sources that threw alike,
// by place; the research-route exclusions (a slice refusal, a limit
// refusal or a throw alike), each listed; the sources with no analysis, refused or stopped on both trees; the heaviest
// share of the limit per tree, with every source above half of it, each against the allowance the code gives it and the
// fixed limit (`FIXED_LIMIT`), whose it is (generated, the set's; a creator's script, the packages') and its class; then
// the checks.
//
// Exit 3 when the evidence is not whole: the loader could not read or bind something (its header), a part asked not
// run whole, a source failed, a cell unavailable (facts missing) or malformed, or a check step asked not run; 1 when,
// on whole evidence, a cell moved or differs in a result (a part not of `WORK`), a check failed, a part completed
// nothing on both trees, or a part asked was not read; else 0, the verdict `equal but for work` where a cell differs in
// its work alone (`WORK`), naming the research-route payloads it excludes where any are, or, for a run that asked
// neither the set nor a package, that it compared nothing. The verdict is the first line: `not whole`, `apart` with
// what is apart, `equal but for work` or `equal`. Discovered differences are listed whatever the status, those in work
// alone as `work differs: …`.
import {
  CLASS,
  CLASSES,
  EXCLUSIONS,
  KIND,
  WORK,
  compareSource,
  observationText,
  observe,
  structural,
} from "./outcome.mjs";
import { coverage, unitOf } from "./owed.mjs";

/** The work limit #2801 fixes for every script, beside which each share is also given. */
export const FIXED_LIMIT = 30_000_000;
/** How many gaps of one kind in one shard the report names before it counts the rest. */
const GAPS = 5;
const TREES = ["base", "head"];
/** Each part's role in the pair table. */
const ROLE = { set: "set", packages: "analysis" };

/**
 * A row's units: one per mode it holds, or `null` where its record says the infrastructure failed the source or
 * matches none of its raw forms (its modes unread).
 */
const unitsOf = (row, unit) =>
  row.failed !== null || row.invalid !== null ? null : row.modes.map((m) => unit(row.id, m.mode));

/** A share of the limit on one tree: charged units against the allowance and against `FIXED_LIMIT`, or null. */
const shareOf = ({ units, allowance }) =>
  Number.isInteger(units) && Number.isInteger(allowance) && allowance > 0
    ? { units, allowance, today: units / allowance, fixed: units / FIXED_LIMIT }
    : null;

/**
 * A source observed `kind` in each of its `modes` (a gap's, a failed record's, or a malformed one's with `why`), each
 * tree alike.
 */
const structuralSource = (name, role, modes, kind, failed = null, why = undefined) => ({
  name,
  failed,
  share: [null, null],
  ...compareSource(
    role,
    modes.map((mode) => ({
      mode,
      base: why === undefined ? structural(kind) : { ...structural(kind), facts: why },
      head: why === undefined ? structural(kind) : { ...structural(kind), facts: why },
      apart: null,
    })),
  ),
});

/** A source from its row: every mode observed by its facts, a route beside it, through `compareSource`. */
const sourceOf = (row, role) => ({
  name: row.name,
  failed: null,
  ...compareSource(
    role,
    row.modes.map((m) => ({
      mode: m.mode,
      base: observe(m.facts[0]),
      head: observe(m.facts[1]),
      apart: m.apart,
      ...(m.route === undefined
        ? {}
        : {
            route: {
              base: observe(m.route.facts[0]),
              head: observe(m.route.facts[1]),
              apart: m.route.apart,
            },
          }),
    })),
  ),
  share: [0, 1].map((at) =>
    row.modes
      .map((m) => shareOf(m.work[at]))
      .reduce((h, s) => (s !== null && (h === null || s.today > h.today) ? s : h), null),
  ),
});

/**
 * A part's sources from its owed list (`owedList`'s) and its shards' rows (`[{ at, rows }]`), in `role`, each named
 * by its row or else by `names` (its id's parts, which the loader parsed): per shard the
 * list owes or a row came from, two rows of one source are a gap, and the units received are compared with the units
 * owed as sets (`coverage`). A source with a gap in any shard is observed by its first gap's kind (not received,
 * received twice, foreign) in every mode it owes; a row whose record says the infrastructure failed its source gives
 * back the units it owes in its own shard and is observed as failed; every other source from its row. `{ sources, gaps }`,
 * in the owed list's order; each gap `shard <at>: <kind> <unit or id>` (the first `GAPS` of each kind in a shard, then
 * their count).
 */
export function assembled(owed, shards, role, inputs = undefined, names = {}, shown = {}) {
  const nameOf = (id) => names[id] ?? "a source the owed list names";
  const gaps = [];
  const broken = new Map();
  const rows = new Map();
  const read = new Map();
  for (const { at, rows: given } of shards) read.set(at, [...(read.get(at) ?? []), ...given]);
  // (each unit's id and mode, as the owed list or a row gave them: a unit is never taken apart; a source id stands alone)
  const parts = new Map(owed.parts);
  const ofRow = (id, mode) => {
    const unit = unitOf(id, mode);
    if (!parts.has(unit)) parts.set(unit, { id, mode });
    return unit;
  };
  const gap = (at, label, kind, items) => {
    const of = (item) => parts.get(item) ?? { id: item, mode: null };
    for (const item of items.slice(0, GAPS)) {
      const { id, mode } = of(item);
      // (an id as the loader's `shown` gives it, where it does: a package's label)
      gaps.push(`shard ${at}: ${label} ${shown[id] ?? id}${mode === null ? "" : ` ${mode}`}`);
    }
    if (items.length > GAPS) gaps.push(`shard ${at}: ${items.length - GAPS} more ${label}`);
    for (const item of items) if (!broken.has(of(item).id)) broken.set(of(item).id, kind);
  };
  for (const at of new Set([...owed.shards.keys(), ...read.keys()])) {
    const ids = owed.shards.get(at) ?? [];
    const given = read.get(at) ?? [];
    const owing = new Set(ids);
    const count = new Map();
    for (const row of given) count.set(row.id, (count.get(row.id) ?? 0) + 1);
    gap(
      at,
      "two records of",
      "H",
      [...count].filter(([, n]) => n > 1).map(([id]) => id),
    );
    const received = given.flatMap(
      (row) =>
        unitsOf(row, ofRow) ??
        (owing.has(row.id) ? owed.sources.get(row.id) : [ofRow(row.id, "*")]),
    );
    const found = coverage(
      ids.flatMap((id) => owed.sources.get(id)),
      received,
    );
    gap(at, "missing", "G", found.missing);
    gap(at, "twice", "H", found.twice);
    gap(at, "foreign", "F", found.foreign);
    for (const row of given) if (owing.has(row.id)) rows.set(row.id, row);
  }
  const sources = [...owed.sources].map(([id]) => {
    const row = rows.get(id);
    if (broken.has(id))
      return structuralSource(row?.name ?? nameOf(id), role, owed.modes, broken.get(id));
    if (row.invalid !== null)
      return structuralSource(row.name, role, owed.modes, "X", null, row.invalid);
    // (a package compiled from another input than the one submitted is no record of this run)
    if (inputs !== undefined && row.input !== inputs[id])
      return structuralSource(
        row.name,
        role,
        owed.modes,
        "X",
        null,
        "its input is not the one submitted",
      );
    if (row.failed !== null)
      return structuralSource(row.name ?? nameOf(id), role, owed.modes, "I", row.failed);
    return sourceOf(row, role);
  });
  return { sources, gaps };
}

/** A cell's mode and role, as a listed event names them. */
const at = (c) => `${c.mode}${c.role === "route" ? " route" : ""}`;
const pair = (c) => `${observationText(c.observed[0])} → ${observationText(c.observed[1])}`;
const STRUCTURAL = new Set(["I", "G", "H", "F"]);

/**
 * A part's summary from its sources' cells: counts by class per tree; moves and differences, each
 * cell listed, sources counted once (`movedSources`, `differing`); `work` the cells apart in a work
 * part alone, `workOnly` the sources with no other; malformed, unavailable, excluded cells (by kind);
 * sources that threw alike, failed, or had no analysis, refused or stopped on both trees; the shares.
 */
export function partSummary(sources) {
  const counts = { base: {}, head: {} };
  for (const tree of TREES) for (const c of CLASSES) counts[tree][c] = 0;
  const summary = {
    sources: sources.length,
    counts,
    completed: 0,
    moved: [],
    malformed: [],
    unavailable: [],
    differences: [],
    work: [],
    threwAlike: [],
    excluded: Object.fromEntries(Object.keys(EXCLUSIONS).map((e) => [e, 0])),
    exclusions: [],
    failed: [],
    unanalysed: [],
    limitBoth: [],
    sliceBoth: 0,
    reached: 0,
    differing: 0,
    workOnly: 0,
    movedSources: 0,
  };
  for (const s of sources) {
    counts.base[s.base] += 1;
    counts.head[s.head] += 1;
    if (s.failed !== null) {
      summary.failed.push(`${s.name}: ${s.failed.reason}`);
      if (s.failed.bound) summary.reached += 1;
    }
    const both = s.base === s.head ? s.base : null;
    if (both === "completed") summary.completed += 1;
    if (both === "unanalysed") summary.unanalysed.push(s.name);
    if (both === "limit") summary.limitBoth.push(s.name);
    if (both === "slice") summary.sliceBoth += 1;
    const places = new Set();
    const excluded = new Set();
    for (const c of s.cells) {
      if (c.verdict === "moved") summary.moved.push(`${s.name}: ${at(c)}: ${pair(c)}`);
      if (c.verdict === "malformed")
        summary.malformed.push(
          `${s.name}: ${at(c)}: ${pair(c)}${c.policy === undefined ? "" : ` (${c.policy})`}`,
        );
      if (c.verdict === "differs")
        (WORK.has(c.part) ? summary.work : summary.differences).push(
          `${s.name}: ${at(c)}: ${c.part}`,
        );
      if (
        c.verdict === "uncompared" &&
        c.exclusion === undefined &&
        !STRUCTURAL.has(c.base) &&
        !STRUCTURAL.has(c.head)
      )
        summary.unavailable.push(`${s.name}: ${at(c)}: ${pair(c)}`);
      if (c.note === "matched-primary-throw") places.add(c.observed[0].place);
      if (c.exclusion !== undefined) {
        summary.exclusions.push(
          `${s.name}: ${at(c)}: ${EXCLUSIONS[c.exclusion]} (${observationText(c.observed[0])})`,
        );
        excluded.add(c.exclusion);
      }
    }
    const differs = s.cells.filter((c) => c.verdict === "differs");
    const moved = s.cells.some((c) => c.verdict === "moved");
    if (differs.some((c) => !WORK.has(c.part))) summary.differing += 1;
    else if (differs.length > 0 && !moved) summary.workOnly += 1;
    if (moved) summary.movedSources += 1;
    if (places.size > 0) summary.threwAlike.push(`${s.name}: ${[...places].sort().join("; ")}`);
    for (const e of excluded) summary.excluded[e] += 1;
  }
  summary.excludedSources = sources.filter((s) =>
    s.cells.some((c) => c.exclusion !== undefined),
  ).length;
  summary.shares = [0, 1].map((tree) => {
    const ranked = sources
      .filter((s) => s.share[tree] !== null)
      .map((s) => ({ name: s.name, class: tree === 0 ? s.base : s.head, ...s.share[tree] }))
      .sort((a, b) => b.today - a.today);
    const heaviest = ranked[0] ?? null;
    return {
      heaviest,
      aboveHalf: ranked.filter((s) => s !== heaviest && (s.today > 0.5 || s.fixed > 0.5)),
    };
  });
  return summary;
}

/**
 * The report of `loadInputs`'s `{ manifest (null: unread), unavailable (reasons outside a part), parts: { set?,
 * packages? }, checks (the job's steps, or why none) }`, each part `{ owed (as owedList read it, or why none), names,
 * shown?, shards: [{ at, name, rows, unavailable (why no rows, else null) }], unavailable, inputs? (as submitted) }`:
 * `{ manifest, notRun, parts, listed, checks, reasons, work, status, verdict }`.
 */
export function evidenceReport({ manifest, unavailable = [], parts: given, checks }) {
  const notRun = [...unavailable];
  const parts = {};
  const listed = {};
  for (const [
    name,
    // (`shown`, where given, how a gap shows an id: `assembled`)
    { owed: found, names, shown, shards, unavailable: why = [], inputs },
  ] of Object.entries(given)) {
    for (const reason of why) notRun.push(`${name}: ${reason}`);
    const owed = typeof found === "string" ? { refused: found } : found;
    // (each reason names its shard)
    for (const s of shards) if (s.unavailable !== null) notRun.push(s.unavailable);
    if (owed.refused !== undefined) {
      notRun.push(`${name}: ${owed.refused}`);
      continue;
    }
    listed[name] = { owed: owed.sources.size, listed: owed.listed };
    const { sources, gaps } = assembled(
      owed,
      shards.filter((s) => s.unavailable === null),
      ROLE[name],
      inputs,
      names,
      shown,
    );
    for (const gap of gaps) notRun.push(`${name}: ${gap}`);
    parts[name] = partSummary(sources);
    // (each shown id's input by its label, which no root's position among the run's folders changes, #5520)
    if (inputs !== undefined && shown !== undefined)
      parts[name].labelInputs = Object.fromEntries(
        Object.entries(inputs).flatMap(([id, input]) =>
          shown[id] === undefined ? [] : [[shown[id], input]],
        ),
      );
  }
  const reasons = [];
  const steps = Array.isArray(checks) ? checks : null;
  if (steps === null)
    notRun.push(`checks: ${typeof checks === "string" ? checks : "nothing read"}`);
  // (each step the checks job was asked to run: one missing did not run, so the evidence is not whole)
  const asked = ["check-changed", "pin-suites", ...(manifest?.tests.length > 0 ? ["tests"] : [])];
  for (const step of steps === null ? [] : asked)
    if (!steps.some((s) => s.step === step)) notRun.push(`checks: ${step} not run`);
  for (const [name, p] of Object.entries(parts)) {
    for (const f of p.failed) notRun.push(`${name}: ${CLASS.incomplete.name}: ${f}`);
    for (const u of p.unavailable) notRun.push(`${name}: ${KIND.U.name}: ${u}`);
    for (const m of p.malformed) notRun.push(`${name}: ${KIND.X.name}: ${m}`);
    // (a part asked that completed nothing on both trees is never equal)
    if (p.completed === 0) reasons.push(`${name}: nothing ${CLASS.completed.name} on both trees`);
    for (const m of p.moved) reasons.push(`${name}: moved: ${m}`);
    for (const d of p.differences) reasons.push(`${name}: differs: ${d}`);
  }
  // (a run that asked the checks alone compares nothing, and is never equal)
  const checksAlone = manifest !== null && !manifest.set && manifest.packages.length === 0;
  const none = manifest !== null && !checksAlone && Object.keys(given).length === 0;
  if (none) reasons.push("nothing compared: neither the set nor a package");
  const failing = (steps ?? []).filter((step) => step.status !== 0);
  for (const step of failing) reasons.push(`checks: ${step.step} exited ${step.status}`);
  const work = Object.entries(parts).flatMap(([name, p]) =>
    p.work.map((w) => `work differs: ${name}: ${w}`),
  );
  const status = notRun.length > 0 ? 3 : reasons.length > 0 ? 1 : 0;
  const excluded = Object.values(parts).reduce((sum, p) => sum + p.excludedSources, 0);
  const sum = (key) => Object.values(parts).reduce((n, p) => n + p[key], 0);
  const apart = [
    `sources moved ${sum("movedSources")}, apart in a result ${sum("differing")}, in their work alone ${sum("workOnly")}`,
    ...(failing.length > 0 ? ["a check failed"] : []),
    ...(Object.values(parts).some((p) => p.completed === 0)
      ? ["a part completed nothing on both trees"]
      : []),
    ...(none ? ["nothing compared"] : []),
  ];
  const but = excluded === 0 ? "" : " (excluding the listed research-route payloads)";
  const verdict =
    status === 3
      ? "not whole: not every part asked ran whole"
      : status === 1
        ? `apart: ${apart.join("; ")}`
        : work.length > 0
          ? `equal but for work: the results equal; sources apart in their work alone (${[...WORK].join(", ")}) ${sum("workOnly")}${but}`
          : checksAlone
            ? "checks passed; nothing compared: the run asked the checks alone"
            : `equal${but}`;
  return { manifest, notRun, parts, listed, checks: steps, reasons, work, status, verdict };
}

const percent = (x) => `${(100 * x).toFixed(1)} %`;
const shareText = (s) =>
  `${s.name}: ${s.units.toLocaleString("en")} units, ${percent(s.today)} of its ${s.allowance.toLocaleString("en")}, ${percent(s.fixed)} of the fixed ${FIXED_LIMIT.toLocaleString("en")}`;

/** The report's lines, from the report (`evidenceReport`) alone. */
export function reportLines(r) {
  const { manifest } = r;
  const out = [r.verdict];
  if (manifest === null) out.push("manifest: not read");
  else {
    out.push(`base ${manifest.base}, head ${manifest.head}`);
    out.push(
      `covered: ${manifest.set ? "the set" : "no set"}; no area (read the areas with collect)`,
    );
    out.push(`packages: ${manifest.packages.length === 0 ? "none" : manifest.packages.join(", ")}`);
  }
  for (const [name, n] of Object.entries(r.listed))
    out.push(`${name}: owed ${n.owed} of ${n.listed} listed`);
  if (manifest !== null && manifest.packages.length > 0)
    out.push(
      `bound: ${manifest.bound.timeout} s and ${manifest.bound.memory} MB a package; ${r.parts.packages?.reached ?? 0} reached the time bound`,
    );
  for (const entry of r.notRun) out.push(`not run: ${entry}`);
  for (const [name, p] of Object.entries(r.parts)) {
    const row = (tree) => CLASSES.map((c) => `${p.counts[tree][c]} ${CLASS[c].name}`).join(", ");
    out.push(`${name}: ${p.sources} sources; base ${row("base")}; head ${row("head")}`);
    out.push(
      `${name}: ${p.completed} ${CLASS.completed.name} on both trees; ${p.differing} apart in a result; ${p.workOnly} in their work alone; ${p.movedSources} moved; ${p.threwAlike.length} ${CLASS.threw.name} alike`,
    );
    for (const t of p.threwAlike) out.push(`${name} ${CLASS.threw.name} alike on both trees: ${t}`);
    if (p.exclusions.length > 0)
      out.push(
        `${name}: ${p.excludedSources} with a research-route payload excluded (${Object.entries(
          p.excluded,
        )
          .map(([e, n]) => `${n} ${EXCLUSIONS[e]}`)
          .join(", ")})`,
      );
    for (const e of p.exclusions) out.push(`${name} research route excluded: ${e}`);
    if (p.sliceBoth > 0)
      out.push(
        `${name}: ${p.sliceBoth} ${CLASS.slice.name} on both trees: ${CLASS.slice.compared}`,
      );
    if (p.limitBoth.length > 0)
      out.push(
        `${name} ${CLASS.limit.name} on both trees (${p.limitBoth.length}): ${p.limitBoth.join(", ")}`,
      );
    if (p.unanalysed.length > 0)
      out.push(
        `${name} ${CLASS.unanalysed.name} on both trees (${p.unanalysed.length}, compared on ${CLASS.unanalysed.compared}): ${p.unanalysed.join(", ")}`,
      );
    p.shares.forEach((share, tree) => {
      // (whose a source is: the set's are generated, the packages' creators' scripts)
      const origin = name === "packages" ? "creator's script" : "generated";
      if (share.heaviest !== null)
        out.push(
          `${name} ${TREES[tree]} heaviest (${origin}, ${CLASS[share.heaviest.class].name}): ${shareText(share.heaviest)}`,
        );
      for (const s of share.aboveHalf)
        out.push(
          `${name} ${TREES[tree]} above half (${origin}, ${CLASS[s.class].name}): ${shareText(s)}`,
        );
    });
  }
  out.push(
    `checks: ${r.checks === null ? "nothing read" : r.checks.map((s) => `${s.step} ${s.status === 0 ? "passed" : `exited ${s.status}`}`).join(", ")}`,
  );
  for (const reason of r.reasons) out.push(reason);
  for (const w of r.work) out.push(w);
  return out;
}

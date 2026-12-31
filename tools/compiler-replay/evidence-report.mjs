// The report of an `evidence` run (#2796), for the set and the packages: a pure function from plain data to the report
// and its lines. Its loader (`evidence-inputs.mjs`, the `evidence-report` step) reads the manifest, the owed lists, each
// shard's records through the one normalisation (`records.mjs`) and the checks, and hands them over as data, every
// value parsed and checked: this module, and those it imports, parse nothing (no `JSON.parse`, no `split`: an owed id's
// name is the loader's, a unit's id and mode are kept beside it), and it imports only `outcome.mjs`, `owed.mjs` and
// `told.mjs`.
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
// apart (`apartAt`: a result part before a work part), those in the questions asked alone and those in a work part alone
// apart, and the count of the differing cells by every field they differ in, the questions and the units with whether
// the head has fewer or more (#7843); the errors and warnings of the packages' compiles that are new, gone or reworded,
// by code and package, and by change where that is asked (`told.mjs`, Q-833); the sources that threw alike,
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
// neither the set nor a package, that it compared nothing. The verdict is the first line:
//   not whole            a part asked did not run whole; what differs in the rest is listed below, and is not all
//   apart                a source moved, or a plan, check, diagnostic or another result differs, or a check failed
//   apart in the questions asked alone   every plan, check, diagnostic and other result is equal, and the compile asked
//                        its answers other questions: fewer, where a change works something out once; the trace and the
//                        units that follow from them are not judged apart. Still 1: the questions are compared
//   equal but for work   the same, the questions equal too, the charge trace or the ledger's counters not
//   equal                nothing compared differs
// each with what the run did not cover: the checks where `--no-checks` left them out, and `PACKAGES_LACK` where the head's
// runner made no creator's compile. Discovered differences are listed whatever the status, those in the questions alone
// as `questions alone: …` and those in work alone as `work differs: …`, a package's that say the same in several modes as
// one line (`foldedModes`); `--json` keeps a line a mode.
//
// What the packages prove (#7905, #7360): `packages.mjs` compiles each as a creator's compile does, so a change to the
// syntax screen, to a gate of the route (`outcomeOf` in `src/type-inference/core/backend.ts`) or to the store checks and
// errors of single calls (`perCallStores`) shows there as in the set: a move, where a gate refuses on one tree alone; a
// difference in `text`, another refusal or error, in `refused`, another refusal that errors are told in place of, or in
// the plan, the diagnostics or their codes; or one in the work. The report counts those compiles by outcome on each tree
// and lists each package without a plan by its label (`--json` has every package's outcome per mode), a gate by none:
// `tools/refusal-count.mjs compare` gives the sentences. A compile without a plan does not tell what lies past a
// refusal, so such a package compiles once more through the core's research route, `coreOutcome(request, "past")`, which
// passes the screen, those gates and `perCallStores`: its cells are the route's. The packages' runner is the head's:
// one from before #7360 runs that route alone, and the verdict then says so (`PACKAGES_LACK`); records of both kinds in
// one run are not whole.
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
import { planVersionText } from "./common.mjs";
import { coverage, unitOf } from "./owed.mjs";
import { packagesTold, toldLines } from "./told.mjs";

/** The work limit #2801 fixes for every script, beside which each share is also given. */
export const FIXED_LIMIT = 30_000_000;
/** How many gaps of one kind in one shard the report names before it counts the rest. */
const GAPS = 5;
const TREES = ["base", "head"];
/** What the packages do not cover where the head's runner compiles none as a creator does (the header's last paragraph). */
export const PACKAGES_LACK =
  "the packages compare the research route alone, not the syntax screen, some gates' refusals and warnings, or the store checks and errors of single calls, which can change a plan";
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

/** One run's two trees observed, with what they are apart in. */
const observedAs = ({ facts, apart, fields }) => ({
  base: observe(facts[0]),
  head: observe(facts[1]),
  apart,
  fields,
});
/** A source from its row: every mode observed by its facts, the runs beside it too, through `compareSource`. */
const sourceOf = (row, role) => ({
  name: row.name,
  failed: null,
  ...compareSource(
    role,
    row.modes.map((m) => ({
      mode: m.mode,
      ...observedAs(m),
      beside: Object.fromEntries(
        Object.entries(m.beside ?? {}).map(([as, run]) => [as, observedAs(run)]),
      ),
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

/** How a listed event names a role that is not its part's own. */
const ofRole = (role) => (role === "route" || role === "compile" ? ` ${role}` : "");
const at = (c) => `${c.mode}${ofRole(c.role)}`;
const pair = (c) => `${observationText(c.observed[0])} → ${observationText(c.observed[1])}`;
const STRUCTURAL = new Set(["I", "G", "H", "F"]);
/** What a cell apart at `part` differs in: the ledger's work, the questions asked and no other result, or a result. */
const partClass = (part) =>
  WORK.has(part) ? "work" : part === "questions" ? "questions" : "result";
/** `partSummary`'s list of each. */
const CLASS_OF = { result: "differences", questions: "asked", work: "work" };

/**
 * A part's summary from its sources' cells, each listed by its `partClass`. A source's moves (`movedSources`) and result
 * differences (`differing`) count independently; the questions alone (`askedOnly`) and the work alone (`workOnly`)
 * exclude both. `fields`: by role, the differing cells and how many differ in each field. `compiles`: each package's
 * creator's compile by mode, its kind on each tree, and `uncompiled` how many packages were run without them.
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
    asked: [],
    work: [],
    fields: {},
    compiles: {},
    uncompiled: 0,
    threwAlike: [],
    excluded: Object.fromEntries(Object.keys(EXCLUSIONS).map((e) => [e, 0])),
    exclusions: [],
    failed: [],
    unanalysed: [],
    limitBoth: [],
    sliceBoth: 0,
    reached: 0,
    differing: 0,
    askedOnly: 0,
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
    const compiles = s.cells.filter((c) => c.role === "compile");
    if (compiles.length > 0)
      summary.compiles[s.name] = Object.fromEntries(
        compiles.map((c) => [c.mode, [c.base, c.head]]),
      );
    else if (
      s.cells.some((c) => c.role === "analysis" && c.base !== "X" && !STRUCTURAL.has(c.base))
    )
      summary.uncompiled += 1;
    for (const c of s.cells) {
      if (c.verdict === "moved") summary.moved.push(`${s.name}: ${at(c)}: ${pair(c)}`);
      if (c.verdict === "malformed")
        summary.malformed.push(
          `${s.name}: ${at(c)}: ${pair(c)}${c.policy === undefined ? "" : ` (${c.policy})`}`,
        );
      if (c.verdict === "differs") {
        summary[CLASS_OF[partClass(c.part)]].push(`${s.name}: ${at(c)}: ${c.part}`);
        const of = (summary.fields[c.role] ??= { cells: 0, by: {} });
        of.cells += 1;
        for (const field of c.fields ?? []) of.by[field] = (of.by[field] ?? 0) + 1;
      }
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
    const differs = new Set(
      s.cells.filter((c) => c.verdict === "differs").map((c) => partClass(c.part)),
    );
    const moved = s.cells.some((c) => c.verdict === "moved");
    if (differs.has("result")) summary.differing += 1;
    else if (!moved && differs.has("questions")) summary.askedOnly += 1;
    else if (!moved && differs.has("work")) summary.workOnly += 1;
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
 * The report of `loadInputs`'s value (its last lines give the form); each part `{ owed (as owedList read it, or why
 * none), names, shown?, shards: [{ at, name, rows, unavailable (why no rows, else null) }], unavailable, inputs?,
 * messages? }`, the last `packagesTold`'s first argument.
 * `setNotRun` holds those of `notRun` that leave the set not whole, by which `landing-read` admits it (#7801).
 */
export function evidenceReport({
  manifest,
  unavailable = [],
  besideSet = [],
  parts: given,
  checks,
  replaced = [],
  again = [],
}) {
  const notRun = [...unavailable];
  const setNotRun = unavailable.filter((reason) => !besideSet.includes(reason));
  const missing = (name, reason) => {
    notRun.push(reason);
    if (name === "set") setNotRun.push(reason);
  };
  const parts = {};
  const listed = {};
  for (const [
    name,
    // (`shown`, where given, how a gap shows an id: `assembled`)
    { owed: found, names, shown, shards, unavailable: why = [], inputs, messages },
  ] of Object.entries(given)) {
    for (const reason of why) missing(name, `${name}: ${reason}`);
    const owed = typeof found === "string" ? { refused: found } : found;
    // (each reason names its shard)
    for (const s of shards) if (s.unavailable !== null) missing(name, s.unavailable);
    if (owed.refused !== undefined) {
      missing(name, `${name}: ${owed.refused}`);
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
    for (const gap of gaps) missing(name, `${name}: ${gap}`);
    parts[name] = partSummary(sources);
    if (messages !== undefined) {
      const apart = shards
        .flatMap((s) => s.rows ?? [])
        .filter(({ modes }) => modes.some((m) => m.beside.compile?.fields.includes("diagnostics")));
      parts[name].messages = packagesTold(messages, new Set(apart.map((row) => row.name)));
    }
    // (each shown id's input by its label: a landing's read-out matches a package by it, #5520)
    if (inputs !== undefined && shown !== undefined)
      parts[name].labelInputs = Object.fromEntries(
        Object.entries(inputs).flatMap(([id, input]) =>
          shown[id] === undefined ? [] : [[shown[id], input]],
        ),
      );
  }
  const reasons = [];
  const steps = Array.isArray(checks) ? checks : null;
  const unchecked = manifest?.checks === false;
  if (steps === null && !unchecked)
    notRun.push(`checks: ${typeof checks === "string" ? checks : "nothing read"}`);
  // (each step the checks job was asked to run: one missing did not run, so the evidence is not whole)
  const asked = ["check-changed", "pin-suites", ...(manifest?.tests.length > 0 ? ["tests"] : [])];
  for (const step of steps === null ? [] : asked)
    if (!steps.some((s) => s.step === step)) notRun.push(`checks: ${step} not run`);
  for (const [name, p] of Object.entries(parts)) {
    for (const f of p.failed) missing(name, `${name}: ${CLASS.incomplete.name}: ${f}`);
    for (const u of p.unavailable) missing(name, `${name}: ${KIND.U.name}: ${u}`);
    for (const m of p.malformed) missing(name, `${name}: ${KIND.X.name}: ${m}`);
    // (one run's packages have one runner, the head's)
    if (p.uncompiled > 0 && Object.keys(p.compiles).length > 0)
      missing(name, `${name}: ${p.uncompiled} without a creator's compile, which the others have`);
    // (a part asked that completed nothing on both trees is never equal)
    if (p.completed === 0) reasons.push(`${name}: nothing ${CLASS.completed.name} on both trees`);
    for (const m of p.moved) reasons.push(`${name}: moved: ${m}`);
    for (const d of p.differences) reasons.push(`${name}: differs: ${d}`);
    for (const d of p.asked) reasons.push(`${name}: questions alone: ${d}`);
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
  // (every reason a cell apart in the questions alone: nothing moved, no result differs and no check failed)
  const questions = Object.values(parts).reduce((n, p) => n + p.asked.length, 0);
  const askedAlone = questions > 0 && questions === reasons.length;
  const apart = [
    `sources moved ${sum("movedSources")}, apart in a result ${sum("differing")}, in the questions asked alone ${sum("askedOnly")}, in their work alone ${sum("workOnly")}`,
    ...(failing.length > 0 ? ["a check failed"] : []),
    ...(Object.values(parts).some((p) => p.completed === 0)
      ? ["a part completed nothing on both trees"]
      : []),
    ...(none ? ["nothing compared"] : []),
  ];
  const but = excluded === 0 ? "" : " (excluding the listed research-route payloads)";
  const compared =
    status === 3
      ? "not whole: not every part asked ran whole"
      : askedAlone
        ? `apart in the questions asked alone: every plan, check, diagnostic and other result equal; sources ${sum("askedOnly")}, in their work alone ${sum("workOnly")}${but}`
        : status === 1
          ? `apart: ${apart.join("; ")}`
          : work.length > 0
            ? `equal but for work: the results equal; sources apart in their work alone (${[...WORK].join(", ")}) ${sum("workOnly")}${but}`
            : checksAlone
              ? "checks passed; nothing compared: the run asked the checks alone"
              : `equal${but}`;
  const verdict = [
    compared,
    ...(manifest?.packages.length > 0 && parts.packages?.uncompiled !== 0 ? [PACKAGES_LACK] : []),
    ...(unchecked ? ["the checks not asked"] : []),
  ].join("; ");
  return {
    manifest,
    notRun,
    setNotRun,
    parts,
    listed,
    checks: steps,
    reasons,
    work,
    status,
    verdict,
    replaced,
    again,
  };
}

/** A package's line as its reason or its work names it: what stands before its mode, the mode, and the rest. */
const OF_MODE =
  /^(.*?package [0-9a-f]+: )((?:forward|reversed)(?:, unshared)?)((?: compile| route)?: .*)$/su;
/** `lines` with those of one package that say the same in several modes as one, the modes counted, or named where not all. */
export function foldedModes(lines) {
  const by = Map.groupBy(lines, (line) => {
    const [, before, , rest] = OF_MODE.exec(line) ?? [];
    return before === undefined ? line : `${before}\0${rest}`;
  });
  return [...by.values()].flatMap((of) => {
    const [, before, , rest] = OF_MODE.exec(of[0]) ?? [];
    if (before === undefined) return of;
    const modes = of.map((line) => OF_MODE.exec(line)[2]);
    return [`${before}${modes.length === 4 ? "all 4 modes" : modes.join(" and ")}${rest}`];
  });
}

const percent = (x) => `${(100 * x).toFixed(1)} %`;
const shareText = (s) =>
  `${s.name}: ${s.units.toLocaleString("en")} units, ${percent(s.today)} of its ${s.allowance.toLocaleString("en")}, ${percent(s.fixed)} of the fixed ${FIXED_LIMIT.toLocaleString("en")}`;

/**
 * The packages of `compiles` (`partSummary`'s) without a plan alike on both trees, by kind: `[its name, their labels]`,
 * each label with the modes where not in all.
 */
export const planless = (compiles) =>
  Object.keys(KIND)
    .filter((kind) => kind !== "P")
    .map((kind) => [
      KIND[kind].name,
      Object.entries(compiles).flatMap(([label, modes]) => {
        const names = Object.keys(modes);
        const at = names.filter((mode) => modes[mode].every((k) => k === kind));
        if (at.length === 0) return [];
        return [`${label}${at.length === names.length ? "" : ` (${at.join("; ")})`}`];
      }),
    ])
    .filter(([, labels]) => labels.length > 0);

/**
 * The lines of a part's creator's compiles (`partSummary`'s `compiles`): each tree's by kind, one a mode, then the
 * packages without a plan alike on both trees (`planless`). A move is listed as one.
 */
function compileLines(compiles) {
  const packages = Object.entries(compiles);
  if (packages.length === 0) return [];
  const kinds = Object.keys(KIND);
  const pairs = packages.flatMap(([, modes]) => Object.values(modes));
  const counted = [0, 1].map((tree) =>
    kinds
      .map((kind) => [pairs.filter((of) => of[tree] === kind).length, KIND[kind].name])
      .filter(([n]) => n > 0)
      .map(([n, words]) => `${n} ${words}`)
      .join(", "),
  );
  return [
    `, each mode compiled as a creator compiles: base ${counted[0]}; head ${counted[1]}`,
    ...planless(compiles).map(
      ([kind, alike]) => ` compile ${kind} on both trees (${alike.length}): ${alike.join(", ")}`,
    ),
  ];
}
/** The report's lines, from the report (`evidenceReport`) alone. */
export function reportLines(r) {
  const { manifest } = r;
  const out = [r.verdict];
  if (manifest === null) out.push("manifest: not read");
  else {
    out.push(`base ${manifest.base}, head ${manifest.head}`);
    const version = planVersionText(manifest);
    if (version !== null) out.push(version);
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
  for (const { name, id, by, why } of r.replaced)
    out.push(`replaced: ${name}: ${by}, the same job submitted again, for ${id}, ${why}`);
  for (const entry of r.notRun) out.push(`not run: ${entry}`);
  if (r.again.length > 0)
    out.push(
      `to run those that were stopped or lost, not those still in the queue, as they were: sx-job again ${r.again.join(" ")}; then this report once more`,
    );
  for (const [name, p] of Object.entries(r.parts)) {
    const row = (tree) => CLASSES.map((c) => `${p.counts[tree][c]} ${CLASS[c].name}`).join(", ");
    out.push(`${name}: ${p.sources} sources; base ${row("base")}; head ${row("head")}`);
    out.push(
      `${name}: ${p.completed} ${CLASS.completed.name} on both trees; ${p.differing} apart in a result; ${p.askedOnly} in the questions asked alone; ${p.workOnly} in their work alone; ${p.movedSources} moved; ${p.threwAlike.length} ${CLASS.threw.name} alike`,
    );
    for (const [role, { cells, by }] of Object.entries(p.fields))
      out.push(
        `${name}${ofRole(role)}: ${cells} runs apart, in ${Object.entries(by)
          .sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1))
          .map(([field, n]) => `${field} ${n}`)
          .join(", ")}`,
      );
    for (const line of compileLines(p.compiles)) out.push(`${name}${line}`);
    for (const line of p.messages === undefined ? [] : toldLines(p.messages))
      out.push(`${name} ${line}`);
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
    `checks: ${manifest?.checks === false ? "not asked" : r.checks === null ? "nothing read" : r.checks.map((s) => `${s.step} ${s.status === 0 ? "passed" : `exited ${s.status}`}`).join(", ")}`,
  );
  return [...out, ...foldedModes(r.reasons), ...foldedModes(r.work)];
}

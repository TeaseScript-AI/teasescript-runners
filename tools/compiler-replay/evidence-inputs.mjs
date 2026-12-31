// `evidence-report <prefix> --owner <o> [--results <folder>] [--manifest <file>] [--json <file>] [--by-change]` (#2796): the report
// of an `evidence` run (`evidence.mjs`), for the set and the packages. This module is its loader: it reads the manifest
// `evidence` wrote and the jobs it names, and hands them to the report (`evidence-report.mjs`, its header the report and
// its exit status) as plain data; it classifies, compares and counts nothing.
//
// The claim: the command trusts its files to have been written by the queue and the runners. It is right for everything
// those writers can write and for every way their output can be incomplete: missing, cut short, duplicated, of another
// run or of another input. A record edited by hand that stays well-formed is outside the claim.
//
// The invariant: the report gives 0 only when every record it compared was (1) produced by a job this manifest
// submitted, or by one that was asked the same in its place, (2) of a recognised raw form with every required field
// present and in its domain, and (3) loaded without an error. Whatever is not makes the evidence not whole: exit 3 with
// the reason, the intact comparisons still listed.
//   (1) The manifest names every job it submitted by its queue id. Only those jobs and the replacements below are read,
//       each at its id's folder, its record naming that id, its name and campaign and a runner's ending (`ranOut`); each
//       kind is bound further:
//         plan job     the manifest's trees; its plan read whole (`planRead`)
//         set shard    the manifest's trees; the corpus at one revision across the set's jobs; its record the plan's
//                      for its slot (`setRecordFault`), else unavailable
//         owed job     the manifest's trees; the corpus at that revision
//         package      the manifest's trees; each `--data` folder at one revision across the package jobs; each
//                      record's input digest (`inputOf`) the one submitted (the report holds them together)
//         checks job   no trees in its record (a checkout's job); the checkout and the base it observed, its first
//                      line, the manifest's head and base
//       A job that was stopped or lost before it ran out is replaced by the one job of its name and campaign that did
//       run out and was asked the same (`standing`, #7821), as `sx-job again` submits it: bound as above, and besides
//         its script      the one the manifest keeps for that place; the one difference allowed is the option that reads
//                         the base from an earlier run (`readingRecord`), and none in a run asked with `--two-trees`
//         its inputs      other jobs' results alone: a set shard's plan, and that record where the script reads one; no
//                         patch and no file
//         its checkout    no other commit merged in, no worktree's or commit's changes on it
//         its Node        the major the manifest keeps for that place
//       The report names each replacement. A job that ran out is never replaced, whatever it found; two that ran out in
//       one place, or any other job in the run's campaigns, make the evidence not whole, like a job not received. The
//       report cannot tell a job that was cancelled from one still queued or whose result the queue has removed.
//   (2) Every record, owed-list line, the manifest, each job's record and summary and each check line is checked
//       against its closed description (`forms.mjs`) before it is read; an owed list's identities are parsed and checked
//       here, and the report receives each one's name, made here from its parts, never text to parse; a package's is its
//       label (`packageLabels`), which the report also shows in place of its id, so that no folder name reaches its lines.
//   (3) Every file is read through `load`, which turns any failure into a reason.
// Beside that the report counts the errors and warnings that differ in the packages (`package-messages.mjs`), which
// decide nothing: a shard's file of them that is missing or malformed is said, and leaves the evidence as whole as it is.
// Their places and words are the packages' text: the step writes them to `<--json's file, else the manifest>` with
// `.messages.txt` for `.json`, and nowhere else. For a landing's list it names the change that moves them where one alone
// touches `src/`, else the command that asks it (`--by-change`, `package-changes.mjs`, its jobs' ids with `--jobs`), which
// also makes the packages whose shard's job had no time or memory left to tell them.
// A missing manifest, or no prefix, is a usage error: 2; so is a manifest path the system cannot resolve (a link loop).
// So is a manifest of another run than the prefix asked: its report would be that run's (#8049).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { planRead } from "../../tests/families/coverage.mjs";
import { Usage, jsonWriter, usage } from "./common.mjs";
import { readingRecord } from "./base-records.mjs";
import { evidenceReport, reportLines } from "./evidence-report.mjs";
import { DOMAINS, FORMS, faultOf } from "./forms.mjs";
import { owedList } from "./owed.mjs";
import { jsonLinesOf, readPackages, readSet } from "./records.mjs";
import { byChangeCommand, listed, madeByChange, movers } from "./package-changes.mjs";
import { HEAP } from "./package-messages.mjs";
import { ranOut, resultsOf, scriptOf, slotIn } from "./results.mjs";
import { placesText } from "./told.mjs";

/** Where `evidence` keeps what `prefix` queued. */
export const manifestPath = (prefix) =>
  path.join(homedir(), "work", "replay-evidence", `${prefix}.json`);

/**
 * Each part's runner endings (`ranOut`): the set's and the packages' 1 is a difference or a source that did not end, a job's
 * `resultEnding` ending one for what differs alone 0; the checks' a failed step.
 */
const EXITS = {
  plan: [0],
  set: [0, 1],
  owed: [0],
  packages: [0, 1],
  checks: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 90],
};

/** `read()`'s value, checked against `form` where one is named, or why it is not (`what`): every load is this one. */
function load(what, read, form) {
  try {
    const value = read();
    const fault = form === undefined ? null : faultOf(FORMS[form], value).fault;
    return fault === null ? { value } : { reason: `${what}: ${fault}` };
  } catch (error) {
    return { reason: `${what}: ${error.message}` };
  }
}
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
/** A file's JSON lines, or none where it is missing; a line that is no JSON throws. */
const jsonLines = (file) => (existsSync(file) ? jsonLinesOf(readFileSync(file, "utf8")) : []);
/** A log's last JSON line, a runner's summary; a log without one throws. */
const summaryOf = (file) => {
  const last = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .at(-1);
  if (last === undefined) throw new Error("no summary");
  return JSON.parse(last);
};

/**
 * The manifest's job `entry` (`{ id, name, part }`): its `value` where its record shows the job this manifest submitted,
 * on its trees, run out; else why not, `stopped` in a few words where it is not received or did not run out.
 */
function jobOf(manifest, results, entry) {
  const campaign = `${manifest.prefix}-${entry.part}`;
  const folder = path.join(results, campaign, entry.id);
  const what = `${entry.name} (${entry.id})`;
  if (!existsSync(folder)) return { reason: `${what}: not received`, stopped: "not received" };
  const meta = load(
    `${what}: its record`,
    () => json(path.join(folder, "meta.json")),
    "job record",
  );
  if (meta.reason !== undefined) return meta;
  const r = meta.value;
  if (r.id !== entry.id || r.name !== entry.name || r.campaign !== campaign)
    return { reason: `${what}: its record names another job` };
  const trees = Object.entries(r.commits).sort().join();
  if (trees !== (entry.part === "checks" ? "" : `base,${manifest.base},head,${manifest.head}`))
    return { reason: `${what}: ran on other trees than the manifest's` };
  if (!ranOut(r, EXITS[entry.part])) {
    const stopped = `did not run out (${r.outcome})`;
    return { reason: `${what}: ${stopped}`, stopped, record: r };
  }
  const value = { name: entry.name, out: path.join(folder, "out"), data: r.data ?? {} };
  return { value, record: r };
}

/** Whether the manifest keeps of its job what another is held to in its place: a manifest from before #7821 does not. */
const holds = ({ script, node }) => script !== undefined && node !== undefined;

/** Why the job of `record` was not asked what the manifest's job `script` was, else undefined (the header's (1)). */
function askedApart({ twoTrees }, entry, record) {
  if (!holds(entry)) return "the manifest was written before it kept each job's command and Node";
  const { part, script, node } = entry;
  const given = scriptOf(record);
  const reads = given !== script && !twoTrees && given === readingRecord(script);
  if (given !== script && !reads) return "its command is not the one evidence queued";
  if (record.node !== node) return `it ran under Node ${record.node}, not ${node}`;
  const { inputs, in_result: from } = record;
  if (!DOMAINS.object(inputs) || !DOMAINS.object(from)) return "its record names no inputs";
  const wanted = [...(part === "set" ? ["plan"] : []), ...(reads ? ["record"] : [])];
  if (
    !isDeepStrictEqual(Object.keys(from).sort(), wanted) ||
    Object.keys(inputs).some((file) => !Object.hasOwn(from, file.split("/")[0]))
  )
    return "it was not given the inputs evidence gave";
  const changes = [
    record.patch_from_commit,
    record.worktree_onto,
    record.merged_with,
    record.merged,
  ];
  // (the queue writes each, null or empty where there is none: one missing says nothing of the checkout)
  return changes.every((c) => c === null || isDeepStrictEqual(c, {}))
    ? undefined
    : "its checkout was changed";
}

/**
 * The jobs that stand in the places of `part`'s `entries`, each entry with its standing job's id: `{ entries, replaced,
 * again, faults }`, `again` the ids of those to submit again, `faults` why each other job in the part's campaign stands
 * in no place.
 */
function standing(manifest, results, part, entries) {
  const campaign = `${manifest.prefix}-${part}`;
  const folder = path.join(results, campaign);
  const listed = load(folder, () => (existsSync(folder) ? readdirSync(folder) : []));
  const faults = listed.reason === undefined ? [] : [listed.reason];
  // (the queue keeps a job's earlier attempts beside its result, `<id>.attempt<n>` and `<id>.superseded<time>`: the
  // job's own, never read)
  const ids = (listed.value ?? []).map((id) => id.replace(/\.(?:attempt|superseded)\d+$/u, ""));
  const own = new Map(entries.map((entry) => [entry, jobOf(manifest, results, entry)]));
  const able = new Map(entries.map((entry) => [entry, []]));
  // (why the job `id` stands in no place, else undefined, and `able` holds it where it ran out)
  const refused = (id) => {
    const meta = path.join(folder, id, "meta.json");
    const record = load("its record", () => json(meta), "job record");
    if (record.reason !== undefined) return record.reason;
    const entry = entries.find(({ name }) => name === record.value.name);
    if (entry === undefined) return "its name is no job's";
    const first = own.get(entry);
    if (first.value !== undefined)
      return `${entry.name} (${entry.id}) ran out, and a job that ran out is never replaced`;
    if (first.stopped === undefined) return first.reason;
    const job = jobOf(manifest, results, { ...entry, id });
    if (job.record === undefined) return job.reason;
    const apart = askedApart(manifest, entry, job.record);
    if (apart === undefined && job.value !== undefined) able.get(entry).push({ id, job });
    return apart;
  };
  for (const id of new Set(ids)) {
    if (entries.some((entry) => entry.id === id)) continue;
    const why = refused(id);
    if (why !== undefined)
      faults.push(
        `${campaign}: ${id} is no job this manifest submitted, nor in place of one: ${why}`,
      );
  }
  const out = { entries: [], replaced: [], again: [], faults };
  for (const entry of entries) {
    const [found, ...more] = able.get(entry);
    if (more.length > 0)
      faults.push(
        `${entry.name}: ${more.length + 1} jobs ran out in its place: ${[found, ...more].map(({ id }) => id).join(", ")}`,
      );
    const by = more.length === 0 ? found : undefined;
    const { stopped } = own.get(entry);
    out.entries.push(by === undefined ? entry : { ...entry, id: by.id });
    if (by !== undefined)
      out.replaced.push({ name: entry.name, id: entry.id, by: by.id, why: stopped });
    else if (stopped !== undefined && found === undefined && holds(entry)) out.again.push(entry.id);
  }
  return out;
}

/**
 * How the report shows each package of `ids` (`[root, name]`, as JSON): `package ` and the first 12 hex digits of its
 * folder name's sha256, as `sx-ask --teases` names it, or, where an earlier id has those 12 (that name in another
 * root), all 64 of its id's; the name is its creator's title, which stays in the job. Ids are matched as they are,
 * never by their labels.
 */
export function packageLabels(ids) {
  const sha256 = (text) => createHash("sha256").update(text).digest("hex");
  // (a malformed manifest's id, which a reason shows, can hold no name: hashed as it is)
  const nameIn = (id) => {
    try {
      const [, name] = JSON.parse(id);
      return typeof name === "string" ? name : id;
    } catch {
      return id;
    }
  };
  const taken = new Set();
  return Object.fromEntries(
    [...new Set(ids)].map((id) => {
      const short = sha256(nameIn(id)).slice(0, 12);
      const label = taken.has(short) ? sha256(id) : short;
      taken.add(short);
      return [id, `package ${label}`];
    }),
  );
}

/**
 * `text`, a reason, with each package root of the raw manifest `m` as `root <n>` and each package id it holds (as
 * itself, and as `forms.mjs` shows a value) as its label, so that no folder name leaves in a reason.
 */
function shownIn(text, m) {
  const roots = Array.isArray(m?.packages) ? m.packages.filter((r) => typeof r === "string") : [];
  const lines = Array.isArray(m?.owed) ? m.owed : [];
  const ids = [
    ...lines
      .flatMap((l) => [l?.owed?.sources, l?.shard?.sources])
      .flatMap((s) => (Array.isArray(s) ? s : [])),
    ...Object.keys(DOMAINS.object(m?.inputs?.packages) ? m.inputs.packages : {}),
  ].filter((id) => typeof id === "string");
  const pairs = [
    ...Object.entries(packageLabels(ids)).flatMap(([id, label]) =>
      [id, JSON.stringify(id), JSON.stringify(id).slice(0, 40)].map((form) => [form, label]),
    ),
    ...roots.map((root, at) => [root, `root ${at + 1}`]),
  ].sort(([a], [b]) => b.length - a.length);
  return pairs.reduce((out, [from, to]) => out.replaceAll(from, to), text);
}

/**
 * An owed list's lines read and checked (`owedList`), each identity checked against `domain` and a set source's parsed
 * into its name (a package's is its label, `packageLabels`): `{ owed, names }`, or why the list is no list this part owes.
 */
function owedOf(lines, domain) {
  if (!Array.isArray(lines)) return typeof lines === "string" ? lines : "no owed list";
  const owed = owedList(lines);
  if (owed.refused !== undefined) return owed.refused;
  const names = {};
  for (const id of owed.sources.keys()) {
    const { fault } = faultOf(domain, id);
    if (fault !== null)
      return `the owed list's source ${JSON.stringify(id).slice(0, 40)} is no ${domain}`;
    if (domain === "set id") names[id] = JSON.parse(id)[0];
  }
  return { owed, names };
}

/** Why the jobs `read` (each `{ name, data }`) did not all read one revision of each of `paths`, each job named, else nothing. */
const revisions = (read, paths) =>
  paths.flatMap((p) => {
    const by = Map.groupBy(read, (job) => job.data[p] ?? "none");
    return by.size === 0 || (by.size === 1 && !by.has("none"))
      ? []
      : [
          `${p}: read at revisions ${[...by].map(([at, jobs]) => `${at} (${jobs.map((job) => job.name).join(", ")})`).join(", ")}`,
        ];
  });

/** A part's owed list for the report: `{ owed, names }`, or `{ owed: why }` where there is none. */
const owedPart = (found) => (typeof found === "string" ? { owed: found, names: {} } : found);

/** A part's shard jobs: each `{ at, name, rows, unavailable }`, its rows read by `read` from `file`, its summary checked. */
function shardsOf(manifest, results, entries, read, file, log, form, used) {
  return entries.map((entry) => {
    const at = slotIn(entry.name);
    const job = jobOf(manifest, results, entry);
    if (job.reason !== undefined)
      return { at, name: entry.name, rows: null, unavailable: job.reason };
    used.push(job.value);
    const summary = load(
      `${entry.name}: ${log}`,
      () => summaryOf(path.join(job.value.out, log)),
      form,
    );
    if (summary.reason !== undefined)
      return { at, name: entry.name, rows: null, unavailable: summary.reason };
    const rows = load(`${entry.name}: ${file}`, () => read(path.join(job.value.out, file), entry));
    return { at, name: entry.name, rows: rows.value ?? null, unavailable: rows.reason ?? null };
  });
}

/** The lines of `package-messages.mjs` in a job's folder `out`, by label, or null where it has no file of them. */
function linesIn(out, labels) {
  const file = path.join(out, "messages.jsonl");
  if (!existsSync(file)) return null;
  const rows = {};
  for (const row of jsonLines(file)) {
    const label = labels[JSON.stringify([row?.root, row?.name])];
    // (a fault would name the value, which can be the package's text)
    const { fault } = faultOf(FORMS["package messages"], row);
    if (label !== undefined)
      rows[label] = fault === null ? row : { failed: "its line is not of its form" };
  }
  return rows;
}

/** Those of the packages' shard jobs `used`; for a package of `shards` whose shard has none that can be read, why. */
function messagesIn(used, shards, labels) {
  return Object.assign(
    {},
    ...used.map(({ name, out }) => {
      const { value, reason } = load(name, () => linesIn(out, labels));
      if (value !== undefined && value !== null) return value;
      const failed =
        reason !== undefined
          ? "its shard's file of them does not read"
          : "its shard made none: it was queued before `evidence` did, or its head has no package-messages.mjs";
      const own = shards.find((shard) => shard.name === name)?.rows ?? [];
      return Object.fromEntries(own.map(({ id }) => [labels[id], { failed }]));
    }),
  );
}

function planOf(manifest, results, entries, used) {
  if (entries.length !== 1) return { why: "no plan job recorded" };
  const job = jobOf(manifest, results, entries[0]);
  if (job.reason !== undefined) return { why: job.reason };
  used.push(job.value);
  const read = load(entries[0].name, () => {
    const planned = planRead(path.join(job.value.out, "plan.json"));
    if (planned.refused !== undefined) throw new Error(planned.refused);
    return planned;
  });
  return read.reason === undefined ? read.value : { why: read.reason };
}

function setRecordFault(header, { plan, digest }, slot) {
  const set = plan.parts.find(({ part }) => part === "set");
  if (header.plan?.digest !== digest) return "a record of another plan";
  if (header.plan.part !== "set" || header.plan.slot !== slot)
    return `a record of ${header.plan.part} ${header.plan.slot}, not set ${slot}`;
  if (set === undefined || header.cases !== set.comparison.cases)
    return "a record of another corpus than the plan's";
  return undefined;
}

/**
 * The report's inputs for the manifest in `file` and the jobs it names under `results`: `{ manifest, unavailable,
 * parts, checks }` (`evidenceReport`).
 */
export function loadInputs(file, results) {
  const raw = load("manifest", () => json(file));
  const show = (text) => (typeof text === "string" ? shownIn(text, raw.value) : text);
  const read = raw.reason === undefined ? load("manifest", () => raw.value, "manifest") : raw;
  if (read.reason !== undefined)
    return {
      manifest: null,
      unavailable: [show(read.reason)],
      parts: {},
      checks: "the manifest not read",
    };
  const manifest = read.value;
  const unavailable = [];
  // (of those, what concerns the checks' or the packages' campaign alone)
  const besideSet = [];
  const names = manifest.jobs.map((j) => j.name);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length > 0)
    unavailable.push(`manifest: jobs named twice: ${[...new Set(twice)].join(", ")}`);
  // (a run queued with `--no-checks` has no checks job, and its report says so)
  const checked = manifest.checks !== false;
  const asked = new Set([
    ...(manifest.set ? ["plan", "set", "owed"] : []),
    ...(manifest.packages.length > 0 ? ["packages"] : []),
    ...(checked ? ["checks"] : []),
  ]);
  const stray = manifest.jobs.filter((j) => !asked.has(j.part)).map((j) => j.name);
  if (stray.length > 0) unavailable.push(`manifest: jobs of a part not asked: ${stray.join(", ")}`);
  // (an input recorded for each package the manifest owes, and for no other)
  const owes = manifest.owed?.[0]?.owed?.sources;
  if (
    manifest.packages.length > 0 &&
    Array.isArray(owes) &&
    owes.length > 0 &&
    [...owes].sort().join("\n") !== Object.keys(manifest.inputs.packages).sort().join("\n")
  )
    unavailable.push("manifest: its packages' inputs are not of the packages it owes");
  // (a run's campaigns hold its own jobs and those that stand in their places alone: any other makes it not whole)
  const stands = new Map();
  for (const part of asked) {
    const found = standing(
      manifest,
      results,
      part,
      manifest.jobs.filter((j) => j.part === part),
    );
    stands.set(part, found);
    const of = part === "checks" || part === "packages" ? besideSet : [];
    unavailable.push(...found.faults);
    of.push(...found.faults);
  }
  const jobs = (part) => stands.get(part)?.entries ?? [];
  const parts = {};
  if (manifest.set) {
    const why = [];
    const used = [];
    const plan = planOf(manifest, results, jobs("plan"), used);
    if (plan.why !== undefined) why.push(plan.why);
    const shards = shardsOf(
      manifest,
      results,
      jobs("set"),
      (file, entry) => {
        if (plan.why !== undefined) throw new Error("its record is not the plan's: no plan");
        return readSet(file, (header) => {
          const fault = setRecordFault(header, plan, slotIn(entry.name));
          return fault === undefined ? undefined : `its record is not the plan's: ${fault}`;
        });
      },
      "plans.jsonl",
      "plans.log",
      "set summary",
      used,
    );
    if (shards.length === 0) why.push("no set shard recorded");
    let owed = "no owed job recorded";
    if (jobs("owed").length === 1) {
      const [entry] = jobs("owed");
      const job = jobOf(manifest, results, entry);
      if (job.reason !== undefined) owed = job.reason;
      else {
        used.push(job.value);
        const lines = load(`${entry.name}: owed.jsonl`, () =>
          jsonLines(path.join(job.value.out, "owed.jsonl")),
        );
        owed = lines.reason ?? lines.value;
      }
    }
    why.push(...revisions(used, manifest.inputs.corpus === null ? [] : [manifest.inputs.corpus]));
    parts.set = { ...owedPart(owedOf(owed, "set id")), shards, unavailable: why };
  }
  if (manifest.packages.length > 0) {
    const used = [];
    const shards = shardsOf(
      manifest,
      results,
      jobs("packages"),
      readPackages,
      "packages.jsonl",
      "packages.log",
      "package summary",
      used,
    );
    const owed = owedPart(owedOf(manifest.owed, "package id"));
    // (every id the report can show: each owed one and each row's)
    const labels = packageLabels([
      ...(typeof owed.owed === "string" ? [] : owed.owed.sources.keys()),
      ...shards.flatMap((s) => (s.rows ?? []).map((row) => row.id)),
    ]);
    parts.packages = {
      ...owed,
      names: labels,
      shown: labels,
      shards: shards.map((s) =>
        s.rows === null
          ? s
          : { ...s, rows: s.rows.map((row) => ({ ...row, name: labels[row.id] })) },
      ),
      unavailable: [
        ...(shards.length === 0 ? ["no package shard recorded"] : []),
        ...revisions(used, manifest.packages),
      ],
      inputs: manifest.inputs.packages,
      messages: {
        changes: [],
        rows: messagesIn(used, shards, labels),
        outs: used.map(({ out }) => out),
      },
    };
  }
  let checks = checked ? "no checks job recorded" : null;
  if (jobs("checks").length === 1) {
    const job = jobOf(manifest, results, jobs("checks")[0]);
    if (job.reason !== undefined) checks = job.reason;
    else {
      const steps = load("checks.jsonl", () => {
        const [observed, ...lines] = jsonLines(path.join(job.value.out, "checks.jsonl"));
        // (its first line the checkout it ran in and the base it ran against, as it found them)
        const seen = faultOf(FORMS["checks observed"], observed).fault;
        if (seen !== null) throw new Error(`line 1: ${seen}`);
        if (observed.observed.head !== manifest.head || observed.observed.base !== manifest.base)
          throw new Error("ran in another checkout or against another base than the manifest's");
        for (const [at, line] of lines.entries()) {
          const { fault } = faultOf(FORMS["check step"], line);
          if (fault !== null) throw new Error(`line ${at + 2}: ${fault}`);
        }
        if (lines.length === 0) throw new Error("no step");
        return lines;
      });
      checks = steps.reason ?? steps.value;
    }
  }
  // (without the owed list and the inputs, which hold the packages' ids, and the jobs' scripts, which hold their roots,
  // each root by its ordinal: `--json` writes it)
  const shown = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => key !== "owed" && key !== "inputs"),
  );
  shown.jobs = manifest.jobs.map(({ id, name, part }) => ({ id, name, part }));
  shown.packages = manifest.packages.map((_, at) => `root ${at + 1}`);
  for (const part of Object.values(parts)) {
    part.owed = show(part.owed);
    part.unavailable = part.unavailable.map(show);
    part.shards = part.shards.map((s) => ({ ...s, unavailable: show(s.unavailable) }));
  }
  return {
    manifest: shown,
    unavailable: unavailable.map(show),
    besideSet: besideSet.map(show),
    parts,
    checks: show(checks),
    replaced: [...stands.values()].flatMap(({ replaced }) => replaced),
    again: [...stands.values()].flatMap(({ again }) => again),
  };
}

/** `movers`, or none, with why on stderr, where packages are `left` to tell: a merge can hide what the head stands on. */
function moversOr(manifest, left) {
  try {
    return movers(manifest);
  } catch (error) {
    if (!(error instanceof Usage) || !left) throw error;
    process.stderr.write(`the changes are not told apart: ${error.message}\n`);
    return [];
  }
}

/**
 * Puts what the packages whose messages differ say at each change (`madeByChange`) into `inputs`, for the report to be
 * made again: the lines that name the jobs that did not end well as `partial`, or null for `--dry`.
 */
function askedByChange(prefix, file, inputs, r, options) {
  const { shown: labels, messages } = inputs.parts.packages ?? {};
  const { packages = [], missing = {} } = r.parts.packages?.messages ?? {};
  const [apart, left] = [packages.map((each) => each.package), Object.values(missing).flat()];
  if (apart.length + left.length === 0) return { partial: [] };
  const changes = moversOr(inputs.manifest, left.length > 0);
  messages.changes = changes.map(({ name }) => name);
  const asked = changes.length > 1 ? [...apart, ...left] : left;
  if (asked.length === 0) return { partial: [] };
  const wants = (name, root) => asked.includes(labels[JSON.stringify([root, name])]);
  const large = left.some((label) => messages.rows[label]?.failed.startsWith(HEAP));
  const which = { wants, large };
  const made = madeByChange(prefix, json(file), changes, messages.outs, which, options);
  if (made === null) return null;
  const lines = Object.assign({}, ...made.outs.map((out) => linesIn(out, labels)));
  for (const label of asked) {
    const line = lines[label] ?? { failed: "in no job of its changes that ended well" };
    const before = messages.rows[label];
    // (what the replay told stays, where its changes were not told apart)
    const kept = line.runs === undefined && before?.runs !== undefined;
    messages.rows[label] = kept ? { ...before, notByChange: line.failed } : line;
  }
  return made;
}

/** `evidence-report`: print the report; with `--json`, write it. */
export function evidenceReportStep({ positional: [prefix], options }) {
  if (prefix === undefined || (options.owner === undefined && options.results === undefined))
    throw usage("evidence-report");
  const json = jsonWriter(options.json);
  const file = options.manifest ?? manifestPath(prefix);
  if (!existsSync(file))
    throw new Usage(
      `no record of what ${prefix} queued: ${file}; evidence-report reads a campaign \`evidence\` queued, ` +
        "collect one `submit` queued",
    );
  const results = resultsOf(prefix, options);
  const inputs = loadInputs(file, results);
  if (inputs.manifest !== null && inputs.manifest.prefix !== prefix)
    throw new Usage(`${file} records the run ${inputs.manifest.prefix}, not ${prefix}`);
  let r = evidenceReport(inputs);
  let partial = [];
  if (options["by-change"]) {
    const made = askedByChange(prefix, file, inputs, r, options);
    if (made === null) return 0;
    ({ partial } = made);
    r = evidenceReport(inputs);
  }
  const messages = r.parts.packages?.messages;
  if (messages !== undefined && !options["by-change"]) {
    const list = messages.packages.length > 0 ? listed(inputs.manifest) : [];
    if (list.length === 1) messages.changes = [list[0].name];
    // (a line of the step's own, which names its package, that tells no messages)
    const left = Object.values(inputs.parts.packages.messages.rows).some(
      ({ name, failed }) => name !== undefined && failed !== undefined,
    );
    if (list.length > 1 || left)
      messages.ask = { list: list.length, left, by: byChangeCommand(prefix, options) };
  }
  const places = `${(options.json ?? file).replace(/\.json$/u, "")}.messages.txt`;
  if (messages?.packages.length > 0) {
    const own = messages.packages.map(({ package: label }) => label);
    const { rows } = inputs.parts.packages.messages;
    writeFileSync(places, placesText(own.map((label) => [label, rows[label]])));
    messages.file = path.resolve(places);
  } else rmSync(places, { force: true });
  process.stdout.write([...partial, ...reportLines(r)].map((line) => `${line}\n`).join(""));
  json(r);
  return partial.length > 0 ? 3 : r.status;
}

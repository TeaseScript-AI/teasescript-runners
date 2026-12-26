// The closed description of every raw form the evidence report reads (#2796): each runner's record, the owed list, the
// manifest `evidence` writes, a queue job's record and summaries, and the checks' steps; and the one check of a value
// against a description (`faultOf`). Nothing is read before it passes: `records.mjs` checks a record before it projects
// one field, `owed.mjs` each line of an owed list before it reads one, `evidence-inputs.mjs` the rest. A value that
// matches no form is malformed (`X`), never read as a value; a set shard the decoder refuses is not read at all, its
// cells missing. This module imports nothing.
//
// A description is a domain's name (`DOMAINS`, `|null` admitting null), a form (an object of fields, each a
// description, closed: no field outside it, every field present but an `optional` one), `open(form)` (fields outside it
// allowed), `list(description, least)`, `map(description, key)` (an object's every value, and its keys of the domain
// `key`), `orNull(description)`, or `oneOf(...forms)` (the first that matches).
//
// The domains left open, each read only as it says: a compile's or a run's error and a throw's place, a source's and a
// package's name, a stall's and an incomplete record's reason, a mode's and a held mode's name (compared whole, never
// parsed); a diagnostic code (a key of `codes`, compared whole); a stall's `run` (not read); the queue record's `oom`
// and `lost_test_files` and outcome (read only as empty, null, and against two exact values); a summary's other
// fields (not read); the tests the checks job runs (passed on, not read).

const hex = (n) => new RegExp(`^[0-9a-f]{${n}}$`, "u");
const COUNT = "(?:0|[1-9]\\d*)";
// (two 32-bit words, each in hex without leading zeros, side by side: a trace's or the questions' hash)
const WORDS = "(?:0|[1-9a-f][0-9a-f]{0,7})(?:0|[1-9a-f][0-9a-f]{0,7})";
const matches = (pattern) => (v) => typeof v === "string" && pattern.test(v);
/** A source's id as the runners write it: `JSON.stringify` of its parts, which `parts` checks; any other text is none. */
const idOf = (parts) => (v) => {
  if (typeof v !== "string") return false;
  let parsed;
  try {
    parsed = JSON.parse(v);
  } catch {
    return false;
  }
  return Array.isArray(parsed) && parts(parsed) && JSON.stringify(parsed) === v;
};
const setId = idOf(
  ([name, key, ...rest]) => DOMAINS.name(name) && DOMAINS.sha256(key) && rest.length === 0,
);
const packageId = idOf(
  ([root, name, ...rest]) => DOMAINS.count(root) && DOMAINS.name(name) && rest.length === 0,
);

/** Each domain a field's value can lie in, by name. */
export const DOMAINS = {
  any: () => true,
  true: (v) => v === true,
  false: (v) => v === false,
  null: (v) => v === null,
  bool: (v) => typeof v === "boolean",
  text: (v) => typeof v === "string",
  name: (v) => typeof v === "string" && v !== "",
  count: (v) => Number.isInteger(v) && v >= 0,
  status: (v) => Number.isInteger(v),
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
  array: (v) => Array.isArray(v),
  digest32: matches(hex(32)),
  digest16: matches(hex(16)),
  sha256: matches(hex(64)),
  commit: matches(hex(40)),
  job: matches(hex(14)),
  trace: matches(new RegExp(`^${COUNT}/${COUNT}/${WORDS}$`, "u")),
  questions: matches(new RegExp(`^${COUNT}/${WORDS}$`, "u")),
  refusal: (v) => v === "limit" || v === "slice",
  shard: (v) => {
    const [, i, n] = /^(\d+)\/(\d+)$/u.exec(typeof v === "string" ? v : "") ?? [];
    return n !== undefined && Number(n) > 0 && Number(i) < Number(n);
  },
  "safety net": matches(/^safety net .+ s$/u),
  part: (v) => ["plan", "set", "owed", "packages", "checks"].includes(v),
  // (a campaign prefix: a folder name of the queue's results)
  prefix: matches(/^[\w-][\w.-]*$/u),
  // (an absolute path, as `evidence` resolves a folder and the queue keys a `--data` path)
  path: matches(/^\/[^\0]*$/u),
  // (a `--data` path's revision: the queue's fingerprint, sha256's first 16 hex digits)
  revision: matches(hex(16)),
  "set id": (v) => setId(v),
  "package id": (v) => packageId(v),
  "owed part": (v) => v === "set" || v === "packages",
  corpus: (v) => v === "corpus",
  tree: (v) => v === "base" || v === "head",
  "job name": matches(/^(?:plan|set-\d+of\d+|owed-set|packages-\d+of\d+|checks)$/u),
  step: (v) => ["check-changed", "pin-suites", "tests"].includes(v),
};

const OPEN = Symbol("open");
const OPTIONAL = Symbol("optional");
/** A form whose fields outside it are allowed. */
export const open = (form) => ({ [OPEN]: true, ...form });
/** A field that may be absent. */
export const optional = (description) => ({ [OPTIONAL]: description });
/** A list of values each of `description`, at least `least` long. */
export const list = (description, least = 0) => ({ list: description, least });
/** An object whose every value is of `description`, and every key of the domain `key`. */
export const map = (description, key = "text") => ({ map: description, key });
/** `description`, or null. */
export const orNull = (description) => ({ orNull: description });
/** The first of `forms` that the value matches. */
export const oneOf = (...forms) => ({ oneOf: forms });

/** Why `value` is not of `description`, naming the path to the first field that is not (`at`), or null: `{ fault }`. */
export function faultOf(description, value, at = "") {
  const here = at === "" ? "the value" : at;
  if (typeof description === "string") {
    const [domain, nullable] = description.split("|");
    if (nullable === "null" && value === null) return { fault: null };
    if (!Object.hasOwn(DOMAINS, domain)) return { fault: `${here}: no domain ${domain}` };
    return {
      fault: DOMAINS[domain](value) ? null : `${here} is ${shown(value)}, not ${description}`,
    };
  }
  if (Object.hasOwn(description, "orNull"))
    return value === null ? { fault: null } : faultOf(description.orNull, value, at);
  if (Object.hasOwn(description, "list")) {
    if (!Array.isArray(value)) return { fault: `${here} is ${shown(value)}, not a list` };
    if (value.length < description.least)
      return { fault: `${here} holds fewer than ${description.least}` };
    return all(value.map((v, i) => faultOf(description.list, v, `${at}[${i}]`)));
  }
  if (Object.hasOwn(description, "map")) {
    if (!DOMAINS.object(value)) return { fault: `${here} is ${shown(value)}, not an object` };
    const stranger = Object.keys(value).find((k) => !DOMAINS[description.key](k));
    if (stranger !== undefined)
      return { fault: `${here}: key ${shown(stranger)} is not ${description.key}` };
    return all(Object.entries(value).map(([k, v]) => faultOf(description.map, v, `${at}.${k}`)));
  }
  if (Object.hasOwn(description, "oneOf")) {
    const tried = description.oneOf.map((form) => faultOf(form, value, at));
    const fits = tried.find((t) => t.fault === null);
    if (fits !== undefined) return fits;
    // (the alternative nearest the value, by the fields both hold, names the fault)
    const near = description.oneOf
      .map((form, i) => [i, fieldsOf(form)])
      .map(([i, fields]) => [
        i,
        DOMAINS.object(value) ? fields.filter((f) => Object.hasOwn(value, f)).length : 0,
      ])
      .reduce((best, next) => (next[1] > best[1] ? next : best));
    return { fault: tried[near[0]].fault };
  }
  if (!DOMAINS.object(value)) return { fault: `${here} is ${shown(value)}, not an object` };
  const fields = fieldsOf(description);
  if (description[OPEN] !== true) {
    const stranger = Object.keys(value).find((key) => !fields.includes(key));
    if (stranger !== undefined)
      return { fault: `${at === "" ? "" : `${at}.`}${stranger} is no field of its form` };
  }
  return all(
    fields.map((field) => {
      const spec = description[field];
      const path = at === "" ? field : `${at}.${field}`;
      if (!Object.hasOwn(value, field))
        return { fault: spec?.[OPTIONAL] !== undefined ? null : `${path} is missing` };
      return faultOf(spec?.[OPTIONAL] ?? spec, value[field], path);
    }),
  );
}

const fieldsOf = (form) => Object.keys(form);
const all = (found) => ({ fault: found.find((f) => f.fault !== null)?.fault ?? null });
const shown = (value) => (value === undefined ? "missing" : JSON.stringify(value)?.slice(0, 40));

// The set's record (`tests/families/plans.mjs`), one compile per mode and tree.
const SET_COMPILE = {
  plan: "digest32|null",
  diagnostics: "digest32|null",
  checks: "count",
  error: "text|null",
  trace: "trace",
  questions: "questions",
  units: "count",
  allowance: "count",
  stopped: "name|null",
  outside: "refusal|null",
  thrown: "name|null",
  analysed: "bool",
};
const SET_SOURCE = { set: "corpus", name: "name", key: "sha256" };
// (a source the runner gave up on: the run it was in, and the work and allowance where the units ran out)
const SET_STOP = { run: "object|null", work: optional("count"), allowance: optional("count") };

// A package's record (`tests/families/packages.mjs`): per mode and tree, the core's analysis, a creator's compile and,
// where that gives no plan, the research route; a head from before #7360 runs the first and the last.
const RUN = {
  trace: "trace",
  questions: "questions",
  units: "count",
  allowance: "count",
  stopped: "name|null",
};
const ANALYSIS = oneOf(
  {
    analysed: "true",
    error: "null",
    answers: "digest16",
    diagnostics: "digest16",
    codes: map("count"),
    checks: "digest16",
    counts: "digest16",
    checked: "digest16",
    ...RUN,
  },
  { analysed: "true", error: "name", ...RUN },
  { analysed: "false", error: "null", stopped: "null", units: "count", allowance: "count" },
);
const ROUTE = {
  plan: "digest16|null",
  diagnostics: "digest16|null",
  codes: map("count"),
  checked: "digest16|null",
  facts: "digest16|null",
  error: "name|null",
  outside: "refusal|null",
  ...RUN,
};
// (what a compile gave back: a returned one its diagnostics and, where the checker was reached, its hashes; a thrown one
// its error, and whatever it had made; one stopped at a limit of the compiler, which returns TSC012, no facts, and no
// checked result where the checker gave none; one with errors told in place of a refusal what that says, `refused`)
const RETURNED = {
  ...ROUTE,
  diagnostics: "digest16",
  error: "null",
  text: "null",
  refused: "null",
  outside: "null",
};
const CHECKED = { ...RETURNED, analysed: "true", checked: "digest16", facts: "digest16" };
const UNPLANNED = { ...CHECKED, plan: "null", refused: "digest16|null" };
const THREW = {
  ...ROUTE,
  plan: "null",
  diagnostics: "null",
  error: "name",
  text: "digest16",
  refused: "null",
};
const NO_CHECKER = { analysed: "false", plan: "null", checked: "null", facts: "null" };
const PACKAGE_TREES = [
  oneOf(
    { analysis: ANALYSIS, compile: { ...CHECKED, plan: "digest16" } },
    { analysis: ANALYSIS, compile: { ...UNPLANNED, facts: "digest16|null" }, route: ROUTE },
    { analysis: ANALYSIS, compile: { ...UNPLANNED, checked: "null", facts: "null" }, route: ROUTE },
    { analysis: ANALYSIS, compile: { ...THREW, analysed: "true" }, route: ROUTE },
    { analysis: ANALYSIS, compile: { ...RETURNED, ...NO_CHECKER } },
    { analysis: ANALYSIS, compile: { ...THREW, ...NO_CHECKER, outside: "null" } },
  ),
  { analysis: ANALYSIS, route: ROUTE },
];
const PACKAGE_SOURCE = { name: "name", root: "count", input: "digest16|null" };

/** Every raw form the report reads, by name. */
export const FORMS = {
  "set record": oneOf(
    {
      ...SET_SOURCE,
      runs: "count",
      differing: "count",
      modes: list({ mode: "name", base: SET_COMPILE, head: SET_COMPILE, same: "bool" }, 1),
    },
    { ...SET_SOURCE, stalled: "name", ...SET_STOP },
    { ...SET_SOURCE, uncharged: "safety net", run: "object|null" },
  ),
  "package record": oneOf(
    ...PACKAGE_TREES.map((tree) => ({
      ...PACKAGE_SOURCE,
      files: "count",
      differing: "count",
      modes: list({ mode: "name", same: "bool", base: tree, head: tree }, 1),
    })),
    { ...PACKAGE_SOURCE, incomplete: "name" },
  ),
  // (a line of `package-messages.mjs`: its texts are the package's)
  "package messages": oneOf(
    {
      name: "name",
      root: "count",
      runs: list({
        modes: list("name", 1),
        unlike: list("tree"),
        at: list(
          {
            change: "name|null",
            new: list("text"),
            gone: list("text"),
            reworded: list(list("text", 2)),
            ended: orNull(list("name", 2)),
            other: "bool",
          },
          1,
        ),
      }),
    },
    { name: "name", root: "count", failed: "name" },
  ),
  "owed head": {
    owed: { part: "owed part", listed: "count", modes: list("name"), sources: list("name") },
  },
  "owed shard": { shard: { at: "shard", sources: list("name") } },
  "owed end": { end: { shards: "count", sources: "count" } },
  manifest: {
    prefix: "prefix",
    base: "commit",
    head: "commit",
    set: "bool",
    packages: list("path"),
    owed: "array|null",
    packageShards: "count",
    bound: { timeout: "count", memory: "count" },
    tests: list("name"),
    checks: optional("false"),
    twoTrees: optional("true"),
    // (a manifest written before #7821 keeps no job's script and Node)
    jobs: list(
      {
        id: "job",
        name: "job name",
        part: "part",
        script: optional("text"),
        node: optional("name"),
      },
      1,
    ),
    inputs: { corpus: "path|null", packages: map("digest16", "package id") },
  },
  "job record": open({
    id: "job",
    name: "name",
    campaign: "name",
    exit: "status|null",
    outcome: "text",
    oom: "array",
    timed_out: "bool",
    lost_test_files: "any",
    commits: map("commit", "tree"),
    data: orNull(map("revision", "path")),
  }),
  "set summary": open({ set: "name", shard: "shard", sources: "count" }),
  "package summary": open({
    packages: "shard",
    sources: "count",
    differing: "count",
    incomplete: "count",
  }),
  "check step": { step: "step", status: "status" },
  // (the checks job's first line: the checkout it ran in and the base it ran against, as it found them)
  "checks observed": { observed: { head: "commit", base: "commit" } },
};

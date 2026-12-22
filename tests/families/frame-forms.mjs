// The comparison records' forms (#3304), data only: each kind's form at each position (`FORMS`) and an `--out` line's
// (`SIDE`), which `frames.mjs` checks (`misfit`) and writes by. A form is a token (`n`, `t`, `num` …), a shape (an
// object of fields, `name?` optional, no other field admitted) or one of the notation's parts below; a `such` holds a
// rule of its form over the value.
export const FRAME = 2;
export const KINDS = { work: "total", set: "summary", aside: "agreed" };

const lit = (value) => ({ $: "lit", value });
const oneOf = (...forms) => ({ $: "oneOf", forms });
const list = (of, min = 0, max = Infinity) => ({ $: "list", of, min, max });
const tuple = (...of) => ({ $: "tuple", of });
/** An object whose keys are of `keys` (`null`: any), `min` to `max` of them, each value of `of`. */
const keyed = (keys, of, min = 0, max = Infinity) => ({ $: "keyed", keys, of, min, max });
const text = (pattern, name) => ({ $: "text", pattern, name });
/** `form`, and of it a value for which `holds` is true, else the misfit `why`. */
const such = (form, holds, why) => ({ $: "such", form, holds, why });
const nullable = (form) => oneOf("null", form);

const SHA = text(/^[0-9a-f]{64}$/u, "sha256");
const H16 = text(/^[0-9a-f]{16}$/u, "16 hex digits");
const TREE = oneOf(lit("base"), lit("head"));
const IDENTITY = "object";
const GLOBALS = "any";
const COMPARED = { compiled: nullable("t"), oracles: "t", identity: IDENTITY };
/** A work row's counts (`run.mjs`'s `counts` but `sources`), each where the source added to it. */
export const COUNTS = [
  "unparsed",
  "stalled",
  "exceptions",
  "unanswered",
  "unansweredAlike",
  "uncompared",
  "uncharged",
  "runs",
  "differences",
];
const CAPS = keyed(
  ["base", "head"],
  list(
    oneOf(
      lit("publicationHashes"),
      lit("QUESTION_UNITS_PER_CELL"),
      lit("questionWork"),
      lit("WorkLedger"),
    ),
  ),
  1,
  2,
);
/** A per-tree list: its length is the record's trees' (`treesOf`), checked with the header. */
const T = (of) => list(of, 1, 2);
const RUN = {
  mode: "t",
  check: "t",
  work: T(nullable("n")),
  allowance: T(nullable("n")),
  ms: T(nullable("n")),
  "questions?": T(nullable({ perCell: "n+", cells: "n+" })),
  "peak?": T(nullable("num")),
  "running?": "n",
  "baseCut?": lit(true),
};
const EITHER = keyed(["base", "head"], "t", 1, 2);
const ONE = keyed(["base", "head", "source"], "t", 1, 1);
const AT = { tree: nullable(TREE), mode: nullable("t"), check: nullable("t") };
const NEAR = { mode: "t", check: "t", tree: TREE, peak: "num" };
const REASON = oneOf({ reason: "t", node: nullable("int") }, { reason: "t", binding: "any" });
const BY = { base: nullable(REASON), head: nullable(REASON) };
const PREFIX = oneOf(lit("equal"), lit("uncomparable"), { differs: oneOf("n", lit("route")) });
const AFTER = {
  "mode?": "t",
  "check?": "t",
  head: oneOf(
    { refused: "t" },
    { thrown: "t" },
    { ended: lit(true) },
    { unparsed: lit(true) },
    { unanswered: "n+", "by?": REASON },
    { answered: lit(true) },
    { uncharged: lit(true) },
    { stalled: "t" },
  ),
  "peak?": "num",
};
const LEFT = oneOf(
  { mode: "t", check: "t", "prefix?": PREFIX, "alike?": lit(true), by: BY },
  { mode: "t", check: "t", "prefix?": PREFIX, differs: lit(true), by: BY },
);
const STOP = such(
  {
    label: "t",
    path: "t",
    base: nullable(tuple("int", "int")),
    head: nullable(tuple("int", "int")),
  },
  (stop) => stop.base !== null || stop.head !== null,
  "a stop on neither tree",
);
const SOURCE = {
  generator: "t",
  source: "t",
  files: list({ path: "t", source: "t" }),
  globals: GLOBALS,
  "file?": "t",
};

// (a set row's compile, as `plans.mjs`' `compile` gives it, and its pairs, the summary's forms of #2341)
const COUNT_TEXT = "(?:0|[1-9]\\d*)";
const WORDS = "(?:0|[1-9a-f][0-9a-f]{0,7})(?:0|[1-9a-f][0-9a-f]{0,7})";
const TRACE = new RegExp(`^${COUNT_TEXT}/(${COUNT_TEXT})/${WORDS}$`, "u");
const DIGEST = text(/^[0-9a-f]{32}$/u, "digest");
/** A compile's parts as a set row holds them, each by the name `plans.mjs summary` prints. */
const PARTS = [
  ["plan", "plan"],
  ["diagnostics", "diagnostics"],
  ["error", "error"],
  ["questions", "questions"],
  ["trace", "work"],
];
/** The parts in which two compiles of a set row differ, by their printed names. */
export const partsApart = (b, h) =>
  PARTS.filter(([field]) => b[field] !== h[field]).map(([, name]) => name);
const COMPILE = such(
  {
    plan: nullable(DIGEST),
    diagnostics: nullable(DIGEST),
    checks: "n",
    error: nullable("t"),
    trace: text(TRACE, "trace n/units/hash"),
    questions: text(new RegExp(`^${COUNT_TEXT}/${WORDS}$`, "u"), "questions n/hash"),
    units: "n",
    allowance: "n",
    stopped: nullable("t"),
    outside: oneOf("null", lit("limit"), lit("slice")),
    thrown: nullable("t"),
    analysed: "bool",
  },
  (compile) => compile.units === Number(TRACE.exec(compile.trace)[1]),
  "units not its trace's",
);
const ALLOWANCE = nullable("num");
const PAIR = (fields) =>
  such(
    { base: COMPILE, head: COMPILE, ...fields },
    (pair) => partsApart(pair.base, pair.head).length > 0,
    "a pair kept as differing whose compiles do not differ",
  );
const STOPPED_LIST = list({ allowance: ALLOWANCE, phase: "t" });
const SET_STOPS = oneOf(
  { unavailable: "t" },
  { count: "n", sameSet: lit(true), differ: list(PAIR({ allowance: ALLOWANCE, phase: "t" })) },
  such(
    such(
      {
        count: "n",
        sameSet: lit(false),
        differ: list(PAIR({ allowance: ALLOWANCE, phase: "t" })),
        base: STOPPED_LIST,
        head: STOPPED_LIST,
      },
      (stops) => stops.count === stops.base.length,
      "a count that is not the base's stops",
    ),
    (stops) => JSON.stringify(stops.base) !== JSON.stringify(stops.head),
    "stop lists equal where the sets differ",
  ),
);
const MODE = such(
  {
    mode: "t+",
    base: COMPILE,
    head: COMPILE,
    same: "bool",
    "demands?": list(PAIR({ demand: ALLOWANCE }), 1),
    "stops?": SET_STOPS,
    "questions?": {
      analysis: nullable("n"),
      analysisHead: nullable("n"),
      compile: "n",
      sampled: "n",
      differ: list(PAIR({ allowance: ALLOWANCE })),
    },
  },
  (mode) => mode.same === (partsApart(mode.base, mode.head).length === 0),
  "same that is not whether its compiles' parts are equal",
);
/** A run's place at an allowance (`demand 16`, `allowance 0`), the allowance in JavaScript's own text of that number. */
const atAllowance = (at) => {
  const [, number] = /^(?:demand|allowance) (.+)$/u.exec(at) ?? [];
  return number !== undefined && String(Number(number)) === number;
};
const RUN_AT = such(
  { tree: TREE, mode: "t+", at: "t", "analysis?": "n" },
  (run) =>
    ["stop search", "stop search, between"].includes(run.at)
      ? run.analysis !== undefined
      : run.analysis === undefined &&
        (run.at === "natural" || run.at === "analysis" || atAllowance(run.at)),
  "a run the runner does not name",
);
const SHARD_OF = "(?:0|[1-9]\\d*)/[1-9]\\d*";
const SLOT = text(new RegExp(`^(?:${SHARD_OF}|items [0-9a-f]{16})$`, "u"), "slot");
// (a rerun's record is of the plan of its index, and of no slot)
const PLANNED = nullable({ digest: SHA, part: "t+", slot: nullable(SLOT) });
// (the two stores a record's rows come from, by their `src/` trees: `run.mjs --computed`)
const COMPUTED = { base: "t+", head: "t+" };

/** Each kind's form at each position: its header's payload, a row, its closing line's payload, its end's payload. */
export const FORMS = {
  work: {
    header: {
      frame: lit(FRAME),
      out: nullable("t+"),
      area: "t",
      plan: PLANNED,
      shard: SLOT,
      "split?": SHA,
      roots: list("t", 1, 2),
      "baseline?": "t",
      "store?": "t",
      "computed?": COMPUTED,
      "only?": "t",
      units: nullable("n+"),
      "stored?": { units: nullable("n+") },
      timeout: "num",
      memory: "num",
      heapLimit: nullable("num"),
      capabilities: CAPS,
      configuration: {
        sizes: nullable(list(nullable("num"))),
        plan: SHA,
        allowances: list(nullable("num")),
        units: nullable("n+"),
        checks: keyed(null, list("t")),
        // (capped: the runs it leaves to the daily comparison, a row each, `cappedRun`, #7282)
        "daily?": list(
          {
            generator: "t+",
            size: "n+",
            check: oneOf(lit("publication"), lit("stops")),
            sources: "n+",
          },
          1,
        ),
        trees: list(oneOf(COMPARED, { stored: IDENTITY }), 1, 2),
      },
    },
    row: {
      generator: "t",
      source: "t",
      key: SHA,
      runs: list(RUN),
      counts: keyed(COUNTS, "n+"),
      "stalled?": oneOf("t", EITHER),
      "at?": AT,
      "crashed?": such(
        { base: "bool", head: "bool" },
        (c) => c.base || c.head,
        "a crash on neither tree",
      ),
      "nearCap?": list(NEAR, 1),
      "afterBase?": list(AFTER),
      "uncharged?": oneOf("t", ONE, EITHER),
      "retried?": oneOf("t", ONE, EITHER),
      "unanswered?": list(LEFT, 1),
      "answeredBefore?": list("t", 1),
      "file?": "t",
    },
    closing: {
      area: "t",
      generators: "n",
      sources: "n",
      ...Object.fromEntries(COUNTS.map((count) => [count, "n"])),
      "retried?": "n",
      crashed: { base: "n", head: "n" },
      nearCap: { base: "n", head: "n" },
      modes: lit(4),
      units: nullable("n+"),
      timeout: "num",
      memory: "num",
      heapLimit: nullable("num"),
      "nodeOptions?": oneOf({ probe: lit("failed") }, { heapLimit: "num" }),
      capabilities: CAPS,
      node: "t",
      "stored?": "t",
      "verified?": "bool",
      "computed?": COMPUTED,
    },
    end: { rows: "n", digest: SHA, differences: nullable({ rows: "n", digest: SHA }) },
  },
  set: {
    header: {
      frame: lit(FRAME),
      set: "t",
      plan: PLANNED,
      shard: text(new RegExp(`^${SHARD_OF}$`, "u"), "shard i/N"),
      only: nullable(list("t")),
      limit: nullable("num"),
      selection: SHA,
      units: nullable("n+"),
      demands: list(nullable("num")),
      stops: "bool",
      timeout: "num",
      memory: "num",
      trees: tuple(COMPARED, COMPARED),
      cases: nullable(SHA),
      // (the runner and each tree's test helpers, and the base read from an earlier run's record: `base-record.mjs`)
      "run?": { runner: SHA, helpers: tuple("t", "t") },
      "read?": nullable(oneOf({ job: nullable("t"), side: TREE }, { refused: "t" })),
    },
    row: oneOf(
      such(
        { set: "t", name: "t", key: SHA, runs: "n", differing: "n", modes: list(MODE, 1) },
        (row) => new Set(row.modes.map(({ mode }) => mode)).size === row.modes.length,
        "a mode twice",
      ),
      {
        set: "t",
        name: "t",
        key: SHA,
        stalled: "t",
        run: nullable(RUN_AT),
        "work?": "n",
        "allowance?": "n",
      },
      {
        set: "t",
        name: "t",
        key: SHA,
        uncharged: text(/^safety net .+ s$/u, "safety net reached"),
        run: nullable(RUN_AT),
      },
    ),
    closing: {
      set: "t",
      shard: "t",
      // (a run whose selection holds no source refuses before it writes)
      sources: "n+",
      resumed: "n",
      runs: "n",
      differing: "n",
      workOnly: "n",
      unitsMoved: "int",
      unitsUp: "n",
      stalled: "n",
      uncharged: "n",
      units: nullable("n+"),
      timeout: "num",
      seconds: "n",
      node: "t",
      // (whether this run wrote the header too: a resumed record's names the trees of its first run)
      "began?": "bool",
    },
    end: { rows: "n", digest: SHA, differences: "null" },
  },
  aside: {
    header: {
      frame: lit(FRAME),
      cases: nullable(SHA),
      plan: { digest: SHA },
      trees: tuple(COMPARED, COMPARED),
    },
    row: {
      part: "t+",
      place: "t+",
      mode: "t+",
      planEqual: "bool",
      textEqual: "bool",
      asideEqual: "bool",
      checks: tuple(nullable("n"), nullable("n")),
    },
    closing: { rows: "n", agreed: "n" },
    end: { rows: "n", digest: SHA, differences: "null" },
  },
};

/** A line of a work record's `--out` file (`run.mjs`'s `record` and `thrown`), one form each. */
export const SIDE = oneOf(
  { ...SOURCE, stalled: oneOf("t", EITHER), "at?": AT, "afterBase?": list(AFTER) },
  { ...SOURCE, uncharged: oneOf("t", ONE, EITHER) },
  {
    ...SOURCE,
    "mode?": "t",
    "check?": "t",
    "prefix?": PREFIX,
    thrown: oneOf(EITHER, { runner: "t" }),
  },
  {
    ...SOURCE,
    mode: "t",
    check: "t",
    "prefix?": PREFIX,
    unanswered: { "base?": "n", head: "n" },
    by: BY,
  },
  {
    ...SOURCE,
    mode: "t",
    check: "t",
    "prefix?": PREFIX,
    base: H16,
    head: H16,
    "refused?": { base: nullable("t"), head: nullable("t") },
    "part?": oneOf("n", lit("route")),
    "parts?": tuple("n", "n"),
    "unanswered?": { base: "n", head: "n" },
    "by?": BY,
    "stops?": oneOf(
      { unavailable: "t" },
      { listsEqual: lit(true) },
      { added: list(STOP), removed: list(STOP), moved: list(STOP) },
    ),
  },
  { ...SOURCE, uncompared: list("t", 1) },
  { ...SOURCE, nearCap: list(NEAR, 1), heapLimit: nullable("num") },
);

const PART = {
  part: "t+",
  comparison: "object",
  trees: { base: "object", head: "object" },
  places: list("t+"),
  "leftOut?": list({ generator: "t+", name: "t+", why: "t+" }),
  assignment: oneOf(
    { by: lit("index"), shards: "n+" },
    { by: lit("plan"), shards: "n+" },
    { by: lit("costs"), costs: SHA, shards: "n+" },
    { by: lit("items") },
  ),
  slots: list({ slot: SLOT, places: list("n") }),
  scope: nullable({ maxSize: "n+", "capped?": lit(true) }),
};
export const REPLAY_PLAN = {
  plan: lit(1),
  parts: such(
    list(
      such(
        PART,
        (part) => part.slots.every(({ places }) => places.every((at) => at < part.places.length)),
        "a slot holds a place the part does not",
      ),
    ),
    (parts) => new Set(parts.map(({ part }) => part)).size === parts.length,
    "a part twice",
  ),
};

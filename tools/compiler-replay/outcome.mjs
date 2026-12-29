// The comparison rule of the evidence report (#2796): what one tree's run in one mode is observed as, one total rule
// over every pair of observations (`operationOf`), its one interpreter, and the one reducer from a source's cells to the
// source. The comparison design accepted for #2811 (2026-11-14) is its source; nothing here reads a record.
//
// A run's facts, per source, mode and tree (`records.mjs` reads a record into them):
//   stopped     the limit a ledger stopped at first, a limit's name; null where none did; undefined before #2796
//   refusal     a candidate-route refusal's kind, "limit" or "slice" (`CandidateOutsideSlice.limit`); else null
//   place       an ordinary throw's class and place (`throwPlace`: never its message or line); else null
//   analysed    whether the compile reached the checker; undefined before #2796
//   result      whether a result came out: a plan, or the analysis's answers
//
// The closed kinds a run is observed as (`observe`), checked in this order: a value outside its fact's domain, or a
// combination no runner writes (a throw and a refusal; a result after either; no analysis with a stop, a refusal or a
// result), is X, never the nearest kind; a missing fact (a record from before #2796) U; then T, R, S, B, N, P, D. A
// source's record, not a tree's run, gives I, G, H and F (`assembled`):
//   P completed with a result      D completed without one       N no analysis (compile errors before the checker)
//   S refused by the route         R refused at the limit         B stopped at a limit, no refusal, output returned
//   T threw                        U facts missing (before #2796)  I its record says the infrastructure failed it
//   G not received                 H received twice               F foreign to its shard          X malformed
//
// `operationOf` names one operation for every pair (base kind, head kind); no pair is without one, and none defaults to
// equal. Each operation (`OPERATIONS`) is applied alike to a set compile, a package's analysis, a package's compile as a
// creator gets it and a package's research route, its role choosing only what a matched outcome leaves to compare, the
// first three alike but for a throw:
//   V   the results' recorded parts (`apart`, `apartAt`): equal, or differs at that part, a work part (`WORK`) only
//       where every other part is equal
//   IS  the limit a ledger stopped at first, else moved; then a set compile or analysis as V, a route excluded
//   IR  as IS, for a refusal at the limit                     IB  as IS, for a stop without refusal; a route as V too
//   IT  the throw's place, else moved; then a set compile or analysis equal (its partial output never compared, #2801,
//       and listed), a creator's compile as V (what the error says is an answer), a route excluded
//   M   moved, by the ordered pair of kinds                   Q   uncompared: no comparison is justified
//   X   malformed
// A route excluded is one of three, each listed: a matched slice refusal, a matched limit refusal, a matched throw
// (the accepted research-route exclusions); nothing else leaves a result uncompared but as unavailable.
//
// A source from its cells (`compareSource`): each mode's cell, and those of a package's other runs beside it, evaluated
// alike and apart; every cell's event kept (no class, sibling throw, move or difference cancels another). Each tree's
// class is the first, in the order incomplete, uncompared, threw, limit, slice, no analysis, completed, of its modes'
// kinds' classes, another run's unavailable or malformed facts among them; no mode at all is uncompared.

/** The classes a source falls in on one tree, in the order the report prints them, each with its words. */
export const CLASSES = [
  "completed",
  "unanalysed",
  "slice",
  "limit",
  "threw",
  "incomplete",
  "uncompared",
];
export const CLASS = {
  completed: { name: "completed" },
  unanalysed: {
    name: "no analysis (compile errors before the checker)",
    compared: "their diagnostics, and that no plan comes out",
  },
  slice: {
    name: "refused by the route (outside its slice)",
    compared:
      "a set compile or an analysis on the refusal and the work charged before it, a research route excluded and listed",
  },
  limit: { name: "stopped or refused at the limit" },
  threw: {
    name: "threw",
    compared: "by the throw's class and place; what came before it is not compared",
  },
  incomplete: { name: "incomplete" },
  uncompared: { name: "uncompared" },
};
const PRECEDENCE = ["incomplete", "uncompared", "threw", "limit", "slice", "unanalysed"];

/** The closed kinds, each with how a move names it, the source class it counts toward and its identity's fact. */
export const KIND = {
  P: { name: "completed with a result", class: "completed" },
  D: { name: "completed without a result", class: "completed" },
  N: { name: "no analysis", class: "unanalysed" },
  S: { name: "refused by the route", class: "slice", identity: "stopped" },
  R: { name: "refused at the limit", class: "limit", identity: "stopped" },
  B: { name: "stopped at the limit", class: "limit", identity: "stopped" },
  T: { name: "threw", class: "threw", identity: "place" },
  U: { name: "facts missing (a record from before #2796)", class: "uncompared" },
  I: { name: "failed (its record says the infrastructure failed it)", class: "incomplete" },
  G: { name: "not received", class: "uncompared" },
  H: { name: "received twice", class: "uncompared" },
  F: { name: "foreign to its shard", class: "uncompared" },
  X: { name: "malformed", class: "uncompared" },
};
export const KINDS = Object.keys(KIND);

/** The roles a cell is evaluated in, each with its recorded parts; `apartAt` names a result part before a work part. */
export const ROLES = {
  set: ["plan", "error", "diagnostics", "trace", "questions"],
  analysis: [
    "error",
    "answers",
    "diagnostics",
    "checks",
    "checked",
    "codes",
    "stopped",
    "counts",
    "trace",
    "questions",
  ],
  // (`text`, the hash of an error's or a refusal's: another sentence at one gate is another answer; `refused`, of the
  // refusal that errors are told in place of; `analysed`, whether the checker was reached)
  compile: [
    "error",
    "text",
    "refused",
    "analysed",
    "plan",
    "diagnostics",
    "checked",
    "facts",
    "codes",
    "trace",
    "questions",
  ],
  route: [
    "error",
    "outside",
    "plan",
    "diagnostics",
    "checked",
    "facts",
    "codes",
    "stopped",
    "trace",
    "questions",
  ],
};

/** The recorded parts that are work figures: the charge trace and the ledger's counters (`packages.mjs`). */
export const WORK = new Set(["counts", "trace"]);

/**
 * The part `role`'s runs are apart at: the first of its parts `differs` holds, a work part only where no other is. The
 * questions asked are each role's last part, so runs apart at them have every other result part equal.
 */
export const apartAt = (role, differs) =>
  ROLES[role].find((part) => !WORK.has(part) && differs(part)) ??
  ROLES[role].find((part) => WORK.has(part) && differs(part)) ??
  null;

/** The operation of a compared kind matched with itself; a compared kind matched with another one moved (M). */
const SAME = { P: "V", D: "V", N: "V", S: "IS", R: "IR", B: "IB", T: "IT" };
/** Each operation: the move a differing identity is, and what a match leaves: by role, `primary` for each not named. */
const OPERATIONS = {
  V: { primary: "payload", route: "payload" },
  IS: { move: "slice-stop", primary: "payload", route: "matched-route-slice-refusal" },
  IR: { move: "refusal-limit", primary: "payload", route: "matched-route-limit-refusal" },
  IB: { move: "stop-limit", primary: "payload", route: "payload" },
  IT: {
    move: "throw-place",
    primary: "matched-primary-throw",
    compile: "payload",
    route: "matched-route-throw",
  },
  M: { action: "moved" },
  Q: { action: "uncompared" },
  X: { action: "malformed" },
};
/** The three accepted research-route exclusions, each a route result left uncompared and listed. */
export const EXCLUSIONS = {
  "matched-route-slice-refusal": "refused by the route alike",
  "matched-route-limit-refusal": "refused at the limit alike",
  "matched-route-throw": "threw alike",
};

/**
 * The operation for `base` and `head` kinds, or undefined where one is no kind: malformed (X) where either is X, then
 * uncompared (Q) where either is no compared kind (`SAME`), then `SAME`'s where they match, else moved (M).
 */
export const operationOf = (base, head) => {
  if (!KINDS.includes(base) || !KINDS.includes(head)) return undefined;
  if (base === "X" || head === "X") return "X";
  if (!Object.hasOwn(SAME, base) || !Object.hasOwn(SAME, head)) return "Q";
  return base === head ? SAME[base] : "M";
};

const named = (v) => v === null || (typeof v === "string" && v !== "");
const FACTS = ["stopped", "refusal", "place", "analysed", "result"];

/**
 * A run's facts observed as its kind (the header's order): `{ kind, stopped, place }`, the kind X where a fact lies
 * outside its domain or the combination is one no runner writes, never the nearest kind, with its `facts` named.
 */
export function observe(facts) {
  if (facts === null || typeof facts !== "object")
    return { kind: "X", stopped: null, place: null, facts: "no facts" };
  const { stopped, refusal, place, analysed, result } = facts;
  const at = (kind) => ({
    kind,
    stopped: named(stopped) ? stopped : null,
    place: named(place) ? place : null,
    ...(kind === "X"
      ? { facts: FACTS.map((fact) => `${fact} ${JSON.stringify(facts[fact])}`).join(", ") }
      : {}),
  });
  const valid =
    (stopped === undefined || named(stopped)) &&
    (refusal === null || refusal === "limit" || refusal === "slice") &&
    named(place) &&
    (analysed === undefined || typeof analysed === "boolean") &&
    typeof result === "boolean";
  if (!valid) return at("X");
  if (place !== null && refusal !== null) return at("X");
  if ((place !== null || refusal !== null) && result) return at("X");
  if (analysed === false && ((stopped ?? null) !== null || refusal !== null || result))
    return at("X");
  if (stopped === undefined || analysed === undefined) return at("U");
  if (place !== null) return at("T");
  if (refusal === "limit") return at("R");
  if (refusal === "slice") return at("S");
  if (stopped !== null) return at("B");
  if (analysed === false) return at("N");
  return at(result ? "P" : "D");
}

/** A structural observation of one tree, kind I, G, H or F (`assembled`). */
export const structural = (kind) => ({ kind, stopped: null, place: null });

/**
 * One cell: `role`'s two observations in one mode, with the first recorded part their results differ in (`apart`), by
 * `operationOf`: `{ verdict, op, base, head, move?, part?, exclusion?, note?, policy? }`, `verdict` equal, differs,
 * moved, uncompared or malformed; an exclusion is one of `EXCLUSIONS`. An unknown role, kind or operation, or an
 * `apart` not among the role's parts, is malformed: nothing unknown is equal.
 */
export function compareCell(role, base, head, apart) {
  const op = Object.hasOwn(ROLES, role) ? operationOf(base?.kind, head?.kind) : undefined;
  const cell = { op, base: base?.kind, head: head?.kind };
  const operation = OPERATIONS[op];
  if (operation === undefined)
    return { ...cell, verdict: "malformed", policy: `no operation for ${role}` };
  if (operation.action === "moved")
    return { ...cell, verdict: "moved", move: `${base.kind}→${head.kind}` };
  if (operation.action === "uncompared") return { ...cell, verdict: "uncompared" };
  if (operation.action === "malformed") return { ...cell, verdict: "malformed" };
  const field = KIND[base.kind].identity;
  if (field !== undefined && base[field] !== head[field])
    return { ...cell, verdict: "moved", move: operation.move };
  const left = operation[role] ?? operation.primary;
  if (left === "matched-primary-throw") return { ...cell, verdict: "equal", note: left };
  if (EXCLUSIONS[left] !== undefined) return { ...cell, verdict: "uncompared", exclusion: left };
  if (apart === null) return { ...cell, verdict: "equal" };
  if (!ROLES[role].includes(apart))
    return { ...cell, verdict: "malformed", policy: `no recorded part ${JSON.stringify(apart)}` };
  return { ...cell, verdict: "differs", part: apart };
}

/** How an observation is named: its kind, and its identity where it has one, or a malformed run's facts. */
export function observationText(o) {
  const field = KIND[o?.kind]?.identity;
  const detail =
    o?.facts !== undefined
      ? ` (${o.facts})`
      : field === undefined || o[field] === null
        ? ""
        : ` ${o[field]}`;
  return `${KIND[o?.kind]?.name ?? `kind ${JSON.stringify(o?.kind)}`}${detail}`;
}

/**
 * A source from its modes (`[{ mode, base, head, apart, fields?, beside? }]`, each of `beside` by its role `{ base, head,
 * apart, fields? }`, each `base` and `head` an observation), its modes' cells in `role` (`set` or `analysis`) and those
 * beside them in theirs: `{ base, head, cells }`, each tree's class by the header's order, and every cell `{ mode,
 * role, observed, fields, ... }`, `fields` every field apart (`records.mjs`), which no verdict reads.
 */
export function compareSource(role, modes) {
  const cellOf = (mode, as, { base, head, apart, fields }) => ({
    mode,
    role: as,
    observed: [base, head],
    ...(fields === undefined ? {} : { fields }),
    ...compareCell(as, base, head, apart),
  });
  const cells = modes.flatMap((m) => [
    cellOf(m.mode, role, m),
    ...Object.entries(m.beside ?? {}).map(([as, run]) => cellOf(m.mode, as, run)),
  ]);
  const classOf = (at) => {
    const classes = modes.flatMap((m) => [
      KIND[[m.base, m.head][at]?.kind]?.class ?? "uncompared",
      ...Object.values(m.beside ?? {})
        .map((run) => KIND[[run.base, run.head][at]?.kind]?.class ?? "uncompared")
        .filter((c) => c === "uncompared"),
    ]);
    if (classes.length === 0) return "uncompared";
    return PRECEDENCE.find((c) => classes.includes(c)) ?? "completed";
  };
  return { base: classOf(0), head: classOf(1), cells };
}

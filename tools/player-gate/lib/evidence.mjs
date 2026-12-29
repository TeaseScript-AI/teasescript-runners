// How the kit reads the probe's records. A value that may truly be absent (a frame not yet drawn, a reply not yet
// arrived) is read with `nullable`, by name; `span` is the derivations' interval: both ends present and in order, else
// it throws. Through `strictRecord`, a read of any other missing value (`undefined` or `null`) throws `MissingEvidence`
// and a write a `TypeError`: `keepOutcome` reads its whole record so, the others what `nullable` hands them.
// `drive.mjs` writes such an error into the sample's row, which then counts as failed.

/** A required value a record does not hold. */
export class MissingEvidence extends Error {
  constructor(field) {
    super(`missing evidence: ${field}`);
    this.name = "MissingEvidence";
    this.field = field;
  }
}

/** An interval whose end lies before its start. */
export class ReversedInterval extends Error {
  constructor(what, from, to) {
    super(`reversed interval: ${what} runs from ${from} to ${to}`);
    this.name = "ReversedInterval";
  }
}

const RAW = Symbol("raw record");
const PATH = Symbol("record path");

/** A value read from a record: wrapped the same way, or `MissingEvidence` when it is `undefined` or `null`. */
function strictValue(found, field) {
  if (found === undefined || found === null) throw new MissingEvidence(field);
  return strictRecord(found, field);
}

/** A trap that refuses a change of the record at `path`: the derivations read evidence, they never write it. */
const refuse = (path) => () => {
  throw new TypeError(`the evidence at ${path} is read-only`);
};

/**
 * `value` read strictly: each property read (a descriptor's `value` too) returns the value wrapped
 * alike, or throws `MissingEvidence` with the field's path when it is `undefined` or `null`; keys,
 * `in` and prototype are the record's. Functions pass through (`records.find(…)` hands its
 * callback wrapped elements); any write or definition throws; a primitive comes back as it is.
 */
export function strictRecord(value, path = "record") {
  if (value === null || typeof value !== "object" || value[RAW] !== undefined) return value;
  return new Proxy(value, {
    get(target, key) {
      if (key === RAW) return target;
      if (key === PATH) return path;
      const found = target[key];
      if (typeof key === "symbol" || typeof found === "function") return found;
      return strictValue(found, `${path}.${String(key)}`);
    },
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      if (
        descriptor === undefined ||
        typeof key === "symbol" ||
        !("value" in descriptor) ||
        typeof descriptor.value === "function"
      )
        return descriptor;
      return { ...descriptor, value: strictValue(descriptor.value, `${path}.${String(key)}`) };
    },
    set: refuse(path),
    defineProperty: refuse(path),
    deleteProperty: refuse(path),
    setPrototypeOf: refuse(path),
    preventExtensions: refuse(path),
  });
}

/**
 * The fields that may truly be absent, each with why; `nullable` reads no other. A classification or a required field is
 * never on it, so a missing one cannot pass as an absence.
 */
export const NULLABLE = Object.freeze({
  frame: "a record's animation-frame callback has not run yet",
  shownFrame: "a row not yet drawn with a positive opacity",
  start: "no start button is shown",
  composer: "the page shows no composer",
  control: "no foreground controls root is shown",
  ready: "the engine Worker has not posted its ready",
  end: "a transaction still open, or a turn the driver saw settle",
  outcome: "a transaction still open",
  scope: "a put whose stored record names no scope",
  observedMs: "a plans put carries no scene time",
  id: "a bridge message outside a request (the Worker's ready)",
  op: "a bridge message outside a request",
  longTasks: "a browser that does not report long tasks",
  longTasksUnavailable: "a browser that reports long tasks gives no reason",
  storedMs: "the store held no snapshot",
});

/**
 * `record[key]` when it may truly be absent, `key` one of `NULLABLE`'s: `null` for `undefined` or `null`, else the value
 * read strictly. `record` may be a plain one. Another key throws.
 */
export function nullable(record, key) {
  if (!Object.hasOwn(NULLABLE, key))
    throw new Error(`'${String(key)}' is no field that may be absent (NULLABLE)`);
  const raw = record[RAW] ?? record;
  const found = raw[key];
  if (found === undefined || found === null) return null;
  return strictRecord(found, `${record[PATH] ?? "record"}.${String(key)}`);
}

/**
 * The time from `from` to `to`, the only subtraction over timestamps the derivations make: both must be finite numbers
 * (`MissingEvidence` otherwise) and `from <= to` (`ReversedInterval` otherwise). `what` names the interval.
 */
export function span(from, to, what = "an interval") {
  if (!Number.isFinite(from)) throw new MissingEvidence(`${what}: its start`);
  if (!Number.isFinite(to)) throw new MissingEvidence(`${what}: its end`);
  if (from > to) throw new ReversedInterval(what, from, to);
  return to - from;
}

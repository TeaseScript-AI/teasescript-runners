import { isFrozenTemporalContext } from "../../temporal.js";

/** JSON-safe engine data: the shape of runtime state and of everything an operation returns. */
type PlainValue = string | number | boolean | null | undefined | PlainValue[] | PlainRecord;
type PlainRecord = { [key: string]: PlainValue };

/**
 * Copies JSON-safe engine data without recursion, keeping each record's property order, in work proportional to the
 * data. `publish` freezes every copy; `fork` makes a state copy for another session, which shares the deeply frozen
 * temporal contexts; `export` makes a copy that shares nothing. An object that is neither an array nor a record whose
 * prototype is `Object.prototype` or null, such as a native value's `NativeObject`, is refused (`plainRecordCopy`).
 */
export function copyPlainData<T>(value: T, use: "publish" | "fork" | "export"): T {
  return walkPlainData(value, use, null);
}

/**
 * Publishes an operation's result like `copyPlainData(value, "publish")`, except for the objects that `reuse` names:
 * one mapped to an object is published as that object, which must be deeply frozen, and one mapped to `null` is copied
 * once, so that a record the result reaches twice stays one record.
 */
export function publishResult<T>(value: T, reuse: Map<object, object | null> | null): T {
  return walkPlainData(value, "publish", reuse);
}

/** `copyPlainData`'s walk, with `publishResult`'s `reuse` read only where it is given. */
function walkPlainData<T>(
  value: T,
  use: "publish" | "fork" | "export",
  reuse: Map<object, object | null> | null,
): T {
  const publish = use === "publish";
  const work: Array<readonly [PlainValue[], PlainValue[]] | readonly [PlainRecord, PlainRecord]> =
    [];
  const enter = (nested: PlainValue): PlainValue => {
    if (typeof nested !== "object" || nested === null) return nested;
    if (use === "fork" && isFrozenTemporalContext(nested)) return nested;
    const reused = reuse === null ? undefined : reuse.get(nested);
    if (reused !== undefined && reused !== null) {
      // EVIDENCE: invariant: a reused object is deeply frozen output or this publication's copy of plain data.
      return reused as PlainValue;
    }
    if (Array.isArray(nested)) {
      const copy = new Array<PlainValue>(nested.length);
      if (reused === null) reuse?.set(nested, copy);
      work.push([nested, copy]);
      return copy;
    }
    const copy = plainRecordCopy(nested);
    if (reused === null) reuse?.set(nested, copy);
    work.push([nested, copy]);
    return copy;
  };
  // EVIDENCE: invariant: engine state and operation output are JSON-safe plain data.
  const root = enter(value as PlainValue);
  for (let step = work.pop(); step !== undefined; step = work.pop()) {
    if (Array.isArray(step[0]) && Array.isArray(step[1])) {
      const [source, copy] = step;
      for (let index = 0; index < source.length; index += 1) copy[index] = enter(source[index]);
    } else if (!Array.isArray(step[0]) && !Array.isArray(step[1])) {
      const [source, copy] = step;
      for (const key of Object.keys(source)) copy[key] = enter(source[key]);
    }
    if (publish) Object.freeze(step[1]);
  }
  // EVIDENCE: invariant: the copy has the same JSON-safe structure as `value`.
  return root as T;
}

/**
 * An empty record to copy `record` into, with its prototype. Any other object, such as a class instance, would lose its
 * class state when copied as plain data, so it is refused.
 */
function plainRecordCopy(record: PlainRecord): PlainRecord {
  const prototype = Reflect.getPrototypeOf(record);
  if (prototype === null) return Object.create(null);
  if (prototype === Object.prototype) return {};
  throw new TypeError("Engine data to copy holds an object that is not plain data.");
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

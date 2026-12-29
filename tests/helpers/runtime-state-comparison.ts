import { createHash } from "node:crypto";

import type { SerializableRuntimeValue } from "../../src/index.js";

/*
 * Depth-safe comparison, writing and building of runtime data for the tests that compare saved or played state.
 * Nothing here recurses, calls `assert.deepEqual`, or stringifies a nested value natively, so a 10,000-level value is
 * never the test's own failure.
 */

/** Where in a value a mismatch is: property names and array indices from the top. */
export type StructurePath = readonly (string | number)[];

/** One difference: its path, and a bounded rendering of each side. */
export interface StructureMismatch {
  readonly path: StructurePath;
  readonly oracle: string;
  readonly candidate: string;
}

export interface StructureComparison {
  readonly equal: boolean;
  /** The first `limit` mismatches, depth first, in key and index order. */
  readonly mismatches: readonly StructureMismatch[];
  /** Whether the walk stopped at `limit` with more of the values unvisited. */
  readonly truncated: boolean;
}

/** A value outside plain data, which neither comparison nor writing accepts. */
class NotPlainData extends Error {
  public constructor(
    readonly path: StructurePath,
    detail: string,
  ) {
    super(`${renderPath(path)} is not plain data: ${detail}.`);
    this.name = "NotPlainData";
  }
}

const SCALAR_CHARACTERS = 80;

/** A path as text, such as `$.frames[0].scopes[2]`. */
export function renderPath(path: StructurePath): string {
  let text = "$";
  for (const segment of path) text += typeof segment === "number" ? `[${segment}]` : `.${segment}`;
  return text;
}

/** A bounded description of a value: its kind with its length or key count, or at most 80 characters of a scalar. */
function renderValue(value: unknown): string {
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value !== null && typeof value === "object") return `object(${Object.keys(value).length})`;
  let text: string;
  if (typeof value === "string") text = JSON.stringify(value);
  else if (Object.is(value, -0)) text = "-0";
  else text = String(value);
  return text.length > SCALAR_CHARACTERS ? `${text.slice(0, SCALAR_CHARACTERS)}…` : text;
}

/** A path as a linked list, so that a deep walk does not copy its path at every level. */
interface PathNode {
  readonly parent: PathNode | null;
  readonly segment: string | number;
}

function pathOf(node: PathNode | null): StructurePath {
  const path: (string | number)[] = [];
  for (let at = node; at !== null; at = at.parent) path.push(at.segment);
  return path.reverse();
}

/** Whether an object, an array or a plain object, has the prototype of plain data. */
function isPlainObject(value: Readonly<Record<string, unknown>> | readonly unknown[]): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The kind of `value` as plain data, or throws `NotPlainData`. */
function kindOf(value: unknown, at: PathNode | null): "array" | "object" | "scalar" {
  if (Array.isArray(value)) return "array";
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint")
      throw new NotPlainData(pathOf(at), typeof value);
    return "scalar";
  }
  // EVIDENCE: validation: `value` is a non-null object that is not an array.
  if (!isPlainObject(value as Readonly<Record<string, unknown>>))
    throw new NotPlainData(pathOf(at), "an object with a prototype");
  return "object";
}

/**
 * Scalars compare by `Object.is`, arrays by length and position, plain objects in `Object.keys` order, which is part
 * of the runtime's canonical output; a reached non-plain value throws. The walk stops at the mismatch limit (10 by
 * default), which must be a positive safe integer.
 */
export function compareStructures(
  oracle: unknown,
  candidate: unknown,
  options: { readonly limit?: number } = {},
): StructureComparison {
  const limit = mismatchLimit(options.limit);
  const mismatches: StructureMismatch[] = [];
  interface Work {
    readonly oracle: unknown;
    readonly candidate: unknown;
    readonly at: PathNode | null;
  }
  const work: Work[] = [{ oracle, candidate, at: null }];
  const mismatch = (item: Work, left: unknown, right: unknown) =>
    mismatches.push({
      path: pathOf(item.at),
      oracle: renderValue(left),
      candidate: renderValue(right),
    });
  while (work.length > 0) {
    if (mismatches.length >= limit) return { equal: false, mismatches, truncated: true };
    const item = work.pop()!;
    const left = item.oracle;
    const right = item.candidate;
    const leftKind = kindOf(left, item.at);
    const rightKind = kindOf(right, item.at);
    if (leftKind !== rightKind) {
      mismatch(item, left, right);
      continue;
    }
    if (leftKind === "scalar") {
      if (!Object.is(left, right)) mismatch(item, left, right);
      continue;
    }
    // EVIDENCE: validation: `kindOf` classified both sides as arrays or as plain objects.
    const leftObject = left as Readonly<Record<string, unknown>>;
    // EVIDENCE: validation: as above, for the candidate side.
    const rightObject = right as Readonly<Record<string, unknown>>;
    // An array by its length and every position, holes read as `undefined`; an object by its own keys.
    const keysOf = (value: unknown, record: Readonly<Record<string, unknown>>) =>
      Array.isArray(value)
        ? Array.from({ length: value.length }, (_, index) => String(index))
        : Object.keys(record);
    const leftKeys = keysOf(left, leftObject);
    const rightKeys = keysOf(right, rightObject);
    if (leftKind === "array") {
      if (leftKeys.length !== rightKeys.length) mismatch(item, left, right);
    } else if (
      leftKeys.length !== rightKeys.length ||
      leftKeys.some((key, index) => key !== rightKeys[index])
    ) {
      mismatch(item, left, right);
      continue;
    }
    const shared = Math.min(leftKeys.length, rightKeys.length);
    // Pushed last to first, so the walk visits keys and indices in order.
    for (let index = shared - 1; index >= 0; index -= 1) {
      const key = leftKeys[index]!;
      const segment = leftKind === "array" ? index : key;
      work.push({
        oracle: leftObject[key],
        candidate: rightObject[key],
        at: { parent: item.at, segment },
      });
    }
  }
  return { equal: mismatches.length === 0, mismatches, truncated: false };
}

/** The most mismatches a comparison reports: `limit` when it is a positive safe integer, 10 when it is absent. */
function mismatchLimit(limit: number | undefined): number {
  if (limit === undefined) return 10;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError(`A mismatch limit is a positive safe integer, not ${String(limit)}`);
  return limit;
}

/** `canonicalText` could not write a value. */
class SerializerFailure extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SerializerFailure";
  }
}

/**
 * Plain data as JSON text, written iteratively. Unlike `JSON.stringify`, negative zero is written `-0`, which
 * `JSON.parse` reads back as `-0`, so a signed-zero difference never hashes equal. `sortKeys` writes object keys in
 * code-unit order; `undefined` is left out of an object and `null` in an array, as in JSON. Throws `SerializerFailure`
 * for a cycle, a non-finite number, or a value outside plain data.
 */
export function canonicalText(
  value: unknown,
  options: { readonly sortKeys?: boolean } = {},
): string {
  try {
    return writeCanonical(value, options.sortKeys === true);
  } catch (error) {
    if (error instanceof SerializerFailure) throw error;
    throw new SerializerFailure(`canonicalText failed: ${String(error)}`, { cause: error });
  }
}

function writeCanonical(value: unknown, sortKeys: boolean): string {
  const parts: string[] = [];
  interface Frame {
    readonly value: object;
    /** An array's elements, or `null` for an object. */
    readonly items: readonly unknown[] | null;
    readonly record: Readonly<Record<string, unknown>>;
    readonly keys: readonly string[];
    index: number;
    wrote: boolean;
  }
  const stack: Frame[] = [];
  const open = new Set<object>();
  /** Writes a scalar, or opens a frame for a container. Returns whether something was written. */
  const enter = (item: unknown): boolean => {
    if (item === null) parts.push("null");
    else if (typeof item === "boolean") parts.push(item ? "true" : "false");
    else if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new SerializerFailure(`${item} is not a JSON number.`);
      parts.push(Object.is(item, -0) ? "-0" : String(item));
    } else if (typeof item === "string") parts.push(JSON.stringify(item));
    else if (typeof item === "object") {
      if (open.has(item)) throw new SerializerFailure("The value is cyclic.");
      const array = Array.isArray(item);
      // EVIDENCE: validation: `item` is a non-null object, read only by its own enumerable keys.
      const record = item as Readonly<Record<string, unknown>>;
      if (!array && !isPlainObject(record))
        throw new SerializerFailure("An object with a prototype is not plain data.");
      const keys = array ? [] : Object.keys(record);
      if (sortKeys) keys.sort();
      open.add(item);
      parts.push(array ? "[" : "{");
      stack.push({
        value: item,
        items: Array.isArray(item) ? item : null,
        record,
        keys,
        index: 0,
        wrote: false,
      });
    } else throw new SerializerFailure(`A ${typeof item} is not plain data.`);
    return true;
  };
  enter(value);
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    const items = frame.items;
    if (items !== null) {
      if (frame.index < items.length) {
        if (frame.index > 0) parts.push(",");
        const item = items[frame.index];
        frame.index += 1;
        enter(item === undefined ? null : item);
        continue;
      }
    } else if (frame.index < frame.keys.length) {
      const key = frame.keys[frame.index]!;
      frame.index += 1;
      const item = frame.record[key];
      if (item === undefined) continue;
      if (frame.wrote) parts.push(",");
      frame.wrote = true;
      parts.push(JSON.stringify(key), ":");
      enter(item);
      continue;
    }
    parts.push(items !== null ? "]" : "}");
    open.delete(frame.value);
    stack.pop();
  }
  return parts.join("");
}

/** The SHA-256 of `canonicalText(value)`. */
export function canonicalDigest(value: unknown): string {
  return createHash("sha256").update(canonicalText(value)).digest("hex");
}

/*
 * Deep runtime values, built iteratively, for the depth witnesses.
 */

/** `depth` lists, each holding the next, around `leaf`. */
export function deepList(
  depth: number,
  leaf: SerializableRuntimeValue = 0,
): SerializableRuntimeValue {
  let value = leaf;
  for (let level = 0; level < depth; level += 1) value = { kind: "list", items: [value] };
  return value;
}

/**
 * `depth` sets, each holding the next and an integer of its own level counted from 1, around `leaf`: with the default
 * leaf every set's two members differ, so the value is valid.
 */
export function deepSetChain(
  depth: number,
  leaf: SerializableRuntimeValue = 0,
): SerializableRuntimeValue {
  let value = leaf;
  for (let level = 0; level < depth; level += 1) value = { kind: "set", items: [level + 1, value] };
  return value;
}

/** `depth` levels cycling through list, object, dict and set, around `leaf`. */
export function mixedNest(
  depth: number,
  leaf: SerializableRuntimeValue = 0,
): SerializableRuntimeValue {
  let value = leaf;
  for (let level = 0; level < depth; level += 1) {
    switch (level % 4) {
      case 0:
        value = { kind: "list", items: [value] };
        break;
      case 1:
        value = { kind: "object", properties: [{ name: "inner", value }] };
        break;
      case 2:
        value = { kind: "dict", entries: [{ key: "inner", value }] };
        break;
      default:
        value = { kind: "set", items: [value] };
    }
  }
  return value;
}

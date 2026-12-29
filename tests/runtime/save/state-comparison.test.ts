import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  canonicalDigest,
  canonicalText,
  compareStructures,
  deepList,
  mixedNest,
} from "../../helpers/runtime-state-comparison.js";

// The comparison and writing that the save and comparison tests use to find a difference at its path, on plain
// records holding 10,000-level values.

const DEPTH = 10_000;

/** A record holding `value` as a snapshot holds a host global, and its copy as `canonicalText` writes it. */
function recordAndCopy(value: SerializableRuntimeValue) {
  const record = { globals: [{ name: "hostValue", value }] };
  const text = canonicalText(record);
  // EVIDENCE: validation: `canonicalText` writes JSON, which `JSON.parse` reads back as plain data.
  const copy = JSON.parse(text) as typeof record;
  return { record, text, copy };
}

test("a changed leaf 10,000 lists deep is the one mismatch, at its path, and writing leaves the original as it was", () => {
  const { record, text, copy } = recordAndCopy(deepList(DEPTH));
  const path: (string | number)[] = ["globals", 0, "value"];
  let at = copy.globals[0]!.value;
  for (let level = 0; level < DEPTH; level += 1) {
    path.push("items", 0);
    // EVIDENCE: validation: `deepList` builds a list of one item at every level.
    const items = (at as { items: SerializableRuntimeValue[] }).items;
    if (level === DEPTH - 1) items[0] = 1;
    else at = items[0]!;
  }
  const comparison = compareStructures(record, copy);
  assert.equal(comparison.mismatches.length, 1);
  assert.deepEqual(comparison.mismatches[0], { path, oracle: "0", candidate: "1" });
  assert.equal(canonicalText(record), text);
});

test("a changed leaf inside the innermost of 2,500 nested sets is the one mismatch, at its path", () => {
  const { record, copy } = recordAndCopy(mixedNest(DEPTH));
  const path: (string | number)[] = ["globals", 0, "value"];
  let at = copy.globals[0]!.value;
  let replace = (_value: SerializableRuntimeValue): void => {};
  let sets = 0;
  // `mixedNest` holds one part at every level: a list's or set's item, an object's or dict's value.
  while (typeof at === "object" && at !== null) {
    const node = at;
    if (node.kind === "list" || node.kind === "set") {
      if (node.kind === "set") sets += 1;
      path.push("items", 0);
      replace = (value) => {
        node.items[0] = value;
      };
      at = node.items[0]!;
    } else if (node.kind === "object" || node.kind === "dict") {
      const part = node.kind === "object" ? node.properties[0]! : node.entries[0]!;
      path.push(node.kind === "object" ? "properties" : "entries", 0, "value");
      replace = (value) => {
        part.value = value;
      };
      at = part.value;
    } else break;
  }
  assert.equal(sets, DEPTH / 4);
  replace(1);
  const comparison = compareStructures(record, copy);
  assert.equal(comparison.mismatches.length, 1);
  assert.deepEqual(comparison.mismatches[0], { path, oracle: "0", candidate: "1" });
});

test("writing keeps key order and every occurrence; a reordering or another array length is a mismatch", () => {
  const ordered = { z: [1, 2, 1], a: 2 };
  assert.ok(compareStructures(ordered, JSON.parse(canonicalText(ordered))).equal);
  const reordered = compareStructures(ordered, { a: 2, z: ordered.z });
  assert.deepEqual(
    reordered.mismatches.map((item) => item.path),
    [[]],
  );
  assert.ok(!compareStructures(new Array(1), new Array(2)).equal);
});

test("negative zero survives writing and hashing, where native JSON loses it", () => {
  assert.equal(JSON.stringify(-0), "0");
  assert.notEqual(canonicalDigest(0), canonicalDigest(-0));
  assert.ok(Object.is(JSON.parse(canonicalText(-0)), -0));
});

test("a mismatch limit is a positive safe integer that bounds only what a difference reports; any other is refused", () => {
  // The admitted limits, each with the mismatches a comparison of twelve differing values reports under it.
  const admitted: [label: string, limit: number | undefined, reported: number][] = [
    ["absent, so 10", undefined, 10],
    ["one", 1, 1],
    ["the largest safe integer", Number.MAX_SAFE_INTEGER, 12],
  ];
  const twelve = Array.from({ length: 12 }, (_, index) => index);
  const otherTwelve = twelve.map((index) => -index - 1);
  for (const [label, limit, reported] of admitted) {
    const options = limit === undefined ? {} : { limit };
    assert.equal(compareStructures({ a: [1] }, { a: [1] }, options).equal, true, label);
    const capped = compareStructures(twelve, otherTwelve, options);
    assert.deepEqual(
      [capped.equal, capped.mismatches.length, capped.truncated],
      [false, reported, reported < 12],
      label,
    );
  }
  for (const [label, limit] of [
    ["zero", 0],
    ["negative", -1],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["2^53", 2 ** 53],
  ] as const) {
    assert.throws(() => compareStructures(1, 1, { limit }), RangeError, label);
  }
});

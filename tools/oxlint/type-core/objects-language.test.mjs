import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CASES } from "./objects-language.cases.mjs";
import { objectsRules } from "./objects-language.fixture.mjs";

/*
 * objects.ts's admitted language (#1747, #1921): every fixture case is rejected by exactly its
 * pinned rules, or admitted.
 */

test("each objects.ts language case is rejected by exactly its rules, or admitted", () => {
  for (const { name, source, expect } of CASES)
    assert.deepEqual(objectsRules(source), expect, name);
});

/** The admitted near-twins of rejected cases: a lint that starts to reject one fails the case test above. */
const CONTROLS = Object.entries({
  v3: "Each Copied Indexed Steps Concatenated Sorted Nullable ConstArrow KeyWalk NativeOrigin LocalReturn",
  r9: "SortedConcatenated SortedPrimitiveUnion Generator Element",
  r10: "Literal TrivialNew SortedStatement ReexportNamespace FunctionExport GenericAlias YieldUnused Conditional TypeLiteral",
  r11: "Signed Boolean LengthRead DataExport ShorthandString ParenUnusedYield Set",
  r12: "Null",
}).flatMap(([round, names]) => names.split(" ").map((name) => `${round}/control${name}`));

test("every language rule rejects some case, and each admitted control is kept, by name", () => {
  const module = readFileSync(new URL("./objects-language.mjs", import.meta.url), "utf8");
  const rules = new Set([...module.matchAll(/reject\(\s*[^,]+,\s*"([a-z-]+)"/g)].map((m) => m[1]));
  assert.ok(rules.has("sorted-alias"), "the rules are read from objects-language.mjs");
  const seen = new Set(CASES.flatMap(({ expect }) => expect));
  assert.deepEqual(
    [...rules].filter((rule) => !seen.has(rule)),
    [],
  );
  // (each named control a case of its own, admitted; their order and further controls are free)
  const admitted = new Set(
    CASES.filter(({ expect }) => expect.length === 0).map(({ name }) => name),
  );
  assert.deepEqual(
    CONTROLS.filter((name) => !admitted.has(name)),
    [],
  );
});

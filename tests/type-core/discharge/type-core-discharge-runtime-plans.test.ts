// The plans S7 serialises: S7's fields in plan validation, and the loads the candidate route rejects.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  OPTIONS,
  candidatePlan,
} from "../../helpers/type-core/type-core-discharge-runtime-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The revisions (docs/runtime/FORMATS.md "Format evolution"): S7's fields are new plan content, which plan validation
 * rejects where it does not belong.
 */
test("plan validation rejects S7's fields where they do not belong (S3's serialised contracts)", () => {
  const plan = candidatePlan(
    "let x = hostValue\nx.n = 2\nlet xs = [1]\nlet v = xs.get(hostValue, default: hostValue)\n" +
      "let amount = [1, null][1]\nlet result = amount otherwise hostValue\nexit\n",
  );
  const json = JSON.stringify(plan);
  /** The errors of the plan with `change` applied to a copy of its first node that has `field`. */
  const rejected = (field: string, change: (node: Record<string, unknown>) => void): string[] => {
    // EVIDENCE: fixture: the plan's own JSON, an object.
    const copy = JSON.parse(json) as Record<string, unknown>;
    const pending: unknown[] = [copy];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (typeof node !== "object" || node === null) continue;
      if (Array.isArray(node)) pending.push(...node);
      else {
        // EVIDENCE: invariant: a parsed plan node is a plain object.
        const fields = node as Record<string, unknown>;
        if (field in fields) {
          change(fields);
          break;
        }
        pending.push(...Object.values(fields));
      }
    }
    return validateInstructionPlan(copy).errors.map((error) => `${error.code} ${error.message}`);
  };
  const typeCheck = { type: { kind: "integer" }, place: "'x'" };
  for (const [field, change, message] of [
    [
      "requireExisting",
      (node: Record<string, unknown>) => (node["requireExisting"] = false),
      "Only a property store can require an existing property.",
    ],
    [
      "requireExisting",
      (node: Record<string, unknown>) =>
        (node["target"] = { kind: "identifier", name: "x", span: node["span"] }),
      "Only a property store can require an existing property.",
    ],
    [
      "indexCheck",
      (node: Record<string, unknown>) => {
        // EVIDENCE: fixture: a call's callee in the plan's JSON is an object.
        const callee = node["callee"] as Record<string, unknown>;
        callee["name"] = "contains";
      },
      "Only a 'get' call with its index checks its index.",
    ],
    [
      "fallbackCheck",
      (node: Record<string, unknown>) => (node["operator"] = "+"),
      "Only 'otherwise' checks a fallback.",
    ],
    [
      "fallbackCheck",
      (node: Record<string, unknown>) => (node["fallbackCheck"] = { type: { kind: "integer" } }),
      "Expected a non-empty string.",
    ],
    [
      "indexCheck",
      (node: Record<string, unknown>) => (node["expected"] = typeCheck.type),
      "Only a 'fromJson' call reads an expected type.",
    ],
  ] as const) {
    const errors = rejected(field, change);
    assert.ok(
      errors.some((error) => error.endsWith(message)),
      `${field}: ${errors.join("; ")}`,
    );
  }
  // the unchanged plan is valid
  assert.deepEqual(validateInstructionPlan(JSON.parse(json)).errors, []);
});

test("the candidate route reports the storage rules' errors at the loads S9b brings (S3)", () => {
  for (const [source, at] of [
    // one key, two spellings: ADR 0021 rule 6.3, "of two load types, one accepts every value of the other […] or the
    // later load in source order (rule 1.6) is an error that names the earlier one"
    [
      'let a = load("k", default: 0)\nlet b = load("""k""", default: "x")\nexit\n',
      'load("""k""", default: "x")',
    ],
    // a default that is only null: rule 6.2, "without a declared type for the key, `default: null` is an error that
    // names the fix"
    ['let d = null\nlet a = load("x", default: d)\nexit\n', 'load("x", default: d)'],
  ] as const) {
    const { plan, diagnostics } = compileSourceWithBackend(source, OPTIONS, CORE_BACKEND);
    assert.equal(plan, null, source);
    assert.deepEqual(
      diagnostics.map((d) => [d.code, d.span?.start.offset]),
      [["TSV041", source.indexOf(at)]],
      source,
    );
  }
});

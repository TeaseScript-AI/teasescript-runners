import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { captureExternalData } from "../../../src/external-data-capture.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  cloneSerializableValue,
  SerializableValueError,
} from "../../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const FAILING_BEFORE_DEPTH = 20_000;

function compiledPlan(source = "exit"): InstructionPlan {
  return compileValidPlan(source);
}

function mutablePlan(source = "exit"): InstructionPlan & Record<string, unknown> {
  // EVIDENCE: JSON round-trips a compiler-produced plan before fixtures add or replace external fields.
  return JSON.parse(JSON.stringify(compiledPlan(source))) as InstructionPlan &
    Record<string, unknown>;
}

function deepListJson(depth: number, leaf = '"leaf"'): string {
  return `${'{"kind":"list","items":['.repeat(depth)}${leaf}${"]}".repeat(depth)}`;
}

function deepList(depth: number): SerializableRuntimeValue {
  // EVIDENCE: deepListJson constructs only nested canonical list envelopes with a string leaf.
  return JSON.parse(deepListJson(depth)) as SerializableRuntimeValue;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Follows fields and indexes through external JSON data, failing at the first missing step. */
// oxlint-disable-next-line anti-slop/no-unknown-returns -- EVIDENCE: fixture: the value at `steps` in external JSON, of whatever type it has there.
function jsonAt(root: unknown, steps: readonly (string | number)[]): unknown {
  let current = root;
  for (const step of steps) {
    const descriptor =
      typeof current === "object" && current !== null
        ? Object.getOwnPropertyDescriptor(current, step)
        : undefined;
    assert.ok(descriptor !== undefined && "value" in descriptor, `missing ${String(step)}`);
    current = descriptor.value;
  }
  return current;
}

function proxyArray(
  length: number,
  keys: readonly string[],
  values: Readonly<Record<string, unknown>> = {},
  access = { gets: 0 },
): unknown[] {
  return new Proxy([], {
    ownKeys() {
      return keys;
    },
    getOwnPropertyDescriptor(_target, key) {
      if (key === "length") {
        return { value: length, writable: true, enumerable: false, configurable: false };
      }
      if (typeof key === "string" && key in values) {
        return { value: values[key], writable: true, enumerable: true, configurable: true };
      }
      return undefined;
    },
    get() {
      access.gets += 1;
      throw new Error("capture must not invoke array getters");
    },
  });
}

test("plan validation accepts deep and broad plan data without a generic depth or work limit", () => {
  const depth = 1_000;
  const width = 10_000;
  const plan = mutablePlan("let deep = [0]\nlet broad = [0]\nexit");
  // (deepened here, as a list bound past the value depth gets no plan, `compiler.core-value-depth`)
  const first = jsonAt(plan, ["instructions", 0]);
  const shallow = jsonAt(plan, ["instructions", 0, "value"]);
  assert.ok(isJsonRecord(first) && isJsonRecord(shallow));
  let nested = shallow;
  for (let level = 1; level < depth; level += 1) nested = { ...shallow, elements: [nested] };
  first.value = nested;
  const broad = jsonAt(plan, ["instructions", 1, "value", "elements"]);
  assert.ok(Array.isArray(broad));
  // Repeating the compiled element keeps every broad element in an accepted plan shape.
  while (broad.length < width) broad.push(structuredClone(broad[0]));
  assert.deepEqual(validateInstructionPlan(plan), { valid: true, errors: [] });

  // A non-finite value at the deepest leaf or the last element proves that validation reached it.
  const deepest = jsonAt(plan, [
    "instructions",
    0,
    "value",
    ...Array.from({ length: depth }, () => ["elements", 0]).flat(),
  ]);
  const last = broad.at(-1);
  for (const [leaf, path] of [
    [deepest, `$.instructions[0].value${".elements[0]".repeat(depth)}.value`],
    [last, `$.instructions[1].value.elements[${width - 1}].value`],
  ] as const) {
    assert.ok(isJsonRecord(leaf) && leaf.value === 0, path);
    leaf.value = Number.POSITIVE_INFINITY;
    assert.deepEqual(
      validateInstructionPlan(plan).errors.map((error) => [error.code, error.path]),
      [["TSC002", path]],
    );
    leaf.value = 0;
  }
});

test("ordinary source compiles beyond the removed generic capture threshold", () => {
  const count = 5_000;
  const source = [
    ...Array.from({ length: count }, (_, index) => `say "Line ${index}"`),
    "exit",
  ].join("\n");
  const compiled = compileSource(source);

  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  assert.equal(Object.isFrozen(compiled.plan), true);
});

test("serializable cloning is stack-independent beyond the removed depth threshold", () => {
  const input = deepList(FAILING_BEFORE_DEPTH);
  const cloned = cloneSerializableValue(input);

  // Walk input and clone together iteratively: same depth and leaf, with no shared list or items array.
  let source: SerializableRuntimeValue | undefined = input;
  let copy: SerializableRuntimeValue | undefined = cloned;
  for (let level = 0; level < FAILING_BEFORE_DEPTH; level += 1) {
    assert.ok(typeof source === "object" && source?.kind === "list", `input level ${level}`);
    assert.ok(typeof copy === "object" && copy?.kind === "list", `clone level ${level}`);
    assert.notEqual(copy, source, `shared list at level ${level}`);
    assert.notEqual(copy.items, source.items, `shared items at level ${level}`);
    assert.equal(copy.items.length, 1, `clone level ${level}`);
    source = source.items[0];
    copy = copy.items[0];
  }
  assert.equal(source, "leaf");
  assert.equal(copy, "leaf");
});

test("external capture rejects non-canonical and length-conflicting proxy arrays", () => {
  const rows = [
    {
      name: "hole before a present index",
      length: 2,
      keys: ["1", "length"],
      values: { "1": "present" },
    },
    ...[
      ["length", "4294967294"],
      ["4294967294", "length"],
    ].map((keys) => ({
      name: `maximum index beyond length with keys ${keys.join(",")}`,
      length: 0,
      keys,
      values: { "4294967294": 1 },
    })),
    // One non-index key and one non-canonical index string. The length matches the key count,
    // so only the per-key index rule can reject them.
    ...["4294967295", "01"].map((key) => ({
      name: `key ${key} with matching length`,
      length: 1,
      keys: ["length", key],
      values: { [key]: 1 },
    })),
  ];

  // Every row is rejected without invoking a getter.
  for (const row of rows) {
    const access = { gets: 0 };
    assert.deepEqual(
      captureExternalData(proxyArray(row.length, row.keys, row.values, access)),
      { ok: false, failure: { kind: "nonJsonSafeValue", path: "$" } },
      row.name,
    );
    assert.equal(access.gets, 0, row.name);
  }
});

test("external capture rejects failed proxy length-descriptor traps without invoking get", () => {
  // Hiding or reporting an accessor for a real array's non-configurable `length` violates Proxy
  // invariants, so Reflect fails these traps before capture can inspect the returned descriptor.
  for (const [name, lengthDescriptor] of [
    ["hidden length (invariant violation)", () => undefined],
    [
      "accessor length (invariant violation)",
      () => ({ get: () => 0, enumerable: false, configurable: false }),
    ],
    [
      "explicitly throwing trap",
      () => {
        throw new Error("raw descriptor failure");
      },
    ],
  ] as const) {
    const access = { descriptors: 0, gets: 0 };
    const hostile = new Proxy([], {
      getOwnPropertyDescriptor(target, key) {
        access.descriptors += 1;
        return key === "length"
          ? lengthDescriptor()
          : Reflect.getOwnPropertyDescriptor(target, key);
      },
      get(target, key, receiver) {
        access.gets += 1;
        return Reflect.get(target, key, receiver); // oxlint-disable-line anti-slop/no-reflect-get -- EVIDENCE: fixture forwards and counts any property read so the test can require none.
      },
    });
    assert.deepEqual(
      captureExternalData(hostile),
      { ok: false, failure: { kind: "nonJsonSafeValue", path: "$" } },
      name,
    );
    assert.ok(access.descriptors > 0, name);
    assert.equal(access.gets, 0, name);
  }
});
test("proxy array length inflation is structured at the plan and serializable boundaries", () => {
  const hostile = () => proxyArray(0, ["length", "4294967294"], { "4294967294": null });

  const malformedPlan = mutablePlan();
  // EVIDENCE: fixture replaces the instruction list with a hostile proxy array at the validation boundary.
  (malformedPlan as { instructions: unknown }).instructions = hostile();
  assert.deepEqual(
    validateInstructionPlan(malformedPlan).errors.map((error) => [error.code, error.path]),
    [["TSC002", "$.instructions"]],
  );

  assert.throws(
    () => {
      // EVIDENCE: the hostile proxy array deliberately violates the serializable list's dense-array invariant.
      return cloneSerializableValue({ kind: "list", items: hostile() } as never);
    },
    (error: unknown) =>
      error instanceof SerializableValueError &&
      error.code === "invalid" &&
      error.message.startsWith("$.items "),
  );
});

test("serializable cloning accepts broad dense arrays and rejects sparse arrays", () => {
  const acceptedCount = 100_001;
  const expectedItem = (index: number): SerializableRuntimeValue => {
    if (index === 0) return "first";
    if (index === acceptedCount - 1) return "last";
    if (index % 4 === 0) return index;
    if (index % 4 === 1) return `item ${index}`;
    return index % 4 === 2 ? index % 8 === 2 : null;
  };
  const accepted = Array.from({ length: acceptedCount }, (_, index) => expectedItem(index));
  const cloned = cloneSerializableValue({ kind: "list", items: accepted });
  assert.ok(typeof cloned === "object" && cloned?.kind === "list");
  assert.notEqual(cloned.items, accepted);
  assert.equal(cloned.items.length, acceptedCount);
  accepted[1] = "changed";
  for (let index = 0; index < acceptedCount; index += 1) {
    assert.ok(Object.hasOwn(cloned.items, index), `missing item ${index}`);
    assert.equal(cloned.items[index], expectedItem(index), `item ${index}`);
  }

  assert.deepEqual(cloneSerializableValue({ kind: "list", items: ["a", null, 3] }), {
    kind: "list",
    items: ["a", null, 3],
  });

  const smallSparse: SerializableRuntimeValue[] = [];
  smallSparse.length = 2;
  smallSparse[1] = "present";
  // The maximum-length row catches accidental length-sized traversal or allocation.
  const hugeSparse: SerializableRuntimeValue[] = [];
  hugeSparse.length = 0xffff_ffff;
  for (const [name, items] of [
    ["small sparse", smallSparse],
    ["maximum-length sparse", hugeSparse],
  ] as const) {
    assert.throws(
      () => cloneSerializableValue({ kind: "list", items }),
      (error: unknown) =>
        error instanceof SerializableValueError &&
        error.code === "invalid" &&
        error.message.startsWith("$.items "),
      name,
    );
  }
});

test("plan validation rejects a sparse instruction length", () => {
  const validPlan = compiledPlan("say random()\nexit");
  // EVIDENCE: JSON preserves the compiler-produced plan before its instruction array length is made sparse.
  const malformedPlan = JSON.parse(JSON.stringify(validPlan)) as InstructionPlan;
  // EVIDENCE: fixture mutates only the instruction-array length to create a sparse external plan.
  (malformedPlan.instructions as { length: number }).length = 0xffff_ffff;

  assert.deepEqual(
    validateInstructionPlan(malformedPlan).errors.map((error) => [error.code, error.path]),
    [["TSC002", "$.instructions"]],
  );
});

test("serializable cloning rejects cyclic values and unknown kinds", () => {
  const cyclicValue: { kind: "list"; items: SerializableRuntimeValue[] } = {
    kind: "list",
    items: [],
  };
  cyclicValue.items.push(cyclicValue);
  assert.throws(
    () => cloneSerializableValue(cyclicValue),
    (error: unknown) => error instanceof SerializableValueError && error.code === "cyclic",
  );

  assert.throws(
    () => {
      // EVIDENCE: unsupported `kind` is intentionally presented as a serializable value for rejection.
      return cloneSerializableValue({ kind: "unknown" } as never);
    },
    (error: unknown) =>
      error instanceof SerializableValueError &&
      error.code === "invalid" &&
      error.message.startsWith("$.kind "),
  );
});

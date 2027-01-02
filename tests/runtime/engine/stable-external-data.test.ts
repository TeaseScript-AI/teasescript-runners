import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { RuntimeBuiltinFunction } from "../../../src/runtime/values/builtin-calls.js";
import {
  admitExternalValue,
  cloneSerializableValue,
  createSerializableList,
  SerializableValueError,
} from "../../../src/runtime/values/serializable-values.js";
import type {
  SerializableRuntimeList,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// External data a session of generated code takes, a fresh session's globals and a host function's result, and the
// shared validators: captured once, by descriptor, never through a getter.

/**
 * A fresh session of `source`'s generated build at zero reading time, with `globals` and `builtins` declared to the
 * compiler by `names`, not by reading the records.
 */
async function fresh(
  source: string,
  names: {
    readonly globals?: readonly string[];
    readonly builtins?: readonly string[];
    readonly warnings?: readonly string[];
  },
  globals: Record<string, unknown>,
  builtins: Readonly<Record<string, RuntimeBuiltinFunction>> = {},
) {
  const { warnings = [], ...declared } = names;
  const compiled = compileValidPlan(source, declared, warnings);
  const build = await loadPlay(compiled, generateJavaScript(compiled));
  return createFreshGeneratedSession(
    build,
    {
      // EVIDENCE: a test's globals deliberately break the runtime-value contract for capture rejection.
      globals: globals as never,
      baseDelayMs: 0,
      delayPerWordMs: 0,
      delayPerCharacterMs: 0,
    },
    builtins,
  );
}

function deepList(depth: number): SerializableRuntimeValue {
  let value: SerializableRuntimeValue = 0;
  for (let index = 0; index < depth; index += 1) {
    value = { kind: "list", items: [value] };
  }
  return value;
}

interface ProxyCounts {
  ownKeys: number;
  descriptors: number;
  gets: number;
  prototypes: number;
}

function stableProxy<T extends object>(
  target: T,
  counts: ProxyCounts,
  changingGet: (key: PropertyKey) => unknown, // oxlint-disable-line anti-slop/no-unknown-returns -- EVIDENCE: fixture: what the proxy's `get` gives for a key, of any type a case needs.
): T {
  return new Proxy(target, {
    ownKeys(current) {
      counts.ownKeys += 1;
      return Reflect.ownKeys(current);
    },
    getOwnPropertyDescriptor(current, key) {
      counts.descriptors += 1;
      return Reflect.getOwnPropertyDescriptor(current, key);
    },
    getPrototypeOf(current) {
      counts.prototypes += 1;
      return Reflect.getPrototypeOf(current);
    },
    get(_current, key) {
      counts.gets += 1;
      return changingGet(key);
    },
  });
}

function zeroCounts(): ProxyCounts {
  return { ownKeys: 0, descriptors: 0, gets: 0, prototypes: 0 };
}

test("fresh globals reject a getter without invoking it", async () => {
  let reads = 0;
  const globals: Record<string, unknown> = {};
  Object.defineProperty(globals, "payload", {
    enumerable: true,
    get() {
      reads += 1;
      return 0;
    },
  });
  await assert.rejects(
    fresh("exit", { globals: ["payload"] }, globals),
    (error: unknown) =>
      error instanceof TypeError && error.message.startsWith("$.globals.payload "),
  );
  assert.equal(reads, 0);
});

test("fresh globals reject an accessor deep in a set member without invoking it or comparing members", async () => {
  let reads = 0;
  const leaf = { kind: "list" };
  Object.defineProperty(leaf, "items", {
    enumerable: true,
    get() {
      reads += 1;
      return [];
    },
  });
  const member = { kind: "set", items: [leaf] };
  // An earlier duplicate pair: capture fails before any member is compared.
  const one = { kind: "list", items: [1] };
  const payload = { kind: "set", items: [one, { ...one, items: [1] }, member] };

  const compiled = compileValidPlan("exit", { globals: ["payload"] });
  const build = await loadPlay(compiled, generateJavaScript(compiled));
  const counts = withValidationTestStatistics((finish) => {
    assert.throws(
      () =>
        createFreshGeneratedSession(build, {
          // EVIDENCE: an accessor-bearing global deliberately violates the runtime-value contract for capture rejection.
          globals: { payload } as never,
        }),
      (error: unknown) =>
        error instanceof TypeError && error.message.startsWith("$.globals.payload.items[2]."),
    );
    return finish().counts;
  });
  assert.equal(reads, 0);
  assert.equal(counts.setValidationPrints, undefined);
  assert.equal(counts.setValidationExactKeys, undefined);
});

test("fresh globals consume one captured proxy observation and never call get", async () => {
  const counts = zeroCounts();
  const target = { kind: "list" as const, items: [0] };
  const payload = stableProxy(
    target,
    counts,
    (key) => (key === "items" ? [deepList(20_000)] : Reflect.get(target, key)), // oxlint-disable-line anti-slop/no-reflect-get -- EVIDENCE: fixture: every key but `items` reads the plain target, as an ordinary read would.
  );

  const session = await fresh("exit", { globals: ["payload"] }, { payload });

  assert.deepEqual(
    session.inspectState().globals.map(({ name, value }) => ({ name, value })),
    [{ name: "payload", value: { kind: "list", items: [0] } }],
  );
  assert.deepEqual(counts, { ownKeys: 1, descriptors: 2, gets: 0, prototypes: 1 });
});

test("instruction plans reject accessors without reading them", () => {
  const safePlan = compileValidPlan("say random()\nexit");
  // EVIDENCE: JSON preserves the compiler-produced plan before its temporary count becomes an accessor.
  const valid = JSON.parse(JSON.stringify(safePlan)) as InstructionPlan;
  const temporaryCount = valid.temporaryCount;
  let reads = 0;
  // The getter returns the valid count, so only non-invocation can explain the rejection.
  Object.defineProperty(valid, "temporaryCount", {
    enumerable: true,
    get() {
      reads += 1;
      return temporaryCount;
    },
  });

  const validation = validateInstructionPlan(valid);
  assert.equal(validation.valid, false);
  assert.ok(
    validation.errors.some((error) => error.code === "TSC002" && error.path === "$.temporaryCount"),
  );
});

test("serializable-value APIs reject accessors and consume stable proxy arrays", () => {
  let reads = 0;
  const unstable = { kind: "list" };
  Object.defineProperty(unstable, "items", {
    enumerable: true,
    get() {
      reads += 1;
      return [0];
    },
  });

  assert.ok(admitExternalValue(unstable, null).failure?.startsWith("$.items "));
  assert.throws(
    () => {
      // EVIDENCE: the accessor-bearing list deliberately violates the serializable-value input contract.
      return cloneSerializableValue(unstable as never);
    },
    (error: unknown) => error instanceof SerializableValueError,
  );
  assert.equal(reads, 0);

  const counts = zeroCounts();
  const source = [0];
  const proxied = stableProxy(source, counts, () => deepList(20_000));
  assert.deepEqual(createSerializableList(proxied), { kind: "list", items: [0] });
  assert.equal(counts.gets, 0);
  assert.equal(counts.ownKeys, 1);
});

test("invalid accessor builtin results fail as TSR013 without invocation", async () => {
  let reads = 0;
  const returned = { kind: "list" };
  Object.defineProperty(returned, "items", {
    enumerable: true,
    get() {
      reads += 1;
      return [0];
    },
  });

  const session = await fresh(
    "let value = unstable()\nexit",
    { builtins: ["unstable"] },
    {},
    {
      unstable: () => {
        // EVIDENCE: the builtin deliberately returns an accessor-bearing list for runtime capture rejection.
        return returned as never;
      },
    },
  );
  const { events } = session.run();

  assert.equal(reads, 0);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["runtimeFailure"],
  );
  assert.equal(session.view().failure?.code, "TSR013");
});

test("builtin proxy results execute only the captured descriptor graph", async () => {
  const counts = zeroCounts();
  const target: SerializableRuntimeList = { kind: "list", items: [0] };
  const returned = stableProxy(
    target,
    counts,
    (key) => (key === "items" ? [999] : Reflect.get(target, key)), // oxlint-disable-line anti-slop/no-reflect-get -- EVIDENCE: fixture: every key but `items` reads the plain target, as an ordinary read would.
  );

  const session = await fresh(
    "say unstable().first\nexit",
    // The host function's answer comes from outside the script, so its property is checked when it runs.
    { builtins: ["unstable"], warnings: ["TSV043"] },
    {},
    { unstable: () => returned },
  );
  const { events } = session.run();

  assert.equal(session.view().status, "halted");
  assert.deepEqual(
    events.filter((event) => event.kind === "say").map((event) => event.text),
    ["0"],
  );
  assert.equal(counts.gets, 0);
  assert.equal(counts.ownKeys, 1);
});

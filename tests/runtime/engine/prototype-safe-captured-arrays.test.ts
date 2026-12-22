import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { captureExternalData } from "../../../src/external-data-capture.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  cloneSerializableValue,
  SerializableValueError,
} from "../../../src/runtime/values/serializable-values.js";

function compiledPlan(): InstructionPlan {
  const compiled = compileSource("exit");
  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  return compiled.plan!;
}

function mutable<T>(value: T): T {
  // EVIDENCE: fixture: JSON round-trip preserves the supplied serializable plan's shape.
  return JSON.parse(JSON.stringify(value)) as T;
}

function withArrayPrototypeIndex(descriptor: PropertyDescriptor, operation: () => void): void {
  const previous = Reflect.getOwnPropertyDescriptor(Array.prototype, "0");
  Reflect.defineProperty(Array.prototype, "0", {
    configurable: true,
    enumerable: false,
    ...descriptor,
  });
  try {
    operation();
  } finally {
    if (previous === undefined) Reflect.deleteProperty(Array.prototype, "0");
    else Reflect.defineProperty(Array.prototype, "0", previous);
  }
}

test("sparse arrays are rejected without reading inherited numeric values", () => {
  const sparse = new Array<unknown>(1);
  withArrayPrototypeIndex({ value: "inherited", writable: true }, () => {
    const captured = captureExternalData(sparse);
    assert.deepEqual(captured, { ok: false, failure: { kind: "nonJsonSafeValue", path: "$" } });
  });
});

test("inherited numeric getters are never invoked at the plan and serializable boundaries", () => {
  const plan = compiledPlan();
  const malformedPlan = { ...mutable(plan), instructions: new Array(1) };

  const serializable = { kind: "list", items: new Array(1) };
  let getterCalls = 0;
  const setter = function (this: unknown[], value: unknown): void {
    Reflect.defineProperty(this, "0", {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  };
  withArrayPrototypeIndex(
    {
      get() {
        getterCalls += 1;
        return "inherited";
      },
      set: setter,
    },
    () => {
      assert.equal(validateInstructionPlan(malformedPlan).valid, false);
      assert.throws(
        () =>
          cloneSerializableValue(
            /* EVIDENCE: fixture: the intentionally sparse list object violates SerializableRuntimeValue before clone validation. */ serializable as never,
          ),
        SerializableValueError,
      );
    },
  );
  assert.equal(getterCalls, 0);
});

test("dense captured arrays install ordinary own elements without inherited setters", () => {
  const payload = "captured-array payload sentinel";
  let setterCalls = 0;
  withArrayPrototypeIndex(
    {
      set(this: unknown[], value: unknown) {
        // Only the capture payload is observed, so unrelated harness arrays may still assign index 0.
        if (value === payload) {
          setterCalls += 1;
          throw new Error("captured-array numeric setter must not run");
        }
        Reflect.defineProperty(this, "0", {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
    },
    () => {
      const result = captureExternalData([payload]);
      assert.ok(result.ok);
      const captured = result.value;
      assert.ok(Array.isArray(captured));
      assert.equal(captured[0], payload);
      assert.deepEqual(Reflect.getOwnPropertyDescriptor(captured, "0"), {
        value: payload,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    },
  );
  assert.equal(setterCalls, 0);
});

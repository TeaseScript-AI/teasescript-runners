import { createCapturedArray, createWorklist } from "../external-data-capture.js";
import type { InstructionPlan } from "./model.js";

const validatedImmutablePlans = new WeakSet<object>();
const OBJECT_PROTOTYPE: unknown = Object.prototype;
const ARRAY_PROTOTYPE: unknown = Array.prototype;
/** Capture's frozen array prototype, with no prototype of its own and no element (`external-data-capture.ts`). */
const CAPTURED_ARRAY_PROTOTYPE: unknown = Reflect.getPrototypeOf(createCapturedArray(0));
const isArray = Array.isArray;
const prototypeOf = Reflect.getPrototypeOf;

/** Records that complete validation accepted an immutable instruction-plan graph. */
export function markValidatedImmutableInstructionPlan(plan: InstructionPlan): InstructionPlan {
  if (isDeeplyFrozen(plan)) validatedImmutablePlans.add(plan);
  return plan;
}

/** Returns whether this exact immutable plan graph already passed complete validation. */
export function isValidatedImmutableInstructionPlan(plan: InstructionPlan): boolean {
  return validatedImmutablePlans.has(plan);
}

/**
 * Whether each object from `root` is frozen with data properties only, no function, `Object.prototype`, `null` or (an
 * array) `Array.prototype` or capture's as prototype, and no hole. It reads no `Array.prototype` or `Object.prototype`
 * method, iterator, setter or property, so a replaced one cannot make it skip part of the graph. Outside it (#3552): a
 * property an object lacks, read through a shared prototype someone wrote to; a `Proxy` over a conforming target.
 */
function isDeeplyFrozen(root: InstructionPlan): boolean {
  const visited = new Set<object>();
  const pending = createWorklist<object>();
  let size = 0;
  pending[size++] = root;
  while (size > 0) {
    const value = pending[--size]!;
    if (visited.has(value)) continue;
    visited.add(value);
    if (!Object.isFrozen(value)) return false;
    const array = isArray(value);
    const prototype = prototypeOf(value);
    if (
      prototype !== null &&
      prototype !== OBJECT_PROTOTYPE &&
      !(array && (prototype === ARRAY_PROTOTYPE || prototype === CAPTURED_ARRAY_PROTOTYPE))
    )
      return false;
    const keys = Reflect.ownKeys(value);
    const counted: unknown = array ? Reflect.getOwnPropertyDescriptor(value, "length")?.value : 0;
    const length = typeof counted === "number" ? counted : 0;
    let elements = 0;
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) return false;
      if (array && typeof key === "string") {
        const position = Number(key);
        if (
          Number.isInteger(position) &&
          position >= 0 &&
          position < length &&
          String(position) === key
        )
          elements += 1;
      }
      const nested = descriptor.value;
      if (typeof nested === "function") return false;
      if (typeof nested === "object" && nested !== null) pending[size++] = nested;
    }
    if (elements !== length) return false;
  }
  return true;
}

import { createCapturedArray, createWorklist } from "../external-data-capture.js";
import type { InstructionPlan } from "./model.js";

const deeplyFrozenPlans = new WeakSet<InstructionPlan>();
const OBJECT_PROTOTYPE: unknown = Object.prototype;
const ARRAY_PROTOTYPE: unknown = Array.prototype;
/** Capture's frozen array prototype, with no prototype of its own and no element (`external-data-capture.ts`). */
const CAPTURED_ARRAY_PROTOTYPE: unknown = Reflect.getPrototypeOf(createCapturedArray(0));
const isArray = Array.isArray;
const prototypeOf = Reflect.getPrototypeOf;

/**
 * Freezes a plan that the compiler has just built, but nothing below a part that was frozen before: its maker may
 * still change what that holds. If the plan is then wholly frozen, `isDeeplyFrozen` knows it without a second walk.
 */
export function freezeInstructionPlan(plan: InstructionPlan): InstructionPlan {
  if (walkPlan(plan, true)) deeplyFrozenPlans.add(plan);
  return plan;
}

/** Whether every part of `plan` is frozen and stays as it reads (`walkPlan`). */
export function isDeeplyFrozen(plan: InstructionPlan): boolean {
  return deeplyFrozenPlans.has(plan) || walkPlan(plan, false);
}

/**
 * Whether each object from `plan` is frozen (with `freezes`, by this walk or before it), with data properties only, no
 * function, `Object.prototype`, `null` or (an array) `Array.prototype` or capture's as prototype, and no hole. It reads
 * no member of `Array.prototype` or `Object.prototype`, which someone may have replaced. Outside it (#3552): a property
 * an object lacks, read through a shared prototype someone wrote to; a `Proxy` over a conforming target.
 */
function walkPlan(plan: InstructionPlan, freezes: boolean): boolean {
  const toFreeze = createWorklist<object>();
  const toCheck = createWorklist<object>();
  const checked = new Set<object>();
  let freezeCount = 0;
  let checkCount = 0;
  let conforms = true;
  if (freezes) toFreeze[freezeCount++] = plan;
  else toCheck[checkCount++] = plan;
  while (freezeCount > 0 || (conforms && checkCount > 0)) {
    const freezing = freezeCount > 0;
    const value = freezing ? toFreeze[--freezeCount]! : toCheck[--checkCount]!;
    if (freezing) {
      if (Object.isFrozen(value)) {
        toCheck[checkCount++] = value;
        continue;
      }
      // (before it is read, so that the walk reads what stays)
      Object.freeze(value);
    } else {
      if (checked.has(value)) continue;
      checked.add(value);
      if (!Object.isFrozen(value)) return false;
    }
    const array = isArray(value);
    const prototype = prototypeOf(value);
    if (
      prototype !== null &&
      prototype !== OBJECT_PROTOTYPE &&
      !(array && (prototype === ARRAY_PROTOTYPE || prototype === CAPTURED_ARRAY_PROTOTYPE))
    )
      conforms = false;
    const keys = Reflect.ownKeys(value);
    const counted: unknown = array ? Reflect.getOwnPropertyDescriptor(value, "length")?.value : 0;
    const length = typeof counted === "number" ? counted : 0;
    let elements = 0;
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
        conforms = false;
        continue;
      }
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
      const nested: unknown = descriptor.value;
      if (typeof nested === "function") conforms = false;
      else if (typeof nested === "object" && nested !== null) {
        if (freezing) toFreeze[freezeCount++] = nested;
        else toCheck[checkCount++] = nested;
      }
    }
    if (elements !== length) conforms = false;
  }
  return conforms;
}

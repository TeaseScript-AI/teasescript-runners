import type { OwnedDiagnosticCode } from "../diagnostic-codes.js";
import { hasExactKeys, isRecord } from "../values/records.js";

export { hasExactKeys, isRecord };

/** Structural equality of two plan values, walked with an explicit stack so that deep expressions and types fit. */
export function samePlanValue(left: unknown, right: unknown): boolean {
  const pending: [unknown, unknown][] = [[left, right]];
  while (pending.length > 0) {
    const [a, b] = pending.pop()!;
    if (Object.is(a, b)) continue;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let item = 0; item < a.length; item += 1) pending.push([a[item], b[item]]);
      continue;
    }
    if (!isRecord(a) || !isRecord(b)) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false;
      pending.push([a[key], b[key]]);
    }
  }
  return true;
}

export interface PlanValidationError {
  readonly code: OwnedDiagnosticCode<"plan validation">;
  readonly message: string;
  readonly path: string;
}

const PLAN_LOCATION_KEYS = ["so", "sl", "sc", "eo", "el", "ec"] as const;

export function validateSpan(value: unknown, path: string, errors: PlanValidationError[]): void {
  if (!isRecord(value) || !hasExactKeys(value, PLAN_LOCATION_KEYS)) {
    errors.push(planError("TSC002", "Plan source location is malformed.", path));
    return;
  }
  if (!PLAN_LOCATION_KEYS.every((key) => nonNegativeSafeInteger(value[key]))) {
    errors.push(
      planError("TSC002", "Plan source location values must be non-negative safe integers.", path),
    );
    return;
  }
  // EVIDENCE: validation: every source-location field passed nonNegativeSafeInteger above.
  if ((value.eo as number) < (value.so as number)) {
    errors.push(planError("TSC002", "Plan source location ends before it starts.", path));
  }
}

export function requireString(value: unknown, path: string, errors: PlanValidationError[]): void {
  if (typeof value !== "string" || value.length === 0) {
    errors.push(planError("TSC002", "Expected a non-empty string.", path));
  }
}

/** Checks an optional `constantWrite`, which only an owner that `changes` a value in place may hold. */
export function validateOptionalConstantWrite(
  owner: Record<string, unknown>,
  changes: boolean,
  path: string,
  errors: PlanValidationError[],
): void {
  if (!("constantWrite" in owner)) return;
  const at = `${path}.constantWrite`;
  const write = owner.constantWrite;
  if (!changes || !isRecord(write) || !hasExactKeys(write, ["path", "name", "line", "file"])) {
    errors.push(planError("TSC002", "Only a change in place names the constant it may reach.", at));
    return;
  }
  requireString(write.path, `${at}.path`, errors);
  requireString(write.name, `${at}.name`, errors);
  if (!positiveSafeInteger(write.line))
    errors.push(planError("TSC002", "Expected a positive safe integer.", `${at}.line`));
  if (write.file !== null) requireString(write.file, `${at}.file`, errors);
}

export function validInstructionBoundary(
  value: unknown,
  instructionCount: number,
): value is number {
  // EVIDENCE: validation: Number.isSafeInteger establishes the numeric target before the lower-bound comparison.
  // EVIDENCE: validation: Number.isSafeInteger establishes the numeric target before the upper-bound comparison.
  return (
    Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= instructionCount
  );
}

export function nonNegativeSafeInteger(value: unknown): value is number {
  // EVIDENCE: validation: Number.isSafeInteger establishes the numeric value before comparison.
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function positiveSafeInteger(value: unknown): value is number {
  // EVIDENCE: validation: Number.isSafeInteger establishes the numeric value before comparison.
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

/** A string that is exactly one of `options`; other types are never coerced to text. */
export function isOneOf(value: unknown, options: readonly string[]): boolean {
  return typeof value === "string" && options.includes(value);
}

/**
 * Reports each own field that the current plan version does not define for this object. Plan schemas evolve through a
 * new plan version, so an unknown field is malformed data rather than an ignored extension.
 */
export function rejectUnknownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  errors: PlanValidationError[],
): void {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    const fieldPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key)
      ? `${path}.${key}`
      : `${path}[${JSON.stringify(key)}]`;
    errors.push(
      planError(
        "TSC002",
        "Field is not defined by the current instruction-plan version.",
        fieldPath,
      ),
    );
  }
}

export function planError(
  code: PlanValidationError["code"],
  message: string,
  path: string,
): PlanValidationError {
  return Object.freeze({ code, message, path });
}

export function fieldsByKind(
  entries: readonly (readonly [kind: string, ...fields: string[]])[],
): ReadonlyMap<string, readonly string[]> {
  return new Map(entries.map(([kind, ...fields]) => [kind, ["kind", "span", ...fields]]));
}

export function validateTemporaryId(
  value: unknown,
  path: string,
  temporaryCount: number,
  errors: PlanValidationError[],
): void {
  if (!positiveSafeInteger(value) || value > temporaryCount) {
    errors.push(
      planError("TSC002", "Temporary reference is outside the plan's temporary range.", path),
    );
  }
}

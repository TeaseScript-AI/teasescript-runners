import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../values/value-kinds.js";
import type { PartStepShapes } from "../part-steps.js";
import {
  type PlanValidationError,
  isRecord,
  isOneOf,
  nonNegativeSafeInteger,
  planError,
  rejectUnknownFields,
  requireString,
} from "../validation-support.js";

// The types a plan names: in runtime type checks, type tests, storage key types, and prepared form answers.

/** Each shape of a part step as the plan stores it, one key each (`PartStepShapes`). */
const PART_STEP_SHAPES: {
  readonly [S in keyof PartStepShapes]: (step: Record<string, unknown>) => boolean;
} = {
  property: (step) => typeof step.property === "string" && Object.keys(step).length === 1,
  elements: (step) => step.element === true && Object.keys(step).length === 1,
};

/**
 * Validates the optional `typeCheck` of a receiving instruction, call argument, or `add` call, or another check of the
 * same shape that `field` names, such as a `fallbackCheck`.
 */
export function validateOptionalTypeCheck(
  owner: Record<string, unknown>,
  path: string,
  errors: PlanValidationError[],
  field: "typeCheck" | "fallbackCheck" | "cellCheck" = "typeCheck",
): void {
  if (!(field in owner)) return;
  const check = owner[field];
  const checkPath = `${path}.${field}`;
  if (!isRecord(check)) {
    errors.push(planError("TSC002", "A type check must be an object.", checkPath));
    return;
  }
  if (field === "cellCheck" && "byCall" in check) {
    validateByCall(check, "check", checkPath, errors);
    return;
  }
  rejectUnknownFields(check, ["type", "place"], checkPath, errors);
  requireString(check.place, `${checkPath}.place`, errors);
  validateTypePlan(check.type, `${checkPath}.type`, errors);
}

/** Validates what `fromJson` reads its JSON as: a type, or one for each kind of call (`CallReaderPlan`). */
export function validateReader(value: unknown, path: string, errors: PlanValidationError[]): void {
  if (isRecord(value) && "byCall" in value) validateByCall(value, "type", path, errors);
  else validateTypePlan(value, path, errors);
}

/** Validates a choice by the call; that its function has each kind it names is a whole plan's rule (`callKindsFit`). */
function validateByCall(
  choice: Record<string, unknown>,
  field: "check" | "type",
  path: string,
  errors: PlanValidationError[],
): void {
  rejectUnknownFields(choice, ["byCall"], path, errors);
  const seen = new Set<number>();
  const groups = choice.byCall;
  if (!Array.isArray(groups) || groups.length === 0) {
    errors.push(planError("TSC002", "A choice by the call has one group or more.", path));
    return;
  }
  for (const [at, group] of groups.entries()) {
    const here = `${path}.byCall[${at}]`;
    if (!isRecord(group) || !Array.isArray(group.kinds) || group.kinds.length === 0) {
      errors.push(planError("TSC002", "A group names one kind of call or more.", here));
      continue;
    }
    rejectUnknownFields(group, ["kinds", field], here, errors);
    for (const kind of group.kinds) {
      if (!nonNegativeSafeInteger(kind) || seen.has(kind))
        errors.push(planError("TSC002", "A kind of call is a number from 0, in one group.", here));
      else seen.add(kind);
    }
    if (field === "type") validateTypePlan(group.type, `${here}.type`, errors);
    else if (group.check !== null)
      validateOptionalTypeCheck({ typeCheck: group.check }, here, errors);
  }
}

/**
 * Validates a call's `typeCheck` that is an `AddCheckPlan` (`first`, #3706): on a list `add` or `addAll` call with one
 * positional argument alone, its own `type` optional. A receiver that is a literal of another kind than a list is
 * refused; the runtime's guard at the add answers for every other receiver.
 */
export function validateAddCheck(
  call: Record<string, unknown>,
  check: Record<string, unknown>,
  path: string,
  errors: PlanValidationError[],
): void {
  const checkPath = `${path}.typeCheck`;
  rejectUnknownFields(check, ["place", "first", "type"], checkPath, errors);
  if (check.first !== true)
    errors.push(planError("TSC002", "An add check's first must be true.", `${checkPath}.first`));
  requireString(check.place, `${checkPath}.place`, errors);
  if ("type" in check) validateTypePlan(check.type, `${checkPath}.type`, errors);
  const { callee, arguments: given } = call;
  if (
    !isRecord(callee) ||
    callee.kind !== "property" ||
    (callee.name !== "add" && callee.name !== "addAll") ||
    !Array.isArray(given) ||
    given.length !== 1 ||
    !isRecord(given[0]) ||
    given[0].kind !== "positional"
  )
    errors.push(
      planError(
        "TSC002",
        "Only a list 'add' or 'addAll' call with one argument checks its items against the list's.",
        checkPath,
      ),
    );
  let receiver = isRecord(callee) ? callee.object : undefined;
  while (isRecord(receiver) && receiver.kind === "group") receiver = receiver.expression;
  if (isRecord(receiver) && typeof receiver.kind === "string" && NOT_A_LIST.has(receiver.kind))
    errors.push(
      planError(
        "TSC002",
        `An add check's receiver must be a list, not a ${receiver.kind} value.`,
        `${path}.callee.object`,
      ),
    );
}

/** The literal expression kinds of another kind than a list: a receiver no add check stands on. */
const NOT_A_LIST: ReadonlySet<string> = new Set([
  "literal",
  "regex",
  "duration",
  "calendarDuration",
  "angleUnit",
  "template",
  "range",
  "object",
  "set",
  "dict",
]);

/** Validates the optional `placeType` of a declared place or a function's parameter: a type as any other. */
export function validateOptionalPlaceType(
  owner: Record<string, unknown>,
  path: string,
  errors: PlanValidationError[],
): void {
  if ("placeType" in owner) validateTypePlan(owner.placeType, `${path}.placeType`, errors);
}

/** Validates the optional `partChecks` of a receiving instruction (`PartCheckPlan`): a non-empty list of part checks. */
export function validateOptionalPartChecks(
  owner: Record<string, unknown>,
  path: string,
  errors: PlanValidationError[],
): void {
  if (!("partChecks" in owner)) return;
  const checks = owner.partChecks;
  const checksPath = `${path}.partChecks`;
  if (!Array.isArray(checks) || checks.length === 0) {
    errors.push(planError("TSC002", "Part checks must be a non-empty array.", checksPath));
    return;
  }
  const made = new Set<string>();
  for (const [index, check] of checks.entries()) {
    const checkPath = `${checksPath}[${index}]`;
    if (!isRecord(check)) {
      errors.push(planError("TSC002", "A part check must be an object.", checkPath));
      continue;
    }
    rejectUnknownFields(check, ["path", "type", "place"], checkPath, errors);
    requireString(check.place, `${checkPath}.place`, errors);
    validateTypePlan(check.type, `${checkPath}.type`, errors);
    if (!Array.isArray(check.path) || check.path.length === 0) {
      errors.push(
        planError("TSC002", "A part check's path must be a non-empty array.", `${checkPath}.path`),
      );
      continue;
    }
    for (const [at, step] of check.path.entries()) {
      const stepPath = `${checkPath}.path[${at}]`;
      if (!isRecord(step) || !Object.values(PART_STEP_SHAPES).some((shape) => shape(step)))
        errors.push(
          planError("TSC002", "A part step must be a property name or the elements.", stepPath),
        );
    }
    // (the compiler makes a part check once per path and type; a repeated one is no plan it makes)
    const key = partKey(check.path, check.type);
    if (made.has(key))
      errors.push(planError("TSC002", "A part check repeats another's path and type.", checkPath));
    made.add(key);
  }
}

/** A part check's identity: its path and its type, written out without native recursion (a type may be deep). */
function partKey(path: unknown, type: unknown): string {
  const parts: string[] = [];
  const pending: unknown[] = [type, path];
  for (let at = pending.pop(); pending.length > 0 || at !== undefined; at = pending.pop()) {
    if (at === null || typeof at !== "object") {
      parts.push(JSON.stringify(at) ?? "~");
      continue;
    }
    if (Array.isArray(at)) {
      parts.push(`[${at.length}`);
      for (let i = at.length - 1; i >= 0; i -= 1) pending.push(at[i]);
      continue;
    }
    if (!isRecord(at)) continue;
    const keys = Object.keys(at).sort();
    parts.push(`{${keys.join(",")}`);
    for (let i = keys.length - 1; i >= 0; i -= 1) pending.push(at[keys[i]!]);
  }
  return parts.join("|");
}

/** Validates a type of a runtime type check or a type test, iteratively for deep types. */
export function validateTypePlan(
  root: unknown,
  rootPath: string,
  errors: PlanValidationError[],
): void {
  const pending: { readonly value: unknown; readonly path: string }[] = [
    { value: root, path: rootPath },
  ];
  while (pending.length > 0) {
    const { value: type, path: typePath } = pending.pop()!;
    if (!isRecord(type)) {
      errors.push(planError("TSC002", "A type must be an object.", typePath));
      continue;
    }
    switch (type.kind) {
      case "list":
      case "set":
      case "dict":
        rejectUnknownFields(type, ["kind", "element"], typePath, errors);
        if (type.element !== null)
          pending.push({ value: type.element, path: `${typePath}.element` });
        break;
      case "object": {
        rejectUnknownFields(type, ["kind", "properties", "keepExtra"], typePath, errors);
        if ("keepExtra" in type && type.keepExtra !== true)
          errors.push(
            planError("TSC002", "Object type keepExtra must be true.", `${typePath}.keepExtra`),
          );
        if (!Array.isArray(type.properties)) {
          errors.push(
            planError(
              "TSC002",
              "Object type properties must be an array.",
              `${typePath}.properties`,
            ),
          );
          break;
        }
        const names = new Set<unknown>();
        type.properties.forEach((property: unknown, index) => {
          const propertyPath = `${typePath}.properties[${index}]`;
          if (!isRecord(property)) {
            errors.push(
              planError("TSC002", "An object type property must be an object.", propertyPath),
            );
            return;
          }
          rejectUnknownFields(property, ["name", "type", "presence"], propertyPath, errors);
          if (
            "presence" in property &&
            property.presence !== "maybeAbsent" &&
            property.presence !== "unproved"
          )
            errors.push(
              planError(
                "TSC002",
                'Object type property presence must be "maybeAbsent" or "unproved".',
                `${propertyPath}.presence`,
              ),
            );
          requireString(property.name, `${propertyPath}.name`, errors);
          if (names.has(property.name))
            errors.push(
              planError(
                "TSC002",
                "Object type property names must be unique.",
                `${propertyPath}.name`,
              ),
            );
          names.add(property.name);
          pending.push({ value: property.type, path: `${propertyPath}.type` });
        });
        break;
      }
      case "union":
        rejectUnknownFields(type, ["kind", "members"], typePath, errors);
        if (!Array.isArray(type.members) || type.members.length === 0) {
          errors.push(
            planError("TSC002", "A union type needs at least one member.", `${typePath}.members`),
          );
          break;
        }
        type.members.forEach((member: unknown, index) =>
          pending.push({ value: member, path: `${typePath}.members[${index}]` }),
        );
        break;
      default:
        if (isOneOf(type.kind, TYPE_PLAN_NAMES))
          rejectUnknownFields(type, ["kind"], typePath, errors);
        else errors.push(planError("TSC002", "Unknown type kind.", `${typePath}.kind`));
    }
  }
}

/**
 * The types a plan names without parts (`TypePlanName`): every kind of value but collections and objects (`VALUE_KINDS`),
 * and `never`. Each check of a value of one of them validates the value itself.
 */
const TYPE_PLAN_NAMES: readonly string[] = [
  ...VALUE_KIND_NAMES.filter((kind) => VALUE_KINDS[kind].type !== "parts"),
  "never",
];

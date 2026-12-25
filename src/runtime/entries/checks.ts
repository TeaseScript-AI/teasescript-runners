import { CONDITION_RULE, logicalOperandRule } from "../../operand-rules.js";
import type {
  CallCheckPlan,
  CallReaderPlan,
  PartCheckPlan,
  PlanSourceLocation,
  TypeCheckPlan,
  TypePlan,
} from "../../plan/model.js";
import { fault, internalFault } from "../errors.js";
import { declaredTwice, parameterNameVisible } from "../expression-rules/bindings.js";
import { toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import { VIEW_TYPES } from "../native/values/type-checks.js";
import { notBooleanValue } from "../values/operator-rules.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";

/**
 * The entries that check a declaration, a value's type or its parts, or a condition, their rules failing at `P`'s
 * span. None writes state or events. `typeCheck`, `fallbackCheck` and `partChecks` read `value` through its view and
 * give it itself; `notBoolean` reads it as one canonical copy.
 */
export interface CheckEntries {
  /**
   * The start of a `let` of `name`, before its value: `TSR001` when the session's globals hold the name now, else
   * nothing. The activation's own variables are not looked at, so a top-level `let` run again after a `goto` passes.
   */
  declare(constant: { readonly name: string }, place: PlaceId): void;
  /**
   * The binding of parameter `name`: `TSR001`, with its message for a parameter (`parameterNameVisible`), when
   * the session's globals hold the name, else nothing.
   */
  declareParameter(constant: { readonly name: string }, place: PlaceId): void;
  /** `value` when it has the checked type (`assertValueType`), else `TSR058` at the checked value's place. */
  typeCheck(check: TypeCheckPlan, place: PlaceId, value: NativeValue): NativeValue;
  /**
   * `typeCheck` of `value` by the check for `kind`, the frame's kind of call: nothing where that check is `null`, and
   * `TSR102` at `P`'s span where no group names `kind`.
   */
  checkByCall(
    checks: CallCheckPlan,
    place: PlaceId,
    kind: number | undefined,
    value: NativeValue,
  ): void;
  /** The type a JSON read takes for `kind`, as `checkByCall` finds its check. */
  readByCall(readers: CallReaderPlan, place: PlaceId, kind: number | undefined): TypePlan;
  /**
   * A selected fallback or default: `value` when it is `null` or has the checked type (`assertFallbackType`, which
   * skips `null`), else `TSR058`.
   */
  fallbackCheck(check: TypeCheckPlan, place: PlaceId, value: NativeValue): NativeValue;
  /**
   * `value` when each part its store's plan names has its type (`assertPartChecks`, in the plan's order; a value without
   * the part passes), else `TSR058` for the first failing part at the stored value's place. The caller calls it
   * where the plan has part checks: after the whole value's `typeCheck`, if any, before the store.
   */
  partChecks(checks: readonly PartCheckPlan[], place: PlaceId, value: NativeValue): NativeValue;
  /**
   * `TSR026` for a condition or a logical operand that is not true or false (`notBooleanValue`), which never returns:
   * the text of the rule `rule` names, then the value, by `label`, how the source spells the operand (`null` where it
   * spells none). Generated code calls it only for a value that is no boolean.
   */
  notBoolean(
    constant: { readonly rule: BooleanRule; readonly label: string | null },
    place: PlaceId,
    value: NativeValue,
  ): never;
}

/**
 * Which rule a value that must be true or false broke: a condition's, an operand's of `and` or of `or`, or, for a lowered
 * operand whose operator the plan does not show, the logical operators' (`logicalOperandRule(null)`).
 */
export type BooleanRule = "condition" | "and" | "or" | "logical";

/** The check entries for the session `state` is. */
export function checkEntries<S extends EntryState<S>>(state: SessionState<S>): CheckEntries {
  return {
    checkByCall: (checks, place, kind, value) =>
      atPlace(state, place, () => checkValue(checks, state.span(place), kind, value)),
    readByCall: ({ byCall }, place, kind) =>
      atPlace(state, place, () => groupOf(byCall, state.span(place), kind).type),
    declare: ({ name }, place) =>
      atPlace(state, place, () => {
        if (state.globals.has(name)) throw declaredTwice(name, state.span(place));
      }),
    declareParameter: ({ name }, place) =>
      atPlace(state, place, () => {
        if (state.globals.has(name)) throw parameterNameVisible(name, state.span(place));
      }),
    typeCheck: (check, place, value) =>
      atPlace(state, place, () => {
        VIEW_TYPES.assertValueType(value, check, state.span(place));
        return value;
      }),
    fallbackCheck: (check, place, value) =>
      atPlace(state, place, () => {
        VIEW_TYPES.assertFallbackType(value, check, state.span(place));
        return value;
      }),
    partChecks: (checks, place, value) =>
      atPlace(state, place, () => {
        VIEW_TYPES.assertPartChecks(value, checks, state.span(place));
        return value;
      }),
    notBoolean: ({ rule, label }, place, value) =>
      atPlace(state, place, () => {
        throw notBooleanValue(ruleText(rule), label, toCanonical(value), state.span(place));
      }),
  };
}

/** Checks `value` at `span` by `check`, or by the one that `check` has for `kind`, the frame's kind of call. */
export function checkValue(
  check: TypeCheckPlan | CallCheckPlan,
  span: PlanSourceLocation,
  kind: number | undefined,
  value: NativeValue,
): void {
  const own = "byCall" in check ? groupOf(check.byCall, span, kind).check : check;
  if (own !== null) VIEW_TYPES.assertValueType(value, own, span);
}

/** The group of `groups` that names `kind`, else `TSR102` at `span`. */
function groupOf<T extends { readonly kinds: readonly (number | undefined)[] }>(
  groups: readonly T[],
  span: PlanSourceLocation,
  kind: number | undefined,
): T {
  const group = groups.find(({ kinds }) => kinds.includes(kind));
  if (group === undefined)
    throw fault("TSR102", internalFault("A function could not continue."), span);
  return group;
}

/** The text of `rule`, as a message words it. */
function ruleText(rule: BooleanRule): string {
  switch (rule) {
    case "condition":
      return CONDITION_RULE;
    case "and":
    case "or":
      return logicalOperandRule(rule);
    case "logical":
      return logicalOperandRule(null);
  }
  throw new Error(`The generator gave notBoolean an unknown rule: ${JSON.stringify(rule)}.`);
}

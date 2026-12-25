import type { ValueKind } from "../../../values/value-kinds.js";
import { declaredProperty, kindElement } from "../method-categories.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import type { StepOp } from "../projection-steps.js";
import {
  COLLECTIONS,
  DICT,
  kindsIn,
  LIST,
  OBJECT,
  OPEN,
  OUTSIDE,
  SET,
  type Value,
  type Values,
} from "./values.js";

/** A step from a value to a part of it. */
export interface Step {
  readonly op: StepOp;
  /** The property's or the built-in member's name, as a store's own step has it (`ResolvedStep.stored`). */
  readonly name: string;
  /** The position an index names by a literal, else -1. */
  readonly position: number;
  /** Whether code ran since the step chose its element (`chosenBefore`). */
  readonly before?: true;
}

/** Steps that chose their elements before code ran that may have changed the lists they stand in (V30 §5). */
export const chosenBefore = (steps: readonly Step[]): readonly Step[] =>
  steps.map((step) => (step.op === "selection" ? { ...step, before: true } : step));

/** The position a step names in this list, else -1. */
function positionIn(owner: Value, { op, name, position, before }: Step): number {
  if (op !== "selection") return position;
  return name === "first" ? 0 : name === "last" && before !== true ? owner.length - 1 : -1;
}

/** A step as it runs on this receiver: an object's own property may have a built-in member's name. */
function stepOn(owner: Value, { op }: Step): "part" | "element" | "member" | "either" {
  if (op === "property") return "part";
  if (op === "index" || op === "element" || op === "entry") return "element";
  if (op === "iteration" || (owner.kinds & OBJECT) === 0)
    return op === "selection" ? "element" : "member";
  return (owner.kinds & ~(OBJECT | NULL)) === 0 ? "part" : "either";
}

/** What a step from `owner` gives. */
export function below(values: Values, owner: Value, step: Step): Value {
  if (owner === values.unknown || owner === values.nothing) return owner;
  return values.madeOf(owner, partOf(values, owner, step));
}

function partOf(values: Values, owner: Value, step: Step): Value {
  const kinds = owner.kinds & ~NULL;
  // (what a call may pass is of many kinds: a step that they do not share may give anything)
  const mixed = (owner.marks & OPEN) === 0 ? values.unknown : values.any;
  switch (stepOn(owner, step)) {
    case "part":
      return values.part(owner, values.name(step.name));
    case "element":
      return (kinds & ~COLLECTIONS) === 0 ? values.cell(owner, positionIn(owner, step)) : mixed;
    case "either":
      return mixed;
    case "member":
      if (mixed === values.any && step.op === "iteration" && (kinds & ~COLLECTIONS) !== 0)
        return mixed;
      return (owner.marks & OUTSIDE) !== 0 && step.op !== "iteration"
        ? values.outside
        : member(values, owner, step);
  }
}

/** What a built-in member gives, or a loop over the value. */
function member(values: Values, owner: Value, { op, name }: Step): Value {
  const kinds = owner.kinds & ~NULL;
  if (op === "length") return values.of(kindBits("integer"));
  if (op === "values" || op === "keys") {
    if (kinds !== DICT) return values.unknown;
    const element = op === "keys" ? values.of(kindBits("string")) : owner.element;
    return values.of(LIST, { element });
  }
  let given = (kinds & (LIST | SET)) !== 0 || kinds === 0 ? values.element(owner) : values.nothing;
  if (op !== "iteration" && given !== values.nothing) return values.unknown;
  for (const kind of kindsIn(kinds & ~(LIST | SET))) {
    const result = op === "iteration" ? visited(kind) : declaredProperty(kind, name);
    if (result === undefined) return values.unknown;
    given = values.join(given, values.of(kindBits(result)));
  }
  // (outside data beside a range or a text may be a list)
  return op === "iteration" && (owner.marks & OUTSIDE) !== 0
    ? values.join(given, values.outside)
    : given;
}

/** What a loop visits of a value by its kind alone: of a dict its keys (V30 §23). */
function visited(kind: ValueKind): ValueKind | undefined {
  return kind === "dict" ? "string" : kindElement(kind);
}

/** What `steps` lead to from `value`. */
export function read(values: Values, value: Value, steps: readonly Step[]): Value {
  let at = value;
  for (const step of steps) at = below(values, at, step);
  return at;
}

/**
 * `value` with what `steps` lead to changed. An element whose position is not known may be any, so the change is one more
 * of what they may be; with `exact`, for a test, it changes nothing then.
 */
export function changed(
  values: Values,
  value: Value,
  steps: readonly Step[],
  change: (at: Value) => Value,
  exact = false,
): Value {
  const owners: Value[] = [];
  let at = value;
  for (const step of steps) {
    if (at === values.unknown) return value;
    const how = stepOn(at, step);
    // (a dict's `values` and `keys` are lists that nothing holds, #2378)
    if (how === "member") return value;
    if (how === "either") return (at.marks & OPEN) === 0 ? values.unknown : value;
    if (exact && how === "element" && !values.placed(at, positionIn(at, step))) return value;
    owners.push(at);
    // (what stands in a value that may also be of another kind is not known, so neither is what a store there leaves)
    const mixed = (at.kinds & ~(how === "part" ? OBJECT | NULL : NULL | LIST | SET | DICT)) !== 0;
    at = below(values, at, step);
    if (mixed && at === values.unknown && owners.length < steps.length)
      return exact ? value : values.unknown;
  }
  let made = change(at);
  for (let depth = steps.length - 1; depth >= 0; depth -= 1) {
    const [owner, step] = [owners[depth]!, steps[depth]!];
    const position = positionIn(owner, step);
    made =
      stepOn(owner, step) === "part"
        ? values.property(owner, values.name(step.name), made)
        : values.placed(owner, position)
          ? values.replaced(owner, position, made)
          : values.unplaced(values.added(owner, made, false));
  }
  return made;
}

import type { ValueKind } from "../../../values/value-kinds.js";
import { declaredProperty, kindElement } from "../method-categories.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import type { StepOp } from "../projection-steps.js";
import {
  type Below,
  DICT,
  kindsIn,
  LIST,
  OBJECT,
  OUTSIDE,
  type Part,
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
export function below(values: Values, owner: Value, step: Step): Below {
  if (owner === values.unknown) return values.unknown;
  if (owner === values.nothing) return values.nothing;
  return values.madeOf(owner, partOf(values, owner, step));
}

function partOf(values: Values, owner: Value, step: Step): Below {
  const kinds = owner.kinds & ~NULL;
  switch (stepOn(owner, step)) {
    case "part":
      return values.part(owner, values.name(step.name));
    case "element":
      return (kinds & ~(LIST | SET | DICT)) === 0
        ? values.cell(owner, positionIn(owner, step))
        : values.unknown;
    case "either":
      return values.unknown;
    case "member":
      return (owner.marks & OUTSIDE) !== 0 && step.op !== "iteration"
        ? values.outside
        : member(values, owner, step);
  }
}

/** What a built-in member gives, or a loop over the value. */
function member(values: Values, owner: Value, { op, name }: Step): Below {
  const kinds = owner.kinds & ~NULL;
  if (op === "length") return values.of(kindBits("integer"));
  if (op === "values" || op === "keys") {
    if (kinds !== DICT) return values.unknown;
    const element = op === "keys" ? values.of(kindBits("string")) : values.elements(owner);
    return values.of(LIST, { element: element && values.level(element) });
  }
  let given: Below =
    (kinds & (LIST | SET)) !== 0 || kinds === 0 ? values.element(owner) : values.nothing;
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
  change: <V extends Value>(at: V, stands?: V) => V | Part,
  exact = false,
  by: (depth: number) => number = () => 0,
  held: Value = value,
): Value {
  if (steps.length === 0) return change(value, held);
  /** What each step leads to. */
  const parts: Part[] = [];
  /** The same as it stands there: a test leaves what it does not name as it is, and as its place's type reads it. */
  const stand: Part[] = [];
  for (const step of steps) {
    const at = parts.at(-1) ?? value;
    if (at === values.unknown) return held;
    const how = stepOn(at, step);
    // (a dict's `values` and `keys` are lists that nothing holds, #2378)
    if (how === "member") return held;
    if (how === "either") return values.unknown;
    // (no run stores in what is not there: whether `last` names its property or its element, only what fills it says)
    if (how === "element" && step.op === "selection" && (at.kinds & ~NULL) === 0) return held;
    if (exact && how === "element" && !values.placed(at, positionIn(at, step))) return held;
    // (what stands in a value that may also be of another kind is not known, so neither is what a store there leaves)
    const mixed = (at.kinds & ~(how === "part" ? OBJECT | NULL : NULL | LIST | SET | DICT)) !== 0;
    const part = values.level(below(values, at, step));
    parts.push(part);
    if (exact) {
      const owner = stand.at(-1) ?? held;
      const own =
        how === "part"
          ? values.standing(owner, values.name(step.name))
          : values.cellStanding(owner, positionIn(owner, step));
      stand.push(own === null ? part : values.level(values.opened(own)));
    }
    if (mixed && part === values.unknown && parts.length < steps.length)
      return exact ? held : values.unknown;
  }
  // (also where a test took nothing away yet: what stands with the stores may still come to hold what it takes)
  let made: Part = change(parts.at(-1)!, stand.at(-1));
  const owners = exact ? stand : parts;
  for (let depth = steps.length - 1; depth > 0; depth -= 1)
    made = values.remade(withPart(values, owners[depth - 1]!, steps[depth]!, made), by(depth));
  return withPart(values, held, steps[0]!, made);
}

/** `owner` with what `step` leads to replaced. */
function withPart<V extends Value>(values: Values, owner: V, step: Step, made: Part): V {
  const position = positionIn(owner, step);
  return stepOn(owner, step) === "part"
    ? values.property(owner, values.name(step.name), made)
    : values.placed(owner, position)
      ? values.replaced(owner, position, made)
      : values.unplaced(values.added(owner, made, false));
}

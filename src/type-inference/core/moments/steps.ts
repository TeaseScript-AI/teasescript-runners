import { handleProperty, isHandleKind } from "../../../handle-members.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import { declaredProperty, kindElement } from "../method-categories.js";
import { FRACTION, kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import { propertyName, type StepOp } from "../projection-steps.js";
import {
  DICT,
  EACH,
  kindsIn,
  lastIn,
  LIST,
  OBJECT,
  SET,
  type NamedValue,
  type Value,
  type Values,
  namedKinds,
} from "./values.js";

/** A step from a value to a part of it. */
export interface Step {
  readonly op: StepOp;
  /** The property's or the built-in member's name, as a store's own step has it (`ResolvedStep.stored`). */
  readonly name: string;
  /** A list position or a dict key (`Values.entryPosition`), else -1. */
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
  return name === "first" ? 0 : name === "last" && before !== true ? lastIn(owner) : -1;
}

/** A step as it runs on this receiver: an object's own property may have a built-in member's name. */
// NOT KNOWN (owner): only which way to go: `part`, `cell` and `member` join data from outside
function stepOn(owner: NamedValue, { op }: Step): "part" | "element" | "member" | "either" {
  if (op === "property") {
    const kinds = namedKinds(owner) & ~NULL;
    return kinds !== 0 && kindsIn(kinds).every(isHandleKind) ? "member" : "part";
  }
  if (op === "index" || op === "element" || op === "entry") return "element";
  if (op === "iteration" || (namedKinds(owner) & OBJECT) === 0)
    return op === "selection" ? "element" : "member";
  return (namedKinds(owner) & ~(OBJECT | NULL)) === 0 ? "part" : "either";
}

/** What a step from `owner` gives. */
export function below(values: Values, owner: Value, step: Step): Value {
  if (owner.unknown || owner === values.nothing) return owner;
  const part = values.madeOf(owner, partOf(values, owner, step));
  if (owner.from < 0 || part.unknown || part === values.nothing || part.from >= 0)
    return part;
  const how = stepOn(owner, step);
  const name =
    how === "part" ? step.name : how === "element" ? "element" : step.op === "iteration" ? EACH : null;
  return name === null ? part : values.with(part, { from: values.partFrom(owner.from, name) });
}

// NOT KNOWN (owner): `part`, `cell` and `member` join data from outside
function partOf(values: Values, owner: NamedValue, step: Step): Value {
  const kinds = namedKinds(owner) & ~NULL;
  switch (stepOn(owner, step)) {
    case "part":
      return values.part(objectIn(values, owner), values.name(step.name));
    case "element":
      if ((kinds & ~(LIST | SET | DICT)) !== 0) return values.unknown;
      return values.cell(owner, positionIn(owner, step));
    case "either":
      return values.unknown;
    case "member":
      return owner.outside && step.op !== "iteration"
        ? values.outsideOf(owner, step.name)
        : member(values, owner, step);
  }
}

/** What a built-in member gives, or a loop over the value. */
// NOT KNOWN (owner): only a loop comes here with data from outside, and joins it at the end
function member(values: Values, owner: NamedValue, { op, name }: Step): Value {
  const kinds = namedKinds(owner) & ~NULL;
  // (a list that is empty on every way there gives a loop nothing, whatever its elements were: V30 §23)
  if (op === "iteration" && kinds === LIST && owner.length === 0 && !owner.outside)
    return values.none("what it is made of never comes");
  if (op === "length") return values.of(kindBits("integer"));
  if (op === "values" || op === "keys") {
    if (kinds !== DICT) return values.unknown;
    const element = op === "keys" ? values.of(kindBits("string")) : values.opened(owner).element;
    return values.of(LIST, { element });
  }
  let given = (kinds & (LIST | SET)) !== 0 || kinds === 0 ? values.element(owner) : values.none("what it is made of never comes");
  if (op !== "iteration" && given !== values.nothing) return values.unknown;
  for (const kind of kindsIn(kinds & ~(LIST | SET))) {
    if (op !== "iteration" && isHandleKind(kind)) {
      const property = handleProperty(kind, propertyName(name));
      if (property === undefined) return values.unknown;
      given = values.join(given, values.of(kindBits(property.type) | (property.nullable ? NULL : 0)));
      continue;
    }
    const result = op === "iteration" ? visited(kind) : declaredProperty(kind, name);
    if (result === undefined) return values.unknown;
    given = values.join(given, values.of(kindBits(result)));
  }
  // (outside data beside a range or a text may be a list)
  return op === "iteration" && owner.outside
    ? values.join(given, values.outsideOf(owner, EACH))
    : given;
}

/** What a loop visits of a value by its kind alone: of a dict its keys (V30 §23). */
function visited(kind: ValueKind): ValueKind | undefined {
  return kind === "dict" ? "string" : kindElement(kind);
}

/** Whether each element `steps` pass is one of a list whose positions are known. */
export function placed(values: Values, value: Value, steps: readonly Step[]): boolean {
  let at = value;
  for (const step of steps) {
    if (at.unknown) return false;
    if (stepOn(at, step) === "element" && !values.placed(at, positionIn(at, step))) return false;
    at = below(values, at, step);
  }
  return true;
}

/**
 * `value` with what `steps` lead to changed. An element whose position is not known may be any, so the change is one more
 * of what they may be; with `exact`, for a test, it changes nothing then.
 */
// NOT KNOWN (at): `below` joins data from outside
export function changed(
  values: Values,
  value: Value,
  steps: readonly Step[],
  change: (at: Value) => Value,
  exact = false,
): Value {
  const owners: NamedValue[] = [];
  let at = value;
  for (const step of steps) {
    if (at.unknown) return value;
    const how = stepOn(at, step);
    // (a dict's `values` and `keys` are lists that nothing holds, #2378)
    if (how === "member") return value;
    if (how === "either") return values.unknown;
    if (exact && how === "element" && !values.placed(at, positionIn(at, step))) return value;
    owners.push(at);
    // (what stands in a value that may also be of another kind is not known, so neither is what a store there leaves)
    const mixed = (namedKinds(at) & ~(how === "part" ? OBJECT | NULL : NULL | LIST | SET | DICT)) !== 0;
    at = below(values, at, step);
    if (mixed && at.unknown && owners.length < steps.length)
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
/** An object without the other kinds a value may be of that have no property of a script's own name: a read of one stops. */
// NOT KNOWN (owner): keeps the marks
function objectIn(values: Values, owner: NamedValue): Value {
  const kinds = namedKinds(owner) & ~NULL;
  return kinds === OBJECT || (kinds & OBJECT) === 0 || (kinds & ~(OBJECT | PLAIN)) !== 0
    ? owner
    : values.with(owner, {
        kinds: namedKinds(owner) & (OBJECT | NULL),
        element: null,
        cells: null,
        length: null,
      });
}
const PLAIN = LIST | SET | WHOLE | FRACTION | kindBits("string") | kindBits("boolean");


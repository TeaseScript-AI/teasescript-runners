/**
 * Whether a value fits a type, and what goes on from a place that takes it: the only two questions that hold a value
 * against a type.
 */
import {
  type Arm,
  isNoValue,
  isNull,
  isOpen,
  mayBeEmpty,
  MAY_BE_EMPTY,
  type Part,
  type PartName,
  type Value,
  type Values,
} from "./values.js";

/** When the script comes there, does it go right (owner decisions 32 to 35, 196190 on #7927)? */
export type Fit = "always" | "perhaps" | "never";

/** Whether nothing is asked of what goes into it: nobody can know it, or nothing showed a kind yet. */
export const takesAll = ({ arms }: Value): boolean =>
  arms.every(isNull) || arms.some(({ kind }) => kind === "unknown");

/** Of several lists that a type takes the best one counts. */
export function fits(value: Value, type: Value): Fit {
  if (takesAll(type)) return "always";
  return together(value.arms.map((arm) => armFits(arm, type)));
}
function together(all: readonly Fit[]): Fit {
  if (all.every((fit) => fit === "always")) return "always";
  return all.every((fit) => fit === "never") ? "never" : "perhaps";
}
function armFits(arm: Arm, type: Value): Fit {
  if (isNoValue(arm)) return "always";
  if (isOpen(arm)) return "perhaps";
  const found = type.arms.flatMap((row) => (row.kind === arm.kind ? [partsFit(arm, row)] : []));
  if (found.includes("always")) return "always";
  return found.includes("perhaps") ? "perhaps" : "never";
}
/** What {@link partsFit} said of two arms. The same two meet again at every level of a deep list. */
const known = new WeakMap<Arm, WeakMap<Arm, Fit>>();
function partsFit(arm: Arm, row: Arm): Fit {
  let rows = known.get(arm);
  if (rows === undefined) known.set(arm, (rows = new WeakMap()));
  let fit = rows.get(row);
  if (fit === undefined) rows.set(row, (fit = partsFitAnew(arm, row)));
  return fit;
}
function partsFitAnew(arm: Arm, row: Arm): Fit {
  let all: Fit = "always";
  for (const [step, { value }] of arm.parts) {
    const asked = row.parts.get(step)?.value;
    const own = asked === undefined ? "always" : fits(value, asked);
    // (an empty list goes right, whatever it is a list of: 197736 on #7927, point 6)
    if (own === "never" && !mayBeEmpty(arm)) return "never";
    if (own !== "always") all = "perhaps";
  }
  return all;
}

/** What of a value does not fit, as far as its kind is known. */
// DEPTH: a value is at most DEEPEST lists deep.
export function misfitsOf(values: Values, value: Value, type: Value): Value {
  if (takesAll(type)) return values.none;
  values.opens(value.arms.length * type.arms.length);
  const isKnownMisfit = (arm: Arm): boolean =>
    !isOpen(arm) &&
    !isNoValue(arm) &&
    type.arms.every(
      (row) =>
        row.kind !== arm.kind ||
        [...arm.parts].some(([step, { value: part }]) => {
          const asked = row.parts.get(step)?.value;
          return asked !== undefined && misfitsOf(values, part, asked) !== values.none;
        }),
    );
  return values.only(value, isKnownMisfit);
}
/** What is not known in a value, at any level, where the type asks for a kind. */
// DEPTH: a value is at most DEEPEST lists deep.
export function doubtIn(values: Values, value: Value, type: Value): "outside" | "unknown" | null {
  if (takesAll(type)) return null;
  values.opens(value.arms.length * type.arms.length);
  const found = [values.openIn(value)];
  for (const arm of value.arms)
    for (const row of type.arms)
      if (row.kind === arm.kind)
        for (const [step, { value: part }] of arm.parts)
          found.push(doubtIn(values, part, row.parts.get(step)?.value ?? values.unknown));
  return found.includes("outside") ? "outside" : found.includes("unknown") ? "unknown" : null;
}
/** All of a value that may stop a line which asks for this type: what does not fit, and what nobody knows. */
export function wrongIn(values: Values, value: Value, type: Value): Value {
  const doubt = doubtIn(values, value, type);
  const misfits = misfitsOf(values, value, type);
  return doubt === null ? misfits : values.join(misfits, values.withoutNull(values[doubt]));
}

/** A type with what a value widens in it (V30 §12): a `null` makes it optional, a fraction a number. */
// DEPTH: a value is at most DEEPEST lists deep.
export function widened(values: Values, type: Value, value: Value): Value {
  let wide = values.join(type, values.onlyNull(value));
  if (values.has(value, "fraction") && values.has(type, "whole"))
    wide = values.join(wide, values.fraction);
  const lists = values.lists(value);
  if (lists === values.none || values.isOneOrAnother(wide)) return wide;
  return values.withParts(wide, (part, step) => widened(values, part, values.part(lists, step)));
}
/**
 * A type that takes anything where a list has something that nobody knows: where nobody wrote a type that is held to nothing,
 * and checked where it is used (ADR 0033, decision 3).
 */
// DEPTH: a value is at most DEEPEST lists deep.
export function openedFor(values: Values, value: Value, type: Value): Value {
  const lists = values.lists(value);
  if (lists === values.none) return type;
  return values.withParts(type, (part, step) => {
    const own = values.part(lists, step);
    return values.openIn(own) === null
      ? openedFor(values, own, part)
      : values.join(part, values.unknown);
  });
}

/**
 * What goes on from a place of this type: what fits it, and of what is not known any kind that the type names. The run
 * stops at the rest. What never came goes on as a value of the type, so that one mistake gives one message.
 */
export function into(values: Values, value: Value, type: Value): Value {
  if (values.has(type, "unknown")) return value;
  values.opens(value.arms.length * type.arms.length);
  let sum = values.none;
  for (const arm of value.arms)
    sum = values.join(
      sum,
      isOpen(arm) || isNoValue(arm) ? values.withoutNull(type) : armInto(values, arm, type),
    );
  return sum;
}
function armInto(values: Values, arm: Arm, type: Value): Value {
  let sum = values.none;
  const rows = type.arms.filter((row) => row.kind === arm.kind);
  const best = rows.filter((row) => partsFit(arm, row) === "always");
  for (const row of best.length > 0 ? best : rows) {
    if (partsFit(arm, row) === "never") continue;
    const parts = new Map<PartName, Part>();
    let { size } = arm;
    for (const [step, { value, surely }] of arm.parts) {
      const asked = row.parts.get(step)?.value;
      const own = asked === undefined ? value : into(values, value, asked);
      if (own === values.none && mayBeEmpty(arm)) size = MAY_BE_EMPTY;
      parts.set(step, { value: own, surely });
    }
    sum = values.join(sum, values.of([values.arm(arm.kind, parts, size)]));
  }
  return sum;
}

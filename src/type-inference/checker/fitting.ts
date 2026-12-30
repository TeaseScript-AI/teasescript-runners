/**
 * Whether a value fits a type, and what goes on from a place that takes it: the only two questions that hold a value
 * against a type.
 */
import {
  type Arm,
  isNull,
  isOpen,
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

/** Of several lists that a type takes the best one counts, and a list that may be empty may fit any. */
export function fits(value: Value, type: Value): Fit {
  if (takesAll(type)) return "always";
  return together(value.arms.map((arm) => armFits(arm, type)));
}
function together(all: readonly Fit[]): Fit {
  if (all.every((fit) => fit === "always")) return "always";
  return all.every((fit) => fit === "never") ? "never" : "perhaps";
}
function armFits(arm: Arm, type: Value): Fit {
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
    if (own === "never" && !arm.mayBeEmpty) return "never";
    if (own !== "always") all = "perhaps";
  }
  return all;
}

/** What of a value does not fit, as far as its kind is known. */
// DEPTH: a value is at most DEEPEST lists deep.
export function misfitsOf(values: Values, value: Value, type: Value): Value {
  if (takesAll(type)) return values.none;
  const isKnownMisfit = (arm: Arm): boolean =>
    !isOpen(arm) &&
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

/**
 * What goes on from a place of this type: what fits it, and of what is not known any kind that the type names. The run
 * stops at the rest. A type that says no kind yet lets none through, but a `null` of which that is known.
 */
export function into(values: Values, value: Value, type: Value): Value {
  if (values.has(type, "unknown")) return value;
  if (type.arms.every(isNull) && value.arms.some(isOpen)) return values.none;
  let sum = values.none;
  for (const arm of value.arms)
    sum = values.join(sum, isOpen(arm) ? values.withoutNull(type) : armInto(values, arm, type));
  return sum;
}
function armInto(values: Values, arm: Arm, type: Value): Value {
  let sum = values.none;
  for (const row of type.arms) {
    if (row.kind !== arm.kind || partsFit(arm, row) === "never") continue;
    const parts = new Map<PartName, Part>();
    for (const [step, { value, surely }] of arm.parts) {
      const asked = row.parts.get(step)?.value;
      parts.set(step, { value: asked === undefined ? value : into(values, value, asked), surely });
    }
    sum = values.join(sum, values.of([values.arm(arm.kind, parts, arm.mayBeEmpty)]));
  }
  return sum;
}

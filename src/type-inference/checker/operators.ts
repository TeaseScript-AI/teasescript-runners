/** What each operator takes, what it gives, and what it makes of values that are written out: one row for each. */
import { compareCodePoints } from "../../code-points.js";
import type { Compare, Sum } from "./graph.js";
import type { Fit } from "./fitting.js";
import { type Arm, isOpen, type Value, type Values } from "./values.js";

type Operator = Sum["operator"] | Compare["operator"];
type Scalar = string | number;

interface Row {
  /** Whether it takes two texts, beside two numbers (V30 §4). */
  readonly takesTexts: boolean;
  /** What two numbers or two texts give; two known values can also go past what a number holds. */
  readonly of: (a: Scalar, b: Scalar) => Scalar | boolean;
}
const order = (a: Scalar, b: Scalar): number =>
  typeof a === "string" ? compareCodePoints(a, String(b)) : a - Number(b);
const ROWS: Readonly<Record<Operator, Row>> = {
  "+": { takesTexts: true, of: (a, b) => (typeof a === "string" ? `${a}${b}` : a + Number(b)) },
  "-": { takesTexts: false, of: (a, b) => Number(a) - Number(b) },
  "<": { takesTexts: true, of: (a, b) => order(a, b) < 0 },
  "<=": { takesTexts: true, of: (a, b) => order(a, b) <= 0 },
  ">": { takesTexts: true, of: (a, b) => order(a, b) > 0 },
  ">=": { takesTexts: true, of: (a, b) => order(a, b) >= 0 },
};
export const takesTexts = (operator: Operator): boolean => ROWS[operator].takesTexts;

/** What two known values give, or undefined where the operator does not take them. */
export function calculated(
  operator: Operator,
  a: unknown,
  b: unknown,
): Scalar | boolean | undefined {
  const row = ROWS[operator];
  const areNumbers = typeof a === "number" && typeof b === "number";
  const areTexts = typeof a === "string" && typeof b === "string";
  if (!areNumbers && !(areTexts && row.takesTexts)) return undefined;
  const found = row.of(a, b);
  return typeof found === "number" && !Number.isFinite(found) ? undefined : found;
}

type Family = "number" | "text";
const familyOf = ({ kind }: Arm): Family | null =>
  kind === "whole" || kind === "fraction" ? "number" : kind === "string" ? "text" : null;
/** The families that an arm may be of here: that of its kind, or any that the operator takes. */
function familiesOf(arm: Arm, { takesTexts: takes }: Row): readonly Family[] {
  if (isOpen(arm)) return takes ? ["number", "text"] : ["number"];
  const own = familyOf(arm);
  return own === null || (own === "text" && !takes) ? [] : [own];
}

/** What `+` or `-` gives where it goes right. A sum of two numbers of which one is a fraction may be whole again. */
export function resultOf(values: Values, operator: Sum["operator"], a: Value, b: Value): Value {
  const row = ROWS[operator];
  let sum = values.none;
  for (const x of a.arms)
    for (const y of b.arms)
      for (const family of familiesOf(x, row))
        if (familiesOf(y, row).includes(family))
          sum = values.join(sum, family === "text" ? values.string : numberOf(values, x, y));
  return sum;
}
function numberOf(values: Values, x: Arm, y: Arm): Value {
  if (x.kind === "whole" && y.kind === "whole") return values.whole;
  const isOneFraction = (x.kind === "whole" || y.kind === "whole") && !isOpen(x) && !isOpen(y);
  return isOneFraction ? values.fraction : values.number;
}
/** What it gives as far as the kinds say, where the values that come do not go together. */
export function meantOf(values: Values, operator: Sum["operator"], a: Value, b: Value): Value {
  const isText = values.has(a, "string") || values.has(b, "string");
  return isText && ROWS[operator].takesTexts ? values.string : values.whole;
}

/** Whether two values go together, and what of each side does not or is not known. */
interface PairFit {
  readonly is: Fit;
  readonly left: Value;
  readonly right: Value;
}
export function pairFits(values: Values, operator: Operator, a: Value, b: Value): PairFit {
  const row = ROWS[operator];
  const isTaken = (arm: Arm): boolean => familiesOf(arm, row).length > 0;
  const goTogether = (x: Arm, y: Arm): boolean =>
    familiesOf(x, row).some((family) => familiesOf(y, row).includes(family));
  const pairs = a.arms.flatMap((x) => b.arms.map((y) => [x, y] as const));
  const right = pairs.filter(([x, y]) => goTogether(x, y));
  const isOpenPair = pairs.some(([x, y]) => isOpen(x) || isOpen(y));
  if (right.length === pairs.length && !isOpenPair)
    return { is: "always", left: values.none, right: values.none };
  // A kind is wrong that the operator never takes, or that goes with none of the kinds beside it which it does take.
  // Where each goes with some and not with all, both sides have a part in it.
  const wrongIn = (own: Value, other: Value): Value => {
    const beside = other.arms.filter(isTaken);
    return values.only(own, (arm) => {
      if (isOpen(arm) || !isTaken(arm)) return true;
      return beside.length > 0 && !beside.some((each) => goTogether(arm, each));
    });
  };
  const [left, rest] = [wrongIn(a, b), wrongIn(b, a)];
  const is = right.length === 0 ? "never" : "perhaps";
  const isMixed = left === values.none && rest === values.none;
  return isMixed ? { is, left: a, right: b } : { is, left, right: rest };
}

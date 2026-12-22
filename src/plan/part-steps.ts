import type { PartStep } from "./model.js";

/**
 * Each shape of a part step as the plan stores it, by name: a shape given its own row needs a handler in every
 * `PartStepReader`. Checked below: `PartStep` is exactly their union, and no row is a union or has an optional field or
 * a field of a union type. Not checked: a fixed key set for a pattern index signature, or an old field's new meaning.
 */
export interface PartStepShapes {
  readonly property: { readonly property: string };
  readonly elements: { readonly element: true };
}

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Joined<T> = (T extends unknown ? (each: T) => void : never) extends (each: infer J) => void
  ? J
  : never;
type OneType<T> = [T] extends [Joined<T>] ? true : false;
/** A closed row: one object type, no string or number index, required fields each of one primitive or literal type. */
type Closed<R> =
  OneType<R> extends false
    ? false
    : string extends keyof R
      ? false
      : number extends keyof R
        ? false
        : Same<R, Required<R>> extends false
          ? false
          : false extends {
                [K in keyof R]-?: [R[K]] extends [string | number | boolean]
                  ? OneType<R[K]>
                  : false;
              }[keyof R]
            ? false
            : true;
type OpenRow = {
  [S in keyof PartStepShapes]: Closed<PartStepShapes[S]> extends true ? never : S;
}[keyof PartStepShapes];
// (a new shape of `PartStep`, or a field one of its shapes gains, fails here until `PartStepShapes` names it; so does
// a row holding two shapes, as a union, an optional field or a field of a union type, by the row's name)
const everyShapeNamed: Same<PartStep, PartStepShapes[keyof PartStepShapes]> extends false
  ? false
  : [OpenRow] extends [never]
    ? true
    : OpenRow = true;
void everyShapeNamed;

/** What a reader does at each shape of a part step (`readPartStep`): each reader names every shape listed above. */
export type PartStepReader<R> = {
  readonly [S in keyof PartStepShapes]: (step: PartStepShapes[S]) => R;
};

/** Whether a step is of each shape: exact to its fields, so that no step is of two. */
const IS_SHAPE: {
  readonly [S in keyof PartStepShapes]: (step: PartStep) => step is PartStepShapes[S];
} = {
  property: (step): step is PartStepShapes["property"] =>
    "property" in step && Object.keys(step).length === 1,
  elements: (step): step is PartStepShapes["elements"] =>
    "element" in step && step.element === true && Object.keys(step).length === 1,
};
// EVIDENCE: invariant: the record's keys are exactly `PartStepShapes`' (its mapped type).
const SHAPES = Object.keys(IS_SHAPE) as (keyof PartStepShapes)[];

export function readPartStep<R>(step: PartStep, reader: PartStepReader<R>): R {
  for (const shape of SHAPES) {
    if (!IS_SHAPE[shape](step)) continue;
    // EVIDENCE: invariant: `IS_SHAPE[shape]` has just shown `step` to be `PartStepShapes[shape]`.
    return (reader[shape] as (step: PartStep) => R)(step);
  }
  throw new Error(`A part step of no shape: ${JSON.stringify(step)}.`);
}

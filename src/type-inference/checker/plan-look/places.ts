import type { PlanSourceLocation, TypePlan } from "../../../plan/model.js";
import type { CheckedPlace, PlannedCheck } from "../../backend.js";

/** A place of the plan that takes a value, or that stops the Tease, with the check that the plan makes there. */
export interface Found {
  readonly kind: CheckedPlace["kind"];
  readonly span: PlanSourceLocation;
  /** The variable that an `after` looks at. */
  readonly name: string | null;
  readonly check: PlannedCheck["check"] | null;
  /** The type that the creator wrote for the place, as the plan has it, or the variable that `index` stores into. */
  readonly written: TypePlan | { readonly variable: string; readonly index: number } | null;
  readonly at: At;
}

/** Where the plan does it: `index` is null for a value that stands beside the instructions, as an enum's does. */
export interface At {
  readonly index: number | null;
  /** Whether it stands inside a value whose own check no value passes. */
  readonly isInStop: boolean;
}

/** A function or a block that the plan runs, by the call or the block in the source. */
export interface FoundRun {
  readonly what: "call" | "block";
  readonly span: PlanSourceLocation;
  readonly functionId: number;
}

export interface FoundInBody {
  readonly places: readonly Found[];
  readonly runs: readonly FoundRun[];
}

export const isSameSpan = (left: PlanSourceLocation, right: PlanSourceLocation): boolean =>
  left.so === right.so && left.eo === right.eo;

export const spanKey = ({ so, eo }: PlanSourceLocation): string => `${so} ${eo}`;

export const placeKey = (
  kind: CheckedPlace["kind"],
  span: PlanSourceLocation,
  name: string | null,
): string => `${kind} ${spanKey(span)} ${name ?? ""}`;

/** A check as text: equal where the two are the same check. */
export const wordsOf = (check: PlannedCheck["check"]): string =>
  JSON.stringify(
    "by" in check
      ? [check.by.map(({ when, type }) => [when, type]), check.otherwise, check.name, check.place]
      : "first" in check
        ? ["first", check.type ?? null, check.place]
        : [check.type, check.place],
  );

export class PlanLookError extends Error {
  public constructor(body: string, line: number, what: string) {
    super(`The look at the finished plan: ${body}, line ${line + 1}: ${what}.`);
    this.name = "PlanLookError";
  }
}

import type { PlaceId, SourceSite } from "../../graph.js";
import { withoutEmpty } from "../exact-path.js";
import { makeItem, REASON, type Item, type ItemScope } from "../items.js";
import { lineItems } from "../operator-table.js";
import { keptSteps } from "../budget.js";
import { propertyName, propertyStep } from "../projection-steps.js";
import type { ValueConstraint } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { weightedOrLineCall, type WeightedOrLineShape } from "../slice-syntax/operand-rules.js";
import type { Work } from "../solver.js";
import type { FlowSink } from "./contributions.js";
import { unknownItem } from "./kinds.js";

/** The items of `value` at `path` in the view that asks, its flow passed where the view keeps one. */
export type PathRead = (
  value: PlaceId,
  path: readonly string[],
  flow: FlowSink | null,
) => Work<readonly Item[]>;

/** The shape (`weightedOrLineCall`) of a call of `randomWeighted`, `linearRegression` or `predict`; `null` for another. */
export function weightedOrLineOf(
  constraint: ValueConstraint,
  program: AnalysisInput,
): WeightedOrLineShape | null {
  if (constraint.kind !== "operation") return null;
  const { family, name } = constraint.contract;
  if (family !== "random" && family !== "listFunction") return null;
  const syntax = program.syntaxAt(constraint.site);
  return syntax?.kind === "callExpression" ? (weightedOrLineCall(name, syntax) ?? null) : null;
}

const SLOPE = propertyStep("slope");
const INTERCEPT = propertyStep("intercept");
const R2 = propertyStep("r2");
const START = propertyStep("start");

/** A line's properties (V30 §16), its whole set: any other is missing. */
const LINE_FIELDS: readonly string[] = [SLOPE, INTERCEPT, R2, START].map(propertyName);

/**
 * The property names at `path` below such a result, as `weightedOrLineItems` gives its kinds: a line's at its top; a
 * weighted list's chosen element's, `"element"`: its list's elements' at `path`, which the caller reads; none below a
 * key, a line's part or `predict`'s value.
 */
export function weightedOrLineNames(
  shape: WeightedOrLineShape,
  path: readonly string[],
): readonly string[] | "element" {
  if (shape.name === "randomWeighted") return shape.steps.weight === undefined ? [] : "element";
  return shape.name === "linearRegression" && path.length === 0 ? LINE_FIELDS : [];
}

/**
 * The items at `rest` below the result of a call of `randomWeighted`, `linearRegression` or `predict` in its shape
 * (`weightedOrLineCall`), each what a call that succeeds gives (V30 §4, §16): a weighted dict's key, text (V30 §40); a
 * copy of a list's element by `weight:` (V30 §4); a line `{ slope, intercept, r2, start }`, its amounts of y's kind and
 * its start of x's (0 without `x:`); `predict`'s value of its line's slope's kind.
 */
export function* weightedOrLineItems(
  shape: WeightedOrLineShape,
  args: readonly PlaceId[],
  rest: readonly string[],
  read: PathRead,
  scope: ItemScope,
  site: SourceSite,
  flow: FlowSink | null,
): Work<Item[]> {
  scope.work.charge("operatorSteps", 1);
  const first = args[0]!;
  // (an argument's own unknowns beside its items at `path`, as `min` reads its list; where the result `carries` them, as
  // a chosen element does, each read takes a child of the flow, kept under its filter as a `get`'s element is)
  function* below(path: readonly string[], carries: boolean): Work<Item[]> {
    scope.work.charge("operatorSteps", 1);
    const unknowns = carries ? (flow?.child() ?? null) : null;
    const element = carries ? (flow?.child() ?? null) : null;
    const own = (yield* read(first, [], unknowns)).filter((item) => item.tag === "unknown");
    const items = yield* read(first, path, element);
    if (unknowns !== null && own.length > 0) flow!.attach(unknowns, "unknown");
    if (element !== null) flow!.attach(element, "selected", "withoutEmpty");
    return withoutEmpty([...own, ...items]);
  }
  if (shape.name === "randomWeighted")
    return shape.steps.weight === undefined
      ? rest.length === 0
        ? [makeItem("string")]
        : []
      : // #1668: a chosen element's reads take the flow
        yield* below(keptSteps(scope.work, ["element"], rest), true);
  if (shape.name === "predict")
    // #1668: the line's rows make a new result, as the operator table does
    return rest.length === 0 ? lineItems("amount", yield* below([SLOPE], false), scope, site) : [];
  if (rest.length === 0) return [makeItem("object")];
  if (rest.length > 1) return [];
  const y = shape.steps.y === undefined ? ["element"] : ["element", shape.steps.y];
  if (rest[0] === SLOPE || rest[0] === INTERCEPT)
    // #1668: the line's rows make a new result, as the operator table does
    return lineItems("amount", yield* below(y, false), scope, site);
  if (rest[0] === R2) return [makeItem("number")];
  if (rest[0] !== START) return [unknownItem(REASON.missing)];
  return shape.steps.x === undefined
    ? [makeItem("integer")]
    : // #1668: the line's rows make a new result, as the operator table does
      lineItems("position", yield* below(["element", shape.steps.x], false), scope, site);
}

import type { Expression } from "../../../ast.js";
import { KnownValues } from "../../../static-evaluation.js";
import type { PlaceId, SourceSite } from "../../graph.js";
import { withoutEmpty } from "../exact-path.js";
import { makeItem, REASON, type Item, type ItemScope } from "../items.js";
import { lineItems } from "../operator-table.js";
import { keptSteps } from "../budget.js";
import { propertyName, propertyStep } from "../projection-steps.js";
import type { ValueConstraint } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained, retainedModule } from "../retained/retained.js";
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

/** The step of the property a line's selector names; `null` where the compiler does not know its text. */
type SelectorStep = string | null;

/** What decides such a call's items: whether it takes a `weight:`, and the properties its `y:` and `x:` name. */
export interface WeightedOrLine {
  readonly name: WeightedOrLineShape["name"];
  readonly weighted: boolean;
  readonly y: SelectorStep | undefined;
  readonly x: SelectorStep | undefined;
}

/** By program: each variable's read that keeps its first value, with that value's expression (`knownValue`). */
const INITIALIZERS = retainedModule<AnalysisInput, Map<Expression, Expression>>(
  "weighted-line-results.INITIALIZERS",
  "weakMap",
);
/** By program: the step of each selector asked for. */
const STEPS = retainedModule<AnalysisInput, Map<Expression, SelectorStep>>(
  "weighted-line-results.STEPS",
  "weakMap",
);

function initializersOf(program: AnalysisInput): ReadonlyMap<Expression, Expression> {
  let initializers = INITIALIZERS().get(program);
  if (initializers !== undefined) return initializers;
  initializers = Retained.map("weighted-line-results.INITIALIZERS[]");
  program.work.charge("indexSteps", program.constraints.length);
  for (const constraint of program.constraints) {
    if (constraint.kind !== "knownValue") continue;
    const { site } = program.place(constraint.occurrence);
    const read = site === null ? null : program.syntaxAt(site);
    const initializer = program.syntaxAt(constraint.initializer);
    if (read !== null && initializer !== null) initializers.set(read, initializer);
  }
  INITIALIZERS().set(program, initializers);
  return initializers;
}

function selectorStep(selector: Expression, program: AnalysisInput): SelectorStep {
  let steps = STEPS().get(program);
  if (steps === undefined)
    STEPS().set(program, (steps = Retained.map("weighted-line-results.STEPS[]")));
  let step = steps.get(selector);
  if (step === undefined) {
    const initializers = initializersOf(program);
    // (a fold per selector, so no selector's answer depends on the work another spent)
    const text = new KnownValues((identifier) => initializers.get(identifier)).known(selector);
    step = typeof text === "string" ? propertyStep(text) : null;
    steps.set(selector, step);
  }
  return step;
}

/** What decides the items of a call of `randomWeighted`, `linearRegression` or `predict`; `null` for another. */
export function weightedOrLineOf(
  constraint: ValueConstraint,
  program: AnalysisInput,
): WeightedOrLine | null {
  if (constraint.kind !== "operation") return null;
  const { family, name } = constraint.contract;
  if (family !== "random" && family !== "listFunction") return null;
  const syntax = program.syntaxAt(constraint.site);
  const shape = syntax?.kind === "callExpression" ? weightedOrLineCall(name, syntax) : null;
  if (shape === null || shape === undefined) return null;
  const { weight, x, y } = shape.selectors;
  return {
    name: shape.name,
    weighted: weight !== undefined,
    y: y === undefined ? undefined : selectorStep(y, program),
    x: x === undefined ? undefined : selectorStep(x, program),
  };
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
  shape: WeightedOrLine,
  path: readonly string[],
): readonly string[] | "element" {
  if (shape.name === "randomWeighted") return shape.weighted ? "element" : [];
  return shape.name === "linearRegression" && path.length === 0 ? LINE_FIELDS : [];
}

/**
 * The items at `rest` below such a call's result, where it succeeds (V30 §4, §16, §40): a weighted dict's key, text; a
 * list's chosen element; a line's amounts of y's kind and its start of x's (0 without `x:`), unknown where the property
 * is, which the route refuses (`lineSelectors`); `predict`'s value of its line's slope's kind.
 */
export function* weightedOrLineItems(
  shape: WeightedOrLine,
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
    return !shape.weighted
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
  if (rest[0] === SLOPE || rest[0] === INTERCEPT) {
    if (shape.y === null) return [unknownItem(REASON.opaque)];
    const y = shape.y === undefined ? ["element"] : ["element", shape.y];
    // #1668: the line's rows make a new result, as the operator table does
    return lineItems("amount", yield* below(y, false), scope, site);
  }
  if (rest[0] === R2) return [makeItem("number")];
  if (rest[0] !== START) return [unknownItem(REASON.missing)];
  if (shape.x === null) return [unknownItem(REASON.opaque)];
  return shape.x === undefined
    ? [makeItem("integer")]
    : // #1668: the line's rows make a new result, as the operator table does
      lineItems("position", yield* below(["element", shape.x], false), scope, site);
}

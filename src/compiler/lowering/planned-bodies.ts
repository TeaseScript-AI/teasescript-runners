import type {
  Block,
  CallExpression,
  Expression,
  FunctionDeclaration,
  Statement,
} from "../../ast.js";
import { unwrap } from "../../expression-children.js";
import type { AddCheckPlan, TypeCheckPlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import {
  NO_CORE_CHECKS,
  type ByValueCheck,
  type CheckedPlace,
  type CoreRuntimeChecks,
  type PlannedBodies,
  type PlannedBody,
  type PlannedCheck,
  type RuntimeCheckSite,
} from "../../type-inference/backend.js";

/** One function of the plan: a declaration, in one of its bodies where the type check says which it has. */
export interface PlannedFunction {
  readonly declaration: FunctionDeclaration;
  readonly body: PlannedBody | null;
  /** Which of the declaration's bodies it is, from 1. */
  readonly number: number;
}

/** Every function of a file in the plan's order: a declaration once for each of its bodies. */
export function plannedFunctions(
  declarations: readonly FunctionDeclaration[],
  bodies: PlannedBodies["functions"] | null,
): readonly PlannedFunction[] {
  if (bodies === null)
    return declarations.map((declaration) => ({ declaration, body: null, number: 1 }));
  return declarations.flatMap((declaration) => {
    const own = bodies.get(declaration);
    if (own === undefined || own.length === 0)
      throw new TypeError(
        `Function '${declaration.name.name}' reached compilation without a body.`,
      );
    return own.map((body, index) => ({ declaration, body, number: index + 1 }));
  });
}

/** Whether the plan holds some function more than once. */
export function repeatsFunctions({ functions }: PlannedBodies): boolean {
  return [...functions.values()].some((own) => own.length > 1);
}

/** What a variable has to hold behind a line. */
export interface LookAt {
  readonly name: string;
  readonly check: TypeCheckPlan;
}

/** The checks of the code being compiled, as the lowering looks them up, and the bodies that this code runs. */
export interface ChecksInForce {
  readonly typeChecks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan>;
  readonly coreChecks: CoreRuntimeChecks;
  /** Of the `null` that a function gives at its end, and at each `return` without a value. */
  readonly endCheck: TypeCheckPlan | null;
  readonly bareReturns: ReadonlyMap<Statement, TypeCheckPlan>;
  /** The lines at which this code stops, and the looks at a variable behind a line. */
  readonly closed: ReadonlyMap<Statement, TypeCheckPlan>;
  readonly after: ReadonlyMap<Statement, readonly LookAt[]>;
  readonly standing: ReadonlyMap<Statement, ByValueCheck>;
  /** `null`: each function has one body, and the type check names none. */
  readonly runs: PlannedBody["runs"] | null;
}

/** The checks of a project whose functions have one body each, the same for all its code. */
export function projectChecks(
  typeChecks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan> = new Map(),
  coreChecks: CoreRuntimeChecks = NO_CORE_CHECKS,
): ChecksInForce {
  return {
    typeChecks,
    coreChecks,
    endCheck: null,
    bareReturns: new Map(),
    closed: new Map(),
    after: new Map(),
    standing: new Map(),
    runs: null,
  };
}

/** The checks of one body. */
export function checksOf({ checks, runs }: PlannedBody): ChecksInForce {
  const typeChecks = new Map<RuntimeCheckSite, TypeCheckPlan>();
  const cellChecks = new Map<Expression, TypeCheckPlan>();
  const addChecks = new Map<CallExpression, AddCheckPlan>();
  const bareReturns = new Map<Statement, TypeCheckPlan>();
  const ends = new Map<FunctionDeclaration, TypeCheckPlan>();
  const closed = new Map<Statement, TypeCheckPlan>();
  const after = new Map<Statement, LookAt[]>();
  const standing = new Map<Statement, ByValueCheck>();
  for (const { place, check } of checks) {
    switch (place.kind) {
      case "store":
      case "argument":
      case "default":
        put(typeChecks, place.node, fitOf(place, check));
        continue;
      case "return":
        if (place.node.value === null) put(bareReturns, place.node, fitOf(place, check));
        else put(typeChecks, place.node, fitOf(place, check));
        continue;
      case "cell":
      case "shown":
        put(cellChecks, unwrap(place.node), fitOf(place, check));
        continue;
      case "add":
        if ("first" in check) put(addChecks, place.node, check);
        else put(typeChecks, place.node, fitOf(place, check));
        continue;
      case "closed":
        put(closed, place.node, fitOf(place, check));
        continue;
      case "after": {
        const look = { name: place.name, check: fitOf(place, check) };
        const looks = after.get(place.node);
        if (looks === undefined) after.set(place.node, [look]);
        else looks.push(look);
        continue;
      }
      case "standing":
        if (!("by" in check))
          throw new TypeError(`No value chooses the check of a '${place.kind}'.`);
        put(standing, place.node, check);
        continue;
      case "end":
        put(ends, place.node, fitOf(place, check));
        continue;
    }
    place satisfies never;
  }
  const [endCheck = null] = ends.values();
  const coreChecks = { ...NO_CORE_CHECKS, cellChecks, addChecks };
  return { typeChecks, coreChecks, endCheck, bareReturns, closed, after, standing, runs };
}

/** The check of a place that takes a fit against one type. */
function fitOf(place: CheckedPlace, check: PlannedCheck["check"]): TypeCheckPlan {
  if ("by" in check || "first" in check)
    throw new TypeError(`The check of a '${place.kind}' is no fit against one type.`);
  return check;
}

/** One place has one check: a second one would take the first one's place without a word. */
function put<Node extends { readonly span: SourceSpan }, Check>(
  checks: Map<Node, Check>,
  node: Node,
  check: Check,
): void {
  if (checks.has(node))
    throw new TypeError(`Two checks of one place on line ${node.span.start.line + 1}.`);
  checks.set(node, check);
}

/** The body that a call runs or a line shows, which a type check that names bodies has to name for each. */
export function bodyRunBy(runs: PlannedBody["runs"], node: CallExpression | Block): PlannedBody {
  const body = runs.get(node);
  if (body === undefined)
    throw new TypeError(
      `Line ${node.span.start.line + 1} runs a body that the type check does not name.`,
    );
  return body;
}

import type {
  Block,
  CallExpression,
  Expression,
  FunctionDeclaration,
  Statement,
} from "../../ast.js";
import type { TypeCheckPlan } from "../../plan/model.js";
import {
  type BranchSide,
  NO_CORE_CHECKS,
  type CoreRuntimeChecks,
  type PlannedBody,
  type RuntimeCheckSite,
} from "../../type-inference/backend.js";

/** The bodies of one file, where the type check says which there are (`PlannedBodies`). */
export interface FileBodies {
  readonly file: PlannedBody;
  readonly functions: ReadonlyMap<FunctionDeclaration, readonly PlannedBody[]>;
}

/** One function of the plan: a declaration in one of its bodies. */
export interface PlannedFunction {
  readonly declaration: FunctionDeclaration;
  readonly body: PlannedBody | null;
  /** Which of the declaration's bodies it is, from 1. */
  readonly number: number;
}

/** Every function of a file in the plan's order: a declaration once for each of its bodies. */
export function plannedFunctions(
  declarations: readonly FunctionDeclaration[],
  bodies: FileBodies | null,
): readonly PlannedFunction[] {
  return declarations.flatMap((declaration) =>
    (bodies?.functions.get(declaration) ?? [null]).map((body, index) => ({
      declaration,
      body,
      number: index + 1,
    })),
  );
}

/** The checks of the code that is being compiled, as the lowering looks them up, and the bodies that this code runs. */
export interface ChecksInForce {
  readonly typeChecks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan>;
  readonly coreChecks: CoreRuntimeChecks;
  /** What stands at the start of a side that this body never takes. */
  readonly sideChecks: ReadonlyMap<Statement, SideChecks>;
  /** What stands at the end of a function that promises a value and may come there. */
  readonly endCheck: TypeCheckPlan | null;
  readonly runs: ReadonlyMap<CallExpression | Block, PlannedBody>;
}
export type SideChecks = { readonly [K in BranchSide]?: TypeCheckPlan };

/** The checks of one body. A kind of check that the lowering does not read here does not compile. */
export function checksOf({ checks, runs }: PlannedBody): ChecksInForce {
  const typeChecks = new Map<RuntimeCheckSite, TypeCheckPlan>();
  const cellChecks = new Map<Expression, TypeCheckPlan>();
  const sideChecks = new Map<Statement, SideChecks>();
  let endCheck: TypeCheckPlan | null = null;
  for (const { place, check } of checks) {
    switch (place.kind) {
      case "store":
      case "argument":
      case "default":
      case "return":
        typeChecks.set(place.node, check);
        break;
      case "cell":
        cellChecks.set(place.node, check);
        break;
      case "side":
        sideChecks.set(place.node, { ...sideChecks.get(place.node), [place.side]: check });
        break;
      case "end":
        endCheck = check;
        break;
      default:
        place satisfies never;
    }
  }
  return { typeChecks, coreChecks: { ...NO_CORE_CHECKS, cellChecks }, sideChecks, endCheck, runs };
}

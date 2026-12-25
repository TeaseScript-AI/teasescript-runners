import { givesNewDictList } from "../dict-operations.js";
import { expressionPlanChildren, heldRoot } from "./expression-children.js";
import type { ExpressionPlan, InstructionPlan, PreparedReferenceExpressionPlan } from "./model.js";
import { isValidatedImmutableInstructionPlan } from "./validated-immutable.js";
import { recordValidationTestWork } from "../validation-testing.js";

interface PreparedSayTemporaryOwnership {
  readonly outputSpeakerIds: ReadonlySet<number>;
  readonly nullableOutputSpeakerIds: ReadonlySet<number>;
  readonly textIds: ReadonlySet<number>;
  readonly contextualSpeakerIds: ReadonlySet<number>;
  readonly nullableContextualSpeakerIds: ReadonlySet<number>;
}

/** What a continuation of the plan needs, from the plan alone. */
export interface ContinuationAnalysis {
  /**
   * The temporaries that `prepareReference` instructions produce, each with whether an attached reference stored there
   * keeps a copy of its root ({@link collectPreparedReferenceTemporaries}).
   */
  readonly preparedReferenceTemporaries: ReadonlyMap<number, boolean>;
  /** Of those, the ones an assignment joins with as its current value ({@link collectCurrentValueTemporaries}). */
  readonly currentValueTemporaries: ReadonlySet<number>;
  readonly preparedSayTemporaryOwnership: PreparedSayTemporaryOwnership;
}

/**
 * The analyses of validated immutable plans. Such a plan cannot change, so its analysis is built on its first
 * validation and kept while the plan lives. Membership in the validated-plan registry decides; any other plan,
 * including one whose root alone is frozen, is analysed afresh each time.
 */
const keptAnalyses = new WeakMap<InstructionPlan, ContinuationAnalysis>();

export function continuationAnalysis(plan: InstructionPlan): ContinuationAnalysis {
  if (!isValidatedImmutableInstructionPlan(plan)) return createContinuationAnalysis(plan);
  let analysis = keptAnalyses.get(plan);
  if (analysis === undefined) {
    analysis = createContinuationAnalysis(plan);
    keptAnalyses.set(plan, analysis);
  }
  return analysis;
}

function createContinuationAnalysis(plan: InstructionPlan): ContinuationAnalysis {
  recordValidationTestWork("continuationAnalyses");
  return {
    preparedReferenceTemporaries: collectPreparedReferenceTemporaries(plan),
    currentValueTemporaries: collectCurrentValueTemporaries(plan),
    preparedSayTemporaryOwnership: collectPreparedSayTemporaryOwnership(plan),
  };
}

/**
 * An attached prepared reference resolves through its variable, and every change that could break its path first fixes
 * it to the value it reaches. Its copy of the root is then read only while a preparation runs: by its own, when a call
 * after the root was read can change the value it selects, and by a later preparation that extends it and keeps a copy
 * too. A path through the `keys` or `values` of a dict is the exception: those lists are made anew each time, so no
 * change of the dict fixes a reference through them, and such a reference, and each one that extends it, falls back to
 * its copy once its path leads nowhere. Only these references keep one.
 */
function collectPreparedReferenceTemporaries(plan: InstructionPlan): ReadonlyMap<number, boolean> {
  const preparations: { readonly temporaryId: number; readonly scan: PreparationScan }[] = [];
  for (const instruction of plan.instructions) {
    if (instruction?.kind !== "prepareReference") continue;
    preparations.push({
      temporaryId: instruction.destinationTemporary,
      scan: scanPreparation(instruction.expression),
    });
  }
  // A producer precedes every use: in plan order a reference is classified before those that extend it.
  const throughDerived = new Set<number>();
  for (const { temporaryId, scan } of preparations) {
    if (scan.derived || scan.leaves.some((leaf) => throughDerived.has(leaf)))
      throughDerived.add(temporaryId);
  }
  // In reverse, the preparations that extend a reference come before it.
  const temporaries = new Map<number, boolean>();
  for (let index = preparations.length - 1; index >= 0; index -= 1) {
    const { temporaryId, scan } = preparations[index]!;
    const keepsRoot =
      temporaries.get(temporaryId) === true || scan.calls || throughDerived.has(temporaryId);
    temporaries.set(temporaryId, keepsRoot);
    if (keepsRoot) for (const leaf of scan.leaves) temporaries.set(leaf, true);
  }
  return temporaries;
}

/**
 * The references that `items += more` reads its current value through when a call or an ask in `more` runs first. Unlike
 * a receiver, such a reference does not follow a change of that value: it is frozen before anything may change it, so
 * the join gets the value as it was read, and a list nothing changed is joined in place (`append`, `entries/support.ts`).
 */
function collectCurrentValueTemporaries(plan: InstructionPlan): ReadonlySet<number> {
  const temporaries = new Set<number>();
  for (const instruction of plan.instructions) {
    if (instruction?.kind !== "assign") continue;
    const { value } = instruction;
    switch (value.kind) {
      case "binary": {
        const left = heldRoot(value.left);
        if (left !== null && left.kind !== "identifier")
          temporaries.add((left satisfies PreparedReferenceExpressionPlan).temporaryId);
        break;
      }
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "identifier":
      case "debugMode":
      case "playerProfileField":
      case "temporary":
      case "preparedReference":
      case "list":
      case "set":
      case "object":
      case "dict":
      case "group":
      case "template":
      case "property":
      case "index":
      case "call":
      case "unary":
      case "unit":
      case "angleUnit":
      case "typeTest":
      case "range":
      case "storageLoad":
      case "tagQuery":
        break;
      default:
        value satisfies never;
    }
  }
  return temporaries;
}

/** What a `prepareReference` expression holds: a call, a dict's `keys` or `values`, and the references it extends. */
interface PreparationScan {
  readonly calls: boolean;
  readonly derived: boolean;
  readonly leaves: readonly number[];
}

function scanPreparation(root: ExpressionPlan): PreparationScan {
  let calls = false;
  let derived = false;
  const leaves: number[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const expression = pending.pop()!;
    switch (expression.kind) {
      case "call":
        calls = true;
        break;
      case "preparedReference":
        leaves.push(expression.temporaryId);
        break;
      case "property":
        if (givesNewDictList(expression.name)) derived = true;
        break;
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "identifier":
      case "debugMode":
      case "playerProfileField":
      case "temporary":
      case "list":
      case "set":
      case "object":
      case "dict":
      case "group":
      case "template":
      case "index":
      case "unary":
      case "unit":
      case "angleUnit":
      case "typeTest":
      case "binary":
      case "range":
      case "storageLoad":
      case "tagQuery":
        break;
      default:
        expression satisfies never;
    }
    // One by one: a wide list must not depend on the host's argument-spread limit.
    for (const child of expressionPlanChildren(expression)) pending.push(child);
  }
  return { calls, derived, leaves };
}

function collectPreparedSayTemporaryOwnership(
  plan: InstructionPlan,
): PreparedSayTemporaryOwnership {
  const outputSpeakerIds = new Set<number>();
  const textIds = new Set<number>();
  const contextualSpeakerIds = new Set<number>();
  const nullableContextualSpeakerIds = new Set<number>();
  const nullableSaySpeakerSources = new Set<number>();
  for (const instruction of plan.instructions) {
    if (instruction === undefined) continue;
    if (instruction.kind === "prepareSaySpeaker") {
      outputSpeakerIds.add(instruction.destinationTemporary);
      if (instruction.speaker === null)
        nullableSaySpeakerSources.add(instruction.destinationTemporary);
    } else if (instruction.kind === "prepareSayText") {
      textIds.add(instruction.destinationTemporary);
    } else if (instruction.kind === "prepareSayContextualSpeaker") {
      contextualSpeakerIds.add(instruction.destinationTemporary);
      if (nullableSaySpeakerSources.has(instruction.speakerTemporary)) {
        nullableContextualSpeakerIds.add(instruction.destinationTemporary);
      }
    }
  }
  return {
    outputSpeakerIds,
    nullableOutputSpeakerIds: nullableSaySpeakerSources,
    textIds,
    contextualSpeakerIds,
    nullableContextualSpeakerIds,
  };
}

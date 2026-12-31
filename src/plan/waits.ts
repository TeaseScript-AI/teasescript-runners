import { DURATION_UNIT_MILLISECONDS, wholeDuration } from "../duration.js";
import { callTarget, expressionPlanChildren } from "./expression-children.js";
import { takersOfHeldResults } from "./held-results.js";
import { instructionExpressions, storeTarget } from "./instruction-expressions.js";
import { hasRole, kindHasRole } from "./instruction-roles.js";
import type { DurationUnitPlan, ExpressionPlan, Instruction, InstructionPlan } from "./model.js";

/**
 * Where a plan's session may wait for the host, and where a block may start without a wait; not checkpoint eligibility,
 * restored waits or Debug stops.
 */
export interface PlanWaits {
  /** The instruction at `index` can leave the session waiting by itself. */
  waitsAt(index: number): boolean;
  /**
   * The instruction at `index` may make a block of this plan due while the script runs (`blocksItMayStart`), so that the
   * block starts without a wait, where `blockStartAfter` puts it; or it takes the result of a step that held due blocks
   * back (`takerOfHeldResult`). Sound, not exact: every block counts. A waiting instruction's catch-up is not marked
   * (`waitsAt`), so `false` does not mean that no block can start there.
   */
  mayStartBlockWithoutWaitingAt(index: number): boolean;
  /**
   * The instruction that takes the result of the step at `index` (`takersOfHeldResults`): the blocks the step held back
   * start after it, or before it, over a question or at a call of the script's own function on the way. `null` where
   * they start right after the step, for any other instruction, and in a plan without blocks.
   */
  takerOfHeldResult(index: number): number | null;
}

type PacedInstruction = Extract<Instruction, { readonly pacing: unknown }>;

/** What of an instruction decides whether it waits by itself: its kind, and its pacing where it has one. */
export type WaitingParts =
  | { readonly kind: Exclude<Instruction["kind"], PacedInstruction["kind"]> }
  | Pick<PacedInstruction, "kind" | "pacing">;

/** Whether the instruction can leave the session waiting by itself; every kind is named, so a new kind is decided here. */
export function instructionWaits(instruction: WaitingParts): boolean {
  switch (instruction.kind) {
    case "say":
      // An instant say shows its message and goes on; any other pacing may hold for reading time.
      return instruction.pacing !== "instant";
    case "wait":
    case "interaction":
    case "capture":
    case "fileStore":
    case "lock":
    case "storageWrite":
    case "playMedia":
      return true;
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "storeTemporary":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "callFunction":
    case "bindSuppliedParameter":
    case "prepareParameterDefault":
    case "beginFunctionDefaults":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "stopAudio":
    case "goto":
    case "transfer":
    case "exit":
    case "end":
      return false;
  }
  instruction satisfies never;
  return true;
}

/** The timer and media methods and property stores whose dispatch reaches a write to the queue of due blocks. */
const HANDLE_METHODS: ReadonlySet<string> = new Set(["pause", "resume", "stop"]);
const HANDLE_STORES: ReadonlySet<string> = new Set([
  "remaining",
  "position",
  "display",
  "repeatDuration",
  "volume",
]);

/** Whether a store into a property of this name may make a block due, which the runtime then starts right after it. */
export const storeMayStartBlock = (property: string): boolean => HANDLE_STORES.has(property);

/** Whether the expression itself calls a method by which a timer or media handle may make a block due. */
export function callMayStartBlock(expression: ExpressionPlan): boolean {
  if (expression.kind !== "call") return false;
  const { method } = callTarget(expression.callee);
  return method !== null && HANDLE_METHODS.has(method.name);
}

export const stopsMedia = (kind: Instruction["kind"]): boolean => kindHasRole(kind, "stopsMedia");

/**
 * long-comment -- the classes of instruction that may make a block due, which only this function counts and the handle-operations test sets against the runtime's queue writers
 * The blocks an instruction may make due while the script runs, which the runtime then starts without a wait. Each
 * class covers what reaches a write to the queue of due blocks in the runtime (`queueTimerHandler`, `queueMediaCue`),
 * counted at the function that dispatches the operation, not branch by branch:
 * - an async timer's own block when its round may be 0 (a duration written as a constant above zero never is);
 * - any timer or media block after a store into a property named `remaining`, `position`, `display`,
 *   `repeatDuration` or `volume` (a timer's or media's property store: a timer's `remaining` can reach 0, a media's
 *   seek commits the playback already reached and can pass a cue or its end), after a `pause()`, `resume()` or `stop()`
 *   call (a timer with nothing remaining ends its round; a media first commits the playback already reached), and after
 *   a `stopAudio`, a `showImage` or a video `playMedia` (a media they stop or replace first commits its playback, which
 *   can finish it).
 * The plan does not say which value is a handle, so the names alone count: a store into an object's `remaining`, or a
 * `stop()` of anything else, counts too and cannot start a block. Not here: a waiting instruction's catch-up
 * (`waitsAt`) and a block's return work, which the runtime runs after the block's frame ends, not as the instruction's
 * effect. Sound before exact: a class may only widen, which marks more instructions.
 * `tests/plan/handle-operations.test.ts` reads the runtime's writers of the queue and what reaches them, and sets every
 * row against these classes.
 */
function blocksItMayStart(instruction: Instruction): {
  readonly ownBlock: number | null;
  readonly timerOrMediaBlocks: boolean;
} {
  if (hasRole(instruction, "stopsMedia")) return { ownBlock: null, timerOrMediaBlocks: true };
  let ownBlock: number | null = null;
  let timerOrMediaBlocks = false;
  switch (instruction.kind) {
    case "startTimer":
      if (!positiveConstantDuration(instruction.duration, instruction.unit))
        ownBlock = instruction.handlerFunctionId;
      break;
    case "playMedia":
      // A play of video replaces the running video before it waits, and that video first commits its playback, which
      // can finish it; a play of a `null` file does that too and never waits.
      timerOrMediaBlocks = instruction.media === "video";
      break;
    case "assign": {
      const { property } = storeTarget(instruction.target);
      timerOrMediaBlocks = property !== null && HANDLE_STORES.has(property.name);
      break;
    }
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "validateCallReceiver":
    case "evaluate":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "storeTemporary":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "callFunction":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "say":
    case "wait":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "interaction":
    case "capture":
    case "fileStore":
    case "lock":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      break;
    default:
      instruction satisfies never;
  }
  // Every expression the instruction reads, walked with a list: valid source may nest deeper than the call stack.
  const pending: ExpressionPlan[] = [...instructionExpressions(instruction)];
  while (pending.length > 0 && !timerOrMediaBlocks) {
    const expression = pending.pop()!;
    switch (expression.kind) {
      case "call":
        if (callMayStartBlock(expression)) timerOrMediaBlocks = true;
        break;
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "identifier":
      case "debugMode":
      case "lastVersion":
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
      case "unary":
      case "unit":
      case "angleUnit":
      case "typeTest":
      case "testedPath":
      case "binary":
      case "range":
      case "storageLoad":
      case "tagQuery":
        break;
      default:
        expression satisfies never;
    }
    // One at a time: a list literal may have more elements than a call takes arguments.
    for (const child of expressionPlanChildren(expression)) pending.push(child);
  }
  return { ownBlock, timerOrMediaBlocks };
}

/**
 * A duration written as a constant above zero, with `unit` the unit after a number (`null` when it is a duration): a
 * timer's round of it is never 0, and a `wait` or a paced `say` of it always opens its wait.
 */
export function positiveConstantDuration(
  duration: ExpressionPlan,
  unit: DurationUnitPlan | null,
): boolean {
  if (duration.kind === "duration") return duration.milliseconds > 0;
  return (
    unit !== null &&
    duration.kind === "literal" &&
    typeof duration.value === "number" &&
    wholeDuration(duration.value * DURATION_UNIT_MILLISECONDS[unit]).milliseconds > 0
  );
}

export function planWaits(plan: InstructionPlan): PlanWaits {
  const instructions = plan.instructions;
  const functionIds = new Set(plan.functions.map((definition) => definition.id));
  const hasTimerOrMediaBlock = plan.functions.some(
    (definition) => definition.handler === "timer" || definition.handler === "media",
  );
  const takers = plan.functions.some((definition) => definition.handler !== null)
    ? takersOfHeldResults(instructions)
    : new Map<number, number>();
  const taking = new Set(takers.values());
  /** `mayStartBlockWithoutWaitingAt` by instruction, worked out once: 0 not yet, 1 no, 2 yes. */
  const startsBlock = new Uint8Array(instructions.length);
  const startsBlockOf = (
    index: number,
    { ownBlock, timerOrMediaBlocks }: ReturnType<typeof blocksItMayStart>,
  ): boolean => {
    const starts =
      taking.has(index) ||
      (ownBlock !== null && functionIds.has(ownBlock)) ||
      (timerOrMediaBlocks && hasTimerOrMediaBlock);
    startsBlock[index] = starts ? 2 : 1;
    return starts;
  };

  return Object.freeze({
    waitsAt(index: number): boolean {
      const instruction = instructions[index];
      return instruction !== undefined && instructionWaits(instruction);
    },
    mayStartBlockWithoutWaitingAt(index: number): boolean {
      const instruction = instructions[index];
      if (instruction === undefined) return false;
      const known = startsBlock[index]!;
      return known === 0 ? startsBlockOf(index, blocksItMayStart(instruction)) : known === 2;
    },
    takerOfHeldResult(index: number): number | null {
      return takers.get(index) ?? null;
    },
  });
}

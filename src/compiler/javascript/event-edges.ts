import type { PlanControlFlow } from "../../plan/control-flow.js";
import { callTarget, expressionPlanChildren } from "../../plan/expression-children.js";
import { instructionExpressions } from "../../plan/instruction-expressions.js";
import { callsFunction } from "../../plan/instruction-roles.js";
import {
  beforePlace,
  debugAddress,
  type ResumePlace,
  startedPlace,
} from "../../plan/instruction-places.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "../../plan/model.js";
import { blockStartAfter } from "../../plan/resume-rows.js";
import { positiveConstantDuration, type PlanWaits } from "../../plan/waits.js";
import type { DebugEventRow } from "../../runtime/debug/event-holds.js";
import { runsNothing } from "../../runtime/scopes/activation-validation.js";
import type { TransferCleanupRow } from "./model.js";
import { POSITIONS } from "./resume-dispatch.js";

/**
 * The debug form's event rows (`debug.events`), and the row of each hold a region writes: at the boundary after
 * instruction `i`, and at the await of instruction `i`, by `i`. No region writes a hold at a `TransferCleanupRow`.
 */
export interface EventEdges {
  readonly rows: readonly (DebugEventRow | TransferCleanupRow)[];
  readonly boundaries: ReadonlyMap<number, number>;
  readonly awaits: ReadonlyMap<number, number>;
}

/**
 * The method names whose dispatch can commit an event: a timer's and a media handle's `pause`, `resume` and `stop`
 * (a completion, TSW010), the only receivers that dispatch them; by name, as the plan does not know the receiver.
 */
const EMITTING_METHODS: ReadonlySet<string> = new Set(["pause", "resume", "stop"]);

/** Whether `expression` holds an entry that can commit an event: a `load`, an emitting method call, a `fromJson`. */
function emits(expression: ExpressionPlan): boolean {
  // Walked with a list: valid source may nest deeper than the call stack.
  const pending = [expression];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    switch (next.kind) {
      case "storageLoad":
        return true;
      case "call": {
        const { fn, method } = callTarget(next.callee);
        if (method !== null && EMITTING_METHODS.has(method.name)) return true;
        if (fn?.name === "fromJson") return true;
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
      case "unary":
      case "unit":
      case "angleUnit":
      case "typeTest":
      case "binary":
      case "range":
      case "tagQuery":
        break;
      default:
        next satisfies never;
    }
    for (const child of expressionPlanChildren(next)) pending.push(child);
  }
  return false;
}

/**
 * Whether the await of `instruction` is one this stage holds at after its settlement: a `wait` or a paced `say` of a
 * positive constant, a prepared button with a timeout, each of which opens a wait that time alone settles.
 */
function settlesByTime(instruction: Instruction): boolean {
  switch (instruction.kind) {
    case "wait":
      return positiveConstantDuration(instruction.duration, instruction.unit);
    case "say":
      return (
        typeof instruction.pacing === "object" && positiveConstantDuration(instruction.pacing, null)
      );
    case "interaction":
      return (
        "preparedUi" in instruction &&
        instruction.preparedUi.kind === "button" &&
        instruction.preparedUi.timeoutTemporary !== undefined
      );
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
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
    case "stopAudio":
    case "capture":
    case "fileStore":
    case "lock":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return false;
  }
  instruction satisfies never;
  return false;
}

/**
 * Where a file `goto`, a label `goto` and a file `end` arrive (#4387), in the order their rows are offered: by
 * instruction, a file `goto`'s literal or picked targets' entries and a label `goto`'s label; then, if a file `goto` is
 * computed (`goto tagged` too), each runnable file's entry, in file order; then each file `call`'s continuation, where
 * an `end` returns to: every file's root ends in one.
 */
function transferDestinations(
  plan: InstructionPlan,
  flow: PlanControlFlow,
): [TransferCleanupRow["role"], ResumePlace][] {
  const offers: [TransferCleanupRow["role"], ResumePlace][] = [];
  const fileCalls: number[] = [];
  let computed = false;
  plan.instructions.forEach((_, index) => {
    let calls = false;
    for (const { edge, target } of flow.successors(index))
      if (edge.kind === "goto") offers.push(["label", beforePlace(target!)]);
      else if (!("mode" in edge)) continue;
      else if (edge.mode === "call") calls = true;
      else if (edge.kind === "computed") computed = true;
      else offers.push(["entry", beforePlace(target!)]);
    if (calls) fileCalls.push(index);
  });
  if (computed)
    plan.files.forEach((file, at) => {
      if (!runsNothing(plan, at)) offers.push(["entry", beforePlace(file.entryInstruction)]);
    });
  for (const call of fileCalls) offers.push(["completedCall", beforePlace(call + 1)]);
  return offers;
}

function callsByFunction(plan: InstructionPlan): ReadonlyMap<number, readonly number[]> {
  const calls = new Map<number, number[]>();
  plan.instructions.forEach((instruction, index) => {
    if (!callsFunction(instruction)) return;
    const own = calls.get(instruction.functionId) ?? [];
    own.push(index);
    calls.set(instruction.functionId, own);
  });
  return calls;
}

/**
 * The first stage's rows of `plan` (#4382) by instruction, row `k` of `n` instructions at `-1 - 4n - k`: at each
 * boundary `blockStartAfter` calls `"boundary"`, an await that `settlesByTime`, the destinations of a call, a
 * computed file transfer or a return whose expression `emits`, where any arrival after an earlier event of the same
 * command holds; then a `TransferCleanupRow` per new role and resume `transferDestinations` offers.
 */
export function eventEdges(
  plan: InstructionPlan,
  waits: PlanWaits,
  flow: PlanControlFlow,
): EventEdges {
  const { instructions, files } = plan;
  // The first position past every instruction's (`POSITIONS`), where the rows' addresses begin.
  const firstRow = POSITIONS.of(beforePlace(instructions.length));
  const callers = callsByFunction(plan);
  const rows: (DebugEventRow | TransferCleanupRow)[] = [];
  const indexes = new Map<string, number>();
  const add = (role: DebugEventRow["role"], resume: ResumePlace): number => {
    const key = `${role}:${String(resume)}`;
    let row = indexes.get(key);
    if (row === undefined) {
      row = rows.length;
      indexes.set(key, row);
      rows.push({ role, resume, place: debugAddress(firstRow + row) });
    }
    return row;
  };
  const boundaries = new Map<number, number>();
  const awaits = new Map<number, number>();
  // A destination set is added once: each function's callers, the files a computed `goto` can enter, and those of a
  // computed `call` (all files, that of the first site's root left out until a site with another root admits it).
  const completed = new Set<number>();
  let gotoTargets = false;
  let callExcluded: number | null = null;
  instructions.forEach((instruction, index) => {
    if (blockStartAfter(instructions, index, waits) === "boundary")
      boundaries.set(index, add("boundary", beforePlace(index + 1)));
    if (settlesByTime(instruction)) awaits.set(index, add("await", startedPlace(index)));
    if (!instructionExpressions(instruction).some(emits)) return;
    switch (instruction.kind) {
      case "callFunction":
        add("entry", beforePlace(flow.functionById(instruction.functionId)!.entryInstruction));
        break;
      case "returnValue": {
        const callee = flow.functionOf(index);
        if (callee === null || completed.has(callee.id)) break;
        completed.add(callee.id);
        for (const call of callers.get(callee.id) ?? [])
          add("completedCall", beforePlace(call + 1));
        break;
      }
      case "transfer": {
        // The files it can enter: for a `goto` those that run something, for a `call` all but one whose root holds it.
        if (!("value" in instruction.destination)) break;
        if (instruction.mode === "goto") {
          if (gotoTargets) break;
          gotoTargets = true;
          files.forEach((file, at) => {
            if (!runsNothing(plan, at)) add("entry", beforePlace(file.entryInstruction));
          });
          break;
        }
        const root = flow.functionOf(index) === null ? flow.fileOf(index) : -1;
        if (callExcluded === null) {
          callExcluded = root;
          files.forEach((file, at) => {
            if (at !== root) add("entry", beforePlace(file.entryInstruction));
          });
        } else if (callExcluded !== -1 && root !== callExcluded) {
          add("entry", beforePlace(files[callExcluded]!.entryInstruction));
          callExcluded = -1;
        }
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
      case "assign":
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
      case "bindSuppliedParameter":
      case "beginFunctionDefaults":
      case "prepareParameterDefault":
      case "bindDefaultParameter":
      case "enterFunctionBody":
      case "returnVoid":
      case "say":
      case "wait":
      case "startTimer":
      case "showImage":
      case "showCamera":
      case "hideCamera":
      case "showPermanentButton":
      case "storageWrite":
      case "playMedia":
      case "stopAudio":
      case "interaction":
      case "capture":
      case "fileStore":
      case "lock":
      case "goto":
      case "end":
      case "exit":
        break;
      default:
        instruction satisfies never;
    }
  });
  for (const [role, resume] of transferDestinations(plan, flow)) {
    const key = `${role}:${String(resume)}`;
    if (indexes.has(key)) continue;
    indexes.set(key, rows.length);
    rows.push({
      role,
      resume,
      place: debugAddress(firstRow + rows.length),
      trigger: "transferCleanup",
    });
  }
  return { rows, boundaries, awaits };
}

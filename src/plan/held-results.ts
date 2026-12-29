import { expressionPlanChildren } from "./expression-children.js";
import { instructionExpressions } from "./instruction-expressions.js";
import type { Instruction } from "./model.js";

/**
 * The steps that give a result and that no block interrupts (`interruptibleAction`: a photo, a file's conversion, a
 * lock's work), each with the instruction that takes its result: a block due during the step starts after that one, so
 * that a `goto` out of the block loses no result (V30, Expiry blocks; #8580). A step without one is not listed.
 */
export function takersOfHeldResults(
  instructions: readonly Instruction[],
): ReadonlyMap<number, number> {
  const takers = new Map<number, number>();
  // What an earlier walk found from an instruction on: steps in one choice share the rest of their way.
  const known = new Map<number, number | null>();
  for (let step = instructions.length - 1; step >= 0; step -= 1) {
    const result = heldResult(instructions[step]!);
    if (result === null) continue;
    const taker = takerAfter(instructions, step, result, known);
    if (taker !== null) takers.set(step, taker);
  }
  return takers;
}

/** The temporary of the result of a step that holds blocks back, `null` for any other instruction. */
function heldResult(instruction: Instruction): number | null {
  switch (instruction.kind) {
    case "capture":
    case "fileStore":
    case "lock":
      return instruction.destinationTemporary;
    default:
      return null;
  }
}

/**
 * The instruction that takes the result `result` of the step at `step`: past clears, copies into other temporaries and
 * the right side of a choice around it (a `default:`, `otherwise`, `and`, `or`), the first other one, where it reads it.
 */
function takerAfter(
  instructions: readonly Instruction[],
  step: number,
  result: number,
  known: Map<number, number | null>,
): number | null {
  const walked: number[] = [];
  let temporary = result;
  let taker: number | null = null;
  for (let at = step + 1; at < instructions.length;) {
    const found = known.get(at);
    if (found !== undefined) {
      taker = found;
      break;
    }
    walked.push(at);
    const instruction = instructions[at]!;
    if (instruction.kind === "clearTemporary" && instruction.temporaryId !== temporary) {
      at += 1;
      continue;
    }
    const chosen = choiceEnd(instructions, at, temporary);
    if (chosen !== null) {
      at = chosen;
      continue;
    }
    if (!reads(instruction, temporary)) break;
    if (instruction.kind !== "storeTemporary") {
      if (takesResult(instruction)) taker = at;
      break;
    }
    temporary = instruction.temporaryId;
    at += 1;
  }
  for (const at of walked) known.set(at, taker);
  return taker;
}

/**
 * Where the choice whose head stands at `index` goes on, when both its ways leave their value in `temporary`: its right
 * side ends with a store into it, at the head's target or, for an `or`, where the jump before that target leads.
 */
function choiceEnd(
  instructions: readonly Instruction[],
  index: number,
  temporary: number,
): number | null {
  const head = instructions[index]!;
  if (head.kind !== "jumpIfFalse") return null;
  const storedBefore = (target: number): boolean => {
    const last = instructions[target - 1];
    return target > index && last?.kind === "storeTemporary" && last.temporaryId === temporary;
  };
  if (storedBefore(head.target)) return head.target;
  const skip = instructions[head.target - 1];
  return skip?.kind === "jump" && storedBefore(skip.target) ? skip.target : null;
}

function reads(instruction: Instruction, temporary: number): boolean {
  const pending = [...instructionExpressions(instruction)];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "temporary" && next.temporaryId === temporary) return true;
    for (const child of expressionPlanChildren(next)) pending.push(child);
  }
  return false;
}

/**
 * Whether the blocks held back wait for this instruction, which reads the result. Not for one that only leads on (a
 * test, a call, a parameter's default, a `return`), one a block interrupts anyway (a question, a `wait`), the next step,
 * or a start value, which runs before any block.
 */
function takesResult(instruction: Instruction): boolean {
  switch (instruction.kind) {
    case "declareBinding":
    case "assign":
    case "evaluate":
    case "say":
    case "startTimer":
    case "showImage":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
      return true;
    case "declareGlobal":
    case "declareSpeaker":
    case "capture":
    case "fileStore":
    case "lock":
    case "interaction":
    case "wait":
    case "jumpIfFalse":
    case "loopStart":
    case "callFunction":
    case "returnValue":
    case "transfer":
    case "copyPlayerProfile":
    case "setDefaultSpeaker":
    case "enterScope":
    case "leaveScope":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "validateCallReceiver":
    case "jump":
    case "loopControl":
    case "storeTemporary":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "bindSuppliedParameter":
    case "bindDefaultParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "enterFunctionBody":
    case "returnVoid":
    case "showCamera":
    case "hideCamera":
    case "stopAudio":
    case "goto":
    case "end":
    case "exit":
      return false;
  }
}

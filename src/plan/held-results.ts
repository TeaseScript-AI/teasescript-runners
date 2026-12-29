import { expressionPlanChildren, temporaryRead } from "./expression-children.js";
import { instructionExpressions } from "./instruction-expressions.js";
import { hasRole } from "./instruction-roles.js";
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
    const result = hostResult(instructions[step]!);
    if (result?.holdsBlocks !== true) continue;
    const taker = takerAfter(instructions, step, result.temporary, known);
    if (taker !== null) takers.set(step, taker);
  }
  return takers;
}

/** The result a step gets from the host, in `temporary`. */
interface HostResult {
  readonly temporary: number;
  /** Whether no block interrupts the step, so that the blocks due during it wait for its result to be taken. */
  readonly holdsBlocks: boolean;
  /**
   * The temporary's slot in the frame: `"set"` where the step itself takes the result, at its re-entry; `"unset"` and
   * `"none"` where the result is handed to the next instruction, with a slot that stays unset or without one.
   */
  readonly slot: "set" | "unset" | "none";
}

/** What the host answers an instruction with, `null` where nothing is kept: every kind is named, so a new one is decided here. */
export function hostResult(instruction: Instruction): HostResult | null {
  switch (instruction.kind) {
    case "interaction":
      return instruction.destinationTemporary === null
        ? null
        : { temporary: instruction.destinationTemporary, holdsBlocks: false, slot: "none" };
    case "capture":
      return { temporary: instruction.destinationTemporary, holdsBlocks: true, slot: "unset" };
    case "fileStore":
    case "lock":
      return { temporary: instruction.destinationTemporary, holdsBlocks: true, slot: "set" };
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
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return null;
  }
  instruction satisfies never;
  return null;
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
    if (hasRole(instruction, "clear") && instruction.temporaryId !== temporary) {
      at += 1;
      continue;
    }
    const chosen = choiceEnd(instructions, at, temporary);
    if (chosen !== null) {
      at = chosen;
      continue;
    }
    if (!reads(instruction, temporary)) break;
    if (!hasRole(instruction, "temporary")) {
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
  const storedBefore = (target: number): boolean =>
    target > index && keeps(instructions[target - 1], temporary);
  if (storedBefore(head.target)) return head.target;
  const skip = instructions[head.target - 1];
  return skip?.kind === "jump" && storedBefore(skip.target) ? skip.target : null;
}

function keeps(instruction: Instruction | undefined, temporary: number): boolean {
  return hasRole(instruction, "temporary") && instruction.temporaryId === temporary;
}

function reads(instruction: Instruction, temporary: number): boolean {
  const pending = [...instructionExpressions(instruction)];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (temporaryRead(next) === temporary) return true;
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

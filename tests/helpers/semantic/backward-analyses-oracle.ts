import type { Instruction, InstructionPlan } from "../../../src/plan/model.js";
import { PlanControlFlow } from "../../../src/plan/control-flow.js";
import { rootRegionNeeds } from "../../../src/plan/instruction-stream-analyses/label-positions.js";
import {
  instructionKilledTemporaries,
  requiredInstructionTemporaries,
} from "../../../src/plan/temporary-uses.js";

/*
 * The backward analysis of a root region as it walked the plan before it moved onto the plan's control flow
 * (`src/plan/control-flow.ts`) and the backward solver (`src/plan/dataflow.ts`), kept as the oracle for that move: what
 * the code of a root region needs at each instruction, which decides where a label may stand.
 */

/** What the analysis and its oracle give for a plan, and where they differ. */
export interface BackwardAnalysesComparison {
  /** Root instructions compared. */
  readonly rootInstructions: number;
  readonly differences: readonly string[];
}

/** Compares the oracle with the analysis of `src` on every root instruction of `plan`. */
export function compareBackwardAnalyses(plan: InstructionPlan): BackwardAnalysesComparison {
  const differences: string[] = [];
  let rootInstructions = 0;
  const flow = new PlanControlFlow(plan);
  plan.files.forEach((file, fileIndex) => {
    const { startInstruction: start, rootEndInstruction: end } = file;
    const expected = oracleRootNeeds(plan.instructions, start, end);
    const actual = rootRegionNeeds(plan, flow, start, end);
    for (let slot = 0; slot < end - start; slot += 1) {
      rootInstructions += 1;
      const needs = actual[slot] ?? null;
      const shown = describeNeeds(
        needs === null ? [] : [...needs.temporaries],
        needs?.scopes ?? 0,
        needs === null ? [] : [...needs.loops],
      );
      const oracle = describeNeeds([...expected.temporaries[slot]!], expected.scopes[slot]!, [
        ...expected.loops[slot]!,
      ]);
      if (shown !== oracle)
        differences.push(`file ${fileIndex} root ${start + slot}: ${shown}, oracle ${oracle}`);
    }
  });
  return { rootInstructions, differences };
}

function describeNeeds(
  temporaries: readonly number[],
  scopes: number,
  loops: readonly number[],
): string {
  return `temporaries [${sorted(temporaries)}] scopes ${scopes} loops [${sorted(loops)}]`;
}

function sorted(values: readonly number[]): string {
  return [...values].sort((left, right) => left - right).join(",");
}

// The oracle: label requirements -------------------------------------------------------------------------------------

function oracleRootNeeds(
  instructions: readonly Instruction[],
  start: number,
  end: number,
): {
  readonly temporaries: readonly ReadonlySet<number>[];
  readonly scopes: readonly number[];
  readonly loops: readonly ReadonlySet<number>[];
} {
  const length = end - start;
  const temporaries = Array.from({ length }, () => new Set<number>());
  const scopes = new Array<number>(length).fill(0);
  const loops = Array.from({ length }, () => new Set<number>());
  const inRegion = (index: number): boolean => index >= start && index < end;
  for (let changed = true; changed;) {
    changed = false;
    for (let index = end - 1; index >= start; index -= 1) {
      const instruction = instructions[index]!;
      const successors = rootSuccessors(instruction, index).filter(inRegion);
      const neededTemporaries = new Set<number>();
      let neededScopes = 0;
      const neededLoops = new Set<number>();
      for (const successor of successors) {
        for (const id of temporaries[successor - start]!) neededTemporaries.add(id);
        neededScopes = Math.max(neededScopes, scopes[successor - start]!);
        // A loop that starts here is active on the way into its body.
        const providesLoop =
          instruction.kind === "loopStart" && successor === index + 1 ? instruction.loopId : null;
        for (const id of loops[successor - start]!) if (id !== providesLoop) neededLoops.add(id);
      }
      for (const id of instructionKilledTemporaries(instruction)) neededTemporaries.delete(id);
      for (const id of requiredInstructionTemporaries(instruction, null)) neededTemporaries.add(id);
      if (instruction.kind === "enterScope") neededScopes = Math.max(neededScopes - 1, 0);
      // More open blocks than instructions means a cycle that leaves blocks it never entered.
      if (instruction.kind === "leaveScope") neededScopes = Math.min(neededScopes + 1, length + 1);
      if (instruction.kind === "loopControl") neededLoops.add(instruction.loopId);
      const slot = index - start;
      if (
        !sameNumbers(temporaries[slot]!, neededTemporaries) ||
        scopes[slot] !== neededScopes ||
        !sameNumbers(loops[slot]!, neededLoops)
      ) {
        temporaries[slot] = neededTemporaries;
        scopes[slot] = neededScopes;
        loops[slot] = neededLoops;
        changed = true;
      }
    }
  }
  return { temporaries, scopes, loops };
}

/** Where execution can continue from a root instruction; transfers and endings leave the region's flow. */
function rootSuccessors(instruction: Instruction, index: number): readonly number[] {
  switch (instruction.kind) {
    case "jump":
    case "loopControl":
      return [instruction.target];
    case "jumpIfFalse":
    case "loopStart":
      return [instruction.target, index + 1];
    case "callFunction":
      return [instruction.returnInstruction];
    // A file call returns after it; a goto to a file leaves.
    case "transfer":
      return instruction.mode === "call" ? [index + 1] : [];
    case "exit":
    case "end":
    case "goto":
      return [];
    // The function-only kinds: plan validation refuses each in root execution (TSC002), so no root region holds one.
    // Each still gets the successors the plan gives it.
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "bindDefaultParameter":
    case "enterFunctionBody":
      return [index + 1];
    // The call left the argument out, so its default runs next, or supplied it and goes to `target`.
    case "prepareParameterDefault":
      return [instruction.target, index + 1];
    case "returnValue":
    case "returnVoid":
      return [];
    // Every other kind falls through to the next instruction.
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
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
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
      return [index + 1];
  }
  instruction satisfies never;
  return [];
}

function sameNumbers(left: ReadonlySet<number>, right: ReadonlySet<number>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

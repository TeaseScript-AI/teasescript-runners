import type { InstructionPlan } from "../../plan/model.js";

/** Whether a file holds declarations only: its root region holds nothing after its entry but its closing `end`. */
export function runsNothing(plan: Pick<InstructionPlan, "files">, file: number): boolean {
  const { entryInstruction, rootEndInstruction } = plan.files[file]!;
  return rootEndInstruction - entryInstruction === 1;
}

/** The file of each instruction of a plan, built once per plan. */
const instructionFiles = new WeakMap<InstructionPlan, Int32Array>();

/** The index of the file whose instructions include this one, or -1. */
export function fileOfInstruction(plan: InstructionPlan, instruction: number): number {
  let files = instructionFiles.get(plan);
  if (files === undefined) {
    files = new Int32Array(plan.instructions.length).fill(-1);
    plan.files.forEach((file, index) => {
      files!.fill(
        index,
        Math.max(0, file.startInstruction),
        Math.min(plan.instructions.length, file.endInstruction),
      );
    });
    instructionFiles.set(plan, files);
  }
  return Number.isSafeInteger(instruction) && instruction >= 0 && instruction < files.length
    ? files[instruction]!
    : -1;
}

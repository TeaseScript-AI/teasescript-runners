import type { PlanFile } from "../../plan/model.js";
import { type ProgramFacts, sourceFile } from "../../plan/program-facts.js";

/** Whether a file holds declarations only: its root region holds nothing after its entry but its closing `end`. */
export function runsNothing(
  program: { readonly files: readonly Pick<PlanFile, "entryInstruction" | "rootEndInstruction">[] },
  file: number,
): boolean {
  const { entryInstruction, rootEndInstruction } = program.files[file]!;
  return rootEndInstruction - entryInstruction === 1;
}

/** The path of the file whose source an instruction is from (`sourceFile`), `main.tease`'s for none. */
export function sourcePathOf(facts: ProgramFacts, instruction: number): string {
  const file = facts.sites[instruction] === undefined ? 0 : sourceFile(facts, instruction);
  return facts.files[file]!.path;
}

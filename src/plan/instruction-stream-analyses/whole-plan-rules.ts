import { PlanControlFlow } from "../control-flow.js";
import { nestedInstructionExpressions } from "../instruction-expressions.js";
import type {
  CallCheckPlan,
  Instruction,
  InstructionPlan,
  ReaderPlan,
  TypeCheckPlan,
} from "../model.js";
import { type DeclarationSite, planNameProblems } from "../names.js";
import { occupiedCallDestinations } from "../occupied-destinations.js";
import { type Construct, regionStructure } from "../structure.js";
import { unsetTemporaryReads } from "../temporary-initialization.js";
import { type PlanValidationError, planError } from "../validation-support.js";
import type { PlanFileBoundaries } from "./execution-regions.js";
import { validateLabelPositions } from "./label-positions.js";

// The checks that read a plan whose every instruction, target and region passed its own check, over one control flow.

/**
 * Every region's jumps nest (`structure.ts`); when they do, labels stand where they may, each loop control names its
 * innermost loop and no `while` head holds a `let`, loop or control; when all of that holds, the names
 * (`planNameProblems`) and the temporaries (`unsetTemporaryReads`, `occupiedCallDestinations`), which read the
 * compiler's paths.
 */
export function validateWholePlanRules(
  plan: InstructionPlan,
  files: readonly PlanFileBoundaries[],
  errors: PlanValidationError[],
): void {
  const regions = [
    ...plan.files.map((file) => ({
      start: file.startInstruction,
      end: file.rootEndInstruction,
      callKinds: 0,
    })),
    ...plan.functions.map((definition) => ({
      start: definition.entryInstruction,
      end: definition.endInstruction,
      callKinds: definition.callKinds ?? 0,
    })),
  ];
  const structures: (readonly Construct[])[] = [];
  for (const region of regions) {
    for (let at = region.start; at < region.end; at += 1) {
      if (!callKindsFit(plan.instructions[at]!, region.callKinds))
        errors.push(
          planError(
            "TSC002",
            "A check chosen by the call names a kind its function does not have.",
            `$.instructions[${at}]`,
          ),
        );
    }
    const read = regionStructure(plan.instructions, region);
    if ("message" in read)
      errors.push(
        planError(
          "TSC002",
          `Jumps must nest: ${read.message}.`,
          `$.instructions[${read.instruction}]`,
        ),
      );
    else structures.push(read.constructs);
  }
  if (errors.length > 0) return;
  const flow = new PlanControlFlow(plan);
  validateLabelPositions(plan, files, errors, flow);
  for (const constructs of structures) validateLoopControls(plan, constructs, errors);
  if (errors.length > 0) return;
  const functionIndex = new Map(plan.functions.map((definition, index) => [definition.id, index]));
  for (const problem of planNameProblems(plan, flow))
    errors.push(
      problem.kind === "declared"
        ? planError(
            "TSC002",
            "A variable's name is already declared where it is declared.",
            declarationPath(problem.site, functionIndex),
          )
        : planError(
            "TSC002",
            "A block shares only a local, parameter, loop or shared variable visible where it is created.",
            `$.instructions[${problem.instruction}].captures[${problem.capture}]`,
          ),
    );
  for (const { instruction } of unsetTemporaryReads(plan, flow))
    errors.push(
      planError(
        "TSC002",
        "A temporary is read where some path leaves it unset.",
        `$.instructions[${instruction}]`,
      ),
    );
  for (const { instruction } of occupiedCallDestinations(plan, flow))
    errors.push(
      planError(
        "TSC002",
        "A call's destination is set where some path reaches the call.",
        `$.instructions[${instruction}].destinationTemporary`,
      ),
    );
}

/** Whether each kind that a check or a JSON read of `instruction` names is below `kinds`. */
function callKindsFit(instruction: Instruction, kinds: number): boolean {
  const outside = (choice: ReaderPlan | CallCheckPlan | TypeCheckPlan | undefined) =>
    choice !== undefined &&
    "byCall" in choice &&
    choice.byCall.some((group) => group.kinds.some((kind) => kind >= kinds));
  if (instruction.kind === "fileStore" && outside(instruction.expected)) return false;
  if (instruction.kind === "storeTemporary" && outside(instruction.repair)) return false;
  for (const expression of nestedInstructionExpressions(instruction))
    if (
      outside(expression.cellCheck) ||
      (expression.kind === "call" && outside(expression.expected))
    )
      return false;
  return true;
}

/**
 * Each loop control names the innermost loop it stands in, and a `while`'s head, which each round runs again, holds no
 * `let`, loop or loop control. A work list over the region's constructs: each instruction is read once.
 */
function validateLoopControls(
  plan: InstructionPlan,
  constructs: readonly Construct[],
  errors: PlanValidationError[],
): void {
  const pending: {
    readonly constructs: readonly Construct[];
    readonly innermost: number | null;
    readonly head: boolean;
  }[] = [{ constructs, innermost: null, head: false }];
  const inHead = (at: number): void => {
    errors.push(
      planError(
        "TSC002",
        "A while condition declares no variable and starts or controls no loop.",
        `$.instructions[${at}]`,
      ),
    );
  };
  while (pending.length > 0) {
    const { constructs: sequence, innermost, head } = pending.pop()!;
    for (const construct of sequence) {
      switch (construct.kind) {
        case "run":
          for (let at = construct.from; at < construct.to; at += 1) {
            const instruction = plan.instructions[at]!;
            if (
              head &&
              (instruction.kind === "declareBinding" || instruction.kind === "loopControl")
            )
              inHead(at);
            else if (instruction.kind === "loopControl" && instruction.loopId !== innermost)
              errors.push(
                planError(
                  "TSC002",
                  "A loop control names the innermost loop it is in.",
                  `$.instructions[${at}].loopId`,
                ),
              );
          }
          break;
        case "loop": {
          if (head) {
            inHead(construct.at);
            break;
          }
          const start = plan.instructions[construct.at]!;
          const loopId = start.kind === "loopStart" ? start.loopId : null;
          pending.push({ constructs: construct.head, innermost, head: true });
          pending.push({ constructs: construct.body, innermost: loopId, head: false });
          break;
        }
        case "if":
          pending.push({ constructs: construct.whenTrue, innermost, head });
          if (construct.whenFalse !== null)
            pending.push({ constructs: construct.whenFalse, innermost, head });
          break;
        case "default":
        case "scope":
          pending.push({ constructs: construct.body, innermost, head });
          break;
      }
    }
  }
}

function declarationPath(
  site: DeclarationSite,
  functionIndex: ReadonlyMap<number, number>,
): string {
  if ("instruction" in site) return `$.instructions[${site.instruction}].${site.field}`;
  return `$.functions[${functionIndex.get(site.functionId)}].parameters[${site.parameterIndex}].name`;
}

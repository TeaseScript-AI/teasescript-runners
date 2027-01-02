import type { FunctionDeclaration } from "../../../ast.js";
import type { InstructionPlan, PlanSourceLocation } from "../../../plan/model.js";
import { sourceSpanToPlanLocation } from "../../../plan/source-location.js";
import type { PlannedBodies, PlannedBody } from "../../backend.js";
import { PlanLookError, spanKey } from "./places.js";

/**
 * The body of each function of the plan, by its number there. A function's bodies follow each other in the plan, and
 * have its name and its place in the source. `fileOf`: the file of an instruction.
 */
export function bodiesById(
  plan: InstructionPlan,
  bodies: PlannedBodies,
  fileOf: (instruction: number) => number,
): ReadonlyMap<number, PlannedBody> {
  const main = plan.files[0]!;
  const differ = (what: string, span = main.sourceSpan, path = main.path): never => {
    throw new PlanLookError(path, span.sl, what);
  };
  if (bodies.files.length !== plan.files.length)
    differ(`the plan has ${plan.files.length} files, and ${bodies.files.length} have a body`);
  // (two files can hold a function of one name at one place: both lists go in the order of the files)
  const waiting = new Map<string, FunctionDeclaration[]>();
  for (const declaration of bodies.functions.keys()) {
    const key = keyOf(declaration.name.name, sourceSpanToPlanLocation(declaration.span));
    const before = waiting.get(key);
    if (before === undefined) waiting.set(key, [declaration]);
    else before.push(declaration);
  }
  const bodyOf = new Map<number, PlannedBody>();
  let left: PlannedBody[] = [];
  let name = "";
  const finish = (): void => {
    if (left.length > 0) differ(`'${name}' has ${left.length} bodies that are not in the plan`);
  };
  for (const definition of plan.functions) {
    if (definition.handler !== null) continue;
    const { declarationSpan, entryInstruction } = definition;
    if (definition.body === undefined) {
      finish();
      const declaration = waiting.get(keyOf(definition.name, declarationSpan))?.shift();
      left = declaration === undefined ? [] : [...bodies.functions.get(declaration)!];
      name = definition.name;
    }
    const own = left.shift();
    if (own === undefined)
      differ(
        `the plan has a body of '${definition.name}' that was not given`,
        declarationSpan,
        plan.files[fileOf(entryInstruction)]!.path,
      );
    else bodyOf.set(definition.id, own);
  }
  finish();
  for (const [declaration] of waiting.values())
    if (declaration !== undefined)
      differ(
        `'${declaration.name.name}' has bodies and is not in the plan`,
        sourceSpanToPlanLocation(declaration.span),
      );
  return bodyOf;
}
const keyOf = (name: string, span: PlanSourceLocation): string => `${name} ${spanKey(span)}`;

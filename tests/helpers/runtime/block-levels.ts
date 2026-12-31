import assert from "node:assert/strict";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import { sourcePathOf } from "../../../src/runtime/scopes/activation-validation.js";
import { factsOf } from "../plan-facts.js";
import type { Script } from "./emitted-play.js";

/**
 * The plan `compiled`, `source`'s, with each block whose first line ends in `// higher` of the higher level (#8508),
 * which no script form gives a block, and its program in `form`: a level changes no generated code, only the
 * table: the plan it names and its blocks' facts.
 */
export function withLevels(
  source: Script,
  compiled: InstructionPlan,
  form: "release" | "debug" = "release",
) {
  const files = typeof source === "string" ? [{ path: "main.tease", source }] : source;
  const lines = new Map(files.map((file) => [file.path, file.source.split("\n")]));
  const facts = factsOf(compiled);
  const pathOf = (instruction: number) => sourcePathOf(facts, instruction);
  const functions = compiled.functions.map((definition) =>
    definition.handler !== null &&
    lines
      .get(pathOf(definition.entryInstruction))!
      [definition.declarationSpan.sl]!.endsWith("// higher")
      ? { ...definition, higherLevel: true as const }
      : definition,
  );
  assert.equal(
    functions.filter(({ higherLevel }) => higherLevel === true).length,
    [...lines.values()].flat().filter((line) => line.endsWith("// higher")).length,
    "each marked line opens one block",
  );
  const plan: InstructionPlan = { ...compiled, functions };
  const { module, table } = generateJavaScript(compiled, form === "debug" ? { form } : {});
  let next = 0;
  const raised = table.facts.files.map((file) => ({
    ...file,
    functions: file.functions.map((each) => ({
      ...each,
      ...(functions[next++]!.higherLevel === true ? { higherLevel: true as const } : {}),
    })),
  }));
  return {
    plan,
    module,
    table: {
      ...table,
      planSha256: validatedPlanSha256(plan),
      facts: { ...table.facts, files: raised },
    },
  };
}

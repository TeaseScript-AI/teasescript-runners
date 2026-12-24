import assert from "node:assert/strict";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";

/**
 * The plan `compiled`, `source`'s, with each block whose first line ends in `// higher` of the higher level (#8508),
 * which no script form gives a block, and its program in `form`: a level changes no generated code, only the plan the
 * table names.
 */
export function withLevels(
  source: string,
  compiled: InstructionPlan,
  form: "release" | "debug" = "release",
) {
  const lines = source.split("\n");
  const functions = compiled.functions.map((definition) =>
    definition.handler !== null && lines[definition.declarationSpan.sl]!.endsWith("// higher")
      ? { ...definition, higherLevel: true as const }
      : definition,
  );
  assert.equal(
    functions.filter(({ higherLevel }) => higherLevel === true).length,
    lines.filter((line) => line.endsWith("// higher")).length,
    "each marked line opens one block",
  );
  const plan: InstructionPlan = { ...compiled, functions };
  const { module, table } = generateJavaScript(compiled, form === "debug" ? { form } : {});
  return { plan, module, table: { ...table, planSha256: validatedPlanSha256(plan) } };
}

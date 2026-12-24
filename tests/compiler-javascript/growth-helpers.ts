// What the growth tests share: a plan compiled from source, its module played, and the bounds of linear growth (split
// for time, #7283).

import assert from "node:assert/strict";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { type Stores } from "../helpers/expected-play/expected-state.js";
import { type Expected, wrongTrace } from "./played.js";

/** What the stage generates for a plan: its module and its table. */
export type GeneratedModule = ReturnType<typeof generateJavaScript>;

/**
 * Where the play of `plan`, main.tease's `source`, does not give `lines` and leave `stores` on generated code, a message
 * saying so; else `null`. `fresh` and `host` as the play's; `program`, the module a measurement already generated for
 * `plan`.
 */
export async function wrongPlay(
  plan: InstructionPlan,
  source: string,
  lines: readonly Expected[],
  stores: Stores = {},
  fresh: Parameters<typeof playTrace>[0]["fresh"] = { seed: 7 },
  host?: Parameters<typeof playTrace>[0]["host"],
  program: GeneratedModule = generateJavaScript(plan),
): Promise<string | null> {
  const trace = playTrace({
    build: await loadPlay(plan, program),
    fresh,
    operations: [{ kind: "run" }],
    ...(host === undefined ? {} : { host }),
  });
  return wrongTrace(trace, { "main.tease": source }, lines, { way: "plain", ...stores });
}

/** The plan of main.tease's `source`, with the host values `h`, `g` and `r`, which compiles without an error. */
export function compiledPlan(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }], { globals: ["h", "g", "r"] });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

/** `operand` and then `operator` and `operand` `count` times. */
export function chain50k(operator: string, operand: string, count = 50_000): string {
  return `${`${operand} ${operator} `.repeat(count)}${operand}`;
}

/** A store's path as deep as the nesting above: its listed tests run to their refusal in every check (#5766). */
export const STEPS = 20;

import assert from "node:assert/strict";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";
import type { InstructionPlan } from "../../src/plan/model.js";

/** `generateJavaScript`, its module failing at `exit` while the session holds a prepared reference (`pending`). */
export function releasing(plan: InstructionPlan): GeneratedProgram {
  const program = generateJavaScript(plan);
  const head = "export default function program(rt) {";
  assert.ok(program.module.includes(head));
  const held = `export default function held(real) {
  return program(new Proxy(real, { get: (target, key) => key === "exit" && target.pending !== 0 ? () => { throw new Error("A prepared reference is held at the exit."); } : target[key] }));
}`;
  return {
    ...program,
    module: `${program.module.replace(head, "function program(rt) {")}\n${held}\n`,
  };
}

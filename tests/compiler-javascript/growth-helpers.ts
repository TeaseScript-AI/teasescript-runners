// What the growth tests share: a plan compiled from source, its module played, and the bounds of linear growth (split
// for time, #7283).

import assert from "node:assert/strict";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { type Stores } from "../helpers/expected-play/expected-state.js";
import { childAnswer, importable } from "../helpers/child-bound.js";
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

/**
 * The JSON of what `script` gives to `answer` in a child with a tenth of Node's own stack, which takes some 12,000
 * arguments of one call: lines spread into one `push`, or a native frame an operator, overflow there at a tenth of the
 * size. Its heap is small too: a list kept for each operator of a chain of tens of thousands fills it, not one of 8,000.
 */
export function inSmallStack(script: string): Promise<string> {
  const whole = `
    import { registerHooks } from "node:module";
    import { generateJavaScript } from ${importable(new URL("../../src/compiler/javascript/generate.js", import.meta.url))};
    import { planNames } from ${importable(new URL("../../src/plan/names.js", import.meta.url))};
    import { regionSlots } from ${importable(new URL("../../src/plan/slot-order.js", import.meta.url))};
    import { recordProgram } from ${importable(new URL("./recording-runtime.js", import.meta.url))};
    import { closing, says } from ${importable(new URL("./played.js", import.meta.url))};
    import { compiledPlan, wrongPlay } from ${importable(new URL("./growth-helpers.js", import.meta.url))};
    // (Node reads a data: address with a pattern that overflows this stack from about a megabyte: hand it the module)
    const PREFIX = "data:text/javascript;base64,";
    const written = [];
    registerHooks({
      resolve: (specifier, context, next) =>
        specifier.startsWith(PREFIX)
          ? { url: "written:" + (written.push(specifier.slice(PREFIX.length)) - 1), format: "module", shortCircuit: true }
          : next(specifier, context),
      load: (url, context, next) =>
        url.startsWith("written:")
          ? { format: "module", source: Buffer.from(written[url.slice("written:".length)], "base64").toString(), shortCircuit: true }
          : next(url, context),
    });
    const answer = (value) => console.log(JSON.stringify(value));
    // (the operand, and then the operator and the operand "count" times)
    const operatorChain = (operator, operand, count) => (operand + " " + operator + " ").repeat(count) + operand;
    ${script}`;
  return childAnswer(["--stack-size=100", "--max-old-space-size=512"], whole);
}

/** A store's path as deep as the nesting above: its listed tests run to their refusal in every check (#5766). */
export const STEPS = 20;

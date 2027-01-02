/** What a checker says of a script, apart from what the other passes of the compile say. */
import { compileProjectWithBackend } from "../../../../src/compiler.js";
import type { InstructionPlan } from "../../../../src/plan/model.js";
import type { PlannedBodies, TypeAnalysisBackend } from "../../../../src/type-inference/backend.js";
import type { Asked, Checker } from "../checker-type.js";
import type { Script } from "./listed.js";

export interface Message {
  readonly severity: "error" | "warning";
  /** The file and the line, as `main.tease:3`. */
  readonly at: string;
  readonly code: string;
  readonly text: string;
}
export interface Told {
  /** What the checker says. */
  readonly said: readonly Message[];
  /** The errors of the passes before it where they refuse the script: then nobody asked the checker. */
  readonly refusedBefore: readonly Message[];
  /** Null where an error leaves no plan. */
  readonly plan: InstructionPlan | null;
  readonly bodies: PlannedBodies | null;
  /** The errors of the whole compile, also those of other passes. */
  readonly errors: readonly Message[];
}
/** The codes of a checker: of what it finds, and of a limit of its own that it stops at. */
export const OWN = "TSV041";
export const OWN_LIMIT = "TSC012";

export function toldOf(script: Script, checker: Checker, asked: Asked): Told {
  const own = checker(asked);
  const said: Message[] = [];
  let bodies: PlannedBodies | null = null;
  let isAsked = false;
  const listening: TypeAnalysisBackend = {
    name: own.name,
    analyze(request) {
      const outcome = own.analyze(request);
      isAsked = true;
      said.length = 0;
      for (const [file, diagnostics] of outcome.checked.diagnostics.entries())
        for (const { severity, code, message, span } of diagnostics)
          if (severity === "error" || severity === "warning")
            said.push({
              severity,
              at: `${request.files[file]!.path}:${span.start.line + 1}`,
              code,
              text: message,
            });
      bodies = outcome.bodies ?? null;
      return outcome;
    },
  };
  const { diagnostics, plan } = compileProjectWithBackend(
    script.files,
    { globals: Object.keys(script.globals), builtins: Object.keys(script.hostFunctions) },
    listening,
  );
  const errors = diagnostics
    .filter(({ severity }) => severity === "error")
    .map(({ path, span, code, message }): Message => ({
      severity: "error",
      at: `${path}:${span.start.line + 1}`,
      code,
      text: message,
    }));
  const isStopped = errors.some(({ code }) => code === OWN_LIMIT);
  return { said, refusedBefore: isAsked || isStopped ? [] : errors, plan, bodies, errors };
}

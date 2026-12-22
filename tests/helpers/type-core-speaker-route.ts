// The candidate route's answer to a project and what its plan's run shows, for the tests of stores through a speaker's
// name (#2819): a refusal, or the compile, also as an answer at its places (`type-core-answer-pairs.ts`); a run's failure
// by line and each message with its speaker and presentation.

import { compileProjectWithBackend, type ProjectCompilationResult } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { answer, answered, MAIN, spanIn, type Answer } from "./type-core-answer-pairs.js";
import { firstStop } from "./type-core/emitted-build.js";

export type ProjectFiles = readonly { readonly path: string; readonly source: string }[];

/** The candidate route's answer to `files`: its compile, or the refusal it ends at. */
export function routed(
  files: ProjectFiles,
  options: { readonly globals: readonly string[] },
): ProjectCompilationResult | CandidateOutsideSlice {
  try {
    return compileProjectWithBackend(files, options, CORE_BACKEND);
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return error;
    throw error;
  }
}

/** The candidate route's answer to `files` at its places, through `routed`. */
export function routedAnswer(
  files: ProjectFiles,
  options: { readonly globals: readonly string[] },
): Answer {
  return answer(() => {
    const real = routed(files, options);
    if (real instanceof CandidateOutsideSlice) throw real;
    return real;
  }, files);
}

/** The line (1-based) of an offset of `source`. */
const lineAt = (source: string, offset: number): number =>
  source.slice(0, offset).split("\n").length;

/**
 * A run of `plan` with `hostValue`: the runtime failure it stops at (`code@line` in `source`, the plan's main file) or
 * `null`, and each message it says before, with its speaker and presentation as the session shows them.
 */
export function observed(
  plan: InstructionPlan,
  source: string,
  hostValue: SerializableRuntimeValue,
): { readonly failure: string | null; readonly said: readonly string[] } {
  const result = firstStop(plan, { globals: { hostValue } });
  const failure = result.events.find((event) => event.kind === "runtimeFailure");
  return {
    failure:
      failure?.kind === "runtimeFailure"
        ? `${failure.code}@${lineAt(source, failure.span.start.offset)}`
        : null,
    said: result.events.flatMap((event) =>
      event.kind === "say"
        ? [
            JSON.stringify({
              text: event.text,
              speaker: event.speaker,
              presentation: event.presentation,
            }),
          ]
        : [],
    ),
  };
}

/**
 * A diagnostic as a row writes it: severity, code, its place by its text (`spanIn`) in `file` (`main.tease` if left
 * out) and sentence.
 */
export type Written = readonly [
  severity: string,
  code: string,
  at: string,
  sentence: string,
  file?: string,
];
/** A refusal as a row writes it: its reason and its place by its text. */
export interface WrittenRefusal {
  readonly refused: string;
  readonly at: string;
  readonly file?: string;
}

/** The answer a row writes for `files`: a plan where no diagnostic is an error, or the refusal. */
export function stated(files: ProjectFiles, written: readonly Written[] | WrittenRefusal): Answer {
  const placed = (at: string, file = MAIN) => {
    const source = files.find((each) => each.path === file)?.source;
    if (source === undefined) throw new Error(`no file ${file}`);
    return { file, ...spanIn(source, at) };
  };
  if ("refused" in written)
    return { refused: written.refused, ...placed(written.at, written.file) };
  return answered(
    written.map(([severity, code, at, sentence, file]) => ({
      severity,
      code,
      sentence,
      ...placed(at, file),
    })),
  );
}

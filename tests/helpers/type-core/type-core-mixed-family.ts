import { compileProject } from "../../../src/compiler.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreMessage, messageSource } from "../../../src/type-inference/core/messages.js";
import { coreRequest } from "../type-core-analysis.js";
import { inMode, MODES, sentences } from "../type-core-oracles.js";

const first = (messages: readonly string[]): string[] =>
  [...new Set(messages.map((message) => sentences(message)[0]!))].sort();

/**
 * The first sentences of a source's mixed-list errors, the published compile's (`compileProject`) and the core's raw
 * answers' in each of the four modes; none for a route that reports none.
 */
export function mixedSentences(source: string): {
  readonly current: readonly string[];
  readonly core: readonly (readonly string[])[];
} {
  const files = [{ path: "main.tease", source }];
  const current = first(
    compileProject(files, { globals: ["hostValue"] })
      .diagnostics.filter((each) => each.code === "TSV044")
      .map((each) => each.message),
  );
  const request = coreRequest(files);
  const core = MODES.map((mode) =>
    request === null
      ? []
      : inMode(mode, () => {
          const { diagnostics } = analyseCore(request);
          const text = messageSource([source], diagnostics);
          return first(
            diagnostics
              .filter((each) => each.code === "TSV044")
              .map((each) => coreMessage(each, text)),
          );
        }),
  );
  return { current, core };
}

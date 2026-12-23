import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

import type { Diagnostic } from "../../../../src/diagnostics.js";
import type { TypeAnalysisRequest } from "../../../../src/type-inference/backend.js";
import { plain, rewritten } from "./rewrite.js";
import type { Order, Published, Reply, Script } from "./rewording.js";

/*
 * The child side of the reworded compiles (`rewording.ts`): installs the variants' edits, then loads the compiler, so
 * that every module of it is read through them, and answers each script. Nothing here may import the compiler but by
 * type.
 */

// EVIDENCE: fixture: `published` writes one `Order` on this child's standard input.
const { variants, tags, scripts } = JSON.parse(readFileSync(0, "utf8")) as Order;
const edits = variants.map(() => 0);
if (variants.length > 0) {
  const known = new Set(tags);
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      const { source } = result;
      // (none for one of Node's own modules)
      if (source === undefined || source === null) return result;
      let text = typeof source === "string" ? source : new TextDecoder().decode(source);
      variants.forEach((variant, i) => {
        const made = rewritten(url, text, variant, known);
        if (made === null) return;
        edits[i]! += made.edits;
        text = made.source;
      });
      return { ...result, source: text };
    },
  });
}

const { compileProjectWithBackend } = await import("../../../../src/compiler.js");
const { CandidateOutsideSlice, CORE_BACKEND, coreGates, coreScreenCensus } =
  await import("../../../../src/type-inference/core/backend.js");
const { TypeAnalysisRefused } = await import("../../../../src/type-inference/backend.js");
const { coreRequest } = await import("../../type-core-analysis.js");

/** A listing of the route for `request`, as text without a variant's marks, or its refusal's. */
function listing(
  list: typeof coreGates | typeof coreScreenCensus,
  request: TypeAnalysisRequest,
): string {
  try {
    return plain(JSON.stringify(list(request)));
  } catch (error) {
    if (error instanceof CandidateOutsideSlice || error instanceof TypeAnalysisRefused)
      return plain(JSON.stringify({ refused: error }));
    throw error;
  }
}

/** A diagnostic by all that is no word: its file, place, code, severity and run check. */
function placed(diagnostic: Diagnostic & { readonly path?: string }): string {
  const { code, severity, span, runCheck } = diagnostic;
  const at = `${span.start.offset}-${span.end.offset}`;
  return [diagnostic.path ?? "", at, code, severity, ...(runCheck ? [runCheck.kind] : [])].join(
    " ",
  );
}

function answer({ files, globals, listed }: Script): Published {
  let refused: string | null = null;
  const analyze = (request: TypeAnalysisRequest) => {
    try {
      return CORE_BACKEND.analyze(request);
    } catch (error) {
      if (error instanceof CandidateOutsideSlice)
        refused = plain(`${error.what} at ${error.path} ${error.site.start}-${error.site.end}`);
      throw error;
    }
  };
  const backend = { name: CORE_BACKEND.name, analyze };
  let result;
  try {
    result = compileProjectWithBackend(files, { globals }, backend);
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
  }
  return {
    refused,
    // (sorted: two messages at one place stand in the order of their words)
    diagnostics: (result?.diagnostics ?? []).map(placed).sort(),
    plan: result?.plan == null ? null : plain(JSON.stringify(result.plan)),
    ...(listed === true
      ? {
          gates: listing(coreGates, coreRequest(files, globals)!),
          census: listing(coreScreenCensus, coreRequest(files, globals)!),
        }
      : {}),
  };
}

const reply: Reply = { edits, out: scripts.map(answer) };
process.stdout.write(JSON.stringify(reply));

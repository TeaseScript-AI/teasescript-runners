// #4551: a literal cell the analysis reserved, written as a whole number, for the derivation of a plan's stores and
// content (ruling 138457).

import { analyseCore } from "../../../../src/type-inference/core/answers.js";
import { reservedCells } from "../../../../src/type-inference/core/check-result/reserved-cells.js";
import { SliceIndex } from "../../../../src/type-inference/core/check-result/slice-index.js";
import type { CoreAnalysisRequest } from "../../../../src/type-inference/core/program.js";
import { coreRequest } from "../../type-core-analysis.js";

/**
 * `request` with each outside value its analysis reserved in a literal cell written as a whole number as long as the
 * cell's text, and those cells' sites (`start:end`), or `null` where it checks none. Such a cell, beside written
 * numbers alone, reads as that twin wherever its literal is taken (ruling 138457), plus its own check: so the plan's
 * stores and content derive as the twin's.
 */
export function reservedAsWritten(
  request: CoreAnalysisRequest,
): { readonly written: CoreAnalysisRequest; readonly cells: readonly string[] } | null {
  const index = new SliceIndex(request.files.map((file) => file.program));
  // (the index the candidate route gives the analysis, where literal cells may be reserved)
  const answers = analyseCore(request, true, 0, undefined, true, index);
  if (!answers.reservesCells) return null;
  const sources = request.files.map((file) => file.source);
  const cells: string[] = [];
  for (const [cell, { check }] of reservedCells(answers, index)) {
    if (check === null) continue;
    const at = index.fileOf(cell);
    const { start, end } = cell.span;
    cells.push(`${start.offset}:${end.offset}`);
    const text = "1".padEnd(end.offset - start.offset, "0");
    const source = sources[at]!;
    sources[at] = source.slice(0, start.offset) + text + source.slice(end.offset);
  }
  if (cells.length === 0) return null;
  const written = coreRequest(
    request.files.map((file, at) => ({ path: file.path, source: sources[at]! })),
    request.options.globals,
  );
  if (written === null)
    throw new Error("a source with its reserved cells written does not analyse");
  return { written, cells };
}

// The analysis's refusal at a limit (ADR 0021 rule 1.10, #2801): where its one diagnostic, TSC012, stands.
import { createSourcePosition, createSourceSpan, type SourceSpan } from "../../source.js";
import { TypeAnalysisRefused } from "../backend.js";
import type { SourceSite } from "../graph.js";
import type { BudgetLimit, WorkLedger } from "./budget.js";
import type { FileRegion, FlowGraph, FunctionRegion } from "./flow-graph.js";

/** A file's start, where a refusal of its top level stands. */
const FILE_START: SourceSpan = createSourceSpan(
  createSourcePosition(0, 0, 0),
  createSourcePosition(0, 0, 0),
);

/**
 * The refusal of an analysis past `limit`, at the place that names it: for the nesting, the function or file top level
 * that holds `deep`, the first block nested too deep; else the function or file top level whose work was the most
 * (`work.spent()`: spender `k` is region `k − 1`; the first of equals), and where no place spent any, every unit being
 * setup (spender 0, no function's), the first file, `main.tease`. A function stands at its name, a top level at its
 * file's start (functions stand at a file's top level, never nested: V30 §11).
 */
export function analysisRefusal(
  flow: FlowGraph,
  work: WorkLedger,
  limit: BudgetLimit,
  deep: SourceSite | null,
): TypeAnalysisRefused {
  const files = new Map<number, FileRegion>();
  const functions: FunctionRegion[] = [];
  for (const region of flow.regions)
    if (region.kind === "file") files.set(region.file, region);
    else if (region.kind === "function") functions.push(region);
  let place: FileRegion | FunctionRegion | undefined;
  if (deep !== null)
    place =
      functions.find(
        (region) =>
          region.file === deep.file &&
          region.declaration.span.start.offset <= deep.start &&
          deep.end <= region.declaration.span.end.offset,
      ) ?? files.get(deep.file);
  else {
    const spent = work.spent();
    let best = 0;
    for (let spender = 1; spender < spent.length; spender += 1)
      if ((spent[spender] ?? 0) > (best === 0 ? 0 : (spent[best] ?? 0))) best = spender;
    const region = best === 0 ? undefined : flow.regions[best - 1];
    if (region?.kind === "function" || region?.kind === "file") place = region;
  }
  return place?.kind === "function"
    ? new TypeAnalysisRefused(limit, place.file, place.declaration.name.span, "function")
    : new TypeAnalysisRefused(limit, place?.file ?? 0, FILE_START, "file");
}

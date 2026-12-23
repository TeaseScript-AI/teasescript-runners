import type { FlowGraphBuilder } from "../flow-graph.js";
import type { FlowNode } from "./model.js";

/** Each region's `FlowGraph.endingsOf`, by its index, where `decideReturns` keeps only whether a file returns. */
export function fileEndings(builder: FlowGraphBuilder): readonly (readonly FlowNode[])[] {
  const nodes: FlowNode[][] = builder.regions.map((region) =>
    region.kind === "file" && !region.exit.dead ? [region.exit] : [],
  );
  for (const node of builder.ends) if (!node.dead) nodes[node.region]!.push(node);
  return nodes;
}

import { placeKey, type WayFacts } from "../../../way-facts.js";
import type { SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { FlowNode, FunctionRegion } from "../flow-graph.js";
import { transferOf } from "../result.js";
import type { SliceIndex } from "./slice-index.js";

/** Source and graph guards share a span, including the parentheses around the tested expression. */
export function ruledOutBranches(
  answers: Answers,
  index: SliceIndex,
  ways: Omit<WayFacts, "cannotRun">,
): Set<FlowNode> {
  const { graph, work } = answers;
  const guards = new Map<string, readonly boolean[]>();
  for (const [statement, paths] of ways.paths) {
    work.charge("indexSteps");
    if (statement.kind === "ifStatement" || statement.kind === "whileStatement")
      guards.set(placeKey(index.fileOf(statement), statement.condition.span), paths);
    else if (statement.kind === "switchStatement")
      guards.set(placeKey(index.fileOf(statement), statement.subject.span), paths);
  }
  const ruled = new Set<FlowNode>();
  for (const uses of [graph.conditionUses, graph.switchUses]) {
    for (const use of uses) {
      work.charge("indexSteps");
      const paths = guards.get(placeKey(use.file, use.span));
      if (paths === undefined || paths.length !== use.branches.length) continue;
      for (const [at, branch] of use.branches.entries()) {
        work.charge("indexSteps");
        if (paths[at] === false) ruled.add(branch);
      }
    }
  }
  return ruled;
}

interface NoValueExits {
  readonly bare: ReadonlySet<number>;
  readonly end: boolean;
}

function reachableExits(
  answers: Answers,
  region: FunctionRegion,
  ruled: ReadonlySet<FlowNode>,
): NoValueExits {
  const { graph, work } = answers;
  const seen = new Set([region.entry]);
  const pending = [region.entry];
  const bare = new Set<number>();
  let end = false;
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    for (const next of graph.successors(node)) {
      work.charge("indexSteps");
      if (next.region !== region.id || graph.isDeadEdge(node, next) || ruled.has(next)) continue;
      if (next === region.void) {
        if (node.statement?.kind === "returnStatement") bare.add(node.statement.span.start.offset);
        else end = true;
      } else if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
    }
  }
  return { bare, end };
}

/** V30 §17 decides each no-value site separately. F20's null in the result answers stays. */
export function unreachableNoValue(
  answers: Answers,
  index: SliceIndex,
  ways: Omit<WayFacts, "cannotRun">,
): (site: SourceSite) => boolean {
  const program = answers.program();
  const exits = new Map<FunctionRegion, NoValueExits>();
  let ruled: Set<FlowNode> | undefined;
  return (site) => {
    const transfer = transferOf(site);
    if (transfer === undefined || (transfer.kind !== "end" && transfer.kind !== "bare"))
      return false;
    const result = program.place(transfer.place).kind;
    if (result.kind !== "result" || result.written === null) return false;
    const region = program.functionRegion(result.fn);
    if (region === undefined) return false;
    let live = exits.get(region);
    if (live === undefined) {
      ruled ??= ruledOutBranches(answers, index, ways);
      live = reachableExits(answers, region, ruled);
      exits.set(region, live);
    }
    return transfer.kind === "end" ? !live.end : !live.bare.has(site.start);
  };
}

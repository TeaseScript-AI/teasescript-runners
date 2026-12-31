import type { GeneratedTable } from "../../../src/plan/generated-table.js";
import type { PackageBuild } from "../../../player/engine-bridge/player-ops.js";

/** `build`'s package id: the hash of its plan, which `prepare` also names as the plan the build must have. */
export function buildId(build: Pick<PackageBuild, "table">): string {
  // EVIDENCE: invariant: a build's table is the JSON of a table the generator gave (`packageOf`).
  return (JSON.parse(build.table) as GeneratedTable).planSha256;
}

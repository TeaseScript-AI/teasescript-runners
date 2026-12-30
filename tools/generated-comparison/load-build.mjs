// A built tree's `loadBuild` for the tools that also load older trees, where it took the plan first (#6047).

/** The build `loadBuild` gives of `plan`'s generated `program`, `table` as JSON reads it, with `run` as its code. */
export function buildOf(loadBuild, plan, { table }, run) {
  const own = JSON.parse(JSON.stringify(table));
  return loadBuild.length > 2 ? loadBuild(plan, own, run) : loadBuild(own, run);
}

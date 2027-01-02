// node tools/test-runner/frozen-changed.mjs dist/tests/type-core/….test.js…
//
// `check-changed --quick`'s run of the type-core test files a change touches (#6084): it builds the TypeScript in the
// checkout it stands in, then runs the files once under the retained-state instrument (`RETAINED_FREEZE=all`,
// docs/TESTING.md "Frozen retained state"), which refuses what the tests alone pass. Exit 0: they pass; 1: one fails, or
// the build does.

import { spawnSync } from "node:child_process";

const node = (script, args, env = process.env) =>
  spawnSync(process.execPath, [script, ...args], { env, stdio: "inherit" }).status === 0;

// (a heap below the oracle's reserve stops a file's questions as `memory`; outside the queue Node's own may be one)
const env = {
  ...process.env,
  RETAINED_FREEZE: "all",
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=4096`.trim(),
};
if (!node("tools/build-typescript.mjs", [])) {
  console.log("not run: the build failed (tsc's own line says where)");
  process.exitCode = 1;
} else if (!node("tools/test-output-filter.mjs", process.argv.slice(2), env)) process.exitCode = 1;

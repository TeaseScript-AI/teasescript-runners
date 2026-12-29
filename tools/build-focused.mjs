import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = `usage: node tools/build-focused.mjs   (pnpm run build:focused; --help: this text)

Builds what a focused run of compiled tests needs, Playroom tests included: the TypeScript build (incremental in a
local worktree), then the Playroom test bundle, only when it has no stamp or one that differs from the checkout
(player/vue/test-modules-sources.ts). Runs no pnpm, so it also builds where node_modules is a link to another
checkout's install, which pnpm refuses to run through. Takes no other argument. Exit status: the failing build's, else
0; 2 for a usage error.
`;

const root = resolve(import.meta.dirname, "..");
/** Runs a Node script of this checkout, with the Node that runs this one. */
const run = (script, args) => {
  const result = spawnSync(process.execPath, [join(root, script), ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

async function build() {
  const status = run("tools/build-typescript.mjs", []);
  if (status !== 0) return status;
  const { staleBundle } = await import(
    pathToFileURL(join(root, "dist/player/vue/test-modules-sources.js")).href
  );
  if (staleBundle(root, join(root, "dist/player-test-modules/")) !== null)
    // (the command of package.json's `build:player-test-modules`)
    return run("node_modules/vite/bin/vite.js", [
      "build",
      "--config",
      "player/vue/vite.test-modules.config.ts",
    ]);
  console.log("build-focused: the Playroom test bundle is current");
  return 0;
}

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) process.stdout.write(USAGE);
else if (args.length > 0) {
  process.stderr.write(USAGE);
  process.exitCode = 2;
} else process.exitCode = await build();

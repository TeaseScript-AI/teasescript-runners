// Whether a named compiled test file is older than its TypeScript source, so that a focused run would test an earlier
// build. `<root>/dist/<path>.js` comes from `<root>/<path>.ts` (`rootDir` and `outDir` in tsconfig.json), with `dist`
// the path's last folder of that name. It is stale when its source changed after it was written and after the last
// successful plain TypeScript build of that `dist` started, since incremental tsc leaves a file unwritten when only its
// source's time moved. Only named files are checked: not a file under a named folder, nor what a test imports.
import { statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** The file in `dist` whose modification time is when its last successful TypeScript build started. */
export const BUILD_STARTED = "typescript-build-started";

/**
 * The message that names each of `files` (paths relative to the working directory) that is a compiled test file older
 * than its source, and the build that brings it up to date; `null` when there is none.
 */
export function staleCompiledTests(files) {
  const lines = [];
  // (each `dist` folder's last build start, read once a run)
  const started = new Map();
  for (const file of files) {
    const compiled = resolve(file);
    const parts = compiled.split(sep);
    const at = parts.lastIndexOf("dist");
    if (at === -1 || !compiled.endsWith(".js")) continue;
    const dist = parts.slice(0, at + 1).join(sep);
    const source = join(dirname(dist), relative(dist, compiled).replace(/\.js$/u, ".ts"));
    const compiledStat = statSync(compiled, { throwIfNoEntry: false });
    if (!compiledStat?.isFile()) continue;
    const sourceStat = statSync(source, { throwIfNoEntry: false });
    if (!sourceStat?.isFile() || sourceStat.mtimeMs <= compiledStat.mtimeMs) continue;
    if (!started.has(dist))
      started.set(dist, statSync(join(dist, BUILD_STARTED), { throwIfNoEntry: false })?.mtimeMs);
    if (sourceStat.mtimeMs <= (started.get(dist) ?? -Infinity)) continue;
    lines.push(
      `test-output-filter: ${relative(process.cwd(), compiled)} is older than its source, ${relative(process.cwd(), source)}.\n`,
    );
  }
  if (lines.length === 0) return null;
  return `${lines.join("")}test-output-filter: \`pnpm run build:focused\` brings ${lines.length === 1 ? "it" : "them"} up to date.\n`;
}

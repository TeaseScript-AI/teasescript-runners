import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import "./clean-compiled-tests.mjs";
import { BUILD_STARTED } from "./test-runner/stale-compiled-tests.mjs";

// The queue builds cached trees from Git archives and sets SX_JOB for builds inside a job.
const localWorktree =
  !process.env.CI && !process.env.SX_JOB && existsSync(new URL("../.git", import.meta.url));
const root = join(import.meta.dirname, "..");
const modules = join(root, "node_modules");
const buildInfo = fileURLToPath(new URL("../dist/typescript.tsbuildinfo", import.meta.url));
const options = localWorktree ? ["--incremental", "--tsBuildInfoFile", buildInfo] : [];
const emitted = /\.(?:js|d\.ts)(?:\.map)?$/u;

/**
 * The outputs in `dist/` of a source that still exists, changed after tsc last wrote its build information, which it
 * writes after its outputs. Incremental tsc rewrites an output only when its source changes, so a hand edit, such as a
 * debug print or a planted mutant, would stay. Told by modification time: an edit that keeps the old time is not seen.
 */
function changedOutputs() {
  const dist = join(root, "dist");
  const built = statSync(buildInfo).mtimeMs;
  return readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile() && emitted.test(item.name))
    .map((item) => join(item.parentPath, item.name))
    .filter((output) => {
      const source = join(root, relative(dist, output).replace(emitted, ".ts"));
      return (
        statSync(output).mtimeMs > built && statSync(source, { throwIfNoEntry: false })?.isFile()
      );
    });
}

if (localWorktree && existsSync(buildInfo)) {
  const changed = changedOutputs();
  if (changed.length > 0) {
    console.error(
      `build-typescript: ${changed.length} output(s) changed since the last build, as ${relative(process.cwd(), changed[0])}: building all`,
    );
    rmSync(buildInfo);
  }
}
// The tsc on PATH first, as a package script gives it; else this checkout's, which also runs through a linked
// node_modules, where pnpm refuses to run a script.
const started = new Date();
const tsc = (command) =>
  spawnSync(command, [...options, ...process.argv.slice(2)], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
const checkoutTsc = join(modules, ".bin", "tsc");
let result = tsc("tsc");
if (result.error?.code === "ENOENT" && existsSync(checkoutTsc)) result = tsc(checkoutTsc);
if (result.error?.code === "ENOENT") {
  console.error(`build-typescript: ${noTsc()}`);
  process.exitCode = 1;
} else if (result.error) throw result.error;
else process.exitCode = result.status ?? 1;
// (for `test-runner/stale-compiled-tests.mjs`: only a plain build emits every output; renamed into place whole)
if (process.exitCode === 0 && process.argv.length === 2) {
  const stamp = fileURLToPath(new URL(`../dist/${BUILD_STARTED}`, import.meta.url));
  const written = `${stamp}.${process.pid}`;
  writeFileSync(written, "");
  utimesSync(written, started, started);
  renameSync(written, stamp);
}

/** Why the build found no tsc, on PATH or in this checkout, and the command that gives it one. */
function noTsc() {
  const word = (text) => (/^[\w./-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
  const install = `\`install-worktree ${word(root)}\` (off the LXC: pnpm install --frozen-lockfile)`;
  if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink())
    return `${modules} is a link to ${readlinkSync(modules)}, which holds no tsc: remove the link (\`rm ${word(modules)}\`, not its target), then ${install}`;
  return `${modules} holds no tsc: install this checkout's dependencies with ${install}`;
}

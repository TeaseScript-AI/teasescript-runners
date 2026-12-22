// Whether the Playroom build the smoke serves, `dist/player-app`, which only `pnpm run build:player` writes, is missing,
// lacks a file its index.html loads, or is older than a file it is built from: the sources in `SOURCES` and the
// TypeScript build's output of them. Told by modification time against the build's oldest file: an edit that keeps a
// file's time is not seen, and a file of those folders the bundle does not use refuses the build too.
// Not checked: TypeScript output older than its source, which an incremental build leaves where the content is the same.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const BUILD = "dist/player-app";
const SOURCES = [
  "player",
  "src",
  "playground",
  "dist/player",
  "dist/src",
  "dist/playground",
  "package.json",
  "pnpm-lock.yaml",
];

/** Each file under `path`, or `path` itself where it is a file; none where it is missing. */
function files(path) {
  const status = statSync(path, { throwIfNoEntry: false });
  if (status === undefined) return [];
  if (!status.isDirectory()) return [path];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Why the checkout at `root` has no current Playroom build, naming the build and its command; `null` when it has one. */
export function stalePlayroomBuild(root) {
  // The smoke server runs the TypeScript output: `build:tree` rebuilds it before the Playroom build.
  const rebuild = "run `pnpm run build:tree`";
  const build = files(join(root, BUILD));
  const index = join(root, BUILD, "index.html");
  if (!build.includes(index))
    return `The Playroom build ${BUILD} is missing (it has no index.html): ${rebuild}.`;
  const lacking = [...readFileSync(index, "utf8").matchAll(/(?:src|href)="\/player\/([^"]+)"/gu)]
    .map(([, file]) => file)
    .find((file) => !build.includes(join(root, BUILD, file)));
  if (lacking !== undefined)
    return `The Playroom build ${BUILD} is incomplete (its index.html loads ${lacking}, which it lacks): ${rebuild}.`;
  const built = Math.min(...build.map((file) => statSync(file).mtimeMs));
  const newer = SOURCES.flatMap((source) => files(join(root, source)))
    .map((file) => ({ file, time: statSync(file).mtimeMs }))
    .filter(({ time }) => time > built)
    .sort((a, b) => b.time - a.time);
  if (newer.length === 0) return null;
  return `The Playroom build ${BUILD} is older than ${relative(root, newer[0].file)}${newer.length > 1 ? ` and ${newer.length - 1} more of its sources` : ""}: ${rebuild}.`;
}

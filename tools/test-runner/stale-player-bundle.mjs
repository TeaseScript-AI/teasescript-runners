// Whether a test run needs the Playroom test bundle, and if so whether it is stale, decided before a test file starts.
// A run needs it when a test file it names reaches `dist/tests/helpers/player-modules.js` by relative imports with a
// literal name, before Node's own `--test-shard` or a name pattern selects among them. A name built at run time, or a
// Worker's script, is not followed; the loader (`tests/helpers/player-modules.ts`) still checks such a run.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ts } from "ts-morph";

const repository = resolve(import.meta.dirname, "../..");
/** A path Node's runner takes as a test file when it searches a folder: its default patterns. */
const NODE_TEST_FILE = /(?:^|\/)(?:test\/.*|[^/]*[._-]test|test-[^/]*|test)\.[cm]?js$/u;

/** The test files of a path: the file, or those Node's runner finds under a folder. */
function testFiles(path) {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return [path];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .map((item) => item.isFile() && join(item.parentPath, item.name))
    .filter(
      (file) => file && NODE_TEST_FILE.test(relative(process.cwd(), file).replaceAll("\\", "/")),
    );
}

/** Whether a module of `files`, or one they import, is `target`, a file of the compiled tests' folder `tests`. */
function reaches(files, target, tests) {
  const seen = new Set();
  const pending = files.flatMap(testFiles).map((file) => resolve(file));
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === target) return true;
    // (test code alone: product code imports no test file, though no check refuses one, and reading it costs a second)
    if (seen.has(file) || !file.startsWith(`${tests}${sep}`)) continue;
    seen.add(file);
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles)
      if (/^\.{1,2}\//u.test(fileName))
        pending.push(fileURLToPath(new URL(fileName, pathToFileURL(file))));
  }
  return false;
}

/**
 * The error that names a stale or missing Playroom test bundle and the command that rebuilds it, when the test files
 * `files` (paths of compiled files or folders, relative to the working directory) load Playroom modules through the
 * loader of the checkout `root`; `null` where it matches the checkout, `undefined` where no file needs it.
 */
export async function stalePlayerBundle(files, root = repository) {
  const loader = join(root, "dist/tests/helpers/player-modules.js");
  if (!reaches(files, loader, join(root, "dist/tests"))) return undefined;
  const { staleBundle } = await import(
    pathToFileURL(join(root, "dist/player/vue/test-modules-sources.js")).href
  );
  return staleBundle(root, join(root, "dist/player-test-modules/"));
}

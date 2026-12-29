// The compiled tests `check-changed` also runs when a change touches what decides the retained-state instrument's
// refusals (#5570): the frozen subset, the type-core files CI runs under the instrument (`FROZEN_IN_CI`,
// `tests/helpers/retained-subset.ts`), where a core change that stores what retained state refuses fails, and the
// instrument's own test. The other `src/` files the core imports reach retained state only as its inputs; CI's frozen
// subset covers a change there.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

/** The instrument's own test, beside the subset's files, and its preload, which `tools/test-output-filter.mjs` loads. */
const INSTRUMENT_TEST = "tests/type-core/retained-instrument.test.ts";
const PRELOAD = "tests/helpers/retained-instrument-preload.ts";
const CORE = "src/type-inference/core/";
const FILTER = "tools/test-output-filter.mjs";

/**
 * What a reached module reads at run time, unseen by the walk (a folder ends in `/`; a module named here is walked too;
 * none: it only writes, or reads only under `TEASESCRIPT_LISTED`, refused in CI). A test `source-reader-tests.mjs`
 * lists, selected frozen for its reads, needs none. `frozen-subset-tests.test.mjs` finds each module that needs one,
 * but one that reads through `fetch`, `process.binding` or code it runs without importing it.
 */
export const RUNTIME_READS = {
  "tests/helpers/core-refusals.ts": [],
  "tests/helpers/retained-instrument-preload.ts": [],
  "tests/helpers/type-core/type-core-fixture.ts": ["tests/fixtures/type-core/"],
  "tests/type-core/contract/type-core-key-ids.test.ts": ["src/type-inference/core/contract/"],
  "tests/type-core/type-core-landings.test.ts": [
    "tests/families/copies/copy-projections/landing-chain-narrow-read-work.mjs",
  ],
  "tests/type-core/written/type-core-written-decider.test.ts": [
    "tests/families/messages/nested-carriers-and-diagnostic-work/nested-mixed-list-null-and-position-product.mjs",
  ],
};

/**
 * The sources, relative to `root`, of the frozen subset's files, each `FROZEN_IN_CI` name resolved to the one test file
 * of that name under `tests/type-core/` (at any depth, as the preload matches it), and of the instrument's test, sorted.
 * Throws for a name with no such file or with several, and when the instrument's test or its preload is missing.
 */
export async function frozenSubsetSources(root = ".") {
  const { FROZEN_IN_CI } = await import(
    pathToFileURL(join(root, "tests/helpers/retained-subset.ts")).href
  );
  const files = globSync("tests/type-core/**/*.test.ts", { cwd: root }).sort();
  const problems = [];
  const sources = [...FROZEN_IN_CI.keys()].map((name) => {
    const found = files.filter((file) => file.endsWith(`/${name}.ts`));
    if (found.length !== 1)
      problems.push(`${name}: ${found.length === 0 ? "no file" : found.join(", ")}`);
    return found[0];
  });
  if (problems.length > 0)
    throw new Error(
      `tests/helpers/retained-subset.ts names no single test file under tests/type-core/ for ${problems.join("; ")}`,
    );
  const missing = [INSTRUMENT_TEST, PRELOAD].filter((path) => !existsSync(join(root, path)));
  if (missing.length > 0)
    throw new Error(`the frozen subset's ${missing.join(" and ")} is missing`);
  return [...sources, INSTRUMENT_TEST].sort();
}

/**
 * The paths of `root` that the preload and `sources` read, themselves included: each relative module name in their
 * text that TypeScript's pre-processor (`ts`) finds (an import, a re-export, an `import()`, a `require()`), a `.js`
 * name read as its `.ts` where only that exists, and each path `runtimeReads` gives for a module reached; followed but
 * into `src/` outside the core. Sorted.
 */
export function frozenSubsetReads(ts, sources, root = ".", runtimeReads = RUNTIME_READS) {
  const seen = new Set();
  const todo = [PRELOAD, ...sources];
  while (todo.length > 0) {
    const path = todo.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    todo.push(...(runtimeReads[path] ?? []));
    if (path.endsWith("/") || !existsSync(join(root, path))) continue;
    const text = readFileSync(join(root, path), "utf8");
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const named = normalize(join(dirname(path), fileName));
      const target =
        !existsSync(join(root, named)) && named.endsWith(".js")
          ? named.replace(/\.js$/u, ".ts")
          : named;
      if (!target.startsWith("src/") || target.startsWith(CORE)) todo.push(target);
    }
  }
  return [...seen].sort();
}

/** Whether a change to `path` selects the frozen subset, given what it reads (a folder ends in `/`). */
const selectsFrozenSubset = (path, reads) =>
  path.startsWith(CORE) ||
  path === FILTER ||
  reads.some((read) => (read.endsWith("/") ? path.startsWith(read) : path === read));

/**
 * The compiled files, `dist/tests/<name>.js`, of the frozen subset and the instrument's test when a path of `changed`
 * selects them, else none; sorted. `ts` is TypeScript's API.
 */
export async function frozenSubsetTestFiles(ts, changed, root = ".", runtimeReads = RUNTIME_READS) {
  const sources = await frozenSubsetSources(root);
  const reads = frozenSubsetReads(ts, sources, root, runtimeReads);
  if (!changed.some((path) => selectsFrozenSubset(path, reads))) return [];
  return sources.map((source) => `dist/${source.replace(/\.ts$/u, ".js")}`);
}

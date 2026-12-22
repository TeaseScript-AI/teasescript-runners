import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/** The one module that opens a stored baseline's files, and through which every reader admits them (#5829). */
const MODULE = "tests/families/baselines.mjs";

/** The readers that stay outside it, each with why (ruling 80799 on #5857). */
const OUTSIDE = new Map([
  [
    "tools/corpus/baseline.sh",
    "computes a shard from a seed: reads the seed PLAN's unit limits to run it at before `baselines.mjs import` refuses a seed it cannot read, tests that the seed's MANIFEST and a shard file exist, and lists a shard's stalls through `baselines.mjs stalls`",
  ],
]);

/** A stored baseline's files as code names them: its MANIFEST or a PLAN as a path's part, a shard, a job's head shard. */
const NAMES = [/["'`/](MANIFEST|PLAN)(["'`/]|$)/u, /runs\.jsonl/u, /closing\??\.stored\b/u];

/** The code files under `folder` (`.mjs`, `.js`, `.sh`), tests apart. */
function codeFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const file = join(folder, name);
    if (statSync(file).isDirectory()) return codeFiles(file);
    return /\.(mjs|js|sh)$/u.test(name) && !name.includes(".test.") ? [file] : [];
  });
}

test("no file but the store module names a stored baseline's MANIFEST, PLAN or shard in its code, but the readers named outside it (#5829)", () => {
  const readers = new Map<string, string[]>();
  for (const folder of ["tests/families", "tools/compiler-replay", "tools/corpus"])
    for (const file of codeFiles(folder)) {
      if (file === MODULE) continue;
      const comment = file.endsWith(".sh") ? /^\s*#/u : /^\s*(\/\/|\/?\*)/u;
      const hits = readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !comment.test(line) && NAMES.some((name) => name.test(line)));
      if (hits.length > 0) readers.set(file, hits);
    }
  assert.deepEqual(
    [...readers.keys()].sort(),
    [...OUTSIDE.keys()].sort(),
    [...readers].map(([file, hits]) => `${file}: ${hits[0]!.trim()}`).join("\n"),
  );
});

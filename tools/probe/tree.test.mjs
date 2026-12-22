// `probe.mjs --tree` (`tree.mjs`' header): a module or export the probe reads that the tree's build lacks is named.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));

test("probe --tree names the export or module the tree's build lacks, and exits 2", (t) => {
  const tree = mkdtempSync(join(tmpdir(), "probe-tree-"));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const src = join(tree, "dist", "src");
  mkdirSync(src, { recursive: true });
  // (the exports the probe reads of index.js)
  const names = [
    "captureTemporalContext",
    "compileProject",
    "compileSource",
    "DEFAULT_TEMPORAL_CONTEXT",
    "runtimeTimedWork",
  ];
  const probed = (exported) => {
    writeFileSync(
      join(src, "index.js"),
      exported.map((name) => `export const ${name} = null;\n`).join(""),
    );
    return spawnSync(process.execPath, [probe, "--tree", tree, "main.tease"], { encoding: "utf8" });
  };

  const noExport = probed(names.filter((name) => name !== "runtimeTimedWork"));
  assert.equal(noExport.status, 2);
  assert.equal(
    noExport.stderr,
    `The build at ${src} has no export runtimeTimedWork in index.js, which this probe reads.\n`,
  );

  const noModule = probed(names);
  assert.equal(noModule.status, 2);
  assert.equal(
    noModule.stderr,
    `The build at ${src} has no compiler/javascript/generate.js, which this probe reads.\n`,
  );
});

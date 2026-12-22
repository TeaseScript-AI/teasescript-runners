import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the smoke's entry runs its guard before it loads the smoke's modules, so that a checkout without a build gets the guard's refusal", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "smoke-entry-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(join(folder, "tools", "player-smoke"), { recursive: true });
  copyFileSync(
    join(import.meta.dirname, "..", "player-browser-smoke.mjs"),
    join(folder, "tools", "player-browser-smoke.mjs"),
  );
  // (stand-ins: a guard that refuses, and a smoke whose build is missing)
  const write = (name, text) => writeFileSync(join(folder, "tools", "player-smoke", name), text);
  write("queue-only.mjs", 'process.stderr.write("refused\\n");\nprocess.exit(2);\n');
  write("browser-smoke.mjs", 'import "../../dist/src/compiler.js";\n');
  const run = spawnSync(process.execPath, [join(folder, "tools", "player-browser-smoke.mjs")], {
    encoding: "utf8",
  });
  assert.deepEqual([run.status, run.stderr], [2, "refused\n"]);
});

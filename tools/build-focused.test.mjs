import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("build:focused builds TypeScript, and the Playroom test bundle only while it is stale, with no pnpm or tsc on PATH and node_modules a link; --help or another argument builds nothing", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "build-focused-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, "checkout");
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, "tools/test-runner"), { recursive: true });
  for (const file of [
    "build-focused.mjs",
    "build-typescript.mjs",
    "clean-compiled-tests.mjs",
    "test-runner/stale-compiled-tests.mjs",
  ])
    cpSync(join(import.meta.dirname, file), join(root, "tools", file));
  const shared = join(scratch, "shared");
  mkdirSync(join(shared, ".bin"), { recursive: true });
  writeFileSync(join(shared, ".bin/tsc"), "#!/bin/sh\nprintf 'typescript ' >> steps\n", {
    mode: 0o755,
  });
  mkdirSync(join(shared, "vite/bin"), { recursive: true });
  writeFileSync(
    join(shared, "vite/bin/vite.js"),
    "require('fs').appendFileSync('steps', 'bundle ');\n",
  );
  symlinkSync(shared, join(root, "node_modules"));
  mkdirSync(join(root, "dist/player/vue"), { recursive: true });
  writeFileSync(
    join(root, "dist/player/vue/test-modules-sources.js"),
    'import { existsSync } from "node:fs";\nimport { join } from "node:path";\n' +
      'export const staleBundle = (root) => (existsSync(join(root, "current")) ? null : new Error("stale"));\n',
  );
  const buildFocused = (...args) =>
    spawnSync(process.execPath, ["tools/build-focused.mjs", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: join(scratch, "no-bin") },
    });
  for (const [args, status] of [
    [["--help"], 0],
    [["--all"], 2],
  ]) {
    const result = buildFocused(...args);
    const usage = status === 0 ? result.stdout : result.stderr;
    assert.equal(result.status, status, `${result.stdout}${result.stderr}`);
    assert.match(usage, /^usage: node tools\/build-focused\.mjs /u);
    assert.equal(existsSync(join(root, "steps")), false, args[0]);
  }
  const steps = () => {
    const result = buildFocused();
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const done = readFileSync(join(root, "steps"), "utf8");
    rmSync(join(root, "steps"));
    return done;
  };

  assert.equal(steps(), "typescript bundle ");
  writeFileSync(join(root, "current"), "");
  assert.equal(steps(), "typescript ");
});

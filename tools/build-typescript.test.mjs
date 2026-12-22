import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("with no tsc on PATH or in the checkout, the build names a linked or tsc-less node_modules and the install that gives it one", () => {
  const scratch = mkdtempSync(join(tmpdir(), "build-typescript-"));
  try {
    const run = (name, modules) => {
      const root = join(scratch, name);
      mkdirSync(join(root, ".git"), { recursive: true });
      mkdirSync(join(root, "tools", "test-runner"), { recursive: true });
      for (const file of [
        "build-typescript.mjs",
        "clean-compiled-tests.mjs",
        "test-runner/stale-compiled-tests.mjs",
      ])
        copyFileSync(fileURLToPath(new URL(file, import.meta.url)), join(root, "tools", file));
      modules(join(root, "node_modules"));
      const result = spawnSync(process.execPath, [join(root, "tools", "build-typescript.mjs")], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, PATH: join(scratch, "no-bin") },
      });
      return [result.status, result.stderr.replaceAll(root, "<root>")];
    };
    mkdirSync(join(scratch, "no-tsc"));
    // (a checkout whose path holds a space gets its paths quoted as shell words)
    const install = (root) =>
      new RegExp(
        `\`install-worktree ${root}\` \\(off the LXC: pnpm install --frozen-lockfile\\)\\n$`,
        "u",
      );
    const linkedEmpty = run("linked checkout", (modules) =>
      symlinkSync(join(scratch, "no-tsc"), modules),
    );
    assert.equal(linkedEmpty[0], 1);
    assert.ok(
      linkedEmpty[1].includes(
        `<root>/node_modules is a link to ${join(scratch, "no-tsc")}, which holds no tsc`,
      ),
      linkedEmpty[1],
    );
    assert.ok(linkedEmpty[1].includes("`rm '<root>/node_modules'`"), linkedEmpty[1]);
    assert.match(linkedEmpty[1], install("'<root>'"));
    const empty = run("empty", (modules) => mkdirSync(modules));
    assert.equal(empty[0], 1);
    assert.match(empty[1], /<root>\/node_modules holds no tsc/u);
    assert.match(empty[1], install("<root>"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

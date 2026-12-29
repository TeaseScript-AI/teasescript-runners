import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

test("a run whose test file reaches the Playroom loader stops before any file starts when the bundle is stale, and says it checked only one that matches", (t) => {
  const root = mkdtempSync(join(tmpdir(), "stale-player-bundle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  const tools = join(import.meta.dirname, "..");
  cpSync(join(tools, "test-output-filter.mjs"), join(root, "tools/test-output-filter.mjs"));
  cpSync(import.meta.dirname, join(root, "tools/test-runner"), { recursive: true });
  symlinkSync(join(tools, "../node_modules"), join(root, "node_modules"));
  write(
    "dist/player/vue/test-modules-sources.js",
    'import { existsSync } from "node:fs";\nexport const staleBundle = (root) =>\n  existsSync(`${root}/matches`) ? null : new Error("the stub\'s stale bundle");\n',
  );
  write("dist/tests/helpers/player-modules.js", "export const loadPlayerModule = () => {};\n");
  write("dist/tests/helpers/host.js", 'export * from "./player-modules.js";\n');
  const started = (name) =>
    `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\nwriteFileSync(${JSON.stringify(join(root, `${name}.started`))}, process.env.PLAYER_BUNDLE_CHECKED ?? "");\ntest("${name}", () => {});\n`;
  // (imports as syntax, not text: a template's name is followed, a comment's is not)
  write(
    "dist/tests/player/clock.test.js",
    `await import(\`../helpers/host.js\`);\n${started("clock")}`,
  );
  write("dist/tests/plan.test.js", `// import "./helpers/host.js";\n${started("plan")}`);
  // (without this runner's `NODE_TEST_CONTEXT`, under which the filter's own runner would run no file)
  const { NODE_TEST_CONTEXT: _, ...rest } = process.env;
  const env = { ...rest, PLAYER_BUNDLE_CHECKED: "a caller's word" };
  const filter = (file) =>
    spawnSync(process.execPath, ["tools/test-output-filter.mjs", file], {
      cwd: root,
      encoding: "utf8",
      env,
    });

  const stale = filter("dist/tests/player/clock.test.js");
  assert.equal(stale.status, 1, stale.stdout);
  assert.match(stale.stderr, /the stub's stale bundle/u);
  assert.equal(existsSync(join(root, "clock.started")), false);

  const other = filter("dist/tests/plan.test.js");
  assert.equal(other.status, 0, `${other.stdout}${other.stderr}`);
  assert.equal(readFileSync(join(root, "plan.started"), "utf8"), "");

  write("matches", "");
  const matching = filter("dist/tests/player/clock.test.js");
  assert.equal(matching.status, 0, `${matching.stdout}${matching.stderr}`);
  assert.equal(readFileSync(join(root, "clock.started"), "utf8"), realpathSync(root));
});

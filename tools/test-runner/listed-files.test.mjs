import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { listedTestFiles } from "./listed-files.mjs";

test("a test file is chosen when it is a held module or loads one in any form, or loads what cannot be told; no other is (#7457)", () => {
  const helper = "./helpers/register.js";
  const chosen = {
    "held.test.js": "",
    "direct.test.js": `import { register } from "${helper}";`,
    "barrel.test.js": `import "./helpers/barrel.js";`,
    "after-a-backtick.test.js": `const tick = /\`/;\nawait import("${helper}");`,
    "by-url.test.js": `await import(new URL("${helper}", import.meta.url).href);`,
    "by-constant.test.js": `const path = "${helper}";\nawait import(path);`,
    "by-parameter.test.js": `const load = (path) => import(path);\nawait load("${helper}");`,
    "by-two-names.test.js": `const path = "./other.js";\nconst load = (path) => import(path);`,
    "by-template.test.js": "const name = 'register';\nawait import(`./helpers/${name}.js`);",
    "by-require.test.js": `import { createRequire } from "node:module";\ncreateRequire(import.meta.url);`,
  };
  const left = {
    "plain.test.js": `import test from "node:test";\nimport "./helpers/other.js";\ntest("${helper}", () => {});`,
    "other-by-path.test.js": `const path = resolve(process.cwd(), "tools/other.mjs");\nawait import(pathToFileURL(path).href);`,
    "generated.test.js": "await import(`data:text/javascript,${encodeURIComponent(text)}`);",
    "playroom.test.js": `import "./helpers/player-modules.js";`,
  };
  const directory = mkdtempSync(join(tmpdir(), "listed-files-"));
  const before = process.cwd();
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  try {
    write(
      "tests/helpers/core-refusals.ts",
      `const LISTED = [
  { file: "tests/helpers/register.ts", test: "a", issue: 1 },
  { file: "tests/held.test.ts", test: "b", issue: 1 },
];`,
    );
    write("dist/tests/helpers/register.js", "export const register = () => {};");
    write("dist/tests/helpers/barrel.js", `export * from "./register.js";`);
    write("dist/tests/helpers/other.js", "");
    write("dist/tests/helpers/player-modules.js", "export const load = (path) => import(path);");
    for (const [name, text] of Object.entries({ ...chosen, ...left }))
      write(`dist/tests/${name}`, text);
    process.chdir(directory);
    assert.deepEqual(
      listedTestFiles([...Object.keys(left), ...Object.keys(chosen)]),
      Object.keys(chosen),
    );
  } finally {
    process.chdir(before);
    rmSync(directory, { recursive: true, force: true });
  }
});

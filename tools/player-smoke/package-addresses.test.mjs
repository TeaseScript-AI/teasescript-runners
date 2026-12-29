import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { packageFile, withPackageAddresses } from "./package-addresses.mjs";

test("a module's bare imports of the checkout's dependencies get addresses that give the files Node resolves", () => {
  const module = [
    "import Color from 'colorjs.io';",
    'import { local } from "./local.js";',
    'import prettier from "prettier";',
    'const { RE2JS } = await import("re2js");',
    'export const text = "import Color from \\"colorjs.io\\"";',
    "export const matcher = /import 'colorjs.io'/;",
    'export * from "colorjs\\u002eio";',
    'export const after = "colorjs.io";',
    "const later = import(`colorjs.io`);",
  ].join("\n");
  const given = withPackageAddresses(module).split("\n");
  const color = /^import Color from "(\/node_modules\/colorjs\.io\/[^"]+\.js)";$/u.exec(
    given[0],
  )?.[1];
  assert.ok(color, given[0]);
  assert.equal(given[1], 'import { local } from "./local.js";');
  assert.equal(
    given[2],
    'import prettier from "prettier";',
    "a package installed only for development",
  );
  const re2 = /^const \{ RE2JS \} = await import\("(\/node_modules\/re2js\/[^"]+\.js)"\);$/u.exec(
    given[3],
  )?.[1];
  assert.ok(re2, given[3]);
  assert.equal(given[4], 'export const text = "import Color from \\"colorjs.io\\"";', "a string");
  assert.equal(given[5], "export const matcher = /import 'colorjs.io'/;", "a regular expression");
  assert.equal(given[6], `export * from "${color}";`, "an escaped specifier");
  assert.equal(
    given[7],
    'export const after = "colorjs.io";',
    "a string after an escaped specifier",
  );
  assert.equal(
    given[8],
    `const later = import("${color}");`,
    "a dynamic import's template literal",
  );
  // Vue's entry, as Node resolves it, is an `.mjs` file.
  const vue = /"(\/node_modules\/vue\/[^"]+\.mjs)"/u.exec(
    withPackageAddresses('import { ref } from "vue";'),
  )?.[1];
  for (const [address, specifier] of [
    [color, "colorjs.io"],
    [re2, "re2js"],
    [vue, "vue"],
  ])
    assert.equal(packageFile(address), fileURLToPath(import.meta.resolve(specifier)));
});

test("a path outside a named package's folder, or not a module, gives no file", () => {
  withPackageAddresses('import Color from "colorjs.io";');
  for (const path of [
    "/node_modules/colorjs.io/../re2js/build/index.js",
    "/node_modules/colorjs.io/package.json",
    "/node_modules/colorjs.io/%E0%A4%A",
    "/node_modules/clsx/dist/clsx.mjs",
  ])
    assert.equal(packageFile(path), null, path);
});

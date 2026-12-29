import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { OXLINT_OPTIONS, repositoryRoot } from "./files.mjs";

// `.oxlintrc.json` run once with the options `pnpm run lint` gives oxlint (`OXLINT_OPTIONS`) over every fixture
// below, each at its path in a temporary repository with the configuration, its plugins and a strict tsconfig.

const executable = fileURLToPath(
  new URL("./bin/oxlint", import.meta.resolve("oxlint/package.json")),
);

// A function that reads two of the browser's globals the page tools admit, as a page function does; a Node global; a
// Node name the file does not import; and a browser global the page tools do not admit.
const PAGE =
  "export const title = () => document.title + window.name;\nexport const base = path.sep + process.platform;\nexport const label = () => status;\n";

// Each file, and the names that fail in it, as [line, rule, name].
const FILES = {
  // #2628's reproduction: a split's new file reads `path`, which only the file it came from imports
  "tools/b.mjs": [
    "// The basename helper, split out of `a.mjs`.",
    "",
    "export function basenameOf(file) {",
    "  return path.posix.basename(file, path.posix.extname(file));",
    "}",
    "",
  ].join("\n"),
  "tools/esm.mjs": [
    'import { createRequire } from "node:module";',
    "export const here = __dirname;",
    'export const fs = require("node:fs");',
    "export function load(require) {",
    '  return [require("node:fs"), createRequire(import.meta.url), process.argv, Buffer.alloc(0)];',
    "}",
    "",
  ].join("\n"),
  "tools/script.cjs":
    'const fs = require("node:fs");\nmodule.exports = { fs, here: __dirname, at: __filename };\n',
  "tools/esm.js": "export const here = __dirname;\n",
  "src/javascript-names.ts": "export const value = missing;\n",
  "tools/player-preview-checks.mjs": PAGE,
  "tools/player-firefox-camera.mjs": PAGE,
  "tools/page.mjs": PAGE,
};
const EXPECTED = {
  "tools/b.mjs": [
    [4, "no-undef", "path"],
    [4, "no-undef", "path"],
  ],
  "tools/esm.mjs": [
    [2, "no-restricted-globals", "__dirname"],
    [3, "no-restricted-globals", "require"],
  ],
  "tools/script.cjs": [],
  "tools/esm.js": [[1, "no-restricted-globals", "__dirname"]],
  "src/javascript-names.ts": [],
  "tools/player-preview-checks.mjs": [
    [2, "no-undef", "path"],
    [3, "no-undef", "status"],
  ],
  "tools/player-firefox-camera.mjs": [
    [2, "no-undef", "path"],
    [3, "no-undef", "status"],
  ],
  "tools/page.mjs": [
    [1, "no-undef", "document"],
    [1, "no-undef", "window"],
    [2, "no-undef", "path"],
    [3, "no-undef", "status"],
  ],
};

// One source, valid TypeScript and JavaScript alike: a floating promise, an `async` listener, an object in a template
// literal (both coercion rules) and in `String()` (no-base-to-string), and node:test's calls, none awaited.
const SOURCE = `import test, { describe } from "node:test";
async function save() {}
export function use() {
  const target = new EventTarget();
  const value = { a: 1 };
  save();
  target.addEventListener("stop", async () => {});
  return [\`\${value}\`, String(value)];
}
test("outer", async (t) => {
  t.test("inner", () => {});
});
describe("suite", () => {});
`;

// Each place, and whether the coercion rules apply there.
const PLACES = {
  "src/place.ts": true,
  "player/place.ts": true,
  "player/vue/src/place.ts": true,
  "tests/helpers/place.ts": true,
  "tests/place.test.ts": false,
  "tests/families/place.mjs": false,
  "tools/place.mjs": false,
  "src/place.mts": true,
  "src/place.mjs": false,
};

let diagnostics;
before(
  () => {
    const root = mkdtempSync(join(tmpdir(), "configured-lint-"));
    try {
      symlinkSync(join(repositoryRoot, "node_modules"), join(root, "node_modules"));
      const config = JSON.parse(readFileSync(join(repositoryRoot, ".oxlintrc.json"), "utf8"));
      for (const plugin of config.jsPlugins ?? [])
        plugin.specifier = resolve(repositoryRoot, plugin.specifier);
      const files = {
        ...FILES,
        ...Object.fromEntries(Object.keys(PLACES).map((place) => [place, SOURCE])),
      };
      const written = {
        ".oxlintrc.json": JSON.stringify(config),
        "tsconfig.json": JSON.stringify({
          compilerOptions: { module: "NodeNext", strict: true, types: ["node"], noEmit: true },
          include: ["**/*.ts"],
        }),
        ...files,
      };
      for (const [path, text] of Object.entries(written)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      const result = spawnSync(
        process.execPath,
        [executable, ...OXLINT_OPTIONS, "-f", "json", ...Object.keys(files)],
        { cwd: root, encoding: "utf8" },
      );
      ({ diagnostics } = JSON.parse(result.stdout));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  { timeout: 60_000 },
);

// docs/LINTING.md "Names in JavaScript files": an unbound name fails with its file, line and name; an ES module reads
// none of CommonJS's five names; the two tools that hand functions to a page may read the browser globals they name,
// and no other.
test("an unbound name in a JavaScript file fails by file, line and name; CommonJS's names fail in an ES module; the page tools read the browser's globals they name", () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    const found = diagnostics
      .filter(
        ({ filename, code }) =>
          filename === file && ["eslint(no-undef)", "eslint(no-restricted-globals)"].includes(code),
      )
      .map(({ code, message, labels }) => [
        labels[0].span.line,
        code.slice("eslint(".length, -1),
        /'([^']+)'/u.exec(message)[1],
      ])
      .sort((a, b) => a[0] - b[0] || a[2].localeCompare(b[2]));
    assert.deepEqual(found, expected, file);
  }
});

// docs/LINTING.md "Type-aware rules": the promise rules on every file, the coercion rules on the TypeScript in `src/`,
// `player/` and `tests/helpers/` alone, and node:test's calls exempt.
test("each type-aware rule finds its sites where the section says, and node:test's calls pass", () => {
  const found = (place, rule) =>
    diagnostics
      .filter(({ filename, code }) => filename === place && code === `typescript(${rule})`)
      .map(({ labels }) => labels[0].span.line);
  for (const [place, coerced] of Object.entries(PLACES)) {
    // the floating `save()` and the listener only: node:test's `test`, `t.test` and `describe` are exempt
    assert.deepEqual(found(place, "no-floating-promises"), [6], place);
    assert.deepEqual(found(place, "no-misused-promises"), [7], place);
    assert.deepEqual(found(place, "restrict-template-expressions"), coerced ? [8] : [], place);
    assert.deepEqual(found(place, "no-base-to-string"), coerced ? [8, 8] : [], place);
  }
});

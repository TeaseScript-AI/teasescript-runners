import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");

test("a direct Prettier run from the top folder formats each code file format:check names, refusing an unformatted one, and leaves Markdown, JSON and YAML", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "prettier-ignore-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of [".prettierrc.json", ".prettierignore"])
    copyFileSync(join(root, name), join(folder, name));
  const script = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts[
    "format:check"
  ];
  const extensions = /"\*\*\/\*\.\{([^}]+)\}"/u.exec(script)?.[1].split(",");
  assert.ok(extensions, script);
  const unformatted = "const a = {b:1}\n";
  const files = {
    ...Object.fromEntries(
      extensions.map((extension) => [
        `src/a.${extension}`,
        extension === "vue" ? `<script>\n${unformatted}</script>\n` : unformatted,
      ]),
    ),
    "docs/a.md": "|a|b|\n|-|-|\n|1|22|\n",
    "data/a.json": '{"a":1}\n',
    "data/a.yaml": "a:   1\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const prettier = (...args) => {
    const run = spawnSync(
      process.execPath,
      [join(root, "node_modules/prettier/bin/prettier.cjs"), "--list-different", ...args],
      { cwd: folder, encoding: "utf8" },
    );
    return [run.status, run.stdout.split("\n").filter(Boolean).sort(), run.stderr];
  };
  const code = extensions.map((extension) => `src/a.${extension}`).sort();
  assert.deepEqual(prettier("."), [1, code, ""]);
  assert.deepEqual(prettier("docs/a.md"), [0, [], ""]);
});

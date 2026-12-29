// The repository's own scripts for the armed test's wide run: the type core's cells, the examples and the scripts written
// out in the test files, each once.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const filesBelow = (folder, ending) =>
  readdirSync(folder, { recursive: true })
    .filter((path) => path.endsWith(ending))
    .sort();
const MAIN = "main.tease";
/** A template or a string written out whole; one with a `${…}` of the test's own is no script yet. */
const WRITTEN_OUT = /`((?:[^`\\]|\\.)*)`|"((?:[^"\\\n]|\\.)*)"/gs;
const UNESCAPED = { n: "\n", t: "\t" };

/** `{ name, files, inputs }` of each script of the checkout at `root`, in one order. */
export function repositoryScripts(root) {
  const found = new Map();
  const take = (name, files) => {
    // (one without an ending has that fault alone, which would hide what it does)
    const whole = files.map(({ path, source }) => ({
      path,
      source: `${source.trimEnd()}\n${files.length > 1 || /\b(exit|end|goto)\b/.test(source) ? "" : "exit\n"}`,
    }));
    const key = whole.map(({ path, source }) => `${path}\0${source}`).join("\0");
    if (found.has(key)) return;
    const inputs = /\bhostValue\b/.test(key) ? { globals: { hostValue: 4 } } : {};
    found.set(key, { name, files: whole, inputs });
  };
  const cells = readFileSync(join(root, "tests/fixtures/type-core/cells.jsonl"), "utf8");
  for (const line of cells.split("\n").filter(Boolean)) {
    const { name, files } = JSON.parse(line);
    take(name, files);
  }
  const examples = join(root, "examples");
  for (const path of filesBelow(examples, ".tease"))
    take(path, [{ path: MAIN, source: readFileSync(join(examples, path), "utf8") }]);
  const tests = join(root, "tests");
  for (const path of filesBelow(tests, ".test.ts")) {
    let count = 0;
    for (const [, template, string] of readFileSync(join(tests, path), "utf8").matchAll(
      WRITTEN_OUT,
    )) {
      if (template !== undefined && /(?<!\\)\$\{/.test(template)) continue;
      const source = (template ?? string).replace(/\\(.)/gs, (_, each) => UNESCAPED[each] ?? each);
      if (!/\n/.test(source) || !/^\s*(let|say|function|global) /m.test(source)) continue;
      if (/\b(import|const|assert)\b/.test(source)) continue;
      take(`${path} ${(count += 1)}`, [{ path: MAIN, source }]);
    }
  }
  return [...found.values()];
}

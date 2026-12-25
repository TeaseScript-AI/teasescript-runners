import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import baseTest from "node:test";

import { PLAYGROUND_EXAMPLES } from "../../playground/examples.js";
import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The warnings an example gives, by severity and code in compiler order: in `basic` and `main`, the speaker's first
// name is a speaker's property, known only when the script runs.
const WARNINGS: Readonly<Record<string, readonly string[]>> = {
  basic: ["warning TSV042", "warning TSV043"],
  main: ["warning TSV042", "warning TSV043"],
};

test("every fixed repository playground example compiles, with no diagnostic but the warnings it states", async () => {
  for (const [name, example] of Object.entries(PLAYGROUND_EXAMPLES)) {
    const source = await readFile(`examples/playground/${example.file}`, "utf8");
    const compilation = compileSource(source);
    assert.deepEqual(
      compilation.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
      WARNINGS[name] ?? [],
      name,
    );
    assert.notEqual(compilation.plan, null, name);
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import baseTest from "node:test";

import { PLAYGROUND_EXAMPLES } from "../../playground/examples.js";
import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("every fixed repository playground example compiles, with no diagnostic", async () => {
  for (const [name, example] of Object.entries(PLAYGROUND_EXAMPLES)) {
    const source = await readFile(`examples/playground/${example.file}`, "utf8");
    const compilation = compileSource(source);
    assert.deepEqual(
      compilation.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
      [],
      name,
    );
    assert.notEqual(compilation.plan, null, name);
  }
});

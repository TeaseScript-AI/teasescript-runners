// Writes a waiting fixture as the development package `<out>/<name>/`: `main.tease` and the build bundle the server
// gives the Worker on `?package=<name>`, `generated-build.json`: the plan's canonical JSON, and the table as JSON and the
// module's text of one generator run of that plan: a form of the development server for tests and its package
// addresses, never a publication form. A package it wrote is good only for the checkout that wrote it. From a built tree:
// `node tools/generated-build/write-package.mjs --out DIR NAME...`
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compileSource } from "../../dist/src/compiler.js";
import { generateJavaScript } from "../../dist/src/compiler/javascript/generate.js";
import { serializeValidatedRuntimeJson } from "../../dist/src/runtime/snapshot/checkpoint-json.js";

const MODULES = new URL("../../tests/helpers/generated-waiting/modules/", import.meta.url);

const { values, positionals } = parseArgs({
  options: { out: { type: "string" } },
  allowPositionals: true,
});
if (!values.out || positionals.length === 0) {
  console.error("usage: node tools/generated-build/write-package.mjs --out DIR NAME...");
  process.exit(2);
}
for (const name of positionals) {
  const source = readFileSync(new URL(`${name}.tease`, MODULES), "utf8");
  const compiled = compileSource(source);
  if (compiled.plan === null)
    throw new Error(`${name}.tease does not compile: ${JSON.stringify(compiled.diagnostics)}`);
  const { table, module } = generateJavaScript(compiled.plan);
  const folder = join(values.out, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "main.tease"), source);
  writeFileSync(
    join(folder, "generated-build.json"),
    JSON.stringify({
      plan: serializeValidatedRuntimeJson(compiled.plan),
      table: JSON.stringify(table),
      module,
    }),
  );
  console.log(`${folder}: main.tease, generated-build.json`);
}

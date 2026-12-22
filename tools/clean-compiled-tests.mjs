import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const tests = fileURLToPath(new URL("../tests", import.meta.url));
const compiledTests = fileURLToPath(new URL("../dist/tests", import.meta.url));
const emittedExtension = /\.(?:js|d\.ts)(?:\.map)?$/u;

// Drop a deleted or renamed test source's JavaScript, declarations and maps. Keep current outputs for incremental tsc.
if (existsSync(compiledTests)) {
  for (const file of readdirSync(compiledTests, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !emittedExtension.test(file.name)) continue;
    const output = join(file.parentPath, file.name);
    const source = join(tests, relative(compiledTests, output).replace(emittedExtension, ".ts"));
    if (!statSync(source, { throwIfNoEntry: false })?.isFile()) rmSync(output, { force: true });
  }
}

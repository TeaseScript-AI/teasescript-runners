// `probe.mjs --syntax --cases <file.json>`: each case of a `--route` case file (`probe-route.mjs`' header gives its form,
// read and refused as `--route` reads it) through the parser alone, `parse` of `src/parser.ts` loaded from the source
// with no build, so that a case file's syntax errors show on the agents' machine before a queue job builds its tree. It
// prints each diagnostic the parser gives as `"<case>": <path>:<line>:<column> <severity> <code> <message>`, the case's
// name as a JSON string, then one line counting the cases with a syntax error. It checks nothing past the parser: no
// names (`tools/protected-names.mjs` checks the protected ones), no types, no project's files together, no host data.
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import { caseList } from "../probe-route.mjs";

/**
 * The lines `probe.mjs --syntax` prints for the case file `text`, and whether a case has a syntax error; `fail(message)`
 * ends the probe with exit 2 where the file is of another form.
 */
export async function syntaxOf(text, fail) {
  const cases = caseList(text, fail);
  const { parse } = await sourceParser();
  const lines = [];
  let failing = 0;
  for (const each of cases) {
    let errors = 0;
    for (const file of each.files)
      for (const d of parse(file.source).diagnostics) {
        if (d.severity === "error") errors += 1;
        const at = `${file.path}:${d.span.start.line + 1}:${d.span.start.column + 1}`;
        lines.push(`${JSON.stringify(each.name)}: ${at} ${d.severity} ${d.code} ${d.message}`);
      }
    if (errors > 0) failing += 1;
  }
  lines.push(`${failing} of ${cases.length} cases with a syntax error`);
  return { lines, failed: failing > 0 };
}

/**
 * `src/parser.ts`'s module, each `.ts` module transpiled as it loads by the `typescript` package the repository installs:
 * Node strips types alone, and the parser's classes have parameter properties, which stripping refuses.
 */
function sourceParser() {
  const ts = createRequire(import.meta.url)("typescript");
  registerHooks({
    // (the source imports its modules by their built `.js` names: each resolves to its `.ts` source)
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if (!specifier.endsWith(".js")) throw error;
        return next(`${specifier.slice(0, -3)}.ts`, context);
      }
    },
    load(url, context, next) {
      if (!url.startsWith("file:") || !url.endsWith(".ts")) return next(url, context);
      const path = fileURLToPath(url);
      const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
        fileName: path,
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    },
  });
  return import(new URL("../../src/parser.ts", import.meta.url).href);
}

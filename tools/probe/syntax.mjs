// `probe.mjs --syntax --cases <file.json>`: each case of a `--route` case file (`probe-route.mjs`' header gives its form,
// read and refused as `--route` reads it) through the parser, then the compiler's name pass for the names a case may
// not declare (`TSV001`: a protected name, or one already in use, as a parameter named like a global), both loaded
// from the source with no build, so that these errors show on the agents' machine before a queue job builds its tree.
// It prints each diagnostic as `"<case>": <path>:<line>:<column> <severity> <code> <message>`, the case's name as a
// JSON string, then one line counting the cases with an error. It leaves out unknown names, since `--route --globals`
// may give them, and checks no types.
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import { caseList, compileOptionsFor } from "./cases.mjs";

/**
 * The lines `probe.mjs --syntax` prints for the case file `text`, and whether a case has an error; `fail(message)` ends
 * the probe with exit 2 where the file is of another form.
 */
export async function syntaxOf(text, fail) {
  const cases = caseList(text, fail);
  const compiler = await sourceCompiler();
  const lines = [];
  let failing = 0;
  for (const each of cases) {
    let errors = 0;
    for (const { path, diagnostics } of checkedFiles(each, compiler))
      for (const d of diagnostics) {
        if (d.severity === "error") errors += 1;
        const at = `${path}:${d.span.start.line + 1}:${d.span.start.column + 1}`;
        lines.push(`${JSON.stringify(each.name)}: ${at} ${d.severity} ${d.code} ${d.message}`);
      }
    if (errors > 0) failing += 1;
  }
  lines.push(`${failing} of ${cases.length} cases with a syntax error or TSV001`);
  return { lines, failed: failing > 0 };
}

/**
 * The files of the case `each`, in the compiler's order, each with the parser's diagnostics and the name pass's
 * `TSV001`, which the parser gives for a protected name too; as in the compiler, a file with a syntax error is not
 * validated.
 */
function checkedFiles(each, compiler) {
  const { parse, compareProjectPaths, validateProjectSemantics, PROTECTED_NAME_CODE } = compiler;
  const files = each.files
    .map(({ path, source }) => ({ path, ...parse(source) }))
    .sort((a, b) => compareProjectPaths(a.path, b.path));
  const names = validateProjectSemantics(
    files,
    compileOptionsFor(each, each.inputs ?? [], [], undefined),
    (index) =>
      files[index].diagnostics.every(
        ({ severity, code }) => severity !== "error" || code === PROTECTED_NAME_CODE,
      ),
  );
  return files.map(({ path, diagnostics }, index) => {
    const reported = new Set(
      diagnostics.map(({ message, span }) => `${span.start.offset} ${message}`),
    );
    const declared = names[index].diagnostics.filter(
      ({ code, message, span }) =>
        code === PROTECTED_NAME_CODE && !reported.has(`${span.start.offset} ${message}`),
    );
    return { path, diagnostics: [...diagnostics, ...declared] };
  });
}

/**
 * The parser, the name pass with its code and its files' order, each `.ts` module transpiled as it loads by the
 * `typescript` package the repository installs: Node strips types alone, and the parser's classes have parameter
 * properties, which stripping refuses.
 */
async function sourceCompiler() {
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
  const load = (path) => import(new URL(`../../src/${path}`, import.meta.url).href);
  const { parse } = await load("parser.ts");
  const { compareProjectPaths } = await load("project-paths.ts");
  const { validateProjectSemantics } = await load("semantic.ts");
  const { PROTECTED_NAME_CODE } = await load("language-facts.ts");
  return { parse, compareProjectPaths, validateProjectSemantics, PROTECTED_NAME_CODE };
}

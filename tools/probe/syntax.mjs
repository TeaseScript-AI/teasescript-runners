// `probe.mjs --syntax --cases <file.json>`: each case of a `--route` case file (`probe-route.mjs`' header gives its form,
// read and refused as `--route` reads it) through the parser, then the compiler's name pass for the names a case may
// not declare (`TSV001`: a protected name, or one already in use, as a parameter named like a global), and, for a case
// with neither error, whether it can run past its end (`TSV052`), which a whole compile says and a run plays nothing
// of; all loaded from the source with no build, so that these errors show on the agents' machine before a queue job
// builds its tree. Only a case with a file whose last statement can go on to the end is compiled.
// It prints each diagnostic as `"<case>": <path>:<line>:<column> <severity> <code> <message>`, the case's name as a
// JSON string, `"<case>": another compile error, which can hide TSV052 (<codes>)` for a compiled case with only such
// errors, and one line counting both. It fails on none of the latter: `--route --globals` may give an unknown name,
// and a case may be about a type error.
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
  let others = 0;
  for (const each of cases) {
    const files = checkedFiles(each, compiler);
    const found = files.flatMap(({ path, diagnostics }) =>
      diagnostics.map((diagnostic) => ({ ...diagnostic, path })),
    );
    if (!found.some(isError) && files.some(compiler.mayGoOn)) {
      const errors = (await compiler.compiled(each)).diagnostics.filter(isError);
      const past = errors.filter(({ code }) => code === PAST_END);
      found.push(...past);
      if (past.length === 0 && errors.length > 0) {
        others += 1;
        const codes = [...new Set(errors.map(({ code }) => code))].join(", ");
        lines.push(
          `${JSON.stringify(each.name)}: another compile error, which can hide ${PAST_END} (${codes})`,
        );
      }
    }
    for (const { path, severity, code, message, span } of found) {
      const at = `${path}:${span.start.line + 1}:${span.start.column + 1}`;
      lines.push(`${JSON.stringify(each.name)}: ${at} ${severity} ${code} ${message}`);
    }
    if (found.some(isError)) failing += 1;
  }
  lines.push(
    `${failing} of ${cases.length} cases with a syntax error, TSV001 or ${PAST_END}` +
      (others === 0 ? "" : `; ${others} with another compile error, which can hide ${PAST_END}`),
  );
  return { lines, failed: failing > 0 };
}

/** The compiler's code for a file whose end can be reached. */
const PAST_END = "TSV052";

const isError = ({ severity }) => severity === "error";

/** The last statements of a file that never go on to its end. */
const LEAVES = new Set(["exitStatement", "endStatement", "gotoStatement"]);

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
  return files.map(({ path, program, diagnostics }, index) => {
    const reported = new Set(
      diagnostics.map(({ message, span }) => `${span.start.offset} ${message}`),
    );
    const declared = names[index].diagnostics.filter(
      ({ code, message, span }) =>
        code === PROTECTED_NAME_CODE && !reported.has(`${span.start.offset} ${message}`),
    );
    return { path, program, diagnostics: [...diagnostics, ...declared] };
  });
}

/**
 * The parser, the name pass with its code and its files' order, and the whole compile of a case, whose many more
 * modules load with the first case that needs it; each `.ts` module transpiled as it loads by the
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
  // (as `compileOptionsFor` gives them to --route, but --globals' names)
  const compiled = async (each) => {
    const { compileProject } = await load("compiler.ts");
    return compileProject(each.files, compileOptionsFor(each, each.inputs ?? [], [], undefined));
  };
  // (a file of declarations alone has no end to reach)
  const { runsOnItsOwn } = await load("project-globals.ts");
  const mayGoOn = ({ program: { statements } }) =>
    statements.some(runsOnItsOwn) &&
    !LEAVES.has(statements.findLast(({ kind }) => kind !== "functionDeclaration").kind);
  return {
    parse,
    compareProjectPaths,
    validateProjectSemantics,
    PROTECTED_NAME_CODE,
    compiled,
    mayGoOn,
  };
}

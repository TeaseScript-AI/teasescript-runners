// `probe.mjs --syntax --cases <file.json>`: each case of a `--route` case file (`probe-route.mjs`' header gives its form,
// read and refused as `--route` reads it) through the parser, then the compiler's name pass for the names a case may
// not declare (`TSV001`: a protected name, or one already in use, as a parameter named like a global), and, for a case
// with neither error, whether it can run past its end (`TSV052`, `TSV079`), which a whole compile warns of and where a
// run stops with `TSR072`; all loaded from the source with no build, so that these errors show on the agents' machine
// before a queue job builds its tree. Only a case with a file whose last statement can go on to the end is compiled.
// It prints each diagnostic as `"<case>": <path>:<line>:<column> <severity> <code> <message>`, the case's name as a
// JSON string, `"<case>": another compile error, which can hide TSV052 or TSV079 (<codes>)` for a compiled case with only
// such errors, and one line counting both. It fails on none of the latter: `--route --globals` may give an unknown name,
// and a case may be about a type error.
// `probe.mjs --play --check` (`play.mjs`' header) takes the names alone from here, `protectedNamesOf`.
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { caseList, compileOptionsFor } from "./cases.mjs";
import { builtModule } from "./tree.mjs";

/**
 * The lines `probe.mjs --syntax` prints for the case file `text`, and `failed`, whether a case has such an error or may
 * run past its end; `fail(message)` ends the probe with exit 2 where the file is of another form.
 */
export async function syntaxOf(text, fail) {
  const cases = caseList(text, fail);
  const compiler = await sourceCompiler();
  const lines = [];
  let failing = 0;
  let others = 0;
  for (const each of cases) {
    const files = checkedFiles(each.files, optionsOf(each), compiler);
    const found = files.flatMap(({ path, diagnostics }) =>
      diagnostics.map((diagnostic) => ({ ...diagnostic, path })),
    );
    if (!found.some(isError) && files.some(compiler.mayGoOn)) {
      const { diagnostics } = await compiler.compiled(each);
      const errors = diagnostics.filter(isError);
      const past = diagnostics.filter(isPastEnd);
      found.push(...past);
      if (past.length === 0 && errors.length > 0) {
        others += 1;
        const codes = [...new Set(errors.map(({ code }) => code))].join(", ");
        lines.push(
          `${JSON.stringify(each.name)}: another compile error, which can hide ${PAST_END_NAMES} (${codes})`,
        );
      }
    }
    lines.push(...found.map((diagnostic) => lineOf(each.name, diagnostic)));
    if (found.some((one) => isError(one) || isPastEnd(one))) failing += 1;
  }
  lines.push(
    `${failing} of ${cases.length} cases with a syntax error, TSV001, ${PAST_END_NAMES}` +
      (others === 0
        ? ""
        : `; ${others} with another compile error, which can hide ${PAST_END_NAMES}`),
  );
  return { lines, failed: failing > 0 };
}

/**
 * Per case of `cases`, each `{ name, files, options }` with its compile `options`, the lines `--syntax` prints for its
 * `TSV001` alone, by the rules of the built tree at `tree`, or without one of this checkout's source, whose modules
 * take some ten times as long to load.
 */
export async function protectedNamesOf(cases, tree) {
  const compiler =
    tree === undefined
      ? await sourceCompiler()
      : await nameModules((name) => builtModule(join(tree, "dist", "src"), `${name}.js`));
  return cases.map(({ name, files, options }) =>
    checkedFiles(files, options, compiler).flatMap(({ path, diagnostics }) =>
      diagnostics
        .filter(({ code }) => code === compiler.PROTECTED_NAME_CODE)
        .map((diagnostic) => lineOf(name, { ...diagnostic, path })),
    ),
  );
}

/** The line that names the `diagnostic` of a file in the case `name`. */
export const lineOf = (name, diagnostic) => `${JSON.stringify(name)}: ${tellOf(diagnostic)}`;

/** A diagnostic's file and place, and what it says. */
export const tellOf = ({ path, severity, code, message, span }) =>
  `${path}:${span.start.line + 1}:${span.start.column + 1} ${severity} ${code} ${message}`;

/** The compile options of the `--route` case `each`, as `--route` gives them, but --globals' names. */
export const optionsOf = (each) => compileOptionsFor(each, each.inputs ?? [], [], undefined);

/** The compiler's codes for a file whose end a play runs past, always or perhaps. */
const PAST_END = new Set(["TSV052", "TSV079"]);
const PAST_END_NAMES = [...PAST_END].join(" or ");
const isPastEnd = ({ code }) => PAST_END.has(code);

const isError = ({ severity }) => severity === "error";

/** The last statements of a file that never go on to its end. */
const LEAVES = new Set(["exitStatement", "endStatement", "gotoStatement"]);

/**
 * The files `sources` of a case with the compile options `options`, in the compiler's order, each with the parser's
 * diagnostics and the name pass's `TSV001`, which the parser gives for a protected name too; as in the compiler, a file
 * with a syntax error is not validated.
 */
function checkedFiles(sources, options, compiler) {
  const { parse, compareProjectPaths, validateProjectSemantics, PROTECTED_NAME_CODE } = compiler;
  const files = sources
    .map(({ path, source }) => ({ path, ...parse(source) }))
    .sort((a, b) => compareProjectPaths(a.path, b.path));
  const names = validateProjectSemantics(files, options, (index) =>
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

/** The parser and the name pass with its code and its files' order, from the modules `load(name)` gives. */
async function nameModules(load) {
  const { parse } = await load("parser");
  const { compareProjectPaths } = await load("project-paths");
  const { validateProjectSemantics } = await load("semantic");
  const { PROTECTED_NAME_CODE } = await load("language-facts");
  return { parse, compareProjectPaths, validateProjectSemantics, PROTECTED_NAME_CODE };
}

/**
 * What imports a module of the source of the checkout `root`, this one by default, by its name in `src/`, each `.ts`
 * module transpiled as it loads by the `typescript` package this repository installs: Node strips types alone, and the
 * parser's classes have parameter properties, which stripping refuses.
 */
export function sourceModules(root = fileURLToPath(new URL("../../", import.meta.url))) {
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
  return (name) => import(pathToFileURL(join(root, "src", `${name}.ts`)).href);
}

/**
 * `nameModules` of this checkout's source, and the whole compile of a case, whose many more modules load with the first
 * case that needs it.
 */
async function sourceCompiler() {
  const load = sourceModules();
  const names = await nameModules(load);
  const compiled = async (each) => {
    const { compileProject } = await load("compiler");
    return compileProject(each.files, optionsOf(each));
  };
  // (a file of declarations alone has no end to reach)
  const { runsOnItsOwn } = await load("project-globals");
  const mayGoOn = ({ program: { statements } }) =>
    statements.some(runsOnItsOwn) &&
    !LEAVES.has(statements.findLast(({ kind }) => kind !== "functionDeclaration").kind);
  return { ...names, compiled, mayGoOn };
}

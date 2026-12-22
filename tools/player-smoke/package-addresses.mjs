// The addresses under which the smoke's server (`server.mjs`) gives a browser the packages compiled modules import by
// bare name: `/node_modules/<name>/<path in the package>`, each a dependency of the checkout as Node resolves it there.
// A browser loads such a package only where that file and what it imports are browser modules of the package's own
// (`colorjs.io` and `re2js` are); a bare import it leaves, of a package that is not a dependency, the browser refuses.
import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// The packages a compiled module may import by bare name: the checkout's `dependencies`.
const DEPENDENCIES = new Set(
  Object.keys(
    JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).dependencies,
  ),
);
// Each such package's folder, once a module named it, by package name.
const PACKAGE_FOLDERS = new Map();

/** The package name of a bare specifier (`colorjs.io`, `@noble/hashes` of `@noble/hashes/sha2.js`). */
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * The address of the file a bare `specifier` of one of `DEPENDENCIES` resolves to, as Node resolves it from the
 * checkout; `null` for any other specifier, which the browser's own resolution then refuses, naming it.
 */
function packageAddress(specifier) {
  const name = packageName(specifier);
  if (!DEPENDENCIES.has(name)) return null;
  let file;
  try {
    file = fileURLToPath(import.meta.resolve(specifier));
  } catch {
    return null;
  }
  let folder = dirname(file);
  while (!folder.endsWith(`${sep}node_modules${sep}${name.split("/").join(sep)}`)) {
    if (dirname(folder) === folder) return null;
    folder = dirname(folder);
  }
  PACKAGE_FOLDERS.set(name, folder);
  return `/node_modules/${name}/${relative(folder, file).split(sep).join("/")}`;
}

/** The specifier literals of `text`'s imports, re-exports and `import()` calls, as TypeScript parses them. */
function specifierLiterals(text) {
  const literals = [];
  const visit = (node) => {
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined;
    if (
      specifier !== undefined &&
      (ts.isStringLiteral(specifier) || ts.isNoSubstitutionTemplateLiteral(specifier))
    )
      literals.push(specifier);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("module.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return literals;
}

/** `text`, a JavaScript module, with each import specifier naming a dependency replaced by its address. */
export function withPackageAddresses(text) {
  let given = text;
  // From the last, so earlier offsets hold; the whole literal is replaced, so an escape in it does not matter.
  for (const literal of specifierLiterals(text).reverse()) {
    if (literal.text.startsWith(".") || literal.text.startsWith("/")) continue;
    const address = packageAddress(literal.text);
    if (address !== null)
      given =
        given.slice(0, literal.getStart()) + JSON.stringify(address) + given.slice(literal.end);
  }
  return given;
}

/**
 * The file a request path `/node_modules/<name>/<path>` names: a `.js` or `.mjs` file inside the folder of a package a
 * module given through `withPackageAddresses` named; `null` for any other path.
 */
export function packageFile(path) {
  if (!path.startsWith("/node_modules/")) return null;
  let rest;
  try {
    rest = decodeURIComponent(path.slice("/node_modules/".length));
  } catch {
    return null;
  }
  const name = packageName(rest);
  const folder = PACKAGE_FOLDERS.get(name);
  if (folder === undefined) return null;
  const file = join(folder, rest.slice(name.length + 1));
  return file.startsWith(folder + sep) && /\.m?js$/u.test(file) ? file : null;
}

// Which suite tests use a marked binding, and which of them read the repository: the completeness checks of the lists
// `check-changed` selects by (`source-reader-tests.mjs`, `core-inventory-tests.mjs`; #5250, #5336). A test uses a
// binding when its own code does, or calls a declaration of a `tests/` module it imports that does (a fixpoint over
// declarations, through relative imports and re-exports); the module whose code holds the use is its origin.
// Resolved exactly: static named, default and namespace imports, a dot or literal-bracket member through parentheses,
// named exports and re-exports, and exported declarations. Any other reference to a module (an `import()`, a binding
// used without a member) uses every export. Not seen: a use outside `tests/`, through a child process or worker,
// `require` or a computed `import()`, or through another export form (`export *`, `export default <expression>`,
// `export =`, `export import`, `export as namespace`; none of the modules this reads had one at #6249).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { ts } from "ts-morph";
import { suiteTestFiles } from "./test-shards.mjs";
import { stringText, TOOLS_PATH } from "./tool-tests.mjs";

const FS = new Set(["node:fs", "fs", "node:fs/promises", "fs/promises"]);
/** The file-system names that only write; any other one, an unknown one included, reads. */
const WRITE_ONLY = new Set([
  "appendFile",
  "appendFileSync",
  "chmod",
  "chmodSync",
  "closeSync",
  "constants",
  "mkdir",
  "mkdirSync",
  "mkdtemp",
  "mkdtempSync",
  "rename",
  "renameSync",
  "rm",
  "rmdir",
  "rmdirSync",
  "rmSync",
  "symlink",
  "symlinkSync",
  "truncateSync",
  "unlink",
  "unlinkSync",
  "utimes",
  "utimesSync",
  "writeFile",
  "writeFileSync",
  "writeSync",
]);
const PROGRAM = new Set(["typescript", "ts-morph"]);
/** TypeScript's and ts-morph's names that read files: a program, a host, the system or a configuration file. */
const PROGRAM_READS = new Set([
  "createCompilerHost",
  "createLanguageService",
  "createProgram",
  "createWatchProgram",
  "findConfigFile",
  "getParsedCommandLineOfConfigFile",
  "Project",
  "readConfigFile",
  "sys",
]);

/**
 * Whether a use of `name` (`*` for a namespace, `default`), imported from `from`, with `member` read from it, reads a
 * file: a file-system name but those that only write, or a program-building name.
 */
function readsFiles(from, name, member) {
  const used =
    ["*", "default"].includes(name) || (name === "ts" && from === "ts-morph") ? member : name;
  if (FS.has(from)) return used === null || !WRITE_ONLY.has(used);
  return PROGRAM.has(from) && (used === null || PROGRAM_READS.has(used));
}

/** Whether a use is of `CORE_BACKEND`, imported from the core's backend; a namespace whose member is unknown is. */
const usesCoreBackend = (from, name, member) =>
  from === "src/type-inference/core/backend.ts" &&
  (name === "*" ? member === null || member === "CORE_BACKEND" : name === "CORE_BACKEND");

/** The literal module name of `node` where it is an `import("…")` call, else null. */
const dynamicImport = (node) =>
  ts.isCallExpression(node) &&
  node.expression.kind === ts.SyntaxKind.ImportKeyword &&
  node.arguments[0] !== undefined &&
  ts.isStringLiteralLike(node.arguments[0])
    ? node.arguments[0].text
    : null;

/**
 * The module a relative `specifier` of `file` names (`.js` read as `.ts` and `.mjs` as `.mts` where that exists), or
 * `specifier`.
 */
function resolved(root, file, specifier) {
  if (!specifier.startsWith(".")) return specifier;
  const target = posix.normalize(posix.join(posix.dirname(file), specifier));
  const typed = target.replace(/\.js$/u, ".ts").replace(/\.mjs$/u, ".mts");
  return existsSync(join(root, typed)) ? typed : target;
}

/**
 * The member read from `node` through parentheses, `a.b`, `(a).b`, `a["b"]` and a type's `a.B` alike, or null for any
 * other use.
 */
function memberOf(node) {
  let place = node;
  while (ts.isParenthesizedExpression(place.parent)) place = place.parent;
  const { parent } = place;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === place) return parent.name.text;
  if (ts.isQualifiedName(parent) && parent.left === place) return parent.right.text;
  return ts.isElementAccessExpression(parent) &&
    parent.expression === place &&
    ts.isStringLiteralLike(parent.argumentExpression)
    ? parent.argumentExpression.text
    : null;
}

/**
 * Each identifier `node` holds that names a binding, with the member read from it (`memberOf`), and each literal
 * `import()` as its module's namespace with no member known, into `uses`.
 */
function collect(node, uses) {
  if (ts.isIdentifier(node)) {
    const { parent } = node;
    const named =
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      ((ts.isPropertyAssignment(parent) ||
        ts.isMethodDeclaration(parent) ||
        ts.isPropertyDeclaration(parent) ||
        ts.isPropertySignature(parent)) &&
        parent.name === node);
    if (!named) uses.push([node.text, memberOf(node)]);
  }
  const specifier = dynamicImport(node);
  if (specifier !== null) uses.push([`import(${specifier})`, null]);
  ts.forEachChild(node, (child) => collect(child, uses));
}

/** One module's imports, declarations with their uses, exports, every use and its strings. */
function parsed(root, file) {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(root, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const module = {
    imports: new Map(),
    declarations: new Map(),
    exports: new Map(),
    uses: [],
    strings: [],
  };
  // (its strings, and each literal `import()` as a namespace)
  const walk = (node) => {
    const specifier = dynamicImport(node);
    if (specifier !== null)
      module.imports.set(`import(${specifier})`, {
        from: resolved(root, file, specifier),
        name: "*",
      });
    const text = stringText(node);
    if (text !== null)
      // (a template part after a substitution continues a path: `${root}/src/a.ts` names `src/a.ts`)
      module.strings.push(
        ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? text.replace(/^\/+/u, "") : text,
      );
    ts.forEachChild(node, walk);
  };
  walk(source);
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause === undefined || clause.isTypeOnly) continue;
      const from = resolved(root, file, statement.moduleSpecifier.text);
      if (clause.name) module.imports.set(clause.name.text, { from, name: "default" });
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        module.imports.set(bindings.name.text, { from, name: "*" });
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (!element.isTypeOnly)
            module.imports.set(element.name.text, {
              from,
              name: (element.propertyName ?? element.name).text,
            });
      continue;
    }
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (statement.isTypeOnly || clause === undefined || ts.isNamespaceExport(clause)) continue;
      const from =
        statement.moduleSpecifier && resolved(root, file, statement.moduleSpecifier.text);
      for (const element of clause.elements) {
        const local = (element.propertyName ?? element.name).text;
        // (a re-export is an import under a name no code can write)
        if (from) module.imports.set(` ${element.name.text}`, { from, name: local });
        module.exports.set(element.name.text, from ? ` ${element.name.text}` : local);
      }
      continue;
    }
    const exported = ts.canHaveModifiers(statement)
      ? (ts.getModifiers(statement) ?? []).map((modifier) => modifier.kind)
      : [];
    const exports = exported.includes(ts.SyntaxKind.ExportKeyword);
    const named = [];
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
      named.push([statement.name?.text ?? " default", statement]);
    else if (
      (ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) &&
      ts.isIdentifier(statement.name)
    )
      named.push([statement.name.text, statement]);
    else if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        for (const name of bound(declaration.name)) named.push([name, declaration]);
    for (const [name, node] of named) {
      const uses = [];
      collect(node, uses);
      module.declarations.set(
        name,
        uses.filter(([used]) => used !== name),
      );
      if (exports)
        module.exports.set(
          exported.includes(ts.SyntaxKind.DefaultKeyword) ? "default" : name,
          name,
        );
    }
    collect(statement, module.uses);
  }
  // (only a use of an import or a declaration can reach a mark; each once)
  const binds = (uses) => {
    const kept = new Map();
    for (const [name, member] of uses)
      if (module.imports.has(name) || module.declarations.has(name))
        kept.set(`${name}\0${member ?? ""}`, [name, member]);
    return [...kept.values()];
  };
  for (const [name, uses] of module.declarations) module.declarations.set(name, binds(uses));
  module.uses = binds(module.uses);
  return module;
}

/** The names a declaration's name binds: an identifier, or each one a destructuring pattern holds. */
const bound = (name) =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) => (ts.isBindingElement(element) ? bound(element.name) : []));

/**
 * Every module under `<root>/tests/` but `tests/fixtures/` (`.ts`, `.mts`, `.mjs`, `.js`), parsed, and the suite test
 * files (`suiteTestFiles`), each as its path from `root`.
 */
export function testModules(root) {
  const folder = join(root, "tests");
  const modules = new Map();
  for (const entry of readdirSync(folder, { recursive: true })) {
    const file = `tests/${entry.split("\\").join("/")}`;
    if (file.startsWith("tests/fixtures/") || !/\.(?:m?ts|m?js)$/u.test(file)) continue;
    if (statSync(join(root, file)).isFile()) modules.set(file, parsed(root, file));
  }
  const tests = suiteTestFiles(folder, ".test.ts").map((name) => `tests/${name}`);
  return { root, modules, tests, tops: topsOf(root) };
}

/** The entries at the top of `root` a repository path can start with: Git's and the install's aside. */
const topsOf = (root) =>
  new Set(readdirSync(root).filter((name) => !name.startsWith(".") && name !== "node_modules"));

/**
 * Each suite test of `graph` (`testModules`) that uses a binding `marked(from, name, member)` admits, with the origins
 * its uses reach, in no module of `skipped`.
 */
function testsUsing(graph, marked, skipped = new Set()) {
  const { modules } = graph;
  const local = new Map([...modules.keys()].map((file) => [file, new Map()]));
  const exported = new Map([...modules.keys()].map((file) => [file, new Map()]));
  const reach = (file, [name, member]) => {
    const imported = modules.get(file).imports.get(name);
    if (imported === undefined) return local.get(file).get(name);
    if (!modules.has(imported.from))
      return !skipped.has(file) && marked(imported.from, imported.name, member)
        ? new Set([file])
        : undefined;
    const exports = exported.get(imported.from);
    // (a name, a namespace's member, or every export where the member is not known)
    if (imported.name !== "*") return exports.get(imported.name);
    if (member !== null) return exports.get(member);
    return new Set([...exports.values()].flatMap((each) => [...each]));
  };
  const grow = (map, key, origins) => {
    const known = map.get(key) ?? new Set();
    const size = known.size;
    for (const origin of origins ?? []) known.add(origin);
    if (known.size === size) return false;
    map.set(key, known);
    return true;
  };
  for (let grew = true; grew;) {
    grew = false;
    for (const [file, module] of modules) {
      for (const [name, uses] of module.declarations)
        for (const use of uses) grew = grow(local.get(file), name, reach(file, use)) || grew;
      for (const [name, binding] of module.exports)
        grew = grow(exported.get(file), name, reach(file, [binding, null])) || grew;
    }
  }
  const using = new Map();
  for (const test of graph.tests) {
    const origins = new Set();
    for (const use of modules.get(test).uses)
      for (const origin of reach(test, use) ?? []) origins.add(origin);
    if (origins.size > 0) using.set(test, origins);
  }
  return using;
}

/**
 * The paths `file`'s strings name, from `root`: `repository`, those under an entry at the top but `tests/` and `dist/`
 * (Git's and the install's aside), or naming one; `data`, those under `tests/` or `dist/`. A relative string is
 * resolved from the compiled file's folder, `dist/<its folder>`; one that names the top alone is neither.
 */
function namedPaths(graph, file) {
  const place = posix.dirname(`dist/${file}`);
  const repository = [];
  const data = [];
  for (const text of graph.modules.get(file).strings) {
    if (text === "" || /\s/u.test(text)) continue;
    const path = /^\.\.?\//u.test(text)
      ? posix.normalize(posix.join(place, text)).replace(/\/$/u, "")
      : text.replace(/\/$/u, "");
    const [top] = path.split("/");
    if (top === "tests" || top === "dist") data.push(path);
    else if (graph.tops.has(top)) repository.push(path);
  }
  return { repository, data };
}

/** `namedPaths` of the one module `file`, parsed alone. */
export const pathsNamedIn = (root, file) =>
  namedPaths({ root, modules: new Map([[file, parsed(root, file)]]), tops: topsOf(root) }, file);

/** The suite tests of `graph` that `tool-tests.mjs` selects for every change: a string of theirs names a `tools/` path. */
export const toolTests = (graph) =>
  graph.tests.filter((test) =>
    graph.modules.get(test).strings.some((text) => TOOLS_PATH.test(text)),
  );

/**
 * The suite tests of `graph` that read the repository and are not `covered` (a set of paths from the root): each that
 * reads files, outside the modules `exempt` names, where the strings of it and of its origins name a repository path,
 * or name no path at all (`namedPaths`). A path built at run time from parts that name none is not seen.
 */
export function unlistedSourceReaders(graph, covered, exempt) {
  const unlisted = [];
  for (const [test, origins] of testsUsing(graph, readsFiles, exempt)) {
    if (covered.has(test)) continue;
    const named = [test, ...origins].map((file) => namedPaths(graph, file));
    const repository = named.flatMap((paths) => paths.repository);
    if (repository.length > 0 || named.every((paths) => paths.data.length === 0))
      unlisted.push({ test, origins: [...origins].sort(), repository: [...new Set(repository)] });
  }
  return unlisted;
}

/** The suite tests of `graph` outside `tests/type-core/` that use `CORE_BACKEND` and are not `covered`. */
export function unlistedCoreRouteTests(graph, covered) {
  return [...testsUsing(graph, usesCoreBackend).keys()].filter(
    (test) => !test.startsWith("tests/type-core/") && !covered.has(test),
  );
}

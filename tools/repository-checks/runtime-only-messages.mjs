#!/usr/bin/env node
// long-comment -- the check's claim, what it reads as a message and as a side, its list and its exit statuses
// The messages of the shared files that only the run gives. A builder who adds a rule beside one of them believes that
// the compiler gives it too (V30 §13 wants an error or a warning where the compiler can know).
//
//   node tools/repository-checks/runtime-only-messages.mjs [--print]   (in the repository's top folder)
//
// It reads one form: a top-level export of a file directly in `src/` whose name ends in "Message" or "_MESSAGE". It
// does not see a message written inside `src/runtime/`, nor a shared rule under another name, as `isCameraPlacement`,
// `fileReferenceRule` and `hasAssignableProperties`. Nor does it list a message that the compiler gives for one form
// of the fault while another form still reaches the player, as `EMPTY_FORM_MESSAGE` (the compiler gives it for an
// `askBooleans`) and `timerDisplayMessage` (for a store into a timer's `display`). #8047 names these five.
//
// Who gives a message is followed from declaration to declaration, by the names a declaration writes, through imports,
// re-exports and a shared file's own helpers. A message is the run's where a file under `src/runtime/` reaches it, and
// the compiler's where a file under one of `COMPILE` does. Files are parsed, not type checked: a local variable or a
// parameter that has an imported name counts as a use of the import, and a namespace import uses every export of its
// file. So the check can miss a message, and can list one that the run does not give, or that the compiler gives
// through a helper in a folder outside `COMPILE`, such as `src/plan/`.
//
// `runtime-only-messages.tsv` lists them, each with what the compiler does with a script that has the fault
// (`COMPILE_SIDES`) and why. The list is exact: a message that only the run gives and that is not on it fails, and so
// does an entry that the compiler reaches by now or that is gone. What an entry says was played once (#8047) and is
// not tested here.
//
// It runs from its test, and from `check-changed --quick` for a change under `src/`. Exit status: 0 when the list is
// exact, 1 when it is not, 2 when a file cannot be read or parsed, or for another option than `--print`, which prints
// the messages it finds instead.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const LIST = "tools/repository-checks/runtime-only-messages.tsv";
const RUN = ["src/runtime/"];
/** What decides a script before it runs: a message reached from one of these can be a diagnostic. */
const COMPILE = [
  "src/parser.ts",
  "src/parser/",
  "src/semantic.ts",
  "src/semantic/",
  "src/static-types.ts",
  "src/static-types/",
  "src/type-inference/",
  "src/compiler.ts",
  "src/compiler/",
];
const MESSAGE = /(?:Message|_MESSAGE)$/u;
/** What the compiler does with a script that has a listed message's fault. */
const COMPILE_SIDES = new Set([
  "own words", // it finds the fault, in a sentence of its own (its code)
  "refused", // it refuses the script as not covered yet (what)
  "nobody", // it says nothing: the script compiles and the Tease stops (its issue)
  "run knows", // no compiler can know it (what decides it)
]);
const SHARED = /^src\/[^/]+\.ts$/u;

const under = (path, places) =>
  places.some((place) => (place.endsWith("/") ? path.startsWith(place) : path === place));

/** The top-level declarations of one file: each name with the names it writes, and what the file imports and re-exports. */
function read(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length > 0) throw new Error(`${path} does not parse`);
  const resolve = (specifier) =>
    specifier.startsWith(".")
      ? posix.join(posix.dirname(path), specifier).replace(/\.js$/u, ".ts")
      : null;
  const imports = new Map();
  const exports = new Map();
  const stars = [];
  const writes = new Map();
  const namesIn = (node, into) => {
    const visit = (at) => {
      if (ts.isIdentifier(at)) into.add(at.text);
      ts.forEachChild(at, visit);
    };
    visit(node);
  };
  const declare = (name, node, exported) => {
    const names = writes.get(name) ?? new Set();
    namesIn(node, names);
    writes.set(name, names);
    if (exported) exports.set(name, { file: path, name });
  };
  for (const statement of source.statements) {
    const exported = (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export) !== 0;
    if (ts.isImportDeclaration(statement)) {
      const from = resolve(statement.moduleSpecifier.text);
      const bindings = statement.importClause?.namedBindings;
      if (from === null || bindings === undefined) continue;
      if (ts.isNamespaceImport(bindings))
        imports.set(bindings.name.text, { file: from, name: "*" });
      else
        for (const { name, propertyName } of bindings.elements)
          imports.set(name.text, { file: from, name: (propertyName ?? name).text });
    } else if (ts.isExportDeclaration(statement)) {
      const from =
        statement.moduleSpecifier === undefined ? path : resolve(statement.moduleSpecifier.text);
      if (from === null) continue;
      if (statement.exportClause === undefined) stars.push(from);
      else if (ts.isNamedExports(statement.exportClause))
        for (const { name, propertyName } of statement.exportClause.elements)
          exports.set(name.text, { file: from, name: (propertyName ?? name).text });
    } else if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations) {
        const names = new Set();
        namesIn(declaration.name, names);
        for (const name of names) declare(name, declaration, exported);
      }
    else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name !== undefined
    )
      declare(statement.name.text, statement, exported);
    else if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement))
      // (a statement that runs when the file loads belongs to no name: read in a file of the run or the compiler alone)
      declare("(load)", statement, false);
  }
  return { imports, exports, stars, writes };
}

/** The messages of `files` (path to text) that a file of the run reaches and no file of the compiler does, sorted. */
export function runtimeOnlyMessages(files) {
  const modules = new Map([...files].map(([path, text]) => [path, read(path, text)]));
  /** The declaration an exported name stands for, through re-exports; `null` for one outside the files. */
  const target = (file, name, seen = new Set()) => {
    const module = modules.get(file);
    if (module === undefined || seen.has(file)) return null;
    seen.add(file);
    const own = module.exports.get(name);
    if (own !== undefined) {
      if (own.file !== file) return target(own.file, own.name, seen);
      if (module.writes.has(own.name)) return `${file}#${own.name}`;
      const imported = module.imports.get(own.name);
      return imported === undefined ? null : target(imported.file, imported.name, seen);
    }
    for (const star of module.stars) {
      const found = target(star, name, seen);
      if (found !== null) return found;
    }
    return null;
  };
  /** The declarations a declaration writes the names of. */
  const uses = (key) => {
    const [file, name] = key.split("#");
    const { imports, writes } = modules.get(file);
    const found = [];
    for (const written of writes.get(name) ?? []) {
      if (writes.has(written)) found.push(`${file}#${written}`);
      const imported = imports.get(written);
      if (imported === undefined) continue;
      const names =
        imported.name === "*"
          ? [...(modules.get(imported.file)?.exports.keys() ?? [])]
          : [imported.name];
      for (const each of names) {
        const at = target(imported.file, each);
        if (at !== null) found.push(at);
      }
    }
    return found;
  };
  /** Every declaration reached from the files under `places`, through shared files only. */
  const reached = (places) => {
    const seen = new Set();
    const pending = [];
    for (const [file, { writes }] of modules)
      if (under(file, places)) for (const name of writes.keys()) pending.push(`${file}#${name}`);
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      if (seen.has(key)) continue;
      seen.add(key);
      for (const next of uses(key))
        if (SHARED.test(next.split("#")[0]) || under(next, places)) pending.push(next);
    }
    return seen;
  };
  const run = reached(RUN);
  const compile = reached(COMPILE);
  const messages = [];
  for (const [file, { exports }] of modules)
    if (SHARED.test(file))
      for (const [name, at] of exports) {
        const key = `${file}#${name}`;
        if (at.file === file && MESSAGE.test(name) && run.has(key) && !compile.has(key))
          messages.push(key);
      }
  return messages.sort();
}

/** The list's entries by message; throws at a line that is not `message<TAB>compile side<TAB>why`. */
export function listed(text) {
  const entries = new Map();
  for (const [at, line] of text.trimEnd().split("\n").entries()) {
    if (at === 0) continue;
    const [message, side, why, ...more] = line.split("\t");
    if (!COMPILE_SIDES.has(side) || !why || more.length > 0)
      throw new Error(
        `${LIST}:${at + 1}: not a message, what the compiler does (${[...COMPILE_SIDES].join(", ")}) and why`,
      );
    if (entries.has(message)) throw new Error(`${LIST}:${at + 1}: ${message} is listed twice`);
    entries.set(message, why);
  }
  return entries;
}

/** What is wrong with the list for these messages, one line each. */
export function findings(messages, entries) {
  const found = new Set(messages);
  return [
    ...messages
      .filter((message) => !entries.has(message))
      .map(
        (message) =>
          `${message}: only the run gives this message. Give it where the script is compiled too, or list it in ${LIST} with what the compiler does and the issue.`,
      ),
    ...[...entries.keys()]
      .filter((message) => !found.has(message))
      .map(
        (message) =>
          `${message}: the compiler reaches this message now, or it is gone. Take it off ${LIST}.`,
      ),
  ];
}

function sources(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(({ name }) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

if (import.meta.main) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
  try {
    const [option] = process.argv.slice(2);
    if (option !== undefined && option !== "--print")
      throw new Error(`runtime-only-messages: no option ${option}; it takes --print alone`);
    const files = new Map(
      sources(join(root, "src")).map((path) => [
        posix.join("src", path.slice(join(root, "src").length + 1).replaceAll("\\", "/")),
        readFileSync(path, "utf8"),
      ]),
    );
    const messages = runtimeOnlyMessages(files);
    if (option === "--print") for (const message of messages) console.log(message);
    else {
      const wrong = findings(messages, listed(readFileSync(join(root, LIST), "utf8")));
      for (const line of wrong) console.error(line);
      if (wrong.length > 0) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}

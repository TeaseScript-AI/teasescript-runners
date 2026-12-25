import { globSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { refuseRunAlone } from "./run-alone.mjs";

refuseRunAlone(import.meta, "not-known");

/**
 * Refuses, in the type core, the kinds that a value names (`namedKinds`, `namedBare`) where it may be data from outside
 * and nobody asked, unless a `// NOT KNOWN (value): why` line above says why that is right there. TypeScript itself
 * refuses the rest (`moments/values.ts`, `Value`). What counts as asked, and what it cannot see: `docs/LINTING.md`,
 * "Values that are not known".
 */
const FOLDER = "src/type-inference/core";
const VALUES = "src/type-inference/core/moments/values.ts";
const DOORS = new Set(["namedKinds", "namedBare"]);
const REASON = /^[ \t]*(\/\/ NOT KNOWN\b(?: \(([^)]*)\): *(\S.*)?)?)/gm;

/** The diagnostics of the type core of the repository at `root`. */
export function checkNotKnown(root) {
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  const files = globSync(`${FOLDER}/**/*.ts`, { cwd: root }).sort();
  for (const file of files) project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return notKnownDiagnostics(project.getProgram().compilerObject, root);
}

/**
 * @param {ts.Program} program
 * @param {string} root
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function notKnownDiagnostics(program, root) {
  const checker = program.getTypeChecker();
  const nameOf = (sourceFile) => relative(root, sourceFile.fileName).split(sep).join("/");
  const diagnostics = [];
  const report = (sourceFile, position, message) => {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(position);
    const place = { fileName: nameOf(sourceFile), line: line + 1, column: character + 1 };
    diagnostics.push({ ...place, message });
  };

  /** The names that the doors have in a file, its own for them included. */
  const namesIn = (sourceFile) => {
    const names = new Set(DOORS);
    for (const statement of sourceFile.statements) {
      const bindings = ts.isImportDeclaration(statement) && statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const { name, propertyName } of bindings.elements)
        if (DOORS.has(propertyName?.text)) names.add(name.text);
    }
    return names;
  };
  const isDoor = (node) => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.declarations?.[0];
    return (
      DOORS.has(symbol?.name) &&
      declaration.name !== node &&
      nameOf(declaration.getSourceFile()) === VALUES
    );
  };
  /** Whether both arms are left of a value's type: known, and data from outside. */
  const mayBeOutside = (value) => {
    const type = checker.getTypeAtLocation(value);
    const arms = (type.isUnion() ? type.types : [type]).map((arm) =>
      checker.typeToString(checker.getTypeOfSymbol(arm.getProperty("outside"))),
    );
    return new Set(arms).size > 1;
  };
  /** Whether the statement, or the arrow's one expression, that holds `node` asks it of the same value. */
  const askedBeside = (node, value) => {
    let holder = node;
    while (!ts.isStatement(holder) && !ts.isPropertyDeclaration(holder)) {
      if (ts.isArrowFunction(holder.parent) && holder.parent.body === holder) break;
      holder = holder.parent;
    }
    const asks = (at) =>
      (ts.isPropertyAccessExpression(at) &&
        ["known", "outside"].includes(at.name.text) &&
        at.expression.getText() === value) ||
      ts.forEachChild(at, asks) === true;
    return asks(holder);
  };
  /** Whether `value` is made anew by `with`, which keeps its marks, so that what comes out is as little known. */
  const isRemade = (node, value) => {
    for (let at = node; !ts.isStatement(at); at = at.parent) {
      const call = at.parent;
      if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) continue;
      const [from, made] = call.arguments;
      if (call.expression.name.text !== "with" || made !== at || from.getText() !== value) continue;
      return ts.isObjectLiteralExpression(made) && !made.properties.some(isMarks);
    }
    return false;
  };
  const isMarks = (property) => property.name?.getText() === "marks";

  for (const sourceFile of program.getSourceFiles()) {
    if (!nameOf(sourceFile).startsWith(`${FOLDER}/`)) continue;
    const text = sourceFile.getFullText();
    /** Each reason by where its comment begins: the values that it names, and those of them that were met. */
    const reasons = new Map();
    for (const match of text.matchAll(REASON)) {
      const names = match[3] === undefined ? [] : match[2].split(",").map((name) => name.trim());
      reasons.set(match.index + match[0].length - match[1].length, { names, met: new Set() });
    }
    const isExplained = (node, value) => {
      let found = false;
      for (let at = node; at !== undefined && !ts.isSourceFile(at); at = at.parent)
        for (const { pos } of ts.getLeadingCommentRanges(text, at.getFullStart()) ?? []) {
          const reason = reasons.get(pos);
          if (reason?.names.includes(value) !== true) continue;
          reason.met.add(value);
          found = true;
        }
      return found;
    };
    const names = namesIn(sourceFile);
    const visit = (node) => {
      if (
        ts.isIdentifier(node) &&
        names.has(node.text) &&
        !ts.isImportSpecifier(node.parent) &&
        isDoor(node)
      ) {
        const call = node.parent;
        const read =
          ts.isCallExpression(call) && call.expression === node ? call.arguments[0] : null;
        const value = (read ?? node).getText();
        const isOpen =
          read === null ||
          (mayBeOutside(read) && !askedBeside(node, value) && !isRemade(node, value));
        if (isOpen && !isExplained(node, value))
          report(
            sourceFile,
            node.getStart(sourceFile),
            `\`${value}\` may be data from outside here, which is of any kind besides those it names: ask ` +
              `\`${value}.outside\` or \`${value}.known\` first, or say why it does not matter on a line above the ` +
              `statement or its function: \`// NOT KNOWN (${value}): why\`.`,
          );
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    for (const [position, { names: named, met }] of reasons) {
      const idle = named.filter((name) => !met.has(name));
      if (named.length === 0)
        report(sourceFile, position, "Name the value and the reason: `// NOT KNOWN (value): why`.");
      else if (idle.length > 0)
        report(
          sourceFile,
          position,
          `No kinds of \`${idle.join("`, `")}\` are read below this line without asking: take ` +
            `${idle.length === named.length ? "the line" : "that name"} away.`,
        );
    }
  }
  return diagnostics.sort(
    (a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0) || a.line - b.line,
  );
}

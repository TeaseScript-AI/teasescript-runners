import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// The exceptions list (#7424; TYPE-CHECKER.md, "The exceptions list"): each row has its own id, a `.ts` file under
// src/type-inference/, and a function or table of it, named by the declarations holding it (`Class.#method`,
// `outer.inner`, `PREFILL_RULES.text`; a table a top-level object, array or `new` value, a row an object in it). A new
// exception without a row is the review step's to see.

const LIST = "src/type-inference/core/exceptions.tsv";
const COLUMNS = [
  "id",
  "file",
  "function",
  "form",
  "brought_by",
  "replaced_by",
  "kept_because",
  "if_removed",
];

/** A declaration's own name where it is one of a path's steps, else `null`. */
function stepName(node: ts.Node): string | null {
  const named =
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isShorthandPropertyAssignment(node);
  const name = named ? node.name : undefined;
  return name !== undefined &&
    (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))
    ? name.text
    : null;
}

/** An initializer under parentheses, `as` and `satisfies`. */
function bare(value: ts.Expression): ts.Expression {
  let at = value;
  while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isSatisfiesExpression(at))
    at = at.expression;
  return at;
}

/** Whether a named declaration is a function: a function, method or accessor with a body, or a value that is one. */
function isFunction(node: ts.Node): boolean {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  )
    return node.body !== undefined;
  const value =
    ts.isVariableDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isPropertyAssignment(node)
      ? node.initializer
      : undefined;
  return (
    value !== undefined && (ts.isArrowFunction(bare(value)) || ts.isFunctionExpression(bare(value)))
  );
}

/** The paths of a source's functions and tables, each path's steps the named declarations that hold it. */
function declaredPaths(file: string, text: string): ReadonlySet<string> {
  const paths = new Set<string>();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node, prefix: string, inTable: boolean): void => {
    const name = stepName(node);
    if (name === null) {
      ts.forEachChild(node, (child) => visit(child, prefix, inTable && !ts.isFunctionLike(node)));
      return;
    }
    const path = prefix === "" ? name : `${prefix}.${name}`;
    const value =
      ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)
        ? node.initializer
        : undefined;
    const shape = value === undefined ? undefined : bare(value);
    const table =
      ts.isVariableDeclaration(node) &&
      node.parent.parent.parent === source &&
      shape !== undefined &&
      (ts.isObjectLiteralExpression(shape) ||
        ts.isArrayLiteralExpression(shape) ||
        ts.isNewExpression(shape));
    const entry =
      inTable &&
      ts.isPropertyAssignment(node) &&
      shape !== undefined &&
      ts.isObjectLiteralExpression(shape);
    if (isFunction(node) || table || entry) paths.add(path);
    ts.forEachChild(node, (child) => visit(child, path, table || entry));
  };
  visit(source, "", false);
  return paths;
}

/** What is wrong with a list's text, one line each, its files read by `read` (`null` for a missing one). */
function problems(text: string, read: (file: string) => string | null): string[] {
  const [header, ...rows] = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  if (header !== COLUMNS.join("\t")) return [`the header is not ${COLUMNS.join(", ")}`];
  const found: string[] = [];
  const ids = new Set<string>();
  const paths = new Map<string, ReadonlySet<string> | null>();
  for (const [at, row] of rows.entries()) {
    const fields = row.split("\t");
    const [id = "", file = "", name = ""] = fields;
    if (fields.length !== COLUMNS.length) {
      found.push(`row ${at + 1}: ${fields.length} fields`);
      continue;
    }
    if (ids.has(id)) found.push(`${id}: a second row with this id`);
    ids.add(id);
    if (
      !file.startsWith("src/type-inference/") ||
      !file.endsWith(".ts") ||
      file.split("/").includes("..")
    ) {
      found.push(`${id}: ${file} is no .ts file under src/type-inference/`);
      continue;
    }
    let declared = paths.get(file);
    if (declared === undefined) {
      const source = read(file);
      declared = source === null ? null : declaredPaths(file, source);
      paths.set(file, declared);
    }
    if (declared === null) found.push(`${id}: no file ${file}`);
    else if (!declared.has(name))
      found.push(`${id}: ${file} declares no function or table ${name}`);
  }
  return found;
}

test("each row of the exceptions list has an id of its own and names a file under src/type-inference/ and a function it declares", (t) => {
  const text = readFileSync(LIST, "utf8");
  assert.deepEqual(
    problems(text, (file) => (existsSync(file) ? readFileSync(file, "utf8") : null)),
    [],
  );
  const rows = text.trimEnd().split("\n").slice(1);
  t.diagnostic(
    `${rows.length} exceptions in ${new Set(rows.map((row) => row.split("\t")[1])).size} files`,
  );
});

test("the exceptions list's check names a missing file, a declared name that is no function and a second row of one id", () => {
  const row = (id: string, file: string, name: string) =>
    [id, file, name, "form", "#1", "#2", "", "if removed"].join("\t");
  const sources: Readonly<Record<string, string>> = {
    "src/type-inference/a.ts":
      "export class Walk {\n  #step(): void {\n    const inner = () => 1;\n  }\n}\nabstract class Shape {\n  abstract area(): number;\n}\nconst TABLE = { row: { form: true } };\n",
  };
  const list = [
    COLUMNS.join("\t"),
    row("A01", "src/type-inference/a.ts", "Walk.#step.inner"),
    row("A01", "src/type-inference/a.ts", "TABLE.row"),
    row("A03", "src/type-inference/gone.ts", "gone"),
    row("A04", "src/type-inference/a.ts", "Shape.area"),
  ].join("\n");
  assert.deepEqual(
    problems(list, (file) => sources[file] ?? null),
    [
      "A01: a second row with this id",
      "A03: no file src/type-inference/gone.ts",
      "A04: src/type-inference/a.ts declares no function or table Shape.area",
    ],
  );
});

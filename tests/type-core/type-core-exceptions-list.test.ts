import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// The exceptions list (#7424; TYPE-CHECKER.md, "The exceptions list"): each row has its own id, a `.ts` file under
// src/type-inference/, and a function or table of it, named by the declarations holding it (`Class.#method`,
// `outer.inner`, `PREFILL_RULES.text`; a table a top-level object, array or `new` value, a row an object in it). A new
// exception without a row is the review step's to see.

const LIST = "src/type-inference/core/exceptions.tsv";
/** By the rows' ids, the accepted record's entries that state each row's place, or `none`; no column of the list, so
 * that a change of either meets no conflict with one of the other. */
const ENTRIES = "src/type-inference/core/exceptions-entries.tsv";
const RECORD = "docs/specifications/type-inference-accepted-record";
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

/** What is wrong with the text that names each of `ids`' entries, one line each; `entries` are the record's. */
function entryProblems(
  text: string,
  ids: readonly string[],
  entries: ReadonlySet<string>,
): string[] {
  const [header, ...rows] = text.trimEnd().split("\n");
  if (header !== "id\tentries") return ["the header is not id, entries"];
  const found: string[] = [];
  const named = new Set<string>();
  for (const row of rows) {
    const [id = "", cell = "", ...more] = row.split("\t");
    if (named.has(id)) found.push(`${id}: a second line`);
    named.add(id);
    if (!ids.includes(id)) found.push(`${id}: no row of the exceptions list`);
    const unknown = cell === "none" ? [] : cell.split(" ").filter((name) => !entries.has(name));
    if (more.length > 0 || unknown.length > 0)
      found.push(`${id}: "${[cell, ...more].join(" ")}" is neither entries of the record nor none`);
  }
  for (const id of ids)
    if (!named.has(id)) found.push(`${id}: no line that names its entries, or none`);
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

test("each row of the exceptions list names entries that the accepted record has, or none", async () => {
  // (the checkout's root from `dist/tests/type-core/`)
  const root = new URL("../../../", import.meta.url);
  // EVIDENCE: tools/accepted-record/entries.mjs exports `keyedEntries`, which reads the entries of one page's text.
  const { keyedEntries } = (await import(
    new URL("tools/accepted-record/entries.mjs", root).href
  )) as { keyedEntries: (text: string) => { entries: readonly { key: string }[] } };
  const pages = readdirSync(RECORD).filter((page) => page.endsWith(".md"));
  const entries = new Set(
    pages.flatMap((page) =>
      keyedEntries(readFileSync(`${RECORD}/${page}`, "utf8")).entries.map(({ key }) => key),
    ),
  );
  const rows = readFileSync(LIST, "utf8").trimEnd().split("\n").slice(1);
  const ids = rows.map((row) => row.split("\t")[0] ?? "");
  assert.deepEqual(entryProblems(readFileSync(ENTRIES, "utf8"), ids, entries), []);
  // (an empty cell, an entry that is gone, a line twice or without its row, and a row without its line)
  const text = "id\tentries\nA01\tr4-1 r4-9\nA02\t\nA02\tnone\nA09\tr4-1\n";
  assert.deepEqual(entryProblems(text, ["A01", "A02", "A03"], new Set(["r4-1"])), [
    'A01: "r4-1 r4-9" is neither entries of the record nor none',
    'A02: "" is neither entries of the record nor none',
    "A02: a second line",
    "A09: no row of the exceptions list",
    "A03: no line that names its entries, or none",
  ]);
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

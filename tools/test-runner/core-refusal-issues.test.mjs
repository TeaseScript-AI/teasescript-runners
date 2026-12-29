import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import test from "node:test";
import { ts } from "ts-morph";
import { HELD_LISTS } from "./test-shards.mjs";

// The table from a refusal's sentence, or a differing answer, to the issue whose landing lifts it, beside the type
// core's list of the tests that do not pass (#5692, #5752 comment 77538).

// The reach check (#6577) follows the value imports and `export … from` a file writes, as TypeScript emits the file
// alone (`import type`, `export type` and an import used only as a type are no edge), each specifier a string or a
// template without substitutions. It does not see what the compiler erases from an export of a type written without
// `type`: a file reaching `skipping` only so passes, and its stale entry shows only as `listed #N passes`.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** The issues the list's text names that no row of the table gives, and the rows whose issue the list does not name. */
function unmatched(list, table) {
  const listed = new Set(
    [...list.matchAll(/\bissue: (\d+)(?:, kind: "differs")? \}/gu)].map(([, issue]) => issue),
  );
  const rows = table
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split("\t"));
  for (const row of rows)
    assert.ok(
      row.length >= 3 && /^\d+$/u.test(row[2]),
      `a row of a stage, what and an issue: ${row.join(" | ")}`,
    );
  const tabled = new Set(rows.map((row) => row[2]));
  assert.ok(listed.size > 0, "the list names issues");
  return {
    untabled: [...listed].filter((issue) => !tabled.has(issue)),
    unlisted: rows.filter((row) => !listed.has(row[2])).map((row) => row.join("\t")),
  };
}

/**
 * The module edges that `source` keeps at run time, as TypeScript's emit of the file alone leaves them (type-only edges
 * and imports used only as types dropped): each static import or re-export and each `import()` of a literal name, with
 * the names it takes, `*` for a namespace, an `export *` or an `import()`.
 */
function runtimeEdges(source) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
  });
  const emitted = ts.createSourceFile("emitted.js", outputText, ts.ScriptTarget.ESNext);
  const edges = [];
  const named = (elements) =>
    elements.map((element) => (element.propertyName ?? element.name).text);
  const visit = (node) => {
    const literal =
      node.moduleSpecifier ?? (ts.isCallExpression(node) ? node.arguments[0] : undefined);
    if (literal !== undefined && ts.isStringLiteralLike(literal)) {
      if (ts.isImportDeclaration(node)) {
        const bindings = node.importClause?.namedBindings;
        edges.push({
          path: literal.text,
          names: [
            ...(node.importClause?.name === undefined ? [] : ["default"]),
            ...(bindings === undefined
              ? []
              : ts.isNamespaceImport(bindings)
                ? ["*"]
                : named(bindings.elements)),
          ],
        });
      } else if (ts.isExportDeclaration(node)) {
        const clause = node.exportClause;
        edges.push({
          path: literal.text,
          names:
            clause === undefined || ts.isNamespaceExport(clause) ? ["*"] : named(clause.elements),
        });
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        edges.push({ path: literal.text, names: ["*"] });
    }
    ts.forEachChild(node, visit);
  };
  visit(emitted);
  return edges;
}

/**
 * The files of the entries of the list module `module` (its text `list`) that name a test (a whole file's entry is
 * left out of the suite, not wrapped) and that load `skipping` (`runtimeEdges`) neither from that module nor through
 * the helpers under `tests/` they load, `text` giving a repository file's text, or `null` where it has none: no wrapper
 * matches such an entry, so its test is not held and a pass does not report the entry stale.
 */
function unwrapped(list, text, module = HELD_LISTS[0]) {
  const named = new Set();
  for (const [, file, name] of list.matchAll(/\{ file: ("[^"]+"), test: ("(?:[^"\\]|\\.)*"),/gu))
    if (JSON.parse(name) !== "*") named.add(JSON.parse(file));
  const reaches = (file) => {
    const seen = new Set([file]);
    for (const next of seen) {
      const source = text(next);
      if (source === null) continue;
      for (const { path, names } of runtimeEdges(source)) {
        if (!path.startsWith(".")) continue;
        const imported = posix.join(posix.dirname(next), path).replace(/\.js$/u, ".ts");
        if (imported !== module) {
          if (imported.startsWith("tests/")) seen.add(imported);
        } else if (names.includes("skipping") || names.includes("*")) return true;
      }
    }
    return false;
  };
  return [...named].filter((file) => !reaches(file)).sort();
}

const repositoryText = (path) => {
  try {
    return read(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

test("every issue the held lists name has its row in the table from a sentence to its issue, and each row an issue a list names", () => {
  assert.deepEqual(
    unmatched(
      HELD_LISTS.map((module) => repositoryText(module) ?? "").join("\n"),
      read("tests/helpers/core-refusal-issues.tsv"),
    ),
    { untabled: [], unlisted: [] },
  );
});

test("every file with an entry of a held list that names a test reaches that list's `skipping`, by its own import or a helper's (#6577)", () => {
  for (const module of HELD_LISTS) {
    const list = repositoryText(module);
    if (list !== null) assert.deepEqual(unwrapped(list, repositoryText, module), [], module);
  }
});

test("the check names a file with a named entry that loads no `skipping`, as through another import, a type-only edge or a comment, and passes one that loads it through a helper, a re-export, a namespace or an import() of a template, and a whole file's entry", () => {
  const named = ["a", "b", "c", "d", "e", "f", "g", "i"];
  const list = [...named, "w"]
    .map(
      (name) =>
        `{ file: "tests/${name}.test.ts", test: "${name === "w" ? "*" : "t"}", issue: 1 },\n`,
    )
    .join("");
  const use = (binding) => `${binding}("t", () => {});\n`;
  const files = new Map([
    ["tests/a.test.ts", `import { other } from "./helpers/plain.js";\n${use("other")}`],
    ["tests/b.test.ts", `import { test } from "./helpers/listed.js";\n${use("test")}`],
    [
      "tests/c.test.ts",
      'import type { Row } from "./helpers/listed.js";\nconst rows: Row[] = [];\n',
    ],
    ["tests/d.test.ts", '// import { skipping } from "./helpers/core-refusals.js";\n'],
    ["tests/e.test.ts", `import { skipping } from "./helpers/again.js";\n${use("skipping")}`],
    [
      "tests/f.test.ts",
      `import * as list from "./helpers/core-refusals.js";\n${use("list.skipping")}`,
    ],
    ["tests/g.test.ts", `import { issueOf } from "./helpers/core-refusals.js";\n${use("issueOf")}`],
    ["tests/i.test.ts", "void import(`./helpers/core-refusals.js`);\n"],
    [
      "tests/helpers/plain.ts",
      `import { issueOf } from "./core-refusals.js";\nexport const other = issueOf;\n`,
    ],
    [
      "tests/helpers/listed.ts",
      `import { skipping } from "./core-refusals.js";\nexport const test = skipping;\n`,
    ],
    ["tests/helpers/again.ts", 'export { skipping } from "./core-refusals.js";\n'],
  ]);
  assert.deepEqual(
    unwrapped(list, (path) => files.get(path) ?? null),
    ["tests/a.test.ts", "tests/c.test.ts", "tests/d.test.ts", "tests/g.test.ts"],
  );
});

test("the check names an issue the table lacks and a row whose issue the list lacks", () => {
  const list = '{ file: "a", test: "t", issue: 1 },\n{ file: "a", test: "u", issue: 2 },\n';
  assert.deepEqual(unmatched(list, "# stage\twhat\tissue\nscreen\tone\t1\nafter\ttwo\t3\n"), {
    untabled: ["2"],
    unlisted: ["after\ttwo\t3"],
  });
});

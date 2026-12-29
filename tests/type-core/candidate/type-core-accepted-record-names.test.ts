import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import test from "node:test";

import ts from "typescript";

// The accepted record's entries say what the checker does, not which class member or `.ts` file does it (#5580); a
// name that stays is listed after "Resolved names:" in the record's README and resolves in the repository.

const RECORD = "docs/specifications/type-inference-accepted-record";
/** A class member in code marks, and a path ending in `.ts`: the two counts of #5580. */
const MEMBER = /`([A-Z][A-Za-z]+)\.(#?[a-z][A-Za-z]+)`/gu;
const PATH = /[A-Za-z/_.-]+\.ts\b/gu;

// (the record's pages, nested ones included, as `tools/accepted-record/entries.mjs`'s `isRecordPage` reads them)
const pages = readdirSync(RECORD, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.(?:md|markdown)$/u.test(name))
  .map((name) => ({ name, text: readFileSync(join(RECORD, name), "utf8") }));

/** The code marks after "Resolved names:" in the README, to the end of that list item. */
function resolvedNames(): readonly string[] {
  const readme = pages.find((page) => page.name === "README.md");
  assert.ok(readme !== undefined);
  const start = readme.text.indexOf("Resolved names:");
  assert.ok(start >= 0, "the README has no list of resolved names");
  const rest = readme.text.slice(start);
  const end = rest.search(/\n(?:- |\n)/u);
  return [...rest.slice(0, end < 0 ? rest.length : end).matchAll(/`([^`]+)`/gu)].map(
    (mark) => mark[1]!,
  );
}

/** Whether a class of that name under `src/` declares that member itself: a method, a field or an accessor. */
function declares(owner: string, member: string): boolean {
  return readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .some((path) => {
      const text = readFileSync(join("src", path), "utf8");
      if (!text.includes(`class ${owner}`)) return false;
      const classes: ts.ClassDeclaration[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isClassDeclaration(node) && node.name?.text === owner) classes.push(node);
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
      return classes.some((declaration) =>
        declaration.members.some(
          ({ name }) =>
            name !== undefined &&
            (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) &&
            name.text === member,
        ),
      );
    });
}

test("the accepted record names no class member and no `.ts` path but its README's resolved names, each of which resolves", () => {
  const listed = resolvedNames();
  for (const name of listed) {
    const member = /^([A-Z][A-Za-z]+)\.(#?[a-z][A-Za-z]+)$/u.exec(name);
    if (member !== null)
      assert.ok(declares(member[1]!, member[2]!), `${name}: no class under src/ declares it`);
    else
      assert.ok(
        name.endsWith(".ts") &&
          !isAbsolute(name) &&
          !name.split("/").includes("..") &&
          existsSync(name) &&
          statSync(name).isFile(),
        `${name}: no such file from the repository's top folder`,
      );
  }
  const unlisted = pages.flatMap(({ name, text }) => [
    ...[...text.matchAll(MEMBER)].map((found) => [name, `${found[1]}.${found[2]}`] as const),
    ...[...text.matchAll(PATH)].map((found) => [name, found[0]] as const),
  ]);
  assert.deepEqual(
    unlisted
      .filter(([, found]) => !listed.includes(found))
      .map(([page, found]) => `${page}: ${found}`),
    [],
  );
});

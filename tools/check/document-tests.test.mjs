import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ts } from "ts-morph";
import { suiteTestFiles } from "../test-runner/test-shards.mjs";

// The short path's list (`document-tests.txt`) against the files that name a document: a suite test or `tests/helpers/`
// file whose string literal or template part names one (`.md`, a `docs` segment, `WISHES.xml`) is listed or exempt.
// Not seen: computed or escape-spelled paths, reads in product code or scripts, walks of a folder named otherwise; a
// test that reads documents so is listed by hand (docs/testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md, "CI's paths").

const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Files that name a document and are not listed, by their reasons: a file that reads none of the repository's, or a
 * helper that reads one, whose reason names the listed tests that use it (each such name is checked to be listed).
 */
const EXEMPT = new Map([
  [
    "tests/families-runner/families-baseline-inputs.test.ts",
    "a README.md it writes into a temporary tree, which the inputs list leaves out",
  ],
  [
    "tests/player/player-test-modules.test.ts",
    "Markdown files it writes into a temporary checkout",
  ],
  [
    "tests/helpers/expected-play/expected-play.ts",
    "docs/runtime/FORMATS.md, which its failure's text points to and it does not read",
  ],
]);

/** A literal's text that names a document. */
const DOCUMENT = /\.md\b|(?:^|[^\w.-])docs(?:\/|$)|WISHES\.xml/u;
/** A source that may hold such a literal, before it is parsed. */
const MAY_NAME = /\.md\b|docs|WISHES\.xml/u;
const TEXTS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
]);

/** Whether a source's string literals or template parts name a document; comments do not count. */
function namesDocument(path, text) {
  if (!MAY_NAME.test(text)) return false;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const visit = (node) =>
    (TEXTS.has(node.kind) && DOCUMENT.test(node.text)) || ts.forEachChild(node, visit) === true;
  return visit(source);
}

function helpers(folder = "tests/helpers") {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return helpers(path);
    return entry.isFile() && path.endsWith(".ts") ? [path] : [];
  });
}

const listed = readFileSync(new URL("document-tests.txt", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line !== "" && !line.startsWith("#"));

test("the detector reads string literals and template parts, not comments", () => {
  for (const [source, expected] of [
    ['readFileSync("docs/a.md")', true],
    ['join(root, "docs", name)', true],
    ["names.filter((name) => name.endsWith('.md'))", true],
    ["`${root}/docs/${name}`", true],
    ["`${root}/x/${name}.md`", true],
    ['read("WISHES.xml")', true],
    ["// docs/a.md\n/* README.md */ const x = 1;", false],
    ['read("x.mdx"); read("mydocs/a"); read("docs.json")', false],
  ])
    assert.equal(namesDocument("probe.ts", source), expected, source);
});

test("each test file that names a document is in the short path's list or exempt with its reason, and no exemption is stale", () => {
  assert.ok(listed.length > 0, "document-tests.txt lists no test");
  const tests = suiteTestFiles(join(root, "tests"), ".test.ts").map((file) => `tests/${file}`);
  const named = [...tests, ...helpers()].filter((path) =>
    namesDocument(path, readFileSync(join(root, path), "utf8")),
  );
  const asListed = new Set(
    listed.map((line) => {
      const source = line.replace(/^dist\//u, "").replace(/\.test\.js$/u, ".test.ts");
      assert.ok(
        line.startsWith("dist/tests/") && existsSync(join(root, source)),
        `${line}: no ${source}`,
      );
      return source;
    }),
  );
  for (const path of named)
    assert.ok(
      asListed.has(path) || EXEMPT.has(path),
      `${path} names a document: list it in tools/check/document-tests.txt if it reads one, else exempt it with a reason`,
    );
  for (const [path, reason] of EXEMPT) {
    assert.ok(named.includes(path), `${path} is exempt but names no document`);
    assert.ok(!asListed.has(path), `${path} is both listed and exempt`);
    for (const user of reason.match(/tests\/\S+\.test\.ts/gu) ?? [])
      assert.ok(asListed.has(user), `${path}'s reason names ${user}, which is not listed`);
  }
});

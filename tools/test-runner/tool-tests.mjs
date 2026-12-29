// The compiled test files `check-changed` runs for every change that is not documentation only (#3902, #3923): each
// suite test file under `tests/` whose TypeScript code holds a string naming a path under `tools/` (as
// `"../../../tools/refusal-count.mjs"` or `"../../../../tools/benchmark-runtime.mjs"`), an import's module name aside.
// Such a test runs a tool or reads the repository's files, so code it does not import decides its result: a change
// anywhere can fail it.
// A test that reaches a tool or a file only through a helper, or by a path built at run time, is not found.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ts } from "ts-morph";
import { suiteTestFiles } from "./test-shards.mjs";

/** A path under `tools/`: the folder at the start of the string or after a `/`. */
export const TOOLS_PATH = /(?:^|\/)tools\//u;
/** A test file's name under `tests/` that Node's runner, which reads every path as a glob, matches only itself. */
const LITERAL_NAME = /^[\w./-]+$/u;
/** The expressions that wrap a value without changing it, as around a dynamic import's module name. */
const WRAPS = [
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.SatisfiesExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.TypeAssertionExpression,
];

/** Whether `node`, a string or template part, is (part of) an import's or export's module name, in any of its forms. */
function isModuleName(node) {
  let place = node;
  if (ts.isTemplateHead(node)) place = node.parent;
  else if (ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) place = node.parent.parent;
  while (WRAPS.includes(place.parent.kind)) place = place.parent;
  const { parent } = place;
  return (
    ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
      parent.moduleSpecifier === place) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isCallExpression(parent) &&
      parent.expression.kind === ts.SyntaxKind.ImportKeyword &&
      parent.arguments[0] === place)
  );
}

/** The text of `node` (escapes decoded) where it is a string or template part and no module name; else null. */
export const stringText = (node) =>
  (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) && !isModuleName(node)
    ? node.text
    : null;

/**
 * Whether the TypeScript `source` of `file` holds a string or template part, no module name, whose text (`stringText`)
 * names a `tools/` path.
 */
function namesToolsPath(source, file) {
  const found = (node) =>
    TOOLS_PATH.test(stringText(node) ?? "") || ts.forEachChild(node, found) === true;
  return found(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
}

/**
 * The compiled files, `dist/tests/<name>.test.js` relative to `root`, of the suite test files under `<root>/tests/`
 * (`suiteTestFiles`) that name a `tools/` path (`namesToolsPath`), sorted; none without a `tests/` folder. Throws for a
 * selected name Node's glob could read as a pattern.
 */
export function toolTestFiles(root = ".") {
  const tests = join(root, "tests");
  if (!existsSync(tests)) return [];
  const names = suiteTestFiles(tests, ".test.ts").filter((name) =>
    namesToolsPath(readFileSync(join(tests, name), "utf8"), name),
  );
  const pattern = names.find((name) => !LITERAL_NAME.test(name));
  if (pattern !== undefined)
    throw new Error(
      `Node would read tests/${pattern} as a glob; name it with letters, digits and . _ -`,
    );
  return names.map((name) => `dist/tests/${name.replace(/\.ts$/u, ".js")}`).sort();
}

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

import { type ConstantPool, entryCode, frameCode } from "../../src/compiler/javascript/entries.js";

// The generator reaches the runtime library only through `entries.ts`, whose types are the library's interface
// (`RuntimeLibrary`): code naming the library anywhere else in the folder would escape that type check.

const FOLDER = new URL("../../../src/compiler/javascript/", import.meta.url);

/** The string and template texts of `source` that hold `rt`, the library's parameter, as a word. */
function libraryTexts(name: string, source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      /(?<![\w$])rt(?![\w$])/.test(node.text)
    )
      found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true));
  return found;
}

/** The emitter's functions, which are called only directly, with their type arguments inferred. */
const EMITTERS = new Set([
  "entryCode",
  "copyCode",
  "releaseCode",
  "unadmittedCode",
  "frameCode",
  "sessionValueCode",
]);

/** Whether `node` is a module specifier naming `entries.ts`. */
function namesEntries(node: ts.Node | undefined): boolean {
  return node !== undefined && ts.isStringLiteral(node) && /(^|\/)entries(\.js)?$/u.test(node.text);
}

/**
 * Each place in `source` that could hand on an emitter other than by name: any reach of `entries.ts` but a plain named
 * import (a namespace, default, renamed or string-named import, a re-export from it, a dynamic import), and each use of
 * an emitter's name that is neither its declaration, a plain import of it, nor a call of it without type arguments.
 * Since a plain named import binds the emitter only under its own name, the second rule then sees every use of it.
 */
function emitterMisuses(name: string, source: string): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && namesEntries(node.moduleSpecifier)) {
      const clause = node.importClause;
      const plain =
        clause !== undefined &&
        clause.name === undefined &&
        clause.namedBindings !== undefined &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.every((element) => element.propertyName === undefined);
      if (!plain) found.push(node.getText(file));
    } else if (
      (ts.isExportDeclaration(node) && namesEntries(node.moduleSpecifier)) ||
      (ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        namesEntries(node.moduleReference.expression)) ||
      (ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        namesEntries(node.arguments[0])) ||
      (ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        namesEntries(node.argument.literal))
    )
      found.push(node.getText(file));
    if (ts.isIdentifier(node) && EMITTERS.has(node.text)) {
      const { parent } = node;
      const direct =
        (ts.isCallExpression(parent) &&
          parent.expression === node &&
          parent.typeArguments === undefined) ||
        (ts.isImportSpecifier(parent) && parent.propertyName === undefined) ||
        (ts.isFunctionDeclaration(parent) && parent.name === node);
      if (!direct) found.push(parent.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("no file of the generator but entries.ts names the runtime library in its strings", () => {
  const files = readdirSync(FOLDER).filter((name) => name.endsWith(".ts"));
  const written = new Map(
    files.map((name) => [name, libraryTexts(name, readFileSync(new URL(name, FOLDER), "utf8"))]),
  );
  // The emitter's own texts are found, so the search sees them where they are.
  assert.ok((written.get("entries.ts") ?? []).length > 0);
  assert.deepEqual(
    [...written].filter(([name, texts]) => name !== "entries.ts" && texts.length > 0),
    [],
  );
  // The name is found in a string and in any part of a template, however the call is spelt after it; a comment and
  // a longer name are not.
  assert.deepEqual(
    libraryTexts(
      "probe.ts",
      [
        "// rt.say",
        'const a = "return rt" + `.exitNow(${a})`;',
        "const b = `${a} = rt .global(${a})`;",
        'const c = `${a}${a}rt["exitNow"](`;',
        "const d = start.kind + `art.x` + `rtx.y` + `$rt.z`;",
      ].join("\n"),
    ),
    ["return rt", " = rt .global(", 'rt["exitNow"]('],
  );
});

test("a reach of entries.ts by a string literal but a plain named import, and an emitter's name but a direct call, are refused", () => {
  const files = readdirSync(FOLDER).filter((name) => name.endsWith(".ts"));
  assert.deepEqual(
    files.flatMap((name) =>
      emitterMisuses(name, readFileSync(new URL(name, FOLDER), "utf8")).map(
        (use) => `${name}: ${use}`,
      ),
    ),
    [],
  );
  // Each way to reach `entries.ts` but a plain named import is found, and so is each use of an emitter's name but a
  // direct call without type arguments; a plain import and a direct call are not.
  assert.deepEqual(
    emitterMisuses(
      "probe.ts",
      [
        'import { copyCode, entryCode, type ConstantPool } from "./entries.js";',
        'import { entryCode as emit } from "./entries.js";',
        'import { "copyCode" as copy } from "../javascript/entries.js";',
        'import * as entries from "./entries.js";',
        'import entriesDefault from "./entries";',
        'export * from "./entries.js";',
        'export * as emitters from "./entries.js";',
        'export { "entryCode" as emit } from "./entries.js";',
        'const later = import("./entries.js");',
        'type Module = typeof import("./entries.js");',
        'const a = entryCode(pool, "exit", null, 0);',
        'const b = entryCode<"global", { name: string }>(pool, "global", c, 0);',
        "const d = [a].map(copyCode);",
        "const emit = frameCode;",
        "export { copyCode as copied };",
      ].join("\n"),
    ),
    [
      'import { entryCode as emit } from "./entries.js";',
      "entryCode as emit",
      'import { "copyCode" as copy } from "../javascript/entries.js";',
      'import * as entries from "./entries.js";',
      'import entriesDefault from "./entries";',
      'export * from "./entries.js";',
      'export * as emitters from "./entries.js";',
      'export { "entryCode" as emit } from "./entries.js";',
      'import("./entries.js")',
      'typeof import("./entries.js")',
      'entryCode<"global", { name: string }>(pool, "global", c, 0)',
      "[a].map(copyCode)",
      "emit = frameCode",
      "copyCode as copied",
    ],
  );
});

test("a call whose name, values or visible constant fields do not fit one entry's parameters fails the type check", () => {
  const pool: ConstantPool = (value) => JSON.stringify(value);
  const flag = Math.random() < 2;
  // Each entry's own arguments, a union of one entry's constants, and a `null` constant fit.
  assert.equal(entryCode(pool, "global", { name: "h" }, 1), 'rt.global({"name":"h"}, 1)');
  assert.equal(entryCode(pool, "list", null, 2, "[]"), "rt.list(null, 2, [])");
  const amount = { place: 3, label: null, name: null, literal: true };
  const unit = flag
    ? ({ calendar: true, unit: "d", amount } as const)
    : ({ calendar: false, unit: "ms", amount } as const);
  assert.match(entryCode(pool, "unit", unit, 3, "e0"), /^rt\.unit\(/);
  // A union of names, whose arguments could fit another member's entry.
  const durationOrUnary = flag ? "duration" : "unary";
  // @ts-expect-error -- a union of names.
  entryCode(pool, durationOrUnary, { milliseconds: 1 }, 0);
  const exitOrGlobal = flag ? "exit" : "global";
  // @ts-expect-error -- a union of names, `null` fitting only one.
  entryCode(pool, exitOrGlobal, null, 0);
  const loadOrSave = flag ? "load" : "save";
  // @ts-expect-error -- a union of frame entries, one value fitting only `load`.
  frameCode(loadOrSave, "fr");
  assert.equal(frameCode("save", "fr", "4", "V()"), "rt.save(fr, 4, V())");
  // A name the library lacks.
  // @ts-expect-error -- not an entry.
  entryCode(pool, "exitNow", null, 0);
  // A field the entry does not declare: written there, through a variable, in one member of a union.
  // @ts-expect-error -- `label` is not `global`'s.
  entryCode(pool, "global", { name: "h", label: null }, 0);
  const labelled = { name: "h", label: null };
  // @ts-expect-error -- `label` is not `global`'s.
  entryCode(pool, "global", labelled, 0);
  const either: { name: string } | { name: string; extra: string } = flag
    ? { name: "h" }
    : { name: "h", extra: "" };
  // @ts-expect-error -- one member has `extra`.
  entryCode(pool, "global", either, 0);
  // A field misspelt, and a field missing.
  // @ts-expect-error -- `global` declares `name`.
  entryCode(pool, "global", { global: "h" }, 0);
  // @ts-expect-error -- `duration` declares `milliseconds`.
  entryCode(pool, "duration", {}, 0);
  // A value too many, and one too few.
  // @ts-expect-error -- `global` takes no value.
  entryCode(pool, "global", { name: "h" }, 0, "e0");
  // @ts-expect-error -- `property` takes one value.
  entryCode(pool, "property", { name: "x", object: amount }, 0);
  // Outside the claim, as a cast is: type arguments the caller writes choose what the constant is checked against, so a
  // field `global` does not declare passes. The generator's sources write none (the test above).
  const extra = { name: "h", extra: "" };
  assert.equal(
    entryCode<"global", { name: string }>(pool, "global", extra, 0),
    'rt.global({"name":"h","extra":""}, 0)',
  );
});

import { ts } from "ts-morph";
import { parse as parseSfc } from "vue/compiler-sfc";

import { lintFiles } from "../files.mjs";

// How the comment checks read source: the files they read, each file's scripts (a `.vue` file's `<script>` blocks, as
// Vue's own parser finds them, any other file whole), and each script's comments, through the TypeScript scanner, so
// strings and code are never read as comments.

/** The files the comment checks read under `root` (the repository's by default): the linted files, `.vue` included. */
export function checkedFiles(root) {
  return lintFiles(root);
}

/** Vue's parse errors in a `.vue` file's `text`, each a message; none for another file. */
export function sfcErrorsOf(fileName, text) {
  if (!fileName.endsWith(".vue")) return [];
  return parseSfc(text, { filename: fileName, sourceMap: false }).errors.map(
    (error) => error.message,
  );
}

/**
 * `text`'s scripts, each parsed, with where its text starts in the file: after `lineOffset` lines, and on that line
 * after `columnOffset` columns (both 0 for a whole file). Vue's parser finds a `.vue` file's blocks, so a `>` in an
 * attribute ends no tag and a `<script>` in a comment or a string is no block.
 */
export function scriptsOf(fileName, text) {
  const parse = (name, source) =>
    ts.createSourceFile(
      name,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.getScriptKindFromFileName(name) || ts.ScriptKind.TS,
    );
  if (!fileName.endsWith(".vue"))
    return [{ source: parse(fileName, text), text, lineOffset: 0, columnOffset: 0 }];
  const { descriptor } = parseSfc(text, { filename: fileName, sourceMap: false });
  return [descriptor.script, descriptor.scriptSetup]
    .filter((block) => block !== null)
    .sort((one, other) => one.loc.start.offset - other.loc.start.offset)
    .map(({ content, loc, lang }) => {
      // (lines as the scanner breaks them, at a lone CR, U+2028 and U+2029 too, where Vue counts LFs)
      const before = text.slice(0, loc.start.offset).split(/\r\n|[\r\n\u2028\u2029]/u);
      return {
        source: parse(`${fileName}.${["tsx", "jsx", "js"].includes(lang) ? lang : "ts"}`, content),
        text: content,
        lineOffset: before.length - 1,
        columnOffset: before.at(-1).length,
      };
    });
}

/**
 * A parsed script's comment ranges, in order, each once; JSX text, which the scanner would read as trivia, holds none
 * unless `jsxText` keeps what the scanner reads there.
 */
export function commentRanges(source, text, { jsxText: keepJsxText = false } = {}) {
  const ranges = new Map();
  const jsxText = [];
  for (const nodes = [source]; nodes.length > 0;) {
    const node = nodes.pop();
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push(node);
    for (const range of [
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
    ])
      ranges.set(range.pos, range);
    nodes.push(...node.getChildren(source));
  }
  const all = [...ranges.values()].sort((a, b) => a.pos - b.pos);
  return keepJsxText
    ? all
    : all.filter((range) => !jsxText.some((node) => range.pos >= node.pos && range.pos < node.end));
}

/**
 * A comment's lines of text, but those at the 0-based line indexes `skipped`: without its markers and each line's
 * leading `*`, trimmed, empty ones dropped.
 */
function textLines(raw, skipped = new Set()) {
  if (raw.startsWith("//")) return [raw.replace(/^\/\/\/?/u, "").trim()].filter(Boolean);
  return raw
    .replace(/^\/\*+!?/u, "")
    .replace(/\*+\/$/u, "")
    .split(/\r\n|[\r\n\u2028\u2029]/u)
    .map((line, at) => (skipped.has(at) ? "" : line.replace(/^\s*\*?/u, "").trim()))
    .filter(Boolean);
}

/** The JSDoc tags that are a type annotation whether or not they hold a `{…}` type. */
const TYPE_TAGS = new Set([
  ts.SyntaxKind.JSDocTemplateTag,
  ts.SyntaxKind.JSDocTypedefTag,
  ts.SyntaxKind.JSDocCallbackTag,
  ts.SyntaxKind.JSDocImportTag,
  ts.SyntaxKind.JSDocOverloadTag,
  ts.SyntaxKind.JSDocAugmentsTag,
  ts.SyntaxKind.JSDocImplementsTag,
]);

/**
 * A doc comment's lines of text without its type annotations: each tag that has a type, from its line to the last of
 * its parsed parts but its description, as TypeScript's JSDoc parser reads the comment alone above a declaration.
 */
export function proseLines(raw) {
  if (!raw.startsWith("/**") || !raw.includes("@")) return textLines(raw);
  const source = ts.createSourceFile("doc.ts", `${raw}\nvar _;`, ts.ScriptTarget.Latest, true);
  const line = (position) => source.getLineAndCharacterOfPosition(position).line;
  const skipped = new Set();
  for (const tag of ts.getJSDocTags(source.statements[0])) {
    if (tag.typeExpression === undefined && !TYPE_TAGS.has(tag.kind)) continue;
    let end = tag.tagName.end;
    const reach = (node) => void (end = Math.max(end, node.end));
    ts.forEachChild(tag, reach, (nodes) => void (nodes !== tag.comment && nodes.forEach(reach)));
    for (let at = line(tag.getStart(source)); at <= line(end - 1); at += 1) skipped.add(at);
  }
  return textLines(raw, skipped);
}

/** The node kinds whose `name` a comment above them may only repeat: declarations and members. */
const DECLARATIONS = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.EnumMember,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.PropertyAssignment,
]);

/** The name `node` declares (a variable statement's first variable's included), or undefined. */
function declaredName(node) {
  const named = ts.isVariableStatement(node)
    ? node.declarationList.declarations[0]
    : DECLARATIONS.has(node.kind)
      ? node
      : undefined;
  return named?.name !== undefined &&
    (ts.isIdentifier(named.name) || ts.isPrivateIdentifier(named.name))
    ? named.name.text
    : undefined;
}

/**
 * A file's comments as a reader takes them in: each block comment, and each run of `//` comments that stand alone on
 * consecutive lines at one column, is one, with its 1-based first and last line and column in the file, its kind
 * (`line` or `block`), its source text, its lines of text (`textLines`) and the name the next line declares.
 */
export function commentGroups(fileName, text) {
  const groups = [];
  for (const { source, text: script, lineOffset, columnOffset } of scriptsOf(fileName, text)) {
    const starts = source.getLineStarts();
    // (a declaration or member counts only where it begins at its line's first code token, its decorators and
    // modifiers included, a doc comment before it not; one inside a call or a statement on that line does not)
    const first = new Map();
    const declarations = [];
    for (const nodes = [source]; nodes.length > 0;) {
      const node = nodes.pop();
      const start = node.getStart(source);
      const at = source.getLineAndCharacterOfPosition(start).line + 1 + lineOffset;
      if (node.kind !== ts.SyntaxKind.EndOfFileToken && start < (first.get(at) ?? Infinity))
        first.set(at, start);
      const name = declaredName(node);
      if (name !== undefined) declarations.push({ at, start, name });
      nodes.push(...node.getChildren(source).filter((child) => !ts.isJSDoc(child)));
    }
    /** The name the declaration or member at a file line's first code token declares, where one stands there. */
    const declared = new Map(
      declarations
        .filter(({ at, start }) => first.get(at) === start)
        .map(({ at, name }) => [at, name]),
    );
    const opened = groups.length;
    let previous = null;
    for (const range of commentRanges(source, script)) {
      const start = source.getLineAndCharacterOfPosition(range.pos);
      const end = source.getLineAndCharacterOfPosition(range.end).line;
      const raw = script.slice(range.pos, range.end);
      const kind = raw.startsWith("//") ? "line" : "block";
      // (in file coordinates: a `.vue` script's first line begins after its tag)
      const column = start.character + (start.line === 0 ? columnOffset : 0);
      const alone =
        (start.line > 0 || columnOffset === 0) &&
        script.slice(starts[start.line], range.pos).trim() === "";
      const comment = { kind, alone, line: start.line, column, end, raw };
      const group = groups.at(-1);
      if (
        kind === "line" &&
        alone &&
        previous?.kind === "line" &&
        previous.alone &&
        previous.end === start.line - 1 &&
        previous.column === column
      ) {
        group.endLine = end + 1 + lineOffset;
        group.raw += `\n${raw}`;
        group.lines.push(...textLines(raw));
      } else
        groups.push({
          kind,
          line: start.line + 1 + lineOffset,
          endLine: end + 1 + lineOffset,
          column: column + 1,
          raw,
          lines: textLines(raw),
        });
      previous = comment;
    }
    for (const group of groups.slice(opened)) group.declares = declared.get(group.endLine + 1);
  }
  return groups;
}

/** A file's comments: each one's text and 1-based line in the file. */
export function fileComments(fileName, text) {
  return scriptsOf(fileName, text).flatMap(({ source, text: script, lineOffset }) =>
    commentRanges(source, script).map((range) => ({
      text: script.slice(range.pos, range.end),
      line: source.getLineAndCharacterOfPosition(range.pos).line + 1 + lineOffset,
    })),
  );
}

import ts from "typescript";

import type { Variant } from "./rewording.js";

/*
 * The edits a variant (`rewording.ts`) makes in a built module of the compiler as it loads, read from its syntax, and
 * their inverse on what the compiler gives.
 */

const VOWELS: Readonly<Record<string, string>> = { a: "ạ", e: "ẹ", i: "ị", o: "ọ", u: "ụ" };
const LETTERS = new Map(Object.entries(VOWELS).map(([plain, dotted]) => [dotted, plain]));

/** `text` in other letters of the same length, but for capitals and single letters. */
const relettered = (text: string): string =>
  text.replace(/[a-z]{2,}/g, (word) => word.replace(/[aeiou]/g, (vowel) => VOWELS[vowel]!));

/** `text` as the compiler gives it without a variant: other letters, a sentence's marks and a label's step undone. */
export const plain = (text: string): string =>
  text
    .replace(/[ạẹịọụ]/g, (letter) => LETTERS.get(letter)!)
    .replace(/⟦\d+\.\d+⟧/g, "")
    .replace(/⟪\.|\.⟫/g, "");

/** A label in other step words, with a step more at each end. */
const relabelled = (label: string): string =>
  `\`⟪.\${(${label}).replaceAll(".element", ".ẹlẹmẹnt").replaceAll(".entry", ".ẹntry")}.⟫\``;

const BUILT = "/dist/src/";
/** Each module's number in its process, by its URL: a mark names the place it is written at by it. */
const NUMBERS = new Map<string, number>();
/**
 * Built modules whose texts are no message: a script's run and the code it runs as, and V30's operator table, which is
 * written in words and read by them.
 */
const NO_MESSAGES = ["runtime/", "compiler/javascript/", "type-inference/core/operator-table.js"];

const COMPARING = new Set([
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "lastIndexOf",
  "split",
  "replace",
  "replaceAll",
  "match",
  "search",
  "test",
  "has",
  "get",
]);
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** Whether the text `node` is only compared with: a side of an equality, a case, an argument of a search, or a list's part searched. */
function isCompared(node: ts.Node): boolean {
  const up = node.parent;
  if (ts.isCaseClause(up)) return true;
  if (ts.isBinaryExpression(up)) return EQUALITY.has(up.operatorToken.kind);
  if (ts.isArrayLiteralExpression(up))
    return (
      ts.isPropertyAccessExpression(up.parent) &&
      up.parent.expression === up &&
      COMPARING.has(up.parent.name.text)
    );
  return (
    ts.isCallExpression(up) &&
    // (a `replace` writes its second argument)
    up.arguments[0] === node &&
    ts.isPropertyAccessExpression(up.expression) &&
    COMPARING.has(up.expression.name.text)
  );
}

/** The constants of `file` whose every use is compared with, by name. */
function comparedConstants(file: ts.SourceFile): ReadonlySet<string> {
  const uses = new Map<string, boolean>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    )
      uses.set(node.text, (uses.get(node.text) ?? true) && isCompared(node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return new Set([...uses].filter(([, compared]) => compared).map(([name]) => name));
}

interface Cut {
  readonly from: number;
  readonly to: number;
  readonly by: string;
}

/** The text of `node` where it is one written as a sentence or a part of one, else `null`. */
function sentence(node: ts.Node, tags: ReadonlySet<string>): string | null {
  const whole = ts.isStringLiteralLike(node);
  if (!whole && !ts.isTemplateHead(node) && !ts.isTemplateMiddleOrTemplateTail(node)) return null;
  const up = node.parent;
  if (ts.isImportDeclaration(up) || ts.isExportDeclaration(up)) return null;
  // (a key of an object names a row, and its text stands in no message)
  if (ts.isPropertyAssignment(up) && up.name === node) return null;
  const words = node.text.match(/[A-Za-z]{2,}/g)?.length ?? 0;
  if (!node.text.includes(" ") || words < (whole ? 2 : 1) || tags.has(node.text)) return null;
  return node.text;
}

/** The module at `url` with the variant's edits, and their count; `null` for one it leaves alone. */
export function rewritten(
  url: string,
  source: string,
  variant: Variant,
  tags: ReadonlySet<string>,
): { readonly source: string; readonly edits: number } | null {
  const at = url.lastIndexOf(BUILT);
  const module = url.slice(at + BUILT.length);
  if (at < 0 || !module.endsWith(".js") || NO_MESSAGES.some((each) => module.startsWith(each)))
    return null;
  const file = ts.createSourceFile(module, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const cuts: Cut[] = [];
  const replace = (node: ts.Node, by: string): void => {
    cuts.push({ from: node.getStart(file), to: node.getEnd(), by });
  };
  const constants = variant === "one-sided" ? comparedConstants(file) : new Set<string>();
  const leftAlone = (node: ts.Node): boolean => {
    const text = ts.isStringLiteralLike(node)
      ? node
      : ts.isTemplateHead(node)
        ? node.parent
        : node.parent.parent;
    return (
      isCompared(text) ||
      (ts.isVariableDeclaration(text.parent) &&
        ts.isIdentifier(text.parent.name) &&
        constants.has(text.parent.name.text))
    );
  };
  if (!NUMBERS.has(url)) NUMBERS.set(url, NUMBERS.size);
  let mark = 0;
  const visitWords = (node: ts.Node): void => {
    if (sentence(node, tags) !== null && !(variant === "one-sided" && leftAlone(node))) {
      const raw = node.getText(file);
      const end = raw.endsWith("${") ? 2 : 1;
      const inner = raw.slice(1, raw.length - end);
      // (an escape's letters are no word)
      const by = inner
        .split(/(\\u\{[^}]*\}|\\u.{4}|\\x..|\\.)/)
        .map((part, index) => (index % 2 === 1 ? part : relettered(part)))
        .join("");
      const text = variant === "marks" ? `${inner}⟦${NUMBERS.get(url)!}.${(mark += 1)}⟧` : by;
      replace(node, `${raw[0]!}${text}${raw.slice(raw.length - end)}`);
    }
    ts.forEachChild(node, visitWords);
  };
  /** A check's record, wherever the core makes one: the object that gives each of these. */
  const visitLabels = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const fields = new Map(node.properties.map((each) => [each.name?.getText(file), each]));
      const target = fields.get("target");
      if (target !== undefined && ["against", "on", "boundary"].every((name) => fields.has(name)))
        replace(
          target,
          `target: ${relabelled(ts.isPropertyAssignment(target) ? target.initializer.getText(file) : "target")}`,
        );
    }
    ts.forEachChild(node, visitLabels);
  };
  /** The analysis's list of what it found, each time it is set. */
  const visitCopies = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.left.getText(file) === "this.diagnostics"
    ) {
      const field = variant === "copied diagnostics" ? "rule" : "obligation";
      const whole = variant === "copied diagnostics" ? "{ ...d }" : "d";
      replace(
        node.right,
        `(${node.right.getText(file)}).map((d) => d.${field} === undefined ? ${whole} : { ...d, ${field}: { ...d.${field} } })`,
      );
      return;
    }
    ts.forEachChild(node, visitCopies);
  };
  switch (variant) {
    case "letters":
    case "marks":
    case "one-sided":
      visitWords(file);
      break;
    case "labels":
      if (module.startsWith("type-inference/core/")) visitLabels(file);
      break;
    case "copied diagnostics":
    case "copied checks":
      if (module === "type-inference/core/answers.js") visitCopies(file);
      break;
  }
  if (cuts.length === 0) return null;
  let made = source;
  for (const { from, to, by } of cuts.sort((a, b) => b.from - a.from))
    made = made.slice(0, from) + by + made.slice(to);
  return { source: made, edits: cuts.length };
}

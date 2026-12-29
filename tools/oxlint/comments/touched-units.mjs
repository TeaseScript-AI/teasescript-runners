// The units a change touches, whose comments IMPLEMENTATION-AND-REVIEW.md "Code that does not mislead" has its builder
// clean up: the smallest function, method, type member, table entry or test that holds a line the change makes, with
// the comment above it and each one inside (docs/LINTING.md, "Comment limits").
//
// A unit is a function (a declaration, an expression or an arrow, taking the statement, declaration or property it is
// the whole value of, as `anchorOf` says), a method, constructor or accessor, a type member (an interface's, a type
// literal's, a class's property, an enum's member), a table entry (an array literal's element or an object literal's
// property that begins its line) or a test (a call to `test`, `it`, `X.test`, `test.X` or `it.X` with a title and a
// later argument that is a function or a name, its callbacks part of it). A unit holds a line when every token of the
// line lies in it, so a one-line callback holds no line and its statement's unit counts.
//
// A changed line is a line of code the change adds. A removal touches the smallest unit that holds the code its hunk
// adds in its place, or, where the hunk adds none, the unit that spans where it was. A line's tokens are compared with
// every name as one token, without `,` and `;`, and a string by its value: an added line equal to a line the change
// removes anywhere, or a hunk whose added lines equal its removed ones, is a move, a rename or the formatter's, and
// touches nothing. The base is compared as the repository's Prettier writes it (`formatted.mjs`), so a change Prettier
// alone makes touches nothing; as committed where Prettier does not format the file, and where the checkout resolves no
// Prettier, when the command says so in one line and such a change can touch a unit. Comment lines touch nothing
// either: an edited comment is read as before, and the cleanup's own edits cannot widen its scope. A comment above a
// unit stands alone on its lines, nothing before or after it.
//
// What it cannot tell: a line that only swaps one name for another (a call to another function included) reads as a
// rename; a line equal to one the change removes elsewhere reads as moved; a hunk that mixes a real edit with the
// formatter's rewrap counts its rewrapped lines as changed; an options object written one property per line counts as
// a table; the code inside a template literal holds no unit;
// a hunk that replaces code in two `.vue` scripts attributes its removal by the script of its first added code line;
// a continued string is compared by its decoded value from its opening line, and a template's blank lines are skipped;
// a callback name in parentheses makes no test; a function in an `<T>` assertion is not its test's or its `return`'s;
// a head Prettier has not formatted counts its own formatting as changed (CI's format check refuses such a head).

import { ts } from "ts-morph";

import { scriptsOf } from "./comments.mjs";

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/u;

/** `node` without the parentheses and type assertions around it. */
function unwrapped(node) {
  let at = node;
  while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isSatisfiesExpression(at))
    at = at.expression;
  return at;
}

/** The node `node` is the whole value of, through the parentheses and type assertions around it. */
function outermost(node) {
  let at = node;
  while (
    (ts.isParenthesizedExpression(at.parent) ||
      ts.isAsExpression(at.parent) ||
      ts.isSatisfiesExpression(at.parent)) &&
    at.parent.expression === at
  )
    at = at.parent;
  return at;
}

/**
 * Whether `node` is a call to a test: `test`, `it`, `X.test` or `test.X`/`it.X`, a title first and a later argument
 * that is a function or a name (a callback's).
 */
function isTest(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  const named =
    (ts.isIdentifier(callee) && (callee.text === "test" || callee.text === "it")) ||
    (ts.isPropertyAccessExpression(callee) &&
      (callee.name.text === "test" ||
        (ts.isIdentifier(callee.expression) &&
          (callee.expression.text === "test" || callee.expression.text === "it"))));
  const [title, ...rest] = node.arguments;
  return (
    named &&
    title !== undefined &&
    (ts.isStringLiteralLike(title) || ts.isTemplateExpression(title)) &&
    rest.some((argument) => FUNCTIONS.has(unwrapped(argument).kind) || ts.isIdentifier(argument))
  );
}

const FUNCTIONS = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
]);
const METHODS = new Set([
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
]);
const MEMBERS = new Set([
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.IndexSignature,
  ts.SyntaxKind.CallSignature,
  ts.SyntaxKind.ConstructSignature,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.EnumMember,
]);
const ENTRIES = new Set([
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.ShorthandPropertyAssignment,
  ts.SyntaxKind.SpreadAssignment,
]);

/** Whether `node` is the right side of a simple assignment, `target = node`. */
const assigned = (node) =>
  ts.isBinaryExpression(node.parent) &&
  node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  node.parent.right === node;

/**
 * The node a function or test stands as, the one rule for what owns it: the statement, declaration or property it is
 * the whole value of, through parentheses, `await`, `as`, `satisfies` and simple assignments (`a.b = () => …`): a
 * variable statement of one declaration (else the declaration), a property's, an expression statement, a `return`
 * or an `export =`; else the node itself.
 */
function anchorOf(node) {
  let at = node;
  for (;;) {
    const parent = at.parent;
    const value = (holder) => holder.expression === at;
    if (
      ((ts.isParenthesizedExpression(parent) ||
        ts.isAwaitExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent)) &&
        value(parent)) ||
      assigned(at)
    )
      at = parent;
    else if (ts.isVariableDeclaration(parent) && parent.initializer === at)
      return parent.parent.declarations.length === 1 && ts.isVariableStatement(parent.parent.parent)
        ? parent.parent.parent
        : parent;
    else if (
      (ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) &&
      parent.initializer === at
    )
      return parent;
    else if (
      (ts.isExpressionStatement(parent) ||
        ts.isExportAssignment(parent) ||
        ts.isReturnStatement(parent)) &&
      value(parent)
    )
      return parent;
    else return at;
  }
}

const short = (text) => {
  const line = text.split(LINE_BREAK)[0].trim();
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
};

/** A declaration's name as written, or undefined. */
const nameOf = (node, source) => node?.name?.getText(source);

/** What a builder reads as the unit `node` (anchored at `anchor`), kind first. */
function unitName(node, anchor, source) {
  if (isTest(node)) {
    const [title] = node.arguments;
    return `test ${JSON.stringify(ts.isStringLiteralLike(title) ? title.text : title.getText(source).slice(1, -1))}`;
  }
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (ts.isGetAccessor(node)) return `getter ${nameOf(node, source)}`;
  if (ts.isSetAccessor(node)) return `setter ${nameOf(node, source)}`;
  if (ts.isMethodDeclaration(node)) return `method ${nameOf(node, source)}`;
  if (FUNCTIONS.has(node.kind)) {
    const declared =
      nameOf(node, source) ??
      nameOf(
        ts.isVariableStatement(anchor) ? anchor.declarationList.declarations[0] : anchor,
        source,
      );
    if (declared !== undefined) return `function ${declared}`;
    for (let at = node; at !== anchor; at = at.parent)
      if (assigned(at)) return `function ${short(at.parent.left.getText(source))}`;
    const call = ts.isCallExpression(node.parent) ? node.parent : undefined;
    return call === undefined
      ? "function"
      : `function passed to ${short(call.expression.getText(source))}`;
  }
  if (MEMBERS.has(node.kind))
    return `member ${nameOf(node, source) ?? short(node.getText(source))}`;
  return `table entry ${nameOf(node, source) ?? `"${short(node.getText(source))}"`}`;
}

/** Whether `node` begins its line: nothing but whitespace stands before it there. */
function beginsLine(node, source, script) {
  const start = node.getStart(source);
  const line = source.getLineAndCharacterOfPosition(start).line;
  return script.slice(source.getLineStarts()[line], start).trim() === "";
}

/**
 * The units of one parsed script: each with its name, its start and end as script positions, and its first and last
 * file line and column (1-based), the scanner's lines, as `commentGroups` gives a comment's.
 */
function scriptUnits(source, script, lineOffset, columnOffset, index) {
  const byAnchor = new Map();
  const elements = new Set();
  for (const nodes = [source]; nodes.length > 0;) {
    const node = nodes.pop();
    nodes.push(...node.getChildren(source).filter((child) => !ts.isJSDoc(child)));
    if (ts.isArrayLiteralExpression(node))
      for (const element of node.elements) elements.add(element);
    const parent = node.parent;
    let anchor;
    if (isTest(node)) anchor = anchorOf(node);
    else if (METHODS.has(node.kind)) anchor = node;
    else if (FUNCTIONS.has(node.kind)) {
      // (a test's callbacks are the test)
      const value = outermost(node);
      if (
        value.parent !== undefined &&
        isTest(value.parent) &&
        value.parent.arguments.includes(value)
      )
        continue;
      anchor = anchorOf(node);
    } else if (MEMBERS.has(node.kind)) anchor = node;
    else if (
      parent !== undefined &&
      (elements.has(node) || (ts.isObjectLiteralExpression(parent) && ENTRIES.has(node.kind))) &&
      beginsLine(node, source, script)
    )
      anchor = node;
    else continue;
    const start = anchor.getStart(source);
    const where = (position) => {
      const { line, character } = source.getLineAndCharacterOfPosition(position);
      return {
        line: line + 1 + lineOffset,
        column: character + 1 + (line === 0 ? columnOffset : 0),
      };
    };
    const first = where(start);
    const last = where(anchor.end);
    // (a function, visited after the entry or member it is the value of, takes its place)
    byAnchor.set(anchor, {
      name: unitName(node, anchor, source),
      script: index,
      start,
      end: anchor.end,
      line: first.line,
      column: first.column,
      endLine: last.line,
      endColumn: last.column,
    });
  }
  return [...byAnchor.values()];
}

/** A token's text for comparison: a name as one token, a string by its value; `,` and `;` none. */
function tokenText(node, source) {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return "$";
  if (ts.isStringLiteral(node)) return JSON.stringify(node.text);
  if (node.kind === ts.SyntaxKind.CommaToken || node.kind === ts.SyntaxKind.SemicolonToken)
    return undefined;
  return node.getText(source);
}

/**
 * `text`'s units and lines (`fileName` says how to parse it): each file line's code as compared (`keys`, without a
 * line that holds none) and where its tokens start and end (`spans`, script positions).
 */
function codeOf(fileName, text) {
  const units = [];
  const keys = new Map();
  const spans = new Map();
  scriptsOf(fileName, text).forEach(({ source, text: script, lineOffset, columnOffset }, index) => {
    units.push(...scriptUnits(source, script, lineOffset, columnOffset, index));
    const tokens = [];
    for (const nodes = [source]; nodes.length > 0;) {
      const node = nodes.pop();
      const children = node.getChildren(source).filter((child) => !ts.isJSDoc(child));
      if (children.length > 0) nodes.push(...children);
      else if (node.kind !== ts.SyntaxKind.EndOfFileToken) tokens.push(node);
    }
    const pieces = new Map();
    for (const token of tokens.sort((a, b) => a.getStart(source) - b.getStart(source))) {
      const piece = tokenText(token, source);
      if (piece === undefined) continue;
      const start = token.getStart(source);
      const first = source.getLineAndCharacterOfPosition(start).line + 1 + lineOffset;
      piece.split(LINE_BREAK).forEach((part, at) => {
        const line = first + at;
        const span = spans.get(line);
        spans.set(line, {
          script: index,
          start: Math.min(span?.start ?? start, start),
          end: Math.max(span?.end ?? token.end, token.end),
        });
        // (a token holds whitespace only where it means something: in a string, a template or a pattern)
        if (part.trim() === "") return;
        if (!pieces.has(line)) pieces.set(line, []);
        pieces.get(line).push(part);
      });
    }
    for (const [line, parts] of pieces) keys.set(line, parts.join(" "));
  });
  return { units, keys, spans };
}

const holds = (unit, span) =>
  span !== undefined &&
  span.script === unit.script &&
  unit.start <= span.start &&
  span.end <= unit.end;

const size = (unit) => unit.end - unit.start;

/**
 * The units each file of a change touches. `files` holds, per path, the head's and the base's text (`null` where
 * absent) and the hunks, each with its added head lines and removed base lines (scanner lines) and `gap`, the head line
 * after which its removed lines stood.
 */
export function touchedUnits(files) {
  const read = new Map();
  for (const { path, head, base } of files)
    read.set(path, {
      head: head === null ? undefined : codeOf(path, head),
      base: base === null ? undefined : codeOf(path, base),
    });
  const count = (counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const added = new Map();
  const removed = new Map();
  /** Each hunk whose added lines are its removed ones, compared as tokens. */
  const same = new Set();
  for (const { path, hunks } of files) {
    const { head, base } = read.get(path);
    for (const hunk of hunks) {
      const now = [...hunk.added].flatMap((line) => head?.keys.get(line) ?? []);
      const was = [...hunk.removed].flatMap((line) => base?.keys.get(line) ?? []);
      if (now.join(" ") === was.join(" ")) same.add(hunk);
      for (const key of now) count(added, key);
      for (const key of was) count(removed, key);
    }
  }
  const touched = new Map();
  for (const { path, hunks } of files) {
    const { head, base } = read.get(path);
    if (head === undefined) continue;
    const units = [...head.units].sort((a, b) => size(b) - size(a));
    const found = new Set();
    const smallest = (span) => units.findLast((unit) => holds(unit, span));
    for (const hunk of hunks) {
      if (same.has(hunk)) continue;
      /** The code the hunk adds, from its first token to its last. */
      let code;
      for (const line of hunk.added) {
        const span = head.spans.get(line);
        const key = head.keys.get(line);
        if (key === undefined) continue;
        if (code === undefined) code = { ...span };
        else if (code.script === span.script)
          [code.start, code.end] = [Math.min(code.start, span.start), Math.max(code.end, span.end)];
        if (removed.has(key)) continue;
        const unit = smallest(span);
        if (unit !== undefined) found.add(unit);
      }
      const gone = [...hunk.removed].some((line) => {
        const key = base?.keys.get(line);
        return key !== undefined && !added.has(key);
      });
      if (!gone) continue;
      const unit =
        code === undefined
          ? units.findLast((one) => one.line <= hunk.gap && one.endLine >= hunk.gap + 1)
          : smallest(code);
      if (unit !== undefined) found.add(unit);
    }
    if (found.size > 0) touched.set(path, [...found]);
  }
  return touched;
}

const before = (one, other) =>
  one.line < other.line || (one.line === other.line && one.column < other.column);

/**
 * Each comment of `comments` (`commentGroups` of the head's `text`) that is above or inside a unit of `units`, with
 * the smallest such unit and where the comment is: `in` it, or `above` it, alone on the line before its first.
 */
export function unitComments(text, comments, units) {
  const lines = text.split(LINE_BREAK);
  /** Whether nothing stands before a comment on its first line or after it on its last. */
  const alone = (comment) => {
    if (lines[comment.line - 1].slice(0, comment.column - 1).trim() !== "") return false;
    if (comment.kind === "line") return true;
    const last = comment.raw.split(LINE_BREAK).at(-1);
    const end = comment.line === comment.endLine ? comment.column - 1 + last.length : last.length;
    return lines[comment.endLine - 1].slice(end).trim() === "";
  };
  const scope = new Map();
  for (const unit of [...units].sort((a, b) => size(b) - size(a)))
    for (const comment of comments) {
      const inside =
        !before(comment, unit) && before(comment, { line: unit.endLine, column: unit.endColumn });
      const above = comment.endLine === unit.line - 1 && alone(comment);
      if (inside || above) scope.set(comment, { unit, where: inside ? "in" : "above" });
    }
  return scope;
}

/** How a message names the unit that brings a comment into scope. */
export const unitLabel = ({ unit, where }) =>
  `${where} ${unit.name} (${unit.line === unit.endLine ? `line ${unit.line}` : `lines ${unit.line}-${unit.endLine}`})`;

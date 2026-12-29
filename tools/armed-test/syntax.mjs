// What the armed test reads off a script's syntax: the reads it can add and the keys it loads.

/** Calls `see(node, parents)` for each syntax node below `node`, itself included. */
export function visit(node, see, parents = []) {
  if (Array.isArray(node)) {
    for (const each of node) visit(each, see, parents);
    return;
  }
  if (node === null || typeof node !== "object") return;
  let inside = parents;
  if (typeof node.kind === "string") {
    see(node, parents);
    inside = [...parents, node];
  }
  for (const [key, value] of Object.entries(node))
    if (!/span$/i.test(key) && value !== null && typeof value === "object")
      visit(value, see, inside);
}

/** The keys written out in the script's `load`s: where a stored value comes from outside. */
export function loadedKeys(programs) {
  const keys = new Set();
  for (const program of programs)
    visit(program, (node) => {
      const parts = node.kind === "loadExpression" ? (node.key?.parts ?? []) : [];
      if (parts.length === 1 && parts[0].kind === "stringText") keys.add(parts[0].value);
    });
  return [...keys];
}

/** The name a statement's target begins with, `null` for one that begins with no name. */
export function rootName(target) {
  let at = target;
  while (at?.object) at = at.object;
  return at?.kind === "identifier" ? at.name : null;
}

/** How many reads are added, from most to least: where the script does not compile with them, the next is tried. */
export const READ_LEVELS = ["view", "read", "names"];
const MOST_READS = 400;
const VIEW = 5;
const LEAVES = new Set(
  ["exit", "end", "goto", "return", "break", "continue"].map((word) => `${word}Statement`),
);
/** A `let` of one of these holds a handle, which a copy would share. */
const HANDLE =
  /^(timer|sayExpression|playMedia|showPermanentButton|showButton|showPopup|showCamera)/;
const NOT_WALKED = new Set([
  "globalStatement",
  "speakerDeclaration",
  "speakerSetterStatement",
  "labelStatement",
]);
/** A path a read may take: names, fields and plain keys, nothing that is called or worked out. */
const PLAIN_PATH = /^[^({"$]*$/;

/**
 * The files with `let PREFIXn = x` before and after their statements, and what each such name reads: `view`, the last
 * variables in view; `read`, the variables and plain paths the statement reads; `names`, its variables alone. After an
 * `add`, also the list's last element. A block of a line's own form alone takes them, so no line changes its meaning.
 */
export function withReads(files, parse, hostNames, level, prefix) {
  const reads = new Map();
  let leftOut = 0;
  const out = files.map(({ path, source }) => {
    const { program } = parse(source);
    const edits = [];
    const textOf = ({ span }) => source.slice(span.start.offset, span.end.offset);
    const globals = [];
    const functions = new Set();
    visit(program, (node) => {
      if (node.kind === "globalStatement") globals.push(node.name.name);
      if (node.kind === "functionDeclaration") functions.add(node.name.name);
    });

    const put = (at, line, texts) => {
      let made = "";
      for (const text of texts) {
        if (reads.size === MOST_READS) {
          leftOut += 1;
          continue;
        }
        const name = `${prefix}${reads.size}`;
        reads.set(name, { path, line, text });
        made += `let ${name} = ${text}\n`;
      }
      if (made !== "") edits.push({ at, made });
    };
    const lineStart = (at) => source.lastIndexOf("\n", at - 1) + 1;
    const beginsLine = ({ span: { start } }) =>
      /^\s*$/.test(source.slice(lineStart(start.offset), start.offset));
    const lineEnd = ({ span: { end } }) => {
      const at = source.indexOf("\n", end.offset);
      return at !== -1 && /^\s*(\/\/.*)?$/.test(source.slice(end.offset, at)) ? at + 1 : null;
    };

    /** What a statement reads itself, not in its blocks, of the variables in `view`. */
    const readBy = (statement, view) => {
      const found = new Set();
      const walk = (node) => {
        if (Array.isArray(node)) {
          if (!isBlock(node)) node.forEach(walk);
          return;
        }
        if (node === null || typeof node !== "object" || node.kind === "block") return;
        if (node.kind === "identifier" && view.includes(node.name)) found.add(node.name);
        if (level === "read" && /^(propertyAccess|index)Expression$/.test(node.kind)) {
          const text = textOf(node);
          if (PLAIN_PATH.test(text) && view.includes(rootName(node))) found.add(text);
        }
        for (const [key, value] of Object.entries(node))
          if (!/span$/i.test(key) && key !== "typeAnnotation") walk(value);
      };
      walk(statement);
      return [...found];
    };
    const added = (statement) => {
      const call = statement.kind === "expressionStatement" ? statement.expression : null;
      if (call?.kind !== "callExpression" || call.callee.property?.name !== "add") return [];
      const receiver = textOf(call.callee.object);
      return PLAIN_PATH.test(receiver) ? [`${receiver}.last`] : [];
    };

    const statementsOf = (statements, outer, topLevel) => {
      const view = [...outer];
      for (const statement of statements) {
        const { kind, span } = statement;
        if (NOT_WALKED.has(kind)) continue;
        if (kind === "functionDeclaration") {
          const shared = topLevel ? view : [...hostNames, ...globals];
          const own = statement.parameters.map((parameter) => parameter.name.name);
          blocksIn(statement, [...new Set([...shared, ...own])]);
          continue;
        }
        const before = level === "view" ? view.slice(-VIEW) : readBy(statement, view);
        if (beginsLine(statement)) put(lineStart(span.start.offset), span.start.line, before);
        const inner = [...view];
        if (kind === "forStatement")
          for (const variable of [statement.variable, statement.valueVariable])
            if (variable) inner.push(variable.name);
        blocksIn(statement, inner);
        const held = kind === "letStatement" && !HANDLE.test(statement.initializer.kind);
        if (held) view.push(statement.name.name);
        const end = lineEnd(statement);
        if (LEAVES.has(kind) || end === null) continue;
        const after = held ? [statement.name.name] : before;
        const read = level === "view" ? view.slice(-VIEW) : after;
        put(end, span.end.line, [...read, ...added(statement)]);
      }
    };
    const blocksIn = (node, view) => {
      for (const [key, value] of Object.entries(node)) {
        if (/span$/i.test(key) || value === null || typeof value !== "object") continue;
        if (isBlock(value)) statementsOf(value, view, false);
        else blocksIn(value, view);
      }
    };
    const names = [...hostNames, ...globals].filter((name) => !functions.has(name));
    statementsOf(program.statements, names, true);

    // (from the end, so that no edit moves another's place; of two at one place the later stands behind)
    let text = source;
    for (const { at, made } of edits.sort((a, b) => a.at - b.at).reverse())
      text = text.slice(0, at) + made + text.slice(at);
    return { path, source: text };
  });
  return { files: out, reads, leftOut };
}
const isBlock = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((each) => /(Statement|Declaration)$/.test(each?.kind ?? ""));

// What each row of the candidate route's syntax table (`DISPOSITIONS`) walks, refuses and calls, for a list of files
// read as one (`FILES`, or each `--file`). The list's top-level functions and constants are one set of names: a name
// two files of the list declare, or one file declares twice, cannot run (exit 2), nor can a list where two files hold
// `DISPOSITIONS`.
// The list is read as one TypeScript program (NodeNext, the import graph resolved, no library), and the claim is for a
// list the repository's build accepts: on a source the compiler rejects (conflicting declarations, an export assignment
// beside a named export) the tool reads the binding the checker recovers and claims nothing. Every lookup takes the
// checker's binding at its use site (`bindingAt`). One that is a top-level declaration of a listed file is followed
// only through a row of `ADMITTED` (the forms the screen's files use), and another form cannot run (exit 2), nor can an
// unresolved name. A binding declared anywhere else is outside the list, by whatever route, unless `bindingAt` names
// its route or form as one it refuses. The tool judges the binding a lookup reaches, not whether a second declaration
// of its name exists that the checker merged with it or dropped: the build rejects conflicting declarations, and a
// listed file's top-level statement of another form than `statementNames` reads cannot run (exit 2).
//
// Usage: node tools/slice-conditions.mjs [--file F]… --rows [--row KIND]…
// Exit: 0 every row printed; 1 a row in a form this mode does not read (printed with its text); 2 a usage, a file that
// cannot be read, a refused list, a list with no `DISPOSITIONS`, or a --row kind it does not hold, which prints nothing.
// Writes nothing; no check runs it.
//
// --rows prints one line per row of `DISPOSITIONS`, in the file's order (only the --row kinds, when given), from this
// tool's parse: `<kind> (line <n>): <form>`, the row's `row` (`refused`, `modelled` or `pass`), then, where it has them,
// `; operands <text>` (a `pass` row's), `; walks <text>` (each `walk(…)` argument, ` | ` between two), `; refuses
// <sentence> at <span>` (each `refuse(…)` and each `{ kind: "refusal", … }` child, ` | ` between two) and `; calls
// <names>` (each function it calls through a plain name, the list's or an imported one, sorted, without `walk`,
// `refuse` and a helper's parameters). A row written as a helper call (`modelled(…)`, `pass(…)`) or as a constant
// (`REFUSED`) is read through the helper's or the constant's definition in the list, with the row's arguments matched
// to its parameters by position (a spread argument is one position) and a parameter's own default where no argument
// stands at its position, not a default inside a binding pattern. Each text is the source's on one line; the mode
// promises the line's parts, not what the screen does with them at run time. No product path, CI check or test oracle
// depends on it; only its own tests read it.
import { readFileSync, realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { ts } from "ts-morph";

const FILES = [
  "src/type-inference/core/slice-syntax.ts",
  "src/type-inference/core/slice-syntax/operand-rules.ts",
  "src/type-inference/core/slice-syntax/union-reads.ts",
];
const fail = (message) => {
  console.error(`slice-conditions: ${message}`);
  process.exit(2);
};

/** A run refused by name (exit 2): a binding or a statement the tool cannot prove. */
export class Refused extends Error {}

/** The refusal at `node`, named by its list entry's path and line. */
function refusal(model, node, why) {
  const source = node.getSourceFile();
  const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  return new Refused(`${model.named.get(source) ?? source.fileName}:${line}: ${why}`);
}

/**
 * The list read as one program, each listed file parsed from exactly the text read for it. `sources` follow the list's order (a repeated entry has its file's one source), and
 * `named` gives each source the path the list first names it by.
 */
function modelOf(files) {
  const options = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: true,
    noEmit: true,
    noLib: true,
    types: [],
  };
  const texts = new Map(files.map(({ file, text }) => [realpathSync(file), text]));
  const host = ts.createCompilerHost(options, true);
  const read = host.getSourceFile.bind(host);
  const parsed = new Map();
  host.getSourceFile = (name, version, ...rest) => {
    if (!texts.has(name)) return read(name, version, ...rest);
    if (!parsed.has(name))
      parsed.set(name, ts.createSourceFile(name, texts.get(name), version, true));
    return parsed.get(name);
  };
  const program = ts.createProgram([...texts.keys()], options, host);
  const sources = files.map(({ file }) => program.getSourceFile(realpathSync(file)));
  const named = new Map();
  sources.forEach((source, at) => named.has(source) || named.set(source, files[at].file));
  return {
    checker: program.getTypeChecker(),
    listed: new Set(sources),
    real: new Set(texts.keys()),
    sources,
    named,
  };
}

/** The symbol an identifier names where it stands: a shorthand property's value, not the property. */
const symbolAt = (model, identifier) =>
  ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier
    ? model.checker.getShorthandAssignmentValueSymbol(identifier.parent)
    : model.checker.getSymbolAtLocation(identifier);

const ambient = (declaration) =>
  (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0;

/** A syntax kind's name, not one of the enum's `First…` or `Last…` aliases, which share a kind's number. */
const kindName = (kind) =>
  Object.entries(ts.SyntaxKind).find(
    ([name, value]) => value === kind && !/^(First|Last)/u.test(name),
  )?.[0] ?? String(kind);

/** Whether a declaration declares a value: not an interface, a type alias or parameter, nor an overload's signature. */
const valueDeclaration = (declaration) =>
  !ts.isInterfaceDeclaration(declaration) &&
  !ts.isTypeAliasDeclaration(declaration) &&
  !ts.isTypeParameterDeclaration(declaration) &&
  !(ts.isFunctionDeclaration(declaration) && !declaration.body && !ambient(declaration));

/** The top-level statement a declaration stands in (a variable's, its statement), or `null` for a nested one. */
function topLevel(declaration) {
  const statement =
    ts.isVariableDeclaration(declaration) && ts.isVariableStatement(declaration.parent.parent)
      ? declaration.parent.parent
      : declaration;
  return ts.isSourceFile(statement.parent) ? statement : null;
}

/** A `const`'s initializer (a `using` or `await using` has none): `arrow` for an arrow function, `value` for any other. */
const constForm = (declaration) =>
  ts.isVariableDeclaration(declaration) &&
  (declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
  declaration.initializer !== undefined
    ? ts.isArrowFunction(declaration.initializer)
      ? "arrow"
      : "value"
    : null;

/** The names a binding pattern binds, each identifier at any depth. */
const leaves = (name) =>
  ts.isIdentifier(name)
    ? [name]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : leaves(element.name),
      );

/** The inner declarations a binding may name (the forms the screen's files use): a variable, a parameter, a pattern's. */
const INNER = [ts.isVariableDeclaration, ts.isParameter, ts.isBindingElement];

/**
 * The admission table: per purpose, the listed declaration forms a binding may reach, own or (for a function) through
 * a named import, and the node a lookup reads there. A form no row holds is refused.
 */
const ADMITTED = {
  call: (declaration, imported) =>
    ts.isFunctionDeclaration(declaration) && declaration.body
      ? declaration
      : !imported && constForm(declaration) === "arrow"
        ? declaration.initializer
        : undefined,
  helper: (declaration, imported) =>
    !imported && constForm(declaration) === "arrow" ? declaration.initializer : undefined,
  constant: (declaration, imported) =>
    !imported && constForm(declaration) === "value" ? declaration.initializer : undefined,
};

/**
 * The checker's binding of `identifier` for `purpose` (`ADMITTED`'s keys): `listed`, an admitted top-level declaration of
 * a listed file; `outside`, a nested binding, an own `declare function` or an outside module's own exported function;
 * else it throws. An import is followed one hop, to a declaration its module's own exports hold.
 */
function bindingAt(model, identifier, purpose) {
  const refused = (why) => refusal(model, identifier, `'${identifier.text}': ${why}`);
  let symbol = symbolAt(model, identifier);
  if (symbol === undefined) throw refused("no declaration binds it");
  let imported = false;
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    if (model.checker.getTypeOnlyAliasDeclaration(symbol) !== undefined)
      throw refused("a type-only binding used as a value");
    const alias = symbol.declarations?.[0];
    if (alias === undefined || !ts.isImportSpecifier(alias))
      throw refused(
        alias !== undefined && ts.isImportClause(alias)
          ? "a default import"
          : alias !== undefined && ts.isNamespaceImport(alias)
            ? "a namespace import as a callee"
            : `an alias the scan does not follow (${alias === undefined ? "none" : kindName(alias.kind)})`,
      );
    if (alias.propertyName !== undefined) throw refused("an aliased import");
    const module = model.checker.getSymbolAtLocation(alias.parent.parent.parent.moduleSpecifier);
    const target = model.checker.getImmediateAliasedSymbol(symbol);
    if (module === undefined || target === undefined || !target.declarations?.length)
      throw refused("its module or name does not resolve to a declaration");
    if (
      (target.flags & ts.SymbolFlags.Alias) !== 0 ||
      module.exports?.get(alias.name.escapedText) !== target
    )
      throw refused("a route through an export list or a re-export");
    symbol = target;
    imported = true;
  }
  const values = (symbol.declarations ?? []).filter(valueDeclaration);
  if (values.length === 0) throw refused("no declaration binds it");
  const [declaration] = values;
  const unadmitted = () =>
    refused(`a declaration form its purpose does not admit (${kindName(declaration.kind)})`);
  if (topLevel(declaration) === null) {
    // (nested in a function, a block or a module body: a lexical binding, or a global another file declares)
    if (imported || !INNER.some((is) => is(declaration))) throw unadmitted();
    return { kind: "outside", symbol };
  }
  const source = declaration.getSourceFile();
  if (!model.listed.has(source) && model.real.has(realpathSync(source.fileName)))
    throw refused("a listed file reached by another path");
  if (!model.listed.has(source)) {
    if (imported && ts.isFunctionDeclaration(declaration) && declaration.body)
      return { kind: "outside", symbol };
    throw unadmitted();
  }
  if (!imported && source !== identifier.getSourceFile()) throw unadmitted();
  if (!imported && ts.isFunctionDeclaration(declaration) && ambient(declaration))
    return { kind: "outside", symbol };
  const node = ADMITTED[purpose](declaration, imported);
  if (node === undefined) throw unadmitted();
  return { kind: "listed", name: declaration.name.text, node, symbol };
}

/**
 * A top-level statement's own value names, for the forms the scan reads: an import, an `interface` or a `type` alias
 * (none), an overload's signature (none: its implementation names it), a `function` with a body or a `declare function`
 * (its name), a `const` of names with initializers (theirs). Any other statement is refused.
 */
function statementNames(model, statement) {
  if (
    ts.isImportDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement)
  )
    return [];
  const exportsDefault = (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Default) !== 0;
  if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && !exportsDefault)
    return statement.body !== undefined || ambient(statement) ? [statement.name.text] : [];
  if (
    ts.isVariableStatement(statement) &&
    !ambient(statement) &&
    statement.declarationList.declarations.every(
      (declaration) => ts.isIdentifier(declaration.name) && constForm(declaration) !== null,
    )
  )
    return statement.declarationList.declarations.map((declaration) => declaration.name.text);
  throw refusal(
    model,
    statement,
    `a top-level statement the scan does not read (${kindName(statement.kind)})`,
  );
}

/**
 * What a list cannot be read as one with: a name two of its entries declare (`statementNames`, which refuses a
 * statement of another form, and a name one file declares twice), or two entries holding `DISPOSITIONS`.
 */
function ambiguities(model) {
  const owners = new Map();
  model.sources.forEach((source, at) => {
    const own = new Set();
    for (const statement of source.statements)
      for (const name of statementNames(model, statement)) {
        if (own.has(name))
          throw refusal(model, statement, `'${name}': a name with two value declarations`);
        own.add(name);
      }
    for (const name of own) owners.set(name, [...(owners.get(name) ?? []), model.entries[at]]);
  });
  const tables = model.sources.flatMap((source, at) =>
    tableOf(source) === undefined ? [] : [model.entries[at]],
  );
  return [
    ...[...owners]
      .filter(([, holders]) => holders.length > 1)
      .map(([name, holders]) => `'${name}' is declared in ${holders.join(" and ")}`),
    ...(tables.length > 1 ? [`DISPOSITIONS is in ${tables.join(" and ")}`] : []),
  ];
}

/** `node` without the parentheses, `as` and `satisfies` around it. */
function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  return node;
}

/** Each node below `node`, itself included, that `is` holds, in source order. */
function nodesIn(node, is) {
  const found = [];
  const visit = (child) => {
    if (is(child)) found.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** A property's name as a key: an identifier's or a literal's text, else the name as written (a computed one). */
const nameOf = (name) =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
    ? name.text
    : name.getText();

/** The value of an object literal's property `name` (a shorthand's name), or undefined. */
function propertyOf(object, name) {
  for (const property of object.properties)
    if (property.name !== undefined && nameOf(property.name) === name) {
      if (ts.isPropertyAssignment(property)) return property.initializer;
      if (ts.isShorthandPropertyAssignment(property)) return property.name;
    }
  return undefined;
}

/** A source text on one line: each line break with the spaces around it one space, every other space as written. */
const oneLine = (node) => node.getText().replace(/\s*\n\s*/gu, " ");

/** The calls in `nodes` bound to the list's function declared as `name` (the walk's `walk` and `refuse`). */
const callsOf = (model, nodes, name) =>
  nodes.flatMap((node) =>
    nodesIn(
      node,
      (child) =>
        ts.isCallExpression(child) &&
        ts.isIdentifier(child.expression) &&
        bindingAt(model, child.expression, "call").name === name,
    ),
  );

/**
 * What a row of `DISPOSITIONS` does, as `--rows` prints it after its kind (the header), or `null` for a row in a form
 * it does not read: an object literal with `row`, a constant holding one, or a call of a list's helper that returns one.
 */
function rowLine(model, initializer) {
  let object = unwrap(initializer);
  // (what the row does, `scanned`: the helper's body, the row's arguments, and each parameter's own default where no
  // argument stands at its position, a spread one position and a default inside a binding pattern not read; a plain
  // parameter bound to its value by its symbol, for the printed text; `formals` every name the parameters bind)
  const bound = new Map();
  let formals = new Set();
  let scanned = null;
  const constant = ts.isIdentifier(object) ? bindingAt(model, object, "constant") : null;
  const call = ts.isCallExpression(object) && ts.isIdentifier(object.expression) ? object : null;
  const helper = call === null ? null : bindingAt(model, call.expression, "helper");
  if (constant?.kind === "listed") object = unwrap(constant.node);
  else if (helper?.kind === "listed") {
    const { node } = helper;
    formals = new Set(
      node.parameters
        .flatMap((parameter) => leaves(parameter.name))
        .map((name) => symbolAt(model, name)),
    );
    node.parameters.forEach((parameter, index) => {
      const value = call.arguments[index] ?? parameter.initializer;
      if (ts.isIdentifier(parameter.name) && value !== undefined)
        bound.set(symbolAt(model, parameter.name), value);
    });
    scanned = [
      node.body,
      ...call.arguments,
      ...node.parameters.slice(call.arguments.length).flatMap((each) => each.initializer ?? []),
    ];
    object = unwrap(
      ts.isBlock(node.body)
        ? (node.body.statements.find(ts.isReturnStatement)?.expression ?? node.body)
        : node.body,
    );
  }
  if (!ts.isObjectLiteralExpression(object)) return null;
  scanned ??= [object];
  const form = propertyOf(object, "row");
  if (form === undefined || !ts.isStringLiteral(unwrap(form))) return null;
  const parts = [unwrap(form).text];
  const boundTo = (node) => (ts.isIdentifier(node) ? bound.get(symbolAt(model, node)) : undefined);
  const textOf = (node) => oneLine(boundTo(node) ?? node);
  const operands = propertyOf(object, "operands");
  if (operands !== undefined) parts.push(`operands ${textOf(operands)}`);
  // (a walk of a call of a bound parameter walks what the row's argument gives: an arrow's body)
  const walked = callsOf(model, scanned, "walk").map(({ arguments: [children] }) => {
    if (children === undefined) return "";
    const value = ts.isCallExpression(children) ? boundTo(children.expression) : undefined;
    if (value === undefined) return oneLine(children);
    return ts.isArrowFunction(value) ? oneLine(value.body) : oneLine(value);
  });
  if (walked.length > 0) parts.push(`walks ${walked.join(" | ")}`);
  const refusals = [
    ...callsOf(model, scanned, "refuse").map(
      ({ arguments: [span, what] }) =>
        `${what === undefined ? "?" : oneLine(what)} at ${span === undefined ? "?" : oneLine(span)}`,
    ),
    ...scanned
      .flatMap((node) => nodesIn(node, ts.isObjectLiteralExpression))
      .filter((child) => {
        const kind = propertyOf(child, "kind");
        return kind !== undefined && ts.isStringLiteral(kind) && kind.text === "refusal";
      })
      .map((child) => {
        const [what, span] = [propertyOf(child, "what"), propertyOf(child, "span")];
        return `${what === undefined ? "?" : oneLine(what)} at ${span === undefined ? "?" : oneLine(span)}`;
      }),
  ];
  if (refusals.length > 0) parts.push(`refuses ${refusals.join(" | ")}`);
  const called = new Set(
    scanned
      .flatMap((node) =>
        nodesIn(node, (child) => ts.isCallExpression(child) && ts.isIdentifier(child.expression)),
      )
      .map((each) => each.expression)
      .filter((callee) => {
        const { name, symbol } = bindingAt(model, callee, "call");
        return name !== "walk" && name !== "refuse" && !formals.has(symbol);
      })
      .map((callee) => callee.text),
  );
  if (called.size > 0) parts.push(`calls ${[...called].sort().join(", ")}`);
  return parts.join("; ");
}

/** A file's first `DISPOSITIONS` object's declaration, or undefined. */
const tableOf = (source) =>
  nodesIn(
    source,
    (node) =>
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "DISPOSITIONS" &&
      node.initializer !== undefined &&
      ts.isObjectLiteralExpression(unwrap(node.initializer)),
  ).at(0);

/**
 * The `--rows` table of the list (`modelOf`): one line per row of `DISPOSITIONS` (only `kinds`' when given), and
 * whether every row was read; `null` when no file holds a `DISPOSITIONS` object.
 */
export function rowsTable(model, kinds = []) {
  const table = model.sources.map(tableOf).find((found) => found !== undefined);
  if (table === undefined) return null;
  const source = table.getSourceFile();
  const lines = [];
  const missing = new Set(kinds);
  let read = true;
  for (const row of unwrap(table.initializer).properties) {
    const kind = row.name === undefined ? oneLine(row) : nameOf(row.name);
    if (kinds.length > 0 && !kinds.includes(kind)) continue;
    missing.delete(kind);
    const at = `${kind} (line ${source.getLineAndCharacterOfPosition(row.getStart()).line + 1})`;
    const line = ts.isPropertyAssignment(row) ? rowLine(model, row.initializer) : null;
    if (line === null) read = false;
    lines.push(
      line === null ? `${at}: a form --rows does not read: ${oneLine(row)}` : `${at}: ${line}`,
    );
  }
  return { lines, read, missing: [...missing] };
}

/** `rowsTable` of the list `files`, each `{ file, text }`, read as one; a `Refused` where it cannot be. */
export function listTable(files, kinds = []) {
  const model = { ...modelOf(files), entries: files.map(({ file }) => file) };
  const ambiguous = ambiguities(model);
  if (ambiguous.length > 0) throw new Refused(ambiguous.join("; "));
  return rowsTable(model, kinds);
}

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        file: { type: "string", multiple: true, default: FILES },
        rows: { type: "boolean", default: false },
        row: { type: "string", multiple: true, default: [] },
      },
    }));
  } catch (error) {
    fail(String(error.message));
  }
  if (!values.rows) fail("--rows is the one mode: give it");
  let files;
  try {
    files = values.file.map((file) => ({ file, text: readFileSync(file, "utf8") }));
  } catch (error) {
    fail(String(error.message));
  }
  // (each refusal of the list is found before anything is printed: a refused run prints nothing)
  let table;
  try {
    table = listTable(files, values.row);
  } catch (error) {
    if (error instanceof Refused) fail(`the files cannot be read as one: ${error.message}`);
    throw error;
  }
  const named = values.file.join(", ");
  if (table === null) fail(`${named} holds no DISPOSITIONS object`);
  if (table.missing.length > 0) fail(`no row ${table.missing.join(", ")} in ${named}`);
  for (const line of table.lines) console.log(line);
  // (an exit status set, not `process.exit`: that would cut a long table short in a pipe that has not drained)
  process.exitCode = table.read ? 0 : 1;
}

if (import.meta.main) main();

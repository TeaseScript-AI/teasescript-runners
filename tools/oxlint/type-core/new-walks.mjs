/**
 * long-comment -- the tool's contract: its two forms, what counts as a walk and what it cannot see (#7640)
 * Lists the walks over the program in `src/type-inference/`, so that a reader sees where a change works out again what
 * stands (#7640). Run it in a checkout of the head:
 *
 *   node tools/oxlint/type-core/new-walks.mjs --base REV   each walk the change adds against REV (its merge base),
 *                                                          beside the walks over the same structure that stand
 *   node tools/oxlint/type-core/new-walks.mjs              every walk, by structure and module: where one structure
 *                                                          is walked from many places
 *
 * A walk is an iteration the TypeScript checker resolves: `for … of` and `for … in`, a spread, `yield*`, an index loop
 * (`xs[i]` with `i` its `for`'s own variable), `Array.from`, `Object.keys`/`values`/`entries`, `new Set`/`new Map` of
 * a list, the walking methods of a list, set or map (`ITERATING`), and the functions of `core/charged-iteration.ts`
 * whose parameter `items` or `sources` takes it. Its structure is read from the walked value: first the index member it
 * comes from where `MEMBERS` names it, then its elements' declared type (`TYPES`; a view's, `.entries()` and the like,
 * is its collection's, and a collection of collections' is its inner one's), then the declaring type of the member it
 * comes from (`MEMBER_TYPES`); a collection of the program's index classes (`INDEX_CLASSES`) that no row names is
 * listed as `index without a row`. The value is followed back through parentheses, `!`, `as`, `.get`, the views, the
 * charging functions, the left side of `??` and `||`, and up to four `const`s it was assigned to. A walk is new where
 * its walked value starts on a line the change adds (`git diff BASE`, untracked files whole); each is named by its
 * functions, with, for a private one, the nearest public functions of its file that call it or hand it to a call. Not
 * seen: a walk by hand (`while`, a work list filled one item at a time), a reflective walk over `unknown`, a list of a
 * type no row names handed to a helper that walks it, and a caller in another file or through a value. A walk is no
 * fault: the list shows where to look, and a reader says which items matter and why. Exit status: 0, or 2 when it
 * cannot run.
 */
import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

const SCOPE = "src/type-inference/";
const AST = "src/ast.ts";
const MODEL = "src/type-inference/core/flow-graph/model.ts";
const GRAPH = "src/type-inference/graph.ts";
const CALL_SITE = "src/type-inference/core/invocations/call-site.ts";
const ARRIVALS = "src/type-inference/core/invocations/arrivals.ts";
const DEFINITIONS = "src/type-inference/core/definitions.ts";
const PROGRAM = "src/type-inference/core/program.ts";
const INPUT = "src/type-inference/core/region/input.ts";
const CHARGED = "src/type-inference/core/charged-iteration.ts";

/** The structures, in the order the output gives them. */
const STRUCTURES = [
  "syntax",
  "flow graph",
  "writes",
  "calls",
  "bindings",
  "occurrences",
  "constraint graph",
  "index without a row",
];

/** The structure of a walked value's elements, by the file that declares their type; `*` for every type there. */
const TYPES = new Map([
  [AST, { "*": "syntax" }],
  [MODEL, { "*": "flow graph", CallSite: "calls" }],
  [
    GRAPH,
    {
      Constraint: "constraint graph",
      Origin: "constraint graph",
      Place: "constraint graph",
      FunctionSignature: "constraint graph",
    },
  ],
  [CALL_SITE, { CallSite: "calls", CallBinding: "bindings" }],
  [ARRIVALS, { Arrival: "calls", Bound: "bindings" }],
  [DEFINITIONS, { Definition: "writes" }],
]);

/** The classes whose members are the program's indexes, by file. */
const INDEX_CLASSES = new Map([
  [PROGRAM, "CoreProgram"],
  [INPUT, "AnalysisInput"],
  [ARRIVALS, "Arrivals"],
  [CALL_SITE, "CallSite"],
]);

/** The index members whose elements' type says nothing (a place, a site), by name; `null`: not the program's. */
const MEMBERS = new Map([
  ["writes", "writes"],
  ["writersOf", "writes"],
  ["addStores", "writes"],
  ["fieldStores", "writes"],
  ["parameterDefaults", "writes"],
  ["callSites", "calls"],
  ["resultPlaces", "calls"],
  ["actuals", "bindings"],
  ["occurrenceOf", "occurrences"],
  ["occNode", "occurrences"],
  ["constraints", "constraint graph"],
  ["places", "constraint graph"],
  ["ownPlaces", "constraint graph"],
  ["projOf", "constraint graph"],
  ["placeBySite", "constraint graph"],
  ["hasOf", "constraint graph"],
  ["opOf", "constraint graph"],
  ["speakerPlaces", "constraint graph"],
  ["cellOwner", "constraint graph"],
  ["consumersOf", "constraint graph"],
  ["ownable", "constraint graph"],
  ["prefixes", "constraint graph"],
  ["files", "syntax"],
  ["namedForms", "syntax"],
  ["deep", "syntax"],
  ["globals", null],
  ["builtins", null],
]);

/** A member's structure by the type that declares it: any type of the file, or those named. */
const MEMBER_TYPES = new Map([
  [AST, { owners: null, structure: "syntax" }],
  [MODEL, { owners: null, structure: "flow graph" }],
  [GRAPH, { owners: new Set(["ConstraintGraph"]), structure: "constraint graph" }],
  [DEFINITIONS, { owners: new Set(["DefinitionIndex", "DefinitionLists"]), structure: "writes" }],
]);

/** The methods that walk the list, set or map they are called on. */
const ITERATING = new Set([
  "forEach",
  "map",
  "flatMap",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "reduce",
  "reduceRight",
  "includes",
  "indexOf",
  "lastIndexOf",
  "join",
  "sort",
  "toSorted",
  "toReversed",
  "reverse",
  "slice",
  "concat",
  "flat",
]);
const VIEWS = new Set(["values", "keys", "entries"]);
const COLLECTIONS = new Set([
  "Array",
  "ReadonlyArray",
  "Set",
  "ReadonlySet",
  "Map",
  "ReadonlyMap",
  "Iterable",
  "Iterator",
  "IterableIterator",
  "IteratorObject",
  "ArrayIterator",
  "MapIterator",
  "SetIterator",
  "Generator",
]);
/** How far a `const` is followed back to the value it was assigned. */
const ALIAS_DEPTH = 4;

/**
 * Every walk over a structure in `files` (paths from `root`) of `program`, in file and line order:
 * `{ file, line, fn, private, form, structure, what }`, where `fn` names its functions outermost first, `private`
 * whether the outermost one is private to its file, and `what` the elements' type or the member the value comes from.
 */
export function walksOf(program, root, files) {
  const checker = program.getTypeChecker();
  const pathOf = (node) => relative(root, node.getSourceFile().fileName).split(sep).join("/");

  const declarationOf = (node) => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations?.[0];
  };
  const ownerOf = (declaration) => {
    const parent = declaration?.parent;
    return parent !== undefined &&
      (ts.isClassLike(parent) || ts.isInterfaceDeclaration(parent)) &&
      parent.name !== undefined
      ? parent.name.text
      : null;
  };

  const isCollection = (type) =>
    (type.isUnion() ? type.types : [type]).some(
      (part) =>
        checker.isArrayType(part) ||
        checker.isTupleType(part) ||
        COLLECTIONS.has(part.getSymbol()?.name ?? ""),
    );

  /** A type's structure where its file's row names it, through unions and intersections. */
  const typeStructure = (type) => {
    const pending = [type];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const symbol of [next.aliasSymbol, next.getSymbol()]) {
        const declaration = symbol?.declarations?.[0];
        if (declaration === undefined) continue;
        const row = TYPES.get(pathOf(declaration));
        const structure = row?.[symbol.name] ?? row?.["*"];
        if (structure !== undefined) return { structure, what: symbol.name };
      }
      if (next.isUnion() || next.isIntersection()) pending.push(...next.types);
    }
    return null;
  };

  /** The structure of a walked value's elements: a map's values before its keys, a collection's inner elements. */
  const elementStructure = (type, depth = 0) => {
    for (const part of type.isUnion() ? type.types : [type]) {
      if (!isCollection(part)) continue;
      const elements = checker.getTypeArguments(part) ?? [];
      const ordered =
        elements.length === 2 && /Map/u.test(part.getSymbol()?.name ?? "")
          ? [elements[1], elements[0]]
          : elements;
      for (const element of ordered) {
        const found = typeStructure(element) ?? (depth === 0 ? elementStructure(element, 1) : null);
        if (found !== null) return found;
      }
    }
    return null;
  };

  /** The argument a call of a charging function walks, or `undefined`. */
  const chargedItems = (call) => {
    const callee = ts.isPropertyAccessExpression(call.expression)
      ? call.expression.name
      : call.expression;
    const declaration = declarationOf(callee);
    if (
      declaration === undefined ||
      !ts.isFunctionDeclaration(declaration) ||
      pathOf(declaration) !== CHARGED
    )
      return undefined;
    const at = declaration.parameters.findIndex(
      (parameter) =>
        ts.isIdentifier(parameter.name) &&
        (parameter.name.text === "items" || parameter.name.text === "sources"),
    );
    return at < 0 ? undefined : call.arguments[at];
  };

  /**
   * The expression a walked value is read from, past its wrappers and its `const`s; with `lookups`, also past `.get`
   * and the left side of `??` and `||`, which change the type a collection's elements are read from.
   */
  const source = (expression, lookups = true) => {
    let at = expression;
    for (let aliases = 0; ;) {
      if (
        ts.isParenthesizedExpression(at) ||
        ts.isNonNullExpression(at) ||
        ts.isAsExpression(at) ||
        ts.isSatisfiesExpression(at)
      )
        at = at.expression;
      else if (
        lookups &&
        ts.isBinaryExpression(at) &&
        (at.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
          at.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      )
        at = at.left;
      else if (
        ts.isCallExpression(at) &&
        ts.isPropertyAccessExpression(at.expression) &&
        (VIEWS.has(at.expression.name.text) || (lookups && at.expression.name.text === "get"))
      )
        at = at.expression.expression;
      else if (ts.isCallExpression(at) && chargedItems(at) !== undefined) at = chargedItems(at);
      else if (ts.isIdentifier(at) && aliases < ALIAS_DEPTH) {
        const declaration = declarationOf(at);
        if (
          declaration === undefined ||
          !ts.isVariableDeclaration(declaration) ||
          declaration.initializer === undefined ||
          !(declaration.parent.flags & ts.NodeFlags.Const)
        )
          return at;
        at = declaration.initializer;
        aliases += 1;
      } else return at;
    }
  };

  /** The member a walked value is read from: `{ owner, member, file }`, or `null`. */
  const memberOf = (expression) => {
    const at = source(expression);
    const name = ts.isPropertyAccessExpression(at)
      ? at.name
      : ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)
        ? at.expression.name
        : undefined;
    const declaration = name === undefined ? undefined : declarationOf(name);
    if (declaration === undefined) return null;
    return { owner: ownerOf(declaration), member: name.text, file: pathOf(declaration) };
  };

  const classify = (walked) => {
    const member = memberOf(walked);
    const named = member === null ? "" : `${member.owner ?? "{}"}.${member.member}`;
    const index = member !== null && INDEX_CLASSES.get(member.file) === member.owner;
    if (index && MEMBERS.has(member.member)) {
      const structure = MEMBERS.get(member.member);
      return structure === null ? null : { structure, what: named };
    }
    const type = checker.getTypeAtLocation(walked);
    const elements =
      elementStructure(checker.getTypeAtLocation(source(walked, false))) ?? elementStructure(type);
    if (elements !== null)
      return elements.what === "__type" && member !== null
        ? { ...elements, what: named }
        : elements;
    const row = member === null ? undefined : MEMBER_TYPES.get(member.file);
    if (row !== undefined && (row.owners === null || row.owners.has(member.owner)))
      return { structure: row.structure, what: named };
    if (index && isCollection(type)) return { structure: "index without a row", what: named };
    return null;
  };

  const walks = [];
  for (const file of files) {
    const sourceFile = program.getSourceFile(resolve(root, file));
    if (sourceFile === undefined) continue;
    const add = (node, walked, form) => {
      const found = classify(walked);
      if (found === null) return;
      const { names, outermost } = functionsAround(node);
      walks.push({
        file,
        line: sourceFile.getLineAndCharacterOfPosition(walked.getStart(sourceFile)).line + 1,
        fn: names.length === 0 ? "(module)" : names.join("/"),
        private: outermost !== null && privateUnit(checker, outermost),
        node,
        form,
        ...found,
      });
    };
    const visit = (node) => {
      if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
        const walked = node.expression;
        if (!(ts.isCallExpression(walked) && chargedItems(walked) !== undefined))
          add(node, walked, ts.isForOfStatement(node) ? "for-of" : "for-in");
      } else if (ts.isSpreadElement(node)) add(node, node.expression, "spread");
      else if (ts.isCallExpression(node)) {
        const items = chargedItems(node);
        if (items !== undefined) add(node, items, `${nameOf(callee(node))}()`);
        else if (ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.text;
          const receiver = node.expression.expression;
          const global = ts.isIdentifier(receiver) ? receiver.text : "";
          if (ITERATING.has(method) && isCollection(checker.getTypeAtLocation(receiver)))
            add(node, receiver, `.${method}()`);
          else if (
            ((global === "Array" && method === "from") ||
              (global === "Object" && VIEWS.has(method))) &&
            node.arguments.length > 0
          )
            add(node, node.arguments[0], `${global}.${method}()`);
        }
      } else if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        (node.expression.text === "Set" || node.expression.text === "Map") &&
        (node.arguments?.length ?? 0) > 0
      )
        add(node, node.arguments[0], `new ${node.expression.text}()`);
      else if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.argumentExpression)) {
        const declaration = declarationOf(node.argumentExpression);
        const list = declaration?.parent;
        if (
          declaration !== undefined &&
          ts.isVariableDeclaration(declaration) &&
          ts.isVariableDeclarationList(list) &&
          ts.isForStatement(list.parent) &&
          list.parent.initializer === list
        )
          add(node, node.expression, "index loop");
      } else if (ts.isYieldExpression(node) && node.asteriskToken && node.expression)
        add(node, node.expression, "yield*");
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return walks;
}

const callee = (call) =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;

const nameOf = (name) =>
  name === undefined
    ? "(anonymous)"
    : ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)
      ? name.text
      : name.getText();

const className = (declaration) => declaration.name?.text ?? "(class)";

/**
 * The function `node` declares, as `{ name, nameNode }`: a function, a class member (`Class.member`, a field's
 * initializer included) or an object's method, or a function a variable or a property holds; `null` otherwise.
 */
function namedUnit(node) {
  if (ts.isFunctionDeclaration(node))
    return node.name === undefined ? null : { name: node.name.text, nameNode: node.name };
  if (ts.isConstructorDeclaration(node))
    return { name: `${className(node.parent)}.constructor`, nameNode: undefined };
  if (
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessor(node) ||
    ts.isSetAccessor(node) ||
    (ts.isPropertyDeclaration(node) && ts.isClassLike(node.parent))
  )
    return {
      name: ts.isClassLike(node.parent)
        ? `${className(node.parent)}.${nameOf(node.name)}`
        : nameOf(node.name),
      nameNode: node.name,
    };
  if (
    (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) &&
    node.initializer !== undefined &&
    (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) &&
    !ts.isBindingPattern(node.name)
  )
    return { name: nameOf(node.name), nameNode: node.name };
  return null;
}

/** The named functions around `node`, outermost first, and the outermost one's declaration. */
function functionsAround(node) {
  const names = [];
  let outermost = null;
  for (let at = node.parent; at !== undefined; at = at.parent) {
    const unit = namedUnit(at);
    if (unit === null) continue;
    names.unshift(unit.name);
    outermost = at;
  }
  return { names, outermost };
}

const exportedSymbols = new WeakMap();

/**
 * Whether an outermost function is private to its file: a member with a `#` name or `private`, or a function of the
 * module that none of its exports names; an object's method counts as public.
 */
function privateUnit(checker, unit) {
  if (ts.isClassElement(unit))
    return (
      (unit.name !== undefined && ts.isPrivateIdentifier(unit.name)) ||
      (ts.getCombinedModifierFlags(unit) & ts.ModifierFlags.Private) !== 0
    );
  if (!ts.isFunctionDeclaration(unit) && !ts.isVariableDeclaration(unit)) return false;
  const sourceFile = unit.getSourceFile();
  if (!exportedSymbols.has(sourceFile)) {
    const module = checker.getSymbolAtLocation(sourceFile);
    const exports = module === undefined ? [] : checker.getExportsOfModule(module);
    exportedSymbols.set(
      sourceFile,
      new Set(
        exports.map((symbol) =>
          symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol,
        ),
      ),
    );
  }
  const symbol = checker.getSymbolAtLocation(unit.name);
  return symbol === undefined || !exportedSymbols.get(sourceFile).has(symbol);
}

/** Whether a reference to a function calls it or hands it to a call: the callee, or an argument. */
function callsOrHands(reference) {
  const value =
    ts.isPropertyAccessExpression(reference.parent) && reference.parent.name === reference
      ? reference.parent
      : reference;
  const user = value.parent;
  return (
    (ts.isCallExpression(user) || ts.isNewExpression(user)) &&
    (user.expression === value || (user.arguments ?? []).includes(value))
  );
}

/**
 * The nearest public functions of its file that reach a private walk's outermost function: each private function on
 * the way is followed to the functions that call it or hand it to a call, until a public one.
 */
function reachedFrom(program, walk) {
  const checker = program.getTypeChecker();
  const sourceFile = walk.node.getSourceFile();
  const outermostOf = (node) => functionsAround(node).outermost;
  const names = [];
  const seen = new Set();
  const start = outermostOf(walk.node);
  const pending = start === null ? [] : [start];
  for (let unit = pending.pop(); unit !== undefined; unit = pending.pop()) {
    if (seen.has(unit)) continue;
    seen.add(unit);
    const { name, nameNode } = namedUnit(unit);
    if (unit !== start && !privateUnit(checker, unit)) {
      if (!names.includes(name)) names.push(name);
      continue;
    }
    const symbol = nameNode === undefined ? undefined : checker.getSymbolAtLocation(nameNode);
    if (symbol === undefined) continue;
    const visit = (node) => {
      if (
        (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) &&
        node !== nameNode &&
        node.text === nameNode.text &&
        checker.getSymbolAtLocation(node) === symbol &&
        callsOrHands(node)
      ) {
        const caller = outermostOf(node);
        if (caller !== null) pending.push(caller);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return names;
}

/** The lines of each file the working tree adds against `base`: untracked files whole (`null`). */
function addedLines(root, base) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const added = new Map();
  let file = null;
  for (const line of git(
    "diff",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    base,
    "--",
    SCOPE,
  ).split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line === "+++ /dev/null" ? null : line.slice(6);
      if (file !== null && !added.has(file)) added.set(file, new Set());
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (hunk === null || file === null) continue;
    const first = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let at = first; at < first + count; at += 1) added.get(file).add(at);
  }
  for (const untracked of git("ls-files", "--others", "--exclude-standard", "--", SCOPE).split(
    "\n",
  ))
    if (untracked !== "") added.set(untracked, null);
  return added;
}

/** Whether `walk` starts on a line `added` holds. */
const isNew = (added, walk) => {
  if (!added.has(walk.file)) return false;
  const lines = added.get(walk.file);
  return lines === null || lines.has(walk.line);
};

const short = (file) => file.slice(SCOPE.length);

/** One line per file: its walks' functions, each once, with how many walks it makes where more than one. */
function byFile(walks, indent) {
  const files = new Map();
  for (const walk of walks) {
    if (!files.has(walk.file)) files.set(walk.file, new Map());
    const functions = files.get(walk.file);
    functions.set(walk.fn, (functions.get(walk.fn) ?? 0) + 1);
  }
  return [...files]
    .sort(([a, fa], [b, fb]) => count(fb) - count(fa) || a.localeCompare(b))
    .map(
      ([file, functions]) =>
        `${indent}${short(file)}: ${[...functions].map(([fn, n]) => (n > 1 ? `${fn} (${n})` : fn)).join(", ")}`,
    );
}
const count = (functions) => [...functions.values()].reduce((sum, n) => sum + n, 0);

/** The list for a change: each new walk by structure, numbered, then the walks over its structure that stand. */
export function newWalksList(program, walks, added, base) {
  const fresh = walks.filter((walk) => isNew(added, walk));
  const lines = [
    `new-walks: ${fresh.length} walk${fresh.length === 1 ? "" : "s"} the change adds over the program in ${SCOPE} against ${base}; ${walks.length - fresh.length} stand.`,
  ];
  let item = 0;
  for (const structure of STRUCTURES) {
    const mine = fresh.filter((walk) => walk.structure === structure);
    if (mine.length === 0) continue;
    const standing = walks.filter((walk) => walk.structure === structure && !isNew(added, walk));
    lines.push("", `${structure}: ${mine.length} new, ${standing.length} standing`);
    for (const walk of mine) {
      item += 1;
      const from = walk.private ? reachedFrom(program, walk) : [];
      const reached = from.length === 0 ? "" : `, from ${from.join(", ")}`;
      lines.push(
        `  ${item}. ${short(walk.file)}:${walk.line} ${walk.fn}${reached}: ${walk.form} over ${walk.what}`,
      );
    }
    const whats = new Set(mine.map((walk) => walk.what));
    const same = standing.filter((walk) => whats.has(walk.what));
    const rest = standing.filter((walk) => !whats.has(walk.what));
    if (same.length > 0)
      lines.push(`  standing over ${[...whats].join(", ")}:`, ...byFile(same, "    "));
    if (rest.length > 0)
      lines.push(`  standing over the rest of ${structure}:`, ...byFile(rest, "    "));
  }
  return lines.join("\n");
}

/** The map of the whole tree: per structure, its walks by module, the most walked first. */
function walksMap(walks, fileCount) {
  const lines = [
    `new-walks: ${walks.length} walks over the program in ${fileCount} files of ${SCOPE}, by structure.`,
  ];
  for (const structure of STRUCTURES) {
    const mine = walks.filter((walk) => walk.structure === structure);
    if (mine.length === 0) continue;
    const modules = new Set(mine.map((walk) => walk.file));
    lines.push(
      "",
      `${structure}: ${mine.length} walks in ${modules.size} modules`,
      ...byFile(mine, "  "),
    );
  }
  return lines.join("\n");
}

/** The TypeScript program of the files under `src/type-inference/` at `root`, with what they import. */
function programAt(root) {
  const files = globSync(`${SCOPE}**/*.ts`, { cwd: root })
    .map((file) => file.split(sep).join("/"))
    .sort();
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  for (const file of files) project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return { program: project.getProgram().compilerObject, files };
}

function main(args) {
  const usage = "usage: node tools/oxlint/type-core/new-walks.mjs [--base REV]";
  if (!(args.length === 0 || (args.length === 2 && args[0] === "--base"))) {
    console.error(usage);
    return 2;
  }
  let root;
  try {
    root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch {
    console.error("new-walks: run it in a checkout of the head.");
    return 2;
  }
  let base = null;
  if (args.length === 2)
    try {
      base = execFileSync("git", ["rev-parse", "--verify", "--quiet", `${args[1]}^{commit}`], {
        cwd: root,
        encoding: "utf8",
      }).trim();
    } catch {
      console.error(`new-walks: no commit ${args[1]}.`);
      return 2;
    }
  const { program, files } = programAt(root);
  const walks = walksOf(program, root, files);
  console.log(
    base === null
      ? walksMap(walks, files.length)
      : newWalksList(program, walks, addedLines(root, base), base.slice(0, 10)),
  );
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

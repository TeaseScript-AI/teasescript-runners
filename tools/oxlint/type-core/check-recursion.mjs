import { globSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { refuseRunAlone } from "./run-alone.mjs";

refuseRunAlone(import.meta, "recursion");

/**
 * Refuses, in the type core and the generator, a function that may call itself unless a `// DEPTH:` line directly above
 * it names what bounds its depth: each level may hold a native frame, and an author's source can make a walk deep enough
 * to exhaust the host's stack (`TSC007`). What counts as a call, and what it cannot see: `docs/LINTING.md`, "Recursion".
 */
const FOLDERS = [
  "src/type-inference/core",
  "src/type-inference/checker",
  "src/compiler/javascript",
];

const LIMITS_FILE = "docs/RESOURCE-LIMITS.md";

/** The trampolines a generator's call may be handed to without nesting a frame: each drives it from a loop. */
const HANDOFFS = new Set(["src/compile-continuation.ts:compileChild"]);

const core = (file, names) => names.map((name) => `src/${file}:${name}`);

/** Recursion with no bound found on `main`, filed in #3074: the list only shrinks. */
const FILED = new Set(
  core("type-inference/core/narrowing/routes.ts", ["NarrowingRoutes.#killLayer"]),
);

/** The checker's configured scope, so a fixture can run through it as `checkRecursion` does. */
export const CONFIGURED = Object.freeze({ folders: FOLDERS, handoffs: HANDOFFS, filed: FILED });

/** The diagnostics of the type core and the generator of the repository at `root`. */
export function checkRecursion(root) {
  const files = globSync(
    FOLDERS.map((folder) => `${folder}/**/*.ts`),
    { cwd: root },
  )
    .map((file) => file.split(sep).join("/"))
    .sort();
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  for (const file of files) project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return recursionDiagnostics(project.getProgram().compilerObject, root, {
    files,
    handoffs: HANDOFFS,
    filed: FILED,
    limits: limitIds(readFileSync(resolve(root, LIMITS_FILE), "utf8")),
    filedAt: "tools/oxlint/type-core/check-recursion.mjs",
  });
}

/** The limit ids `docs/RESOURCE-LIMITS.md`'s table rows begin with. */
export function limitIds(text) {
  return new Set(
    [...text.matchAll(/^\| `([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)` \|/gm)].map((match) => match[1]),
  );
}

/**
 * @param {ts.Program} program
 * @param {string} root
 * @param {{ files: readonly string[], handoffs: ReadonlySet<string>, filed: ReadonlySet<string>,
 *   limits: ReadonlySet<string>, filedAt: string }} rules
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function recursionDiagnostics(program, root, rules) {
  const checker = program.getTypeChecker();
  const fileOf = (node) => relative(root, node.getSourceFile().fileName).split(sep).join("/");
  const lineOf = (node) => {
    const sourceFile = node.getSourceFile();
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  };
  const diagnostics = [];
  const report = (node, message) => {
    const sourceFile = node.getSourceFile();
    const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    diagnostics.push({
      fileName: fileOf(node),
      line: location.line + 1,
      column: location.character + 1,
      message,
    });
  };

  const isFunction = (node) => ts.isFunctionLike(node) && node.body !== undefined;
  /** A function with a body, or a class, whose construction runs its instance fields' initializers and constructor. */
  const isUnit = (node) => isFunction(node) || ts.isClassLike(node);
  const isStatic = (node) =>
    (node.modifiers ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
  const within = (outer, node) =>
    outer !== undefined && outer.pos <= node.pos && node.end <= outer.end;
  /**
   * The unit a node runs in: its function, or its class for a constructor or an instance field's initializer. A
   * method's computed name runs where its class or object is defined, not in the method.
   */
  const enclosing = (node) => {
    for (let from = node, at = node.parent; at !== undefined; from = at, at = at.parent) {
      if (isFunction(at) && !(at.name !== undefined && from === at.name)) return at;
      if (
        ts.isClassLike(at) &&
        (ts.isConstructorDeclaration(from) ||
          (ts.isPropertyDeclaration(from) && !isStatic(from) && within(from.initializer, node)))
      )
        return at;
    }
    return undefined;
  };
  const rootOf = (unit) => {
    let outer = unit;
    for (let at = enclosing(unit); at !== undefined; at = enclosing(at)) outer = at;
    return outer;
  };
  const wrapper = (node) =>
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node);
  /** An expression without the parentheses and type assertions around it. */
  const bare = (node) => {
    let at = node;
    while (wrapper(at)) at = at.expression;
    return at;
  };
  /** The outermost of the parentheses and type assertions around an expression, or the expression. */
  const outward = (node) => {
    let at = node;
    while (wrapper(at.parent) && at.parent.expression === at) at = at.parent;
    return at;
  };
  /** The declaration that holds a unit as its value (`const f = () => …`, `f: () => …`), or the unit itself. */
  const holderOf = (unit) => {
    if (ts.isArrowFunction(unit) || ts.isFunctionExpression(unit) || ts.isClassExpression(unit)) {
      const parent = outward(unit).parent;
      if (
        (ts.isVariableDeclaration(parent) ||
          ts.isPropertyDeclaration(parent) ||
          ts.isPropertyAssignment(parent)) &&
        parent.initializer !== undefined &&
        bare(parent.initializer) === unit
      )
        return parent;
    }
    return unit;
  };
  /** A unit's own name, or undefined for an anonymous one. */
  const ownName = (unit) => {
    if (ts.isConstructorDeclaration(unit)) return "constructor";
    const name = holderOf(unit).name ?? unit.name;
    return name === undefined ? undefined : name.getText();
  };
  /** How `FILED` names a unit: its file, then its class and each named function around it, by `.`. */
  const qualified = (unit) => {
    const names = [];
    for (let at = unit; at !== undefined; at = enclosing(at)) {
      const own = ownName(at);
      if (own !== undefined) names.unshift(own);
      const owner = ts.isClassLike(at.parent) ? ownName(at.parent) : undefined;
      if (owner !== undefined && enclosing(at) !== at.parent) names.unshift(owner);
    }
    return `${fileOf(unit)}:${names.join(".")}`;
  };
  /** The unit a declaration is or holds, if any: a function, a class, or one held by a variable or property. */
  const unitOf = (declaration) => {
    if (isUnit(declaration)) return declaration;
    if (
      (ts.isVariableDeclaration(declaration) ||
        ts.isPropertyDeclaration(declaration) ||
        ts.isPropertyAssignment(declaration)) &&
      declaration.initializer !== undefined
    ) {
      const value = bare(declaration.initializer);
      if (isUnit(value)) return value;
    }
    return undefined;
  };
  const targetsOf = (name) => {
    let symbol =
      name.parent !== undefined && ts.isShorthandPropertyAssignment(name.parent)
        ? checker.getShorthandAssignmentValueSymbol(name.parent)
        : checker.getSymbolAtLocation(name);
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return { symbol, units: (symbol?.declarations ?? []).map(unitOf).filter(Boolean) };
  };
  const nameOfSymbol = (symbol) => {
    const declaration = symbol?.declarations?.[0];
    return declaration === undefined ? undefined : `${fileOf(declaration)}:${symbol.name}`;
  };
  /** The name a callee resolves by: an identifier, a member's name, `super`; none for a computed callee. */
  const calleeName = (callee) => {
    const at = bare(callee);
    if (ts.isPropertyAccessExpression(at)) return at.name;
    return ts.isIdentifier(at) || at.kind === ts.SyntaxKind.SuperKeyword ? at : undefined;
  };
  /** Whether a call stands straight as an argument of a trampoline that drives it from a loop. */
  const handedOff = (call) => {
    const parent = outward(call).parent;
    if (!ts.isCallExpression(parent) || !parent.arguments.includes(outward(call))) return false;
    const callee = calleeName(parent.expression);
    return callee !== undefined && rules.handoffs.has(nameOfSymbol(targetsOf(callee).symbol));
  };
  /** Whether an expression is an argument of a call or `new`, or a function called on the spot. */
  const handed = (node) => {
    const at = outward(node);
    const parent = at.parent;
    return (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      ((parent.arguments ?? []).includes(at) || (parent.expression === at && isFunction(node)))
    );
  };

  /** @type {Map<ts.Node, { to: ts.Node, at: ts.Node }[]>} */
  const edges = new Map();
  const units = [];
  const edge = (from, to, at) => {
    if (from === undefined || rootOf(from) !== rootOf(to)) return;
    if (!edges.has(from)) edges.set(from, []);
    edges.get(from).push({ to, at });
  };
  /** The `//` comments a file holds as comments (not in a string or a block comment) that begin `// DEPTH:`. */
  const markersIn = (sourceFile) => {
    const found = new Map();
    const tokens = (node) => {
      if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
        return;
      const children = node.getChildren(sourceFile);
      if (children.length > 0) return children.forEach(tokens);
      for (const range of [
        ...(ts.getLeadingCommentRanges(sourceFile.text, node.getFullStart()) ?? []),
        ...(ts.getTrailingCommentRanges(sourceFile.text, node.end) ?? []),
      ])
        if (
          range.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
          /^\/\/ *DEPTH:/.test(sourceFile.text.slice(range.pos, range.end))
        )
          found.set(range.pos, range);
    };
    tokens(sourceFile);
    return [...found.values()].map((range) => ({ sourceFile, pos: range.pos }));
  };
  const markers = [];
  for (const file of rules.files) {
    const sourceFile = program.getSourceFile(resolve(root, file));
    if (sourceFile === undefined) throw new Error(`${file} is not in the program.`);
    if (/\/\/ *DEPTH:/.test(sourceFile.text)) markers.push(...markersIn(sourceFile));
    const visit = (node) => {
      if (isFunction(node) && handed(node)) edge(enclosing(node), node, node);
      if (isUnit(node)) units.push(node);
      if (ts.isClassLike(node)) {
        // (a construction runs the constructor, and the base class's construction)
        const constructor = node.members.find(
          (member) => ts.isConstructorDeclaration(member) && isFunction(member),
        );
        if (constructor !== undefined) edge(node, constructor, constructor);
        const base = node.heritageClauses?.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        )?.types[0];
        const name = base === undefined ? undefined : calleeName(base.expression);
        if (name !== undefined) for (const unit of targetsOf(name).units) edge(node, unit, base);
      }
      if (
        ts.isCallExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isTaggedTemplateExpression(node)
      ) {
        const callee = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
        // (a class constructed where it is written)
        if (ts.isNewExpression(node) && ts.isClassExpression(bare(callee)))
          edge(enclosing(node), bare(callee), node);
        const name = calleeName(callee);
        if (name !== undefined)
          for (const unit of targetsOf(name).units)
            if (unit.asteriskToken === undefined || !handedOff(node))
              edge(enclosing(node), unit, node);
      } else if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && handed(node))
        for (const unit of targetsOf(ts.isIdentifier(node) ? node : node.name).units)
          edge(enclosing(node), unit, node);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  /** Tarjan's strongly connected components of `among` that hold a cycle; a root holds few units. */
  const cyclesOf = (among) => {
    let index = 0;
    const indexOf = new Map();
    const low = new Map();
    const stack = [];
    const onStack = new Set();
    const cycles = [];
    const next = (unit) => (edges.get(unit) ?? []).filter(({ to }) => among.has(to));
    const strong = (unit) => {
      indexOf.set(unit, index);
      low.set(unit, index);
      index += 1;
      stack.push(unit);
      onStack.add(unit);
      for (const { to } of next(unit)) {
        if (!indexOf.has(to)) {
          strong(to);
          low.set(unit, Math.min(low.get(unit), low.get(to)));
        } else if (onStack.has(to)) low.set(unit, Math.min(low.get(unit), indexOf.get(to)));
      }
      if (low.get(unit) !== indexOf.get(unit)) return;
      const members = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        members.push(member);
      } while (member !== unit);
      if (members.length > 1 || next(unit).some(({ to }) => to === unit)) cycles.push(members);
    };
    for (const unit of among) if (!indexOf.has(unit)) strong(unit);
    return cycles;
  };

  const depthOf = (unit) => {
    let depth = 0;
    for (let at = enclosing(unit); at !== undefined; at = enclosing(at)) depth += 1;
    return depth;
  };
  const lineAt = (sourceFile, pos) => sourceFile.getLineAndCharacterOfPosition(pos).line;
  /** The `// DEPTH:` comment on the line directly above a unit's declaration, after any other comment there. */
  const markerOf = (unit) => {
    const holder = holderOf(unit);
    const statement =
      ts.isVariableDeclaration(holder) && ts.isVariableDeclarationList(holder.parent)
        ? holder.parent.parent
        : holder;
    const sourceFile = statement.getSourceFile();
    const last = (ts.getLeadingCommentRanges(sourceFile.text, statement.getFullStart()) ?? []).at(
      -1,
    );
    if (
      last === undefined ||
      lineAt(sourceFile, last.pos) !== lineAt(sourceFile, statement.getStart(sourceFile)) - 1
    )
      return undefined;
    const match = /^\/\/ *DEPTH:(.*)$/.exec(sourceFile.text.slice(last.pos, last.end));
    return match === null ? undefined : { pos: last.pos, text: match[1].trim() };
  };

  // A marked or filed unit breaks every cycle through it; each cycle left without one is refused.
  const placed = new Set();
  const filedSeen = new Set();
  const exempt = new Set();
  for (const unit of cyclesOf(new Set(units)).flat()) {
    const name = qualified(unit);
    const marker = markerOf(unit);
    const display = ownName(unit) ?? "This function";
    if (marker !== undefined) {
      placed.add(`${fileOf(unit)}:${marker.pos}`);
      exempt.add(unit);
      if (rules.filed.has(name))
        report(
          unit,
          `\`${display}\` has a \`// DEPTH:\` line and a FILED entry (${rules.filedAt}): keep the one that is true.`,
        );
      else if (marker.text === "")
        report(
          unit,
          `\`${display}\`'s \`// DEPTH:\` line names no bound: say what bounds its depth.`,
        );
      else {
        const id = /^`?([a-z][a-z0-9-]+(?:\.[a-z0-9-]+)+)(?![a-z0-9-])/.exec(marker.text)?.[1];
        if (id !== undefined && !rules.limits.has(id))
          report(
            unit,
            `\`${display}\`'s \`// DEPTH:\` line names \`${id}\`, which is no row of docs/RESOURCE-LIMITS.md: name ` +
              "a limit it has, or say the bound in words.",
          );
      }
    }
    if (rules.filed.has(name)) {
      filedSeen.add(name);
      exempt.add(unit);
    }
  }
  for (const members of cyclesOf(new Set(units.filter((unit) => !exempt.has(unit))))) {
    const named = members.filter((unit) => ownName(unit) !== undefined);
    const outer = (named.length > 0 ? named : members).sort(
      (a, b) => depthOf(a) - depthOf(b) || a.getStart() - b.getStart(),
    )[0];
    const back = members
      .flatMap((unit) =>
        (edges.get(unit) ?? []).filter(({ to }) => to === outer && members.includes(unit)),
      )
      .sort((a, b) => a.at.getStart() - b.at.getStart())[0];
    const through = named.filter((unit) => unit !== outer).map((unit) => `\`${ownName(unit)}\``);
    report(
      outer,
      `\`${ownName(outer) ?? "This function"}\` may call itself` +
        `${through.length > 0 ? ` through ${through.join(", ")}` : ""} (line ${lineOf(back.at)}), so its native ` +
        "stack can grow with its input until it is exhausted: walk with an explicit work list, or name what bounds " +
        "its depth on a `// DEPTH:` line directly above it.",
    );
  }
  for (const { sourceFile, pos } of markers) {
    if (placed.has(`${relative(root, sourceFile.fileName).split(sep).join("/")}:${pos}`)) continue;
    const location = sourceFile.getLineAndCharacterOfPosition(pos);
    diagnostics.push({
      fileName: relative(root, sourceFile.fileName).split(sep).join("/"),
      line: location.line + 1,
      column: location.character + 1,
      message:
        "A `// DEPTH:` line stands directly above a function only where that function calls itself: remove it, or " +
        "move it there.",
    });
  }
  for (const name of rules.filed.keys())
    if (!filedSeen.has(name))
      diagnostics.push({
        fileName: rules.filedAt,
        line: 1,
        column: 1,
        message: `FILED lists \`${name}\`, which does not call itself here: remove the entry.`,
      });

  return diagnostics.sort(
    (a, b) => a.fileName.localeCompare(b.fileName) || a.line - b.line || a.column - b.column,
  );
}

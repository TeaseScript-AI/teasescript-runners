// The pure-move check's dynamic imports: the names each one's value is read for, its target tied to a committed source
// where the check can tie it, and each name the move takes away from that source (`pure-move-check.mjs` states the rule).

import { spawnSync } from "node:child_process";
import path from "node:path";
import { ts } from "ts-morph";
import { PARSED, gitLines } from "./pure-move-forms.mjs";

// a value the check does not follow
const UNKNOWN = Object.freeze({ kind: "unknown", key: "?" });
// the reads of a file whose evaluation takes more steps than this are not read: its imports are not tied
const STEPS = 200_000;
// calls followed within calls, each with its own arguments; deeper calls share their arguments over all callers
const DEPTH = 6;
const PATH_MODULES = new Set(["node:path", "path", "node:path/posix", "path/posix"]);
const URL_MODULES = new Set(["node:url", "url"]);
// a path's computed part
const COMPUTED = "\0";

class OverBudget extends Error {}

const strip = (node) => {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    node = node.expression;
  return node;
};
const passes = (parent, node) =>
  (ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    ts.isTypeAssertionExpression(parent) ||
    ts.isAwaitExpression(parent)) &&
  parent.expression === node;
const LOGICAL = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
]);
const COMPARING = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.InKeyword,
]);
const keyText = (name) =>
  name !== undefined &&
  (ts.isIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name) ||
    ts.isPrivateIdentifier(name))
    ? name.text
    : null;
const hasModifier = (node, kind) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);
// an element access's key: a literal only
const literalKey = (node) =>
  ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? node.text : null;
const isFunctionLike = (node) =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) ||
  ts.isConstructorDeclaration(node);
const isPromiseAll = (call) =>
  ts.isPropertyAccessExpression(call.expression) &&
  ts.isIdentifier(call.expression.expression) &&
  call.expression.expression.text === "Promise" &&
  call.expression.name.text === "all" &&
  call.arguments.length === 1;
const isImportCall = (node) =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

/**
 * The dynamic imports of one parsed file (`source`, bound by `checker`): each import's sites, a site being the import
 * with the path it is called with, and per site the names its value is read for and the lines where the check stops
 * following it. Reads in the form `pure-move-check.mjs` names, nothing else.
 */
function readsOf(source, checker, lineOf) {
  let steps = 0;
  const step = () => {
    steps += 1;
    if (steps > STEPS) throw new OverBudget();
  };
  const symbols = new Map();
  const symbolOf = (id) => {
    if (!symbols.has(id)) symbols.set(id, symbolAt(id));
    return symbols.get(id);
  };
  const symbolAt = (id) => {
    const parent = id.parent;
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === id)
      return checker.getShorthandAssignmentValueSymbol(parent);
    if (ts.isExportSpecifier(parent)) return checker.getExportSpecifierLocalTargetSymbol(parent);
    return checker.getSymbolAtLocation(id);
  };
  const declarationOf = (symbol) => symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  // each name's assigned values, filled below
  const assigned = new Map();
  // a function the file declares by name and never assigns: a function declaration, or a `const` function
  const functionOf = (symbol) => {
    const declaration = declarationOf(symbol);
    if (declaration === undefined || assigned.has(symbol)) return null;
    if (ts.isFunctionDeclaration(declaration) && declaration.body !== undefined) return declaration;
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(declaration.name) &&
      declaration.initializer !== undefined &&
      ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
    ) {
      const value = strip(declaration.initializer);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
    }
    return null;
  };
  // each such function's calls by name, and whether it is used otherwise (passed, exported, assigned), when its
  // callers are not all known
  const functions = new Map();
  const infoOf = (fn) => {
    if (!functions.has(fn)) {
      let statement = fn;
      while (
        statement.parent !== undefined &&
        !ts.isFunctionDeclaration(statement) &&
        !ts.isVariableStatement(statement)
      )
        statement = statement.parent;
      functions.set(fn, {
        calls: [],
        escapes: hasModifier(statement, ts.SyntaxKind.ExportKeyword),
      });
    }
    return functions.get(fn);
  };
  const assignments = new Map();
  const identifiers = [];
  // (the names the file declares: only an identifier of one of them can name a variable or a function it holds)
  const declared = new Set();
  const collect = (node) => {
    if (ts.isIdentifier(node)) identifiers.push(node);
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    )
      declared.add(node.name.text);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(strip(node.left))
    ) {
      if (!assignments.has(strip(node.left).text)) assignments.set(strip(node.left).text, []);
      assignments.get(strip(node.left).text).push(node);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  for (const [, list] of assignments)
    for (const node of list) {
      const symbol = symbolOf(strip(node.left));
      if (symbol === undefined) continue;
      if (!assigned.has(symbol)) assigned.set(symbol, []);
      assigned.get(symbol).push(node.right);
    }
  for (const id of identifiers) {
    if (!declared.has(id.text)) continue;
    const fn = functionOf(symbolOf(id));
    if (fn === null) continue;
    const info = infoOf(fn);
    const parent = id.parent;
    if (
      (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) &&
      parent.name === id
    )
      continue;
    let callee = id;
    while (passes(callee.parent, callee) && !ts.isAwaitExpression(callee.parent))
      callee = callee.parent;
    if (ts.isCallExpression(callee.parent) && callee.parent.expression === callee)
      info.calls.push(callee.parent);
    else info.escapes = true;
  }
  const callTarget = (call) => {
    const callee = strip(call.expression);
    return ts.isIdentifier(callee) ? functionOf(symbolOf(callee)) : null;
  };
  // (the global `Promise`: a name the file binds is not it)
  const promiseAll = (call) =>
    isPromiseAll(call) && symbolOf(call.expression.expression) === undefined;

  // environments: a call's parameters bound to its arguments, each read in its caller's environment; in ROOT a
  // parameter no call binds holds every call's argument
  const ROOT = { id: 0, bindings: new Map(), parent: null, depth: 0, calls: new Set() };
  let envs = 0;
  const envMemo = new Map();
  const envFor = (call, fn, env) => {
    // (past the depth, or in a recursion, a call shares its arguments over all callers)
    const caller = env.depth >= DEPTH || env.calls.has(call) ? ROOT : env;
    const key = `${call.pos}:${caller.id}`;
    if (!envMemo.has(key)) {
      const bindings = new Map();
      fn.parameters.forEach((parameter, at) => bindings.set(parameter, { call, at, env: caller }));
      envs += 1;
      envMemo.set(key, {
        id: envs,
        bindings,
        parent: caller,
        depth: caller.depth + 1,
        calls: new Set([...caller.calls, call]),
      });
    }
    return envMemo.get(key);
  };
  const bindingOf = (env, parameter) => {
    for (let at = env; at !== null; at = at.parent)
      if (at.bindings.has(parameter)) return at.bindings.get(parameter);
    return null;
  };

  // values: sets of origins, by key
  const interned = new Map();
  const intern = (origin) => {
    if (!interned.has(origin.key)) interned.set(origin.key, origin);
    return interned.get(origin.key);
  };
  const EMPTY = new Map();
  const of = (...origins) => new Map(origins.map((o) => [o.key, o]));
  const union = (...values) => {
    const out = new Map();
    for (const value of values) for (const [key, o] of value) out.set(key, o);
    return out;
  };
  const promise = (o) =>
    o === UNKNOWN || o.kind === "promise"
      ? o
      : intern({ kind: "promise", of: o, key: `p(${o.key})` });
  const unwrap = (value) =>
    of(...[...value.values()].map((o) => (o.kind === "promise" ? o.of : o)));

  const memo = new Map();
  const active = new Set();
  let cycle = Infinity;
  const stack = [];
  const valueOf = (node, env) => {
    step();
    const key = `${node.pos}:${node.end}:${node.kind}:${env.id}`;
    if (memo.has(key)) return memo.get(key);
    if (active.has(key)) {
      cycle = Math.min(cycle, stack.indexOf(key));
      return EMPTY;
    }
    // (a chain of values deeper than this is not followed natively: its imports are then not tied)
    if (stack.length > 2000) throw new OverBudget();
    active.add(key);
    stack.push(key);
    const depth = stack.length - 1;
    let value;
    try {
      value = compute(node, env);
    } finally {
      stack.pop();
      active.delete(key);
    }
    // (a value read while one of its own sources was still being read is provisional, and read again when asked)
    if (cycle >= depth) {
      memo.set(key, value);
      if (cycle === depth) cycle = Infinity;
    }
    return value;
  };
  const compute = (node, env) => {
    if (node !== strip(node)) return valueOf(strip(node), env);
    if (ts.isAwaitExpression(node)) return unwrap(valueOf(node.expression, env));
    if (ts.isConditionalExpression(node))
      return union(valueOf(node.whenTrue, env), valueOf(node.whenFalse, env));
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (LOGICAL.has(operator)) return union(valueOf(node.left, env), valueOf(node.right, env));
      if (operator === ts.SyntaxKind.CommaToken || operator === ts.SyntaxKind.EqualsToken)
        return valueOf(node.right, env);
      return of(UNKNOWN);
    }
    if (ts.isObjectLiteralExpression(node))
      return of(intern({ kind: "object", node, env, key: `o(${node.pos}:${env.id})` }));
    if (ts.isArrayLiteralExpression(node))
      return of(intern({ kind: "array", node, env, all: false, key: `a(${node.pos}:${env.id})` }));
    if (ts.isIdentifier(node)) return symbolValue(symbolOf(node), env);
    if (isImportCall(node)) {
      // (what precedes a path's last computed part is no part of its tie: one site per tail)
      const read = pathOf(node.arguments[0], env, 0);
      const at = read.includes(COMPUTED) ? read.slice(read.lastIndexOf(COMPUTED)) : read;
      return of(
        promise(
          intern({ kind: "site", node, path: at, key: `s(${node.pos}:${JSON.stringify(at)})` }),
        ),
      );
    }
    if (ts.isCallExpression(node) && promiseAll(node))
      return of(
        ...[...valueOf(node.arguments[0], env).values()].map((o) =>
          o.kind === "array"
            ? promise(intern({ ...o, all: true, key: `A(${o.node.pos}:${o.env.id})` }))
            : UNKNOWN,
        ),
      );
    if (ts.isCallExpression(node)) {
      const fn = callTarget(node);
      return fn === null ? of(UNKNOWN) : returnsOf(fn, envFor(node, fn, env));
    }
    if (ts.isPropertyAccessExpression(node))
      return memberOf(valueOf(node.expression, env), node.name.text);
    if (ts.isElementAccessExpression(node) && literalKey(node.argumentExpression) !== null)
      return memberOf(valueOf(node.expression, env), literalKey(node.argumentExpression));
    return of(UNKNOWN);
  };
  const symbolValue = (symbol, env) => {
    const declaration = declarationOf(symbol);
    if (declaration === undefined || functionOf(symbol) !== null) return of(UNKNOWN);
    const assignedTo = (assigned.get(symbol) ?? []).map((right) => valueOf(right, env));
    if (ts.isParameter(declaration)) return union(parameterValue(declaration, env), ...assignedTo);
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
      const list = declaration.parent;
      // (a loop's or a catch clause's variable holds what the check does not follow)
      if (!ts.isVariableDeclarationList(list) || !ts.isVariableStatement(list.parent))
        return of(UNKNOWN);
      const initial =
        declaration.initializer === undefined ? EMPTY : valueOf(declaration.initializer, env);
      return union(initial, ...assignedTo);
    }
    if (ts.isBindingElement(declaration))
      return union(elementValue(declaration, env), ...assignedTo);
    return of(UNKNOWN);
  };
  const parameterValue = (parameter, env) => {
    if (parameter.dotDotDotToken !== undefined) return of(UNKNOWN);
    const fallback =
      parameter.initializer === undefined ? EMPTY : valueOf(parameter.initializer, env);
    const argumentAt = (call, at, callerEnv) => {
      if (call.arguments.slice(0, at + 1).some((arg) => ts.isSpreadElement(arg)))
        return of(UNKNOWN);
      const arg = call.arguments[at];
      return arg === undefined ? fallback : valueOf(arg, callerEnv);
    };
    const bound = bindingOf(env, parameter);
    if (bound !== null) return argumentAt(bound.call, bound.at, bound.env);
    const fn = parameter.parent;
    const info = functions.get(fn);
    if (info === undefined) return of(UNKNOWN);
    const at = fn.parameters.indexOf(parameter);
    return union(
      info.escapes ? of(UNKNOWN) : EMPTY,
      ...info.calls.map((call) => argumentAt(call, at, ROOT)),
    );
  };
  // the value a pattern destructures
  const patternSource = (pattern, env) => {
    const parent = pattern.parent;
    if (ts.isVariableDeclaration(parent)) {
      const list = parent.parent;
      if (!ts.isVariableDeclarationList(list) || !ts.isVariableStatement(list.parent))
        return of(UNKNOWN);
      return parent.initializer === undefined ? of(UNKNOWN) : valueOf(parent.initializer, env);
    }
    if (ts.isParameter(parent)) return parameterValue(parent, env);
    if (ts.isBindingElement(parent)) return elementValue(parent, env);
    return of(UNKNOWN);
  };
  const elementValue = (element, env) => {
    const pattern = element.parent;
    const fallback = element.initializer === undefined ? EMPTY : valueOf(element.initializer, env);
    if (element.dotDotDotToken !== undefined) return of(UNKNOWN);
    const source = patternSource(pattern, env);
    if (ts.isObjectBindingPattern(pattern)) {
      const key = keyText(element.propertyName ?? element.name);
      return union(key === null ? of(UNKNOWN) : memberOf(source, key), fallback);
    }
    const at = pattern.elements.indexOf(element);
    return union(itemOf(source, at), fallback);
  };
  const itemOf = (value, at) =>
    union(
      ...[...value.values()].map((o) => {
        if (o.kind !== "array") return of(UNKNOWN);
        const items = o.node.elements;
        if (items.slice(0, at + 1).some((item) => ts.isSpreadElement(item))) return of(UNKNOWN);
        const item = items[at];
        if (item === undefined || ts.isOmittedExpression(item)) return EMPTY;
        const read = valueOf(item, o.env);
        return o.all ? unwrap(read) : read;
      }),
    );
  // a property's value: a module's members and an unfollowed value's are not followed
  // (an object spread into itself, through a name it is assigned to, adds nothing past its first read: `seen`)
  const memberOf = (value, name, seen = new Set()) =>
    union(
      ...[...value.values()].map((o) => {
        step();
        if (o.kind !== "object") return of(UNKNOWN);
        if (seen.has(o.key)) return EMPTY;
        seen.add(o.key);
        // (a later property of the name replaces what came before it; a later spread may)
        let parts = [];
        for (const property of o.node.properties) {
          if (ts.isSpreadAssignment(property))
            parts.push(memberOf(valueOf(property.expression, o.env), name, seen));
          else if (keyText(property.name) === null) parts.push(of(UNKNOWN));
          else if (keyText(property.name) !== name) continue;
          else if (ts.isPropertyAssignment(property))
            parts = [valueOf(property.initializer, o.env)];
          else if (ts.isShorthandPropertyAssignment(property))
            parts = [valueOf(property.name, o.env)];
          else parts = [of(UNKNOWN)];
        }
        return union(...parts);
      }),
    );
  // the imports a read of `name` from `value` may read it from, the names a site lists: an object's own property of
  // that name hides the spreads before it
  const candidatesOf = (value, name, seen = new Set()) => {
    const sites = new Set();
    for (const o of value.values()) {
      step();
      if (o.kind === "site") sites.add(o);
      else if (o.kind === "object" && !seen.has(o.key)) {
        seen.add(o.key);
        let mine = new Set();
        for (const property of o.node.properties)
          if (ts.isSpreadAssignment(property))
            for (const site of candidatesOf(valueOf(property.expression, o.env), name, seen))
              mine.add(site);
          else if (keyText(property.name) === name) mine = new Set();
        for (const site of mine) sites.add(site);
      }
    }
    return sites;
  };
  const returnsOf = (fn, env) => {
    if (fn.body === undefined || fn.asteriskToken !== undefined) return of(UNKNOWN);
    let value;
    if (!ts.isBlock(fn.body)) value = valueOf(fn.body, env);
    else {
      const parts = [];
      const visit = (node) => {
        if (isFunctionLike(node) || ts.isClassLike(node)) return;
        if (ts.isReturnStatement(node) && node.expression !== undefined)
          parts.push(valueOf(node.expression, env));
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(fn.body, visit);
      value = union(...parts);
    }
    return hasModifier(fn, ts.SyntaxKind.AsyncKeyword)
      ? of(...[...value.values()].map(promise))
      : value;
  };
  // the imports a value holds, through promises, objects and arrays
  const sitesOf = (value, seen = new Set()) => {
    const out = new Set();
    for (const o of value.values()) {
      step();
      if (seen.has(o.key)) continue;
      seen.add(o.key);
      if (o.kind === "site") out.add(o);
      else if (o.kind === "promise") for (const s of sitesOf(of(o.of), seen)) out.add(s);
      else if (o.kind === "object")
        for (const property of o.node.properties) {
          const inner = ts.isSpreadAssignment(property)
            ? property.expression
            : ts.isPropertyAssignment(property)
              ? property.initializer
              : ts.isShorthandPropertyAssignment(property)
                ? property.name
                : null;
          if (inner !== null) for (const s of sitesOf(valueOf(inner, o.env), seen)) out.add(s);
        }
      else if (o.kind === "array")
        for (const item of o.node.elements)
          if (!ts.isOmittedExpression(item))
            for (const s of sitesOf(
              valueOf(ts.isSpreadElement(item) ? item.expression : item, o.env),
              seen,
            ))
              out.add(s);
    }
    return out;
  };

  // a path's text, its computed parts COMPUTED
  const pathFunction = (callee) => {
    const fromModule = (id, modules) => {
      const declaration = declarationOf(checker.getSymbolAtLocation(id));
      const statement =
        declaration === undefined
          ? undefined
          : ts.isImportSpecifier(declaration)
            ? declaration.parent.parent.parent
            : ts.isNamespaceImport(declaration)
              ? declaration.parent.parent
              : ts.isImportClause(declaration)
                ? declaration.parent
                : undefined;
      if (
        statement === undefined ||
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !modules.has(statement.moduleSpecifier.text)
      )
        return null;
      return declaration;
    };
    if (ts.isIdentifier(callee)) {
      for (const modules of [PATH_MODULES, URL_MODULES]) {
        const declaration = fromModule(callee, modules);
        if (declaration !== null && ts.isImportSpecifier(declaration))
          return (declaration.propertyName ?? declaration.name).text;
      }
      return null;
    }
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression))
      for (const modules of [PATH_MODULES, URL_MODULES]) {
        const declaration = fromModule(callee.expression, modules);
        if (declaration !== null && !ts.isImportSpecifier(declaration)) return callee.name.text;
      }
    return null;
  };
  const pathOf = (node, env, depth) => {
    step();
    if (node === undefined || depth > 50) return COMPUTED;
    node = strip(node);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node))
      return (
        node.head.text +
        node.templateSpans
          .map((span) => pathOf(span.expression, env, depth + 1) + span.literal.text)
          .join("")
      );
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return pathOf(node.left, env, depth + 1) + pathOf(node.right, env, depth + 1);
    if (ts.isPropertyAccessExpression(node) && node.name.text === "href")
      return pathOf(node.expression, env, depth + 1);
    if (ts.isCallExpression(node)) {
      const name = pathFunction(strip(node.expression));
      const parts = node.arguments.some((arg) => ts.isSpreadElement(arg))
        ? [COMPUTED]
        : node.arguments.map((arg) => pathOf(arg, env, depth + 1));
      if (name === "join") return parts.join("/");
      if (name === "resolve")
        return parts.reduce(
          (at, part) => (part.startsWith("/") ? part : `${at}/${part}`),
          COMPUTED,
        );
      // (`pathToFileURL` resolves a relative path from the working folder, a computed one)
      if (name === "pathToFileURL" && parts.length === 1)
        return parts[0].startsWith("/") || parts[0].startsWith(COMPUTED)
          ? parts[0]
          : `${COMPUTED}/${parts[0]}`;
      if (name === "fileURLToPath" && parts.length === 1) return parts[0];
      return COMPUTED;
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "URL" &&
      symbolOf(node.expression) === undefined &&
      node.arguments?.length === 2 &&
      ts.isPropertyAccessExpression(node.arguments[1]) &&
      ts.isMetaProperty(node.arguments[1].expression) &&
      node.arguments[1].name.text === "url"
    ) {
      // (the module's URL is its base: a bare name is a sibling, `a.js` as `./a.js`)
      const at = pathOf(node.arguments[0], env, depth + 1);
      return /^(\.{1,2}\/|\/|[a-z][a-z0-9+.-]*:)/iu.test(at) || at.startsWith(COMPUTED)
        ? at
        : `./${at}`;
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      const declaration = declarationOf(symbol);
      if (declaration === undefined) return COMPUTED;
      if (ts.isParameter(declaration)) {
        const bound = bindingOf(env, declaration);
        if (bound === null || bound.call.arguments.slice(0, bound.at + 1).some(ts.isSpreadElement))
          return COMPUTED;
        const arg = bound.call.arguments[bound.at];
        return arg === undefined
          ? pathOf(declaration.initializer, env, depth + 1)
          : pathOf(arg, bound.env, depth + 1);
      }
      if (
        ts.isVariableDeclaration(declaration) &&
        ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const &&
        declaration.initializer !== undefined
      )
        return pathOf(declaration.initializer, env, depth + 1);
    }
    return COMPUTED;
  };

  // the walk: every read, and every use the check does not follow, of a value holding an import
  const stops = [];
  const seenSites = new Set();
  const stop = (sites, node) => {
    for (const site of sites) stops.push({ site, line: lineOf(node.getStart(source)) });
  };
  // each site's names read: `name` from the value at `subject` (an expression, or a pattern's source)
  const named = new Map();
  const read = (subject, name, pattern = false) => {
    const value = pattern ? patternSource(subject, ROOT) : valueOf(subject, ROOT);
    for (const site of candidatesOf(value, name)) {
      if (!named.has(site.key)) named.set(site.key, new Set());
      named.get(site.key).add(name);
    }
  };
  // (a write to a member is a stop)
  const isWritten = (access) => {
    const parent = access.parent;
    return (
      (ts.isBinaryExpression(parent) &&
        parent.left === access &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isDeleteExpression(parent)
    );
  };
  const returnFollowed = (fn) => functions.has(fn) && !functions.get(fn).escapes;
  // whether a value at `node` that holds an import is followed where its parent uses it
  const followed = (node, value) => {
    const parent = node.parent;
    if (passes(parent, node)) return true;
    if (ts.isConditionalExpression(parent)) return true;
    if (ts.isBinaryExpression(parent)) {
      const operator = parent.operatorToken.kind;
      if (LOGICAL.has(operator) || COMPARING.has(operator)) return true;
      if (operator === ts.SyntaxKind.CommaToken) return true;
      if (operator === ts.SyntaxKind.EqualsToken)
        return (
          parent.left === node ||
          (ts.isIdentifier(strip(parent.left)) && declared.has(strip(parent.left).text))
        );
      return false;
    }
    if (
      ts.isSpreadAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
      (ts.isShorthandPropertyAssignment(parent) && parent.name === node)
    )
      return true;
    if (ts.isArrayLiteralExpression(parent)) return true;
    if (ts.isCallExpression(parent)) {
      if (parent.expression === node) return false;
      if (isImportCall(parent)) return true;
      if (promiseAll(parent)) return true;
      const fn = callTarget(parent);
      const at = parent.arguments.indexOf(node);
      const parameter = fn?.parameters[at];
      return (
        parameter !== undefined &&
        parameter.dotDotDotToken === undefined &&
        !parent.arguments.slice(0, at).some(ts.isSpreadElement)
      );
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
      // (a loop's variable, or one the file exports, is not followed)
      const statement = parent.parent?.parent;
      if (
        statement === undefined ||
        !ts.isVariableStatement(statement) ||
        hasModifier(statement, ts.SyntaxKind.ExportKeyword)
      )
        return false;
      if (!ts.isArrayBindingPattern(parent.name)) return true;
      return (
        parent.name.elements.every((element) => element.dotDotDotToken === undefined) &&
        [...value.values()].every((o) => o.kind === "array" || o === UNKNOWN)
      );
    }
    if ((ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.initializer === node)
      return true;
    if (ts.isReturnStatement(parent)) {
      let fn = parent.parent;
      while (fn !== undefined && !isFunctionLike(fn)) fn = fn.parent;
      return fn !== undefined && returnFollowed(fn);
    }
    if (ts.isArrowFunction(parent) && parent.body === node) return returnFollowed(parent);
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === node
    ) {
      const key = ts.isPropertyAccessExpression(parent)
        ? parent.name.text
        : literalKey(parent.argumentExpression);
      // (a promise's `.then` and its kin, and an array's items read by index, are not followed)
      if (
        key === null ||
        isWritten(parent) ||
        [...value.values()].some((o) => o.kind === "promise" || o.kind === "array")
      )
        return false;
      read(node, key);
      return true;
    }
    if (
      ts.isExpressionStatement(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isVoidExpression(parent) ||
      (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
      ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) &&
        parent.expression === node)
    )
      return true;
    return false;
  };
  const isReference = (id) => {
    if (!declared.has(id.text)) return false;
    const parent = id.parent;
    if (
      (ts.isPropertyAccessExpression(parent) && parent.name === id) ||
      (ts.isPropertyAssignment(parent) && parent.name === id) ||
      (ts.isBindingElement(parent) && parent.propertyName === id) ||
      ts.isTypeReferenceNode(parent) ||
      ts.isTypeQueryNode(parent) ||
      ts.isQualifiedName(parent)
    )
      return false;
    const declaration = declarationOf(symbolOf(id));
    if (
      declaration === undefined ||
      !(
        ts.isVariableDeclaration(declaration) ||
        ts.isParameter(declaration) ||
        ts.isBindingElement(declaration)
      )
    )
      return false;
    return !(
      (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) &&
      parent.name === id
    );
  };
  const visit = (node) => {
    const evaluated = ts.isIdentifier(node)
      ? isReference(node)
      : ts.isCallExpression(node) ||
        ts.isAwaitExpression(node) ||
        ts.isObjectLiteralExpression(node) ||
        ts.isArrayLiteralExpression(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) ||
        ts.isConditionalExpression(node) ||
        ts.isBinaryExpression(node) ||
        node !== strip(node);
    if (evaluated) {
      const value = valueOf(node, ROOT);
      const sites = sitesOf(value);
      for (const site of sites) seenSites.add(site);
      if (sites.size > 0 && !followed(node, value)) stop(sites, node);
    }
    if (ts.isObjectBindingPattern(node)) {
      const value = patternSource(node, ROOT);
      const sites = sitesOf(value);
      if (sites.size > 0)
        for (const element of node.elements) {
          const key = keyText(element.propertyName ?? element.name);
          if (element.dotDotDotToken !== undefined || key === null) stop(sites, element);
          else read(node, key, true);
        }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  // each import with its sites: those its values reach, or, read nowhere, the import with its path read here; a stop
  // holds for each site of its import, whichever path the stopped value carried
  const imports = new Map();
  const add = (site) => {
    if (!imports.has(site.node)) imports.set(site.node, new Map());
    const sites = imports.get(site.node);
    if (!sites.has(site.key))
      sites.set(site.key, {
        path: site.path,
        names: named.get(site.key) ?? new Set(),
        stops: null,
      });
    return sites.get(site.key);
  };
  const stopsAt = new Map();
  for (const s of stops) {
    if (!stopsAt.has(s.site.node)) stopsAt.set(s.site.node, new Set());
    stopsAt.get(s.site.node).add(s.line);
    add(s.site);
  }
  for (const origin of interned.values())
    if (origin.kind === "site" && named.has(origin.key)) add(origin);
  for (const site of seenSites) if (!imports.has(site.node)) add(site);
  for (const [node, sites] of imports)
    for (const site of sites.values()) site.stops = stopsAt.get(node) ?? new Set();
  return imports;
}

/**
 * A program over `texts` (file → text) whose checker binds each file's own names, each file a module: `checkerOf` and
 * `sourceOf` a file's, null for a file the parse or the binding takes past the native stack. One program binds them all;
 * when that fails, each file gets one of its own.
 */
function programOf(texts) {
  const sources = new Map();
  for (const [file, text] of texts)
    try {
      sources.set(
        `/${file}`,
        ts.createSourceFile(`/${file}`, text, { languageVersion: ts.ScriptTarget.Latest }, true),
      );
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  const options = {
    allowJs: true,
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
  };
  const checkerFor = (names) => {
    const host = {
      getSourceFile: (name) => sources.get(name),
      getDefaultLibFileName: () => "/lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (name) => names.includes(name),
      readFile: (name) => sources.get(name)?.text,
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    };
    try {
      return ts.createProgram({ rootNames: names, options, host }).getTypeChecker();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return null;
    }
  };
  const shared = checkerFor([...sources.keys()]);
  const own = new Map();
  const checkerOf = (file) => {
    if (!sources.has(`/${file}`)) return null;
    if (shared !== null) return shared;
    if (!own.has(file)) own.set(file, checkerFor([`/${file}`]));
    return own.get(file);
  };
  return { checkerOf, sourceOf: (file) => sources.get(`/${file}`) ?? null };
}

/** Each site of each file of `texts` (file → text): `{ file, key, line, path, names, stops, over }`. */
function sitesIn(texts) {
  const { checkerOf, sourceOf } = programOf(texts);
  const sites = [];
  for (const [file, text] of texts) {
    const { starts, lineOf } = gitLines(text);
    // (a file read past the budget or the native stack: a site per line that may hold an import, not tied)
    const over = () => {
      for (const [at, start] of starts.entries())
        if (mayImport.test(text.slice(start, starts[at + 1] ?? text.length)))
          sites.push({
            file,
            key: `line:${at + 1}`,
            line: at + 1,
            path: COMPUTED,
            names: [],
            stops: new Set(),
            over: true,
          });
    };
    const source = sourceOf(file);
    const checker = checkerOf(file);
    if (source === null || checker === null) {
      over();
      continue;
    }
    let imports;
    try {
      let any = false;
      const find = (node) => {
        any ||= isImportCall(node);
        if (!any) ts.forEachChild(node, find);
      };
      find(source);
      if (!any) continue;
      imports = readsOf(source, checker, lineOf);
    } catch (error) {
      if (!(error instanceof OverBudget || error instanceof RangeError)) throw error;
      over();
      continue;
    }
    for (const [node, found] of imports)
      for (const [key, site] of found)
        sites.push({
          file,
          key,
          line: lineOf(node.getStart(source)),
          path: site.path,
          names: [...site.names].sort(),
          stops: site.stops,
          over: false,
        });
  }
  return sites;
}

// a line that may start a dynamic import, `import` and then `(`, a comment, or the line's end (Git's grep and this
// pattern alike: a candidate, which the parse decides)
const MAY_IMPORT = "import[[:space:]]*([(]|/[*/]|$)";
const mayImport = /\bimport\s*(\(|\/[*/]|$)/mu;

/**
 * The change's dynamic imports (`files`, from `mergeBase` to `head`, limited as the check's PATHs limit it), read as
 * `pure-move-check.mjs` says: `namesAt` (a line's names read, by side), `sitesAt` (a HEAD line's sites), `touched`
 * (each site whose target the change touches, at any importer) and `untiedOutside` (a count). `regularFiles` holds
 * each side's regular files (`regularFilesAt`), `base` and `head`.
 */
export function dynamicImportsOf(mergeBase, head, files, git, cwd, regularFiles) {
  const changedHead = new Set(files.map((change) => change.file).filter((file) => file !== null));
  const changedBase = new Set(files.map((change) => change.old).filter((file) => file !== null));
  const trees = { base: regularFiles.base, head: regularFiles.head };
  // the tree after the change: the base with the change's files as HEAD has them (all of HEAD, unless PATHs limit it)
  trees.after = new Set([...trees.base].filter((file) => !changedBase.has(file)));
  for (const file of changedHead) if (trees.head.has(file)) trees.after.add(file);
  const refs = { base: mergeBase, head };
  const blobs = new Map();
  const whole = new Set();
  // (many blobs at once, by one `git cat-file --batch -Z`, NUL-framed for any file name)
  const prefetch = (side, wanted) => {
    const missing = [...new Set(wanted)].filter(
      (file) => trees[side].has(file) && !blobs.has(`${side}:${file}`),
    );
    if (missing.length === 0) return;
    const read = spawnSync("git", ["cat-file", "--batch", "-Z"], {
      cwd,
      input: missing.map((file) => `${refs[side]}:${file}\0`).join(""),
      maxBuffer: 1024 * 1024 * 1024,
    });
    if (read.status !== 0) throw new Error(`git cat-file --batch -Z: ${read.stderr}`);
    let at = 0;
    for (const file of missing) {
      const end = read.stdout.indexOf(0, at);
      const header = read.stdout.subarray(at, end).toString("utf8").split(" ");
      if (header[1] !== "blob") throw new Error(`git cat-file --batch -Z: ${header.join(" ")}`);
      const size = Number(header[2]);
      blobs.set(`${side}:${file}`, read.stdout.subarray(end + 1, end + 1 + size).toString("utf8"));
      at = end + 1 + size + 1;
    }
  };
  const blobOf = (side, file) => {
    if (side === "after") {
      if (!trees.after.has(file)) return null;
      return blobOf(changedHead.has(file) ? "head" : "base", file);
    }
    const key = `${side}:${file}`;
    // (the names of a module follow its imports and re-exports file by file: a side's first such read takes every
    // module and manifest of it in one batch)
    if (
      !blobs.has(key) &&
      !whole.has(side) &&
      (PARSED.test(file) || file.endsWith("package.json"))
    ) {
      whole.add(side);
      prefetch(
        side,
        [...trees[side]].filter((one) => PARSED.test(one) || one.endsWith("package.json")),
      );
    }
    if (!blobs.has(key))
      blobs.set(
        key,
        trees[side].has(file) ? git("cat-file", "blob", `${refs[side]}:${file}`) : null,
      );
    return blobs.get(key);
  };
  const withImports = (side, candidates) => {
    const texts = new Map();
    const parsed = [...candidates].filter((file) => PARSED.test(file) && trees[side].has(file));
    prefetch(side, parsed);
    for (const file of parsed) {
      const text = blobOf(side, file);
      if (mayImport.test(text)) texts.set(file, text);
    }
    return texts;
  };
  // (HEAD's files that may hold a dynamic import, by one search of its tree; Git exits 1 when none does)
  let found = "";
  try {
    found = git("grep", "-l", "-z", "-E", "-e", MAY_IMPORT, head, "--");
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  const grepped = found
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(head.length + 1));
  const atHead = sitesIn(withImports("head", grepped));
  const atBase = sitesIn(withImports("base", changedBase));

  // a built file's source: the root `tsconfig.json`'s `outDir` below its `rootDir`, a `.js` file's source its `.ts`
  // or `.tsx` file (`.mjs` its `.mts`, `.cjs` its `.cts`)
  const config = blobOf("head", "tsconfig.json");
  const options =
    config === null
      ? {}
      : (ts.parseConfigFileTextToJson("tsconfig.json", config).config?.compilerOptions ?? {});
  const tidy = (dir) =>
    typeof dir === "string"
      ? path.posix
          .normalize(dir)
          .replace(/^\.\/|\/$/gu, "")
          .replace(/^\.$/u, "")
      : null;
  const outDir = tidy(options.outDir) || null;
  const rootDir = tidy(options.rootDir) ?? "";
  const committed = (file) => trees.base.has(file) || trees.head.has(file);
  const sourceOf = (file) => {
    const swaps = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };
    const extension = path.posix.extname(file);
    const options = [
      file,
      ...(swaps[extension] ?? []).map((to) => file.slice(0, -extension.length) + to),
    ];
    return options.find(committed) ?? null;
  };
  const tieOf = (importer, at) => {
    const known = at.includes(COMPUTED) ? at.slice(at.lastIndexOf(COMPUTED) + 1) : at;
    if (/[?#]/u.test(known)) return { why: "a query or a hash in its path" };
    let resolved;
    if (at.includes(COMPUTED)) {
      if (!known.startsWith("/")) return { why: "a computed path" };
      // (a computed part followed by `..` is still a computed folder)
      resolved = path.posix.normalize(known.slice(1)).replace(/^(\.\.\/)+/u, "");
      if (outDir === null || !resolved.startsWith(`${outDir}/`))
        return {
          why: `a computed path ending ${JSON.stringify(known)}, no built file below ${outDir ?? "an outDir"}/`,
        };
    } else if (at.startsWith("./") || at.startsWith("../"))
      resolved = path.posix.normalize(path.posix.join(path.posix.dirname(importer), at));
    else
      return {
        why:
          at.startsWith("/") || at.startsWith("file:")
            ? "an absolute path"
            : at.startsWith("data:")
              ? "a data: URL"
              : "a package specifier",
      };
    if (outDir !== null && resolved.startsWith(`${outDir}/`)) {
      const built = path.posix.join(rootDir, resolved.slice(outDir.length + 1));
      const target = sourceOf(built);
      return target === null
        ? { why: `a built file, ${resolved}, of no committed source` }
        : { target };
    }
    const target = sourceOf(resolved);
    return target === null ? { why: `${resolved}, no committed file` } : { target };
  };

  // a module's names as Node's namespace of it holds them, on one side, or why the check does not read them all
  const packageType = (side, file) => {
    for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
      const manifest = blobOf(side, dir === "." ? "package.json" : `${dir}/package.json`);
      if (manifest !== null) {
        try {
          return JSON.parse(manifest).type ?? "commonjs";
        } catch {
          return null;
        }
      }
      if (dir === "." || dir === "/") return "commonjs";
    }
  };
  // (a module Node loads as CommonJS gives the names its exports lexer finds, which the check does not read)
  const commonJs = (side, file, text) => {
    if (/\.m[jt]s$/u.test(file)) return false;
    if (/\.c[jt]s$/u.test(file)) return true;
    if (packageType(side, file) === "module") return false;
    return /\.tsx?$/u.test(file) || /\b(module|exports|require)\b/u.test(text);
  };
  const relativeTarget = (side, from, specifier) => {
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
    const target = sourceOf(
      path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)),
    );
    return target !== null && trees[side].has(target) ? target : null;
  };
  const exportsMemo = new Map();
  // (the modules being read, a cycle among them not read)
  const active = new Set();
  const exportsOf = (side, file) => {
    const key = `${side}:${file}`;
    if (exportsMemo.has(key)) return exportsMemo.get(key);
    if (active.has(key)) return { names: new Set(), open: `an \`export *\` cycle through ${file}` };
    const result = { names: new Set(), open: null };
    const text = blobOf(side, file);
    const done = () => {
      active.delete(key);
      exportsMemo.set(key, result);
      return result;
    };
    active.add(key);
    if (text === null) return done();
    if (!PARSED.test(file)) {
      result.open = `${file} is no module the check parses`;
      return done();
    }
    if (commonJs(side, file, text)) {
      result.open = `${file} loads as CommonJS`;
      return done();
    }
    const inner = (target) => exportsOf(side, target);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const exported = (node) => hasModifier(node, ts.SyntaxKind.ExportKeyword);
    const declares = (node) => hasModifier(node, ts.SyntaxKind.DeclareKeyword);
    const bound = (name) =>
      ts.isIdentifier(name)
        ? [name.text]
        : name.elements.flatMap((element) =>
            ts.isOmittedExpression(element) ? [] : bound(element.name),
          );
    // the file's own values and types, and its imported names
    const values = new Set();
    const types = new Set();
    const imported = new Map();
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement) && !declares(statement))
        for (const declaration of statement.declarationList.declarations)
          for (const name of bound(declaration.name)) values.add(name);
      else if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          (ts.isEnumDeclaration(statement) &&
            !hasModifier(statement, ts.SyntaxKind.ConstKeyword)) ||
          ts.isModuleDeclaration(statement) ||
          ts.isImportEqualsDeclaration(statement)) &&
        statement.name !== undefined &&
        ts.isIdentifier(statement.name) &&
        !declares(statement)
      )
        values.add(statement.name.text);
      else if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement))
        types.add(statement.name.text);
      else if (
        ts.isImportDeclaration(statement) &&
        statement.importClause !== undefined &&
        !statement.importClause.isTypeOnly
      ) {
        const clause = statement.importClause;
        const from = statement.moduleSpecifier.text;
        if (clause.name) imported.set(clause.name.text, { from, name: "default" });
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))
          imported.set(clause.namedBindings.name.text, { from, name: "*" });
        else if (clause.namedBindings)
          for (const element of clause.namedBindings.elements)
            if (!element.isTypeOnly)
              imported.set(element.name.text, {
                from,
                name: (element.propertyName ?? element.name).text,
              });
      }
    }
    // an exported name is a value when the file or the module it comes from holds it as one; a type is left out, and
    // a name the check cannot place leaves the exports not all read
    const isValue = (from, name) => {
      const target = relativeTarget(side, file, from);
      if (target === null) {
        result.open ??= `${file}'s export from ${JSON.stringify(from)}, which the check does not read`;
        return false;
      }
      if (name === "*") return true;
      const read = inner(target);
      result.open ??= read.open;
      return read.names.has(name);
    };
    const local = (name) => {
      if (values.has(name)) return true;
      if (imported.has(name)) return isValue(imported.get(name).from, imported.get(name).name);
      if (!types.has(name))
        result.open ??= `${file}'s export of ${name}, which the check cannot place`;
      return false;
    };
    const starred = new Map();
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement) && exported(statement) && !declares(statement))
        for (const declaration of statement.declarationList.declarations)
          for (const name of bound(declaration.name)) result.names.add(name);
      else if (
        (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
        exported(statement) &&
        !declares(statement)
      )
        result.names.add(
          hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? "default" : statement.name.text,
        );
      else if (
        (ts.isEnumDeclaration(statement) && !hasModifier(statement, ts.SyntaxKind.ConstKeyword)) ||
        ts.isModuleDeclaration(statement) ||
        ts.isImportEqualsDeclaration(statement)
      ) {
        if (exported(statement) && !declares(statement) && ts.isIdentifier(statement.name))
          result.names.add(statement.name.text);
      } else if (ts.isExportAssignment(statement)) {
        if (statement.isExportEquals) result.open ??= `${file}'s \`export =\``;
        else result.names.add("default");
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        const clause = statement.exportClause;
        const from = statement.moduleSpecifier?.text;
        if (clause !== undefined && ts.isNamedExports(clause)) {
          for (const element of clause.elements) {
            const name = (element.propertyName ?? element.name).text;
            if (!element.isTypeOnly && (from === undefined ? local(name) : isValue(from, name)))
              result.names.add(element.name.text);
          }
        } else if (clause !== undefined) result.names.add(clause.name.text);
        else {
          const target = relativeTarget(side, file, from);
          if (target === null) {
            result.open ??= `${file}'s \`export *\` from ${JSON.stringify(from)}, which the check does not read`;
            continue;
          }
          const read = inner(target);
          result.open ??= read.open;
          for (const name of read.names)
            if (name !== "default") starred.set(name, (starred.get(name) ?? 0) + 1);
        }
      }
    }
    // (a name two `export *` give, which Node leaves out unless both are one binding, is not read)
    for (const [name, count] of starred)
      if (result.names.has(name)) continue;
      else if (count > 1) result.open ??= `${file}'s \`export *\` name ${name}, which two give`;
      else result.names.add(name);
    return done();
  };

  // (a module whose names take the reading past the native stack is not read)
  const namesOf = (side, file) => {
    try {
      return exportsOf(side, file);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      active.clear();
      return { names: new Set(), open: `${file}'s names, nested deeper than the check reads` };
    }
  };

  // each HEAD site, tied where it can be, with its target's names at the base and after the change
  const ties = atHead.map((site) =>
    site.over
      ? { why: "the file's reading takes more steps or nesting than the check follows" }
      : tieOf(site.file, site.path),
  );
  const targets = ties.flatMap((tie) => (tie.target === undefined ? [] : [tie.target]));
  prefetch("base", targets);
  prefetch("head", targets);
  const sites = atHead.map((site, at) => {
    const tie = ties[at];
    const ex =
      tie.target === undefined
        ? null
        : { base: namesOf("base", tie.target), after: namesOf("after", tie.target) };
    return {
      ...site,
      ...tie,
      exports: ex,
      open: ex === null ? null : (ex.base.open ?? ex.after.open),
    };
  });
  const touched = (site) =>
    site.target !== undefined &&
    (changedHead.has(site.target) ||
      changedBase.has(site.target) ||
      [...site.exports.base.names].sort().join() !== [...site.exports.after.names].sort().join());
  // advice: each name read that the target exports at the base and not after, with the change's files that do
  const advised = (site) => {
    if (site.target === undefined || site.open !== null) return [];
    const gone = site.names.filter(
      (name) => site.exports.base.names.has(name) && !site.exports.after.names.has(name),
    );
    if (gone.length > 0)
      prefetch(
        "head",
        [...changedHead].filter((file) => PARSED.test(file)),
      );
    return gone.map((name) => ({
      name,
      went: [...changedHead]
        .filter((file) => file !== site.target && PARSED.test(file) && trees.after.has(file))
        .filter((file) => namesOf("after", file).names.has(name))
        .sort(),
    }));
  };
  const summary = (site) => ({
    file: site.file,
    line: site.line,
    target: site.target ?? null,
    why: site.why ?? null,
    names: site.names,
    stops: [...site.stops].sort((a, b) => a - b),
    open: site.open,
    gone: advised(site),
  });
  const outsideSites = sites.filter((site) => !changedHead.has(site.file));
  return {
    namesAt: (side, file, line) =>
      [
        ...new Set(
          (side === "added" ? atHead : atBase)
            .filter((site) => site.file === file && site.line === line)
            .flatMap((site) => site.names),
        ),
      ].sort(),
    sitesAt: (file, line) =>
      sites.filter((site) => site.file === file && site.line === line).map(summary),
    touched: sites.filter(touched).map(summary),
    untiedOutside: outsideSites.filter((site) => site.target === undefined).length,
  };
}

/**
 * A site's line in the report: its target or why it is not tied, the names seen read, the names it no longer gives
 * (advice), and where the check stops.
 */
export function describeSite(site) {
  return [
    site.target !== null ? `of ${site.target}` : `not tied (${site.why})`,
    `names read, at least: ${site.names.length > 0 ? site.names.join(", ") : "none"}${site.gone
      .map(
        ({ name, went }) =>
          ` (after the move ${site.target} does not export ${name}; ${went.length > 0 ? `${went.join(", ")} does` : "no file of the change does"})`,
      )
      .join("")}`,
    ...(site.open !== null ? [`exports not all read (${site.open})`] : []),
    ...(site.stops.length > 0 ? [`not followed at line ${site.stops.join(", ")}`] : []),
  ].join("; ");
}

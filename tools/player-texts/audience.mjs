import ts from "typescript";
import { compact } from "./vue.mjs";

export function branchConditions(node, atSource = () => true) {
  const guards = [];
  for (let child = node, parent = child.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent)) {
      const statement = ts.isIfStatement(parent);
      const condition = statement ? parent.expression : parent.condition;
      if (!atSource(condition)) continue;
      const test = compact(condition.getText());
      if (child === (statement ? parent.thenStatement : parent.whenTrue)) guards.unshift(test);
      if (child === (statement ? parent.elseStatement : parent.whenFalse))
        guards.unshift(`!(${test})`);
    }
  }
  return guards;
}

export function audienceRules(table) {
  const guardNames = new Set(table.debugGuards);
  const parsed = new Map();
  function requiresDebug(guard) {
    if (!parsed.has(guard)) {
      const tree = ts.createSourceFile("guard.ts", `(${guard})`, ts.ScriptTarget.Latest, true);
      const statement = tree.statements[0];
      parsed.set(
        guard,
        statement && ts.isExpressionStatement(statement) && positive(statement.expression),
      );
    }
    return parsed.get(guard);
  }
  function positive(node) {
    if (ts.isParenthesizedExpression(node)) return positive(node.expression);
    if (ts.isIdentifier(node)) return guardNames.has(node.text);
    if (ts.isPropertyAccessExpression(node) && node.expression.getText() === "props")
      return guardNames.has(node.name.text);
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        return positive(node.left) || positive(node.right);
      if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
        return positive(node.left) && positive(node.right);
    }
    return false;
  }
  const debugFile = (file) => table.debug.some((prefix) => file.startsWith(prefix));
  const debugGuards = (guards, file) =>
    guards.some((guard) => requiresDebug(guard) || table.debugConditions?.[file]?.includes(guard));
  const debugMount = ({ file, tag, name, guards }) =>
    debugGuards(guards, file) || table.debugMounts?.[file]?.[tag]?.includes(name ?? null);
  return { debugFile, debugGuards, debugMount };
}

export function mountContexts(mountMap, { debugFile, debugMount }) {
  const cached = new Map();
  const active = new Set();
  function contexts(file) {
    if (cached.has(file)) return cached.get(file);
    if (active.has(file)) return [{ mounts: [], debug: false }];
    active.add(file);
    const parents = mountMap.get(file) ?? [];
    const routes = parents.flatMap((mount) =>
      contexts(mount.file).map((parent) => ({
        mounts: [mount, ...parent.mounts],
        debug: debugMount(mount) || parent.debug,
      })),
    );
    if (!parents.length) routes.push({ mounts: [], debug: debugFile(file) });
    active.delete(file);
    if (routes.length) cached.set(file, routes);
    return routes;
  }
  return contexts;
}

import ts from "typescript";

/** What a generated module declares, read from its syntax tree. */
export interface ModuleBindings {
  /** The most bindings one function, or the module itself, declares: its own, in its blocks too, not in its functions. */
  readonly most: number;
  /** The expression slots (`e<n>`, `s`) declared anywhere but at the top of a function's body. */
  readonly nested: readonly string[];
  /** How many expression slots are declared at all. */
  readonly slots: number;
}

/**
 * The bindings of `module`: each parameter, `let`, `const`, `var`, catch binding, class and function declaration counts
 * toward the function (or module) whose frame holds it, as a JavaScript engine places it; labels are no bindings.
 */
export function moduleBindings(module: string): ModuleBindings {
  const file = ts.createSourceFile(
    "module.js",
    module,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let most = 0;
  let slots = 0;
  const nested: string[] = [];
  const names = (name: ts.BindingName): number =>
    ts.isIdentifier(name)
      ? 1
      : name.elements.reduce(
          (sum, element) => sum + (ts.isOmittedExpression(element) ? 0 : names(element.name)),
          0,
        );
  // Each scope's count, the innermost last; the stack holds what is open while its nodes are visited.
  const counts: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      if (ts.isFunctionDeclaration(node) && node.name !== undefined)
        counts[counts.length - 1]! += 1;
      counts.push(node.parameters.reduce((sum, parameter) => sum + names(parameter.name), 0));
      ts.forEachChild(node, visit);
      most = Math.max(most, counts.pop()!);
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      counts[counts.length - 1]! += names(node.name);
      if (ts.isIdentifier(node.name) && /^(e\d+|s)$/u.test(node.name.text)) {
        slots += 1;
        // A declaration list, its statement, then the block it stands in: a function's body, or a nested block.
        const block = node.parent.parent.parent;
        if (!(ts.isBlock(block) && ts.isFunctionLike(block.parent))) nested.push(node.name.text);
      }
    } else if (ts.isCatchClause(node) && node.variableDeclaration !== undefined) {
      counts[counts.length - 1]! += names(node.variableDeclaration.name);
      ts.forEachChild(node.block, visit);
      return;
    } else if (ts.isClassDeclaration(node) && node.name !== undefined)
      counts[counts.length - 1]! += 1;
    ts.forEachChild(node, visit);
  };
  counts.push(0);
  visit(file);
  most = Math.max(most, counts.pop()!);
  return { most, nested, slots };
}

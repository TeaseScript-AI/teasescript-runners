import ts from "typescript";

/**
 * The imports of the parsed script `source`, in source order: each import declaration's and `export … from`'s
 * specifier (`dynamic` false), and each `import()` call's first argument, `undefined` when it has none (`dynamic` true).
 */
export function scriptImports(source) {
  const found = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
      found.push({ specifier: node.moduleSpecifier, dynamic: false });
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      found.push({ specifier: node.arguments[0], dynamic: true });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

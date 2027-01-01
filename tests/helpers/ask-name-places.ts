import ts from "typescript";

/** A string that holds an ask's name and that an ask's kind chooses, and the tests and keys that choose it. */
export interface AskNamePlace {
  /** The function or constant at the top of its file that holds it, or the method. */
  readonly owner: string;
  readonly line: number;
  readonly text: string;
  readonly chosenBy: readonly string[];
}

const EQUALITY: readonly ts.SyntaxKind[] = [
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
];

/** Whether leaving `statement` skips what follows it: each way through it ends in a return, a throw or a jump. */
function leaves(statement: ts.Statement): boolean {
  if (ts.isBlock(statement)) return statement.statements.some(leaves);
  if (ts.isIfStatement(statement))
    return (
      statement.elseStatement !== undefined &&
      leaves(statement.thenStatement) &&
      leaves(statement.elseStatement)
    );
  return (
    ts.isReturnStatement(statement) ||
    ts.isThrowStatement(statement) ||
    ts.isBreakOrContinueStatement(statement)
  );
}

/** The value of the constant `name` that code at `from` sees, by the blocks around it; of a destructured one, none. */
function constantValue(name: string, from: ts.Node): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = from; scope !== undefined; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements)
      if (ts.isVariableStatement(statement))
        for (const { name: declared, initializer } of statement.declarationList.declarations)
          if (ts.isIdentifier(declared) && declared.text === name) return initializer;
  }
  return undefined;
}

/**
 * The strings of a source file that hold one of `askNames` where one of `kinds`, an ask's, chooses them, by any of:
 * - a test of a kind that they stand under: an `if`, `? :`, `&&`, `||` or `??`, a `case` or the `default` beside it;
 * - an `if` with such a test that leaves before them;
 * - a kind as their key in an object, or beside them in an object, a list (a `Map`'s entry) or a call's arguments;
 * - and a property with an ask's name whose value holds a kind, the same pair the other way round.
 *
 * A test is of a kind where it compares with one or asks a predicate or a table (`isChoiceAsk(kind)`, `names.get(kind)`)
 * about an expression whose name ends in `kind`; a constant in it counts as its value. An operand position, such as
 * `askText.prefill`, is no name. Types are not read.
 */
export function askNamesChosenByKind(
  file: string,
  text: string,
  askNames: readonly string[],
  kinds: readonly string[],
): readonly AskNamePlace[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const holdsName = new RegExp(`\\b(?:${askNames.join("|")})\\b(?!\\.\\w*$)`, "u");
  const isKind = (node: ts.Node): boolean =>
    ts.isStringLiteralLike(node) && kinds.includes(node.text);
  const testsKind = (node: ts.Node, seen: readonly string[] = []): boolean => {
    if (ts.isBinaryExpression(node) && EQUALITY.includes(node.operatorToken.kind)) {
      const sides = [node.left, node.right];
      if (sides.some(isKind) && !sides.some(ts.isTypeOfExpression)) return true;
    }
    if (
      ts.isCallExpression(node) &&
      /(?:^|\.)(?:is|has|takes|get|includes)(?:[A-Z]\w*)?$/u.test(node.expression.getText()) &&
      node.arguments.some((each) => /kind$/iu.test(each.getText()))
    )
      return true;
    const member = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
    if (ts.isIdentifier(node) && !member && !seen.includes(node.text)) {
      const value = constantValue(node.text, node);
      if (value !== undefined && testsKind(value, [...seen, node.text])) return true;
    }
    return ts.forEachChild(node, (child) => testsKind(child, seen) || undefined) ?? false;
  };

  /** What of a kind chooses `child` in its parent `up`. */
  const choosers = (up: ts.Node, child: ts.Node): readonly ts.Node[] => {
    if (ts.isCaseOrDefaultClause(up))
      return [
        ...up.parent.clauses.flatMap((each) =>
          ts.isCaseClause(each) &&
          each.expression !== child &&
          (each === up || ts.isDefaultClause(up)) &&
          isKind(each.expression)
            ? [each.expression]
            : [],
        ),
        ...tests(up, child).filter((each) => testsKind(each)),
      ];
    if (ts.isPropertyAssignment(up))
      return child !== up.name && ts.isIdentifier(up.name) && kinds.includes(up.name.text)
        ? [up.name]
        : [];
    const beside = ts.isArrayLiteralExpression(up)
      ? up.elements
      : ts.isCallExpression(up)
        ? up.arguments
        : ts.isObjectLiteralExpression(up)
          ? up.properties.filter(ts.isPropertyAssignment).map((each) => each.initializer)
          : null;
    if (beside !== null)
      return beside.filter((each) => each !== child && each.parent !== child && isKind(each));
    return tests(up, child).filter((each) => testsKind(each));
  };
  /** The tests that `child` stands under, or behind, in its parent `up`. */
  const tests = (up: ts.Node, child: ts.Node): readonly ts.Node[] => {
    if (ts.isIfStatement(up)) return child === up.expression ? [] : [up.expression];
    if (ts.isConditionalExpression(up)) return child === up.condition ? [] : [up.condition];
    if (ts.isBinaryExpression(up))
      return child === up.right &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(up.operatorToken.kind)
        ? [up.left]
        : [];
    if (!ts.isBlock(up) && !ts.isSourceFile(up) && !ts.isCaseOrDefaultClause(up)) return [];
    const before = up.statements.filter((each) => each.pos < child.pos);
    return before.flatMap((each) =>
      ts.isIfStatement(each) && (leaves(each.thenStatement) || leaves(each))
        ? [each.expression]
        : [],
    );
  };

  const isName = (node: ts.PropertyName): boolean =>
    (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && askNames.includes(node.text);
  const holdsKind = (node: ts.Expression): boolean =>
    isKind(node) ||
    (ts.isObjectLiteralExpression(node) &&
      node.properties.some((each) => ts.isPropertyAssignment(each) && isKind(each.initializer)));

  const places: AskNamePlace[] = [];
  const visit = (node: ts.Node): void => {
    const string =
      ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) ? node.text : null;
    const names = string !== null && holdsName.test(string);
    const pairs = ts.isPropertyAssignment(node) && isName(node.name) && holdsKind(node.initializer);
    if (names || pairs) {
      const chosenBy = pairs ? [node.initializer.getText()] : [];
      let owner = "";
      for (
        let child: ts.Node = node, up = node.parent;
        up !== undefined;
        child = up, up = up.parent
      ) {
        chosenBy.push(...choosers(up, child).map((each) => each.getText()));
        if (
          (ts.isFunctionDeclaration(up) ||
            ts.isMethodDeclaration(up) ||
            ts.isVariableDeclaration(up)) &&
          up.name !== undefined
        )
          owner = up.name.getText();
      }
      if (chosenBy.length > 0)
        places.push({
          owner,
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          text: string ?? node.getText(),
          chosenBy: chosenBy.map((each) => each.replace(/\s+/gu, " ")),
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return places;
}

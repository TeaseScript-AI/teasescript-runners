/**
 * Keeps a new kind of expression from passing through `src/runtime/` without a word (#9247). The `kind` of an
 * expression of the plan, a value whose type or a part of it is assignable to `ExpressionPlan`, is read there in one
 * form: as the subject of a `switch` that names every kind its type has, without a `default`. Every other read is
 * reported: a comparison, a kind taken into a variable, a table asked by it. What a key or a `case` says is read from its
 * type, so a constant counts as its text, and a `case` that may be one of several kinds names none.
 *
 * Unseen: a kind read through a type that is no expression's (`any`, `{ kind: string }`), by a key typed as any `string`,
 * by `Reflect.get`, or by a destructuring assignment to a name that exists; an expression told apart by another field
 * (`"callee" in expression`); and a test in a function elsewhere that the runtime calls. A whole `switch` passes without
 * a `satisfies never` after it: when a kind is added this check reports it, also where `tsc` does not.
 */
import { globSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { refuseRunAlone } from "../type-core/run-alone.mjs";

refuseRunAlone(import.meta, "expression-kinds", "--checks");

const MODEL = "src/plan/model.ts";

const INSTEAD =
  "ask a shared answer (`callTarget`, `temporaryRead` and the others in src/plan/expression-children.ts, `storeTarget`), " +
  "or give each kind its case in a `switch` without a `default`; where every case returns, end it with `satisfies never`.";

/** The diagnostics of the runtime of the repository at `root`. */
export function checkExpressionKinds(root) {
  const files = globSync("src/runtime/**/*.ts", { cwd: root })
    .map((file) => file.split(sep).join("/"))
    .sort();
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  for (const file of [MODEL, ...files]) project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return expressionKindDiagnostics(project.getProgram().compilerObject, root, files);
}

/**
 * @param {ts.Program} program
 * @param {string} root
 * @param {readonly string[]} files
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function expressionKindDiagnostics(program, root, files) {
  const checker = program.getTypeChecker();
  /** The types that the value of `node` can have, a type parameter by what it extends, without `null` and `undefined`. */
  const typesOf = (node) => {
    const own = checker.getTypeAtLocation(node);
    const type = checker.getNonNullableType(checker.getBaseConstraintOfType(own) ?? own);
    return type.isUnion() ? type.types : [type];
  };
  const union = program
    .getSourceFile(resolve(root, MODEL))
    ?.statements.find(
      (each) => ts.isTypeAliasDeclaration(each) && each.name.text === "ExpressionPlan",
    );
  if (union === undefined) throw new Error(`${MODEL} declares no type ExpressionPlan`);
  const expression = checker.getTypeAtLocation(union.name);
  // (`any` and a type that comes to `never` are assignable too, and have no field)
  const holdsExpression = (node) =>
    typesOf(node).some(
      (type) =>
        checker.getPropertyOfType(type, "kind") !== undefined &&
        checker.isTypeAssignableTo(type, expression),
    );
  /** Whether the key that the expression `node` gives can be `kind`. */
  const canBeKind = (node) =>
    typesOf(node).some((type) => type.isStringLiteral() && type.value === "kind");

  /** The node that reads an expression's kind at `node`, or `null`: `copy.kind = …` only writes one. */
  const kindRead = (node) => {
    const { parent } = node;
    if (
      parent !== undefined &&
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.left === node
    )
      return null;
    if (ts.isPropertyAccessExpression(node))
      return node.name.text === "kind" && holdsExpression(node.expression) ? node : null;
    if (ts.isElementAccessExpression(node))
      return canBeKind(node.argumentExpression) && holdsExpression(node.expression) ? node : null;
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      node.dotDotDotToken === undefined
    ) {
      const name = node.propertyName ?? node.name;
      const kind = ts.isComputedPropertyName(name)
        ? canBeKind(name.expression)
        : name.text === "kind";
      return kind && holdsExpression(node.parent) ? node : null;
    }
    return null;
  };

  /** What is wrong with `read`, or `null` where it is the subject of a whole `switch`. */
  const fault = (read) => {
    let subject = read;
    while (ts.isParenthesizedExpression(subject.parent)) subject = subject.parent;
    const at = subject.parent;
    const kinds = typesOf(read);
    // (a subject that can be other texts than the plan's kinds has no list of kinds to hold its cases to)
    if (
      !ts.isSwitchStatement(at) ||
      at.expression !== subject ||
      !kinds.every((type) => type.isStringLiteral())
    )
      return `Nothing here fails once the plan has a new kind of expression: ${INSTEAD}`;
    const { clauses } = at.caseBlock;
    if (clauses.some(ts.isDefaultClause))
      return `This \`default\` takes a new kind of expression without a word: ${INSTEAD}`;
    const named = new Set(
      clauses.map((clause) => checker.getTypeAtLocation(clause.expression).value),
    );
    const missing = kinds
      .filter((type) => !named.has(type.value))
      .map((type) => `\`${type.value}\``)
      .sort();
    if (missing.length === 0) return null;
    const more = missing.length > 3 ? ` and ${missing.length - 3} more` : "";
    return `This \`switch\` has no case for ${missing.slice(0, 3).join(", ")}${more}: ${INSTEAD}`;
  };

  const diagnostics = [];
  for (const fileName of files) {
    const file = program.getSourceFile(resolve(root, fileName));
    if (file === undefined) throw new Error(`${fileName} is not in the program`);
    const pending = [file];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      ts.forEachChild(node, (child) => {
        pending.push(child);
      });
      const read = kindRead(node);
      const message = read === null ? null : fault(read);
      if (message === null) continue;
      const { line, character } = file.getLineAndCharacterOfPosition(read.getStart(file));
      diagnostics.push({
        fileName: relative(root, file.fileName).split(sep).join("/"),
        line: line + 1,
        column: character + 1,
        message,
      });
    }
  }
  return diagnostics.sort(
    (a, b) =>
      files.indexOf(a.fileName) - files.indexOf(b.fileName) ||
      a.line - b.line ||
      a.column - b.column,
  );
}

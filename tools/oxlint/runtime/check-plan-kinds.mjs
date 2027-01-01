/**
 * Keeps a new kind of expression or instruction from passing through `src/runtime/` without a word (#9247, #9279). The
 * `kind` of an expression of the plan, or of what a play's facts say of an instruction, a value whose type or a part of
 * it is assignable to one of `KINDS`, is read there as the subject of a `switch` that names every kind its type has,
 * without a `default`. An instruction's may also be read where every other kind throws at once: one kind's in an `if`
 * (`if (site?.kind !== "lock" || …) throw …`), several by the `switch`'s `default`. That is an entry that refuses a place
 * not its own: a new kind is then heard when a play reaches it, not before. Every other read is reported: a comparison, a
 * kind taken into a variable, a table asked by it. What a key or a `case` says is read from its type, so a constant
 * counts as its text, and a `case` that may be one of several kinds names none.
 *
 * Unseen: a kind read through a type that is none of them (`any`, `{ kind: string }`), by a key typed as any `string`,
 * by `Reflect.get`, or by a destructuring assignment to a name that exists; one told apart by another field
 * (`"callee" in expression`); and a test in a function elsewhere that the runtime calls. A whole `switch` passes without
 * a `satisfies never` after it: when a kind is added this check reports it, also where `tsc` does not.
 */
import { globSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { refuseRunAlone } from "../type-core/run-alone.mjs";

refuseRunAlone(import.meta, "plan-kinds", "--checks");

const WHOLE =
  "give each kind its case in a `switch` without a `default`; where every case returns, end it with `satisfies never`";
/** What has a kind in the plan: its type and where that stands, its name in a message, and what to do instead. */
const KINDS = [
  {
    file: "src/plan/model.ts",
    type: "ExpressionPlan",
    what: "expression",
    mayThrow: false,
    instead:
      "ask a shared answer (`callTarget`, `temporaryRead` and the others in src/plan/expression-children.ts, " +
      `\`storeTarget\`), or ${WHOLE}.`,
  },
  {
    file: "src/plan/program-facts.ts",
    type: "ProgramSite",
    what: "instruction",
    mayThrow: true,
    instead:
      "ask a shared answer (`hasRole`, `callsFunction` and `playsMedia` in src/plan/instruction-roles.ts); where no " +
      'other kind can be meant, throw for it at once (`if (site.kind !== "lock") throw …`, or for several kinds a ' +
      `\`switch\` whose \`default\` throws); or ${WHOLE}.`,
  },
];

/** The diagnostics of the runtime of the repository at `root`. */
export function checkPlanKinds(root) {
  const files = globSync("src/runtime/**/*.ts", { cwd: root })
    .map((file) => file.split(sep).join("/"))
    .sort();
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  for (const file of [...KINDS.map((each) => each.file), ...files])
    project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return planKindDiagnostics(project.getProgram().compilerObject, root, files);
}

/** Whether `statement`, or the first one of a block, throws. */
const throws = (statement) =>
  statement !== undefined &&
  (ts.isThrowStatement(statement) || (ts.isBlock(statement) && throws(statement.statements[0])));

/**
 * @param {ts.Program} program
 * @param {string} root
 * @param {readonly string[]} files
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function planKindDiagnostics(program, root, files) {
  const checker = program.getTypeChecker();
  /** The types that the value of `node` can have, a type parameter by what it extends, without `null` and `undefined`. */
  const typesOf = (node) => {
    const own = checker.getTypeAtLocation(node);
    const type = checker.getNonNullableType(checker.getBaseConstraintOfType(own) ?? own);
    return type.isUnion() ? type.types : [type];
  };
  const unions = KINDS.map((each) => {
    const union = program
      .getSourceFile(resolve(root, each.file))
      ?.statements.find((one) => ts.isTypeAliasDeclaration(one) && one.name.text === each.type);
    if (union === undefined) throw new Error(`${each.file} declares no type ${each.type}`);
    return { ...each, union: checker.getTypeAtLocation(union.name) };
  });
  /** The one of KINDS that the value of `node` can be, or undefined. */
  const heldBy = (node) => {
    // (`any` and a type that comes to `never` are assignable too, and have no field)
    const types = typesOf(node).filter((type) => checker.getPropertyOfType(type, "kind"));
    return unions.find(({ union }) =>
      types.some((type) => checker.isTypeAssignableTo(type, union)),
    );
  };
  /** Whether the key that the expression `node` gives can be `kind`. */
  const canBeKind = (node) =>
    typesOf(node).some((type) => type.isStringLiteral() && type.value === "kind");

  /** Whose kind is read at `node`, one of KINDS, or undefined: `copy.kind = …` only writes one. */
  const kindRead = (node) => {
    const { parent } = node;
    if (
      parent !== undefined &&
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.left === node
    )
      return undefined;
    if (ts.isPropertyAccessExpression(node))
      return node.name.text === "kind" ? heldBy(node.expression) : undefined;
    if (ts.isElementAccessExpression(node))
      return canBeKind(node.argumentExpression) ? heldBy(node.expression) : undefined;
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      node.dotDotDotToken === undefined
    ) {
      const name = node.propertyName ?? node.name;
      const kind = ts.isComputedPropertyName(name)
        ? canBeKind(name.expression)
        : name.text === "kind";
      return kind ? heldBy(node.parent) : undefined;
    }
    return undefined;
  };

  /** Whether `read` is compared in an `if` that throws at once for every kind but the one it is compared with. */
  const isThrownFor = (read) => {
    let at = read.parent;
    if (
      !ts.isBinaryExpression(at) ||
      at.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      return false;
    for (; !ts.isIfStatement(at.parent); at = at.parent) {
      if (ts.isParenthesizedExpression(at.parent)) continue;
      if (!ts.isBinaryExpression(at.parent)) return false;
      const { operatorToken, right } = at.parent;
      // (after an `&&` only what is asked last decides)
      const isLast = operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && right === at;
      if (operatorToken.kind !== ts.SyntaxKind.BarBarToken && !isLast) return false;
    }
    return at.parent.expression === at && throws(at.parent.thenStatement);
  };

  /** What is wrong with `read`, the kind of one of KINDS, or `null` where a new kind is heard. */
  const fault = (read, { what, mayThrow, instead }) => {
    if (mayThrow && isThrownFor(read)) return null;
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
      return `Nothing here fails once the plan has a new kind of ${what}: ${instead}`;
    const { clauses } = at.caseBlock;
    const other = clauses.find(ts.isDefaultClause);
    if (mayThrow && throws(other?.statements[0])) return null;
    if (other !== undefined)
      return `This \`default\` takes a new kind of ${what} without a word: ${instead}`;
    const named = new Set(
      clauses.map((clause) => checker.getTypeAtLocation(clause.expression).value),
    );
    const missing = kinds
      .filter((type) => !named.has(type.value))
      .map((type) => `\`${type.value}\``)
      .sort();
    if (missing.length === 0) return null;
    const more = missing.length > 3 ? ` and ${missing.length - 3} more` : "";
    return `This \`switch\` has no case for ${missing.slice(0, 3).join(", ")}${more}: ${instead}`;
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
      const held = kindRead(node);
      const message = held === undefined ? null : fault(node, held);
      if (message === null) continue;
      const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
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

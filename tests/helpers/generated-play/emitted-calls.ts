import ts from "typescript";

/**
 * long-comment -- the uses of `rt` the check admits and refuses, and what it does not follow, which its callers rely on
 * Each name a generated module reads from `rt`, with whether it calls it there, in the order first read, from the
 * module's syntax tree: strings, comments, regexes and a template's text are no reads, and a name is the whole
 * identifier, escapes resolved. `rt` may appear only as the first parameter of exactly `program(rt)` or the debug
 * form's `program(rt, d)` (`programParameters`), as that of the function `rt.fixedValues` is given, whose library is
 * part of the whole one (`givenToFixedValues`), and as the object of `rt.<name>`, which is called (`(rt.<name>)()` and
 * `rt.<name>?.()` are calls) or compared or returned (`isComparedOrReturned`); any other use (`rt[name]`,
 * `const { say } = rt`, `const r = rt`, `rt?.say`, another binding of `rt`, `new rt.<name>()`, a store into
 * `rt.<name>`) is refused, since what it reads or does would go unseen.
 *
 * So every `rt.<name>` the text reads is the library's, every one called directly is a function, and an uncalled one is
 * only compared with `===`/`!==` or returned. This reads names and their syntax, not data flow: a value that leaves
 * through `return` is not followed, and what `d` is given or does is not checked.
 */
export function emittedEntries(module: string): ReadonlyMap<string, boolean> {
  const names = new Map<string, boolean>();
  const file = ts.createSourceFile(
    "module.js",
    module,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const refuse = (node: ts.Node): never => {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    throw new Error(
      `A generated module uses rt other than as rt.<name>, which the check does not read, at ${line + 1}:${character + 1}: ${JSON.stringify(node.parent.getText(file).slice(0, 60))}.`,
    );
  };
  let parameters = 0;
  // Without recursion, so that a deep module's tree does not exhaust the stack.
  const work: ts.Node[] = [file];
  while (work.length > 0) {
    const node = work.pop()!;
    // Children are pushed in reverse, so that names come off in source order.
    const children: ts.Node[] = [];
    node.forEachChild((child) => void children.push(child));
    for (let index = children.length - 1; index >= 0; index -= 1) work.push(children[index]!);
    if (!ts.isIdentifier(node) || ts.idText(node) !== "rt") continue;
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) continue;
    if (ts.isPropertyAssignment(parent) && parent.name === node) continue;
    if (
      ts.isParameter(parent) &&
      parent.name === node &&
      ts.isFunctionDeclaration(parent.parent) &&
      parent.parent.name !== undefined &&
      ts.idText(parent.parent.name) === "program" &&
      programParameters(parent.parent.parameters) &&
      (parameters += 1) === 1
    )
      continue;
    if (ts.isParameter(parent) && parent.name === node && givenToFixedValues(parent)) continue;
    if (
      !ts.isPropertyAccessExpression(parent) ||
      parent.expression !== node ||
      parent.questionDotToken !== undefined ||
      !ts.isIdentifier(parent.name)
    )
      refuse(node);
    // EVIDENCE: the condition above refused every other parent.
    const access = parent as ts.PropertyAccessExpression;
    let use: ts.Node = access;
    while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
    const called = ts.isCallExpression(use.parent) && use.parent.expression === use;
    if (!called && !isComparedOrReturned(use)) refuse(node);
    const name = ts.idText(access.name);
    names.set(name, (names.get(name) ?? false) || called);
  }
  return names;
}

/** Whether `program`'s parameters are exactly `(rt)` or `(rt, d)`: those names in that order, no default and no rest. */
function programParameters(parameters: ts.NodeArray<ts.ParameterDeclaration>): boolean {
  const names = ["rt", "d"];
  return (
    parameters.length >= 1 &&
    parameters.length <= names.length &&
    parameters.every(
      (parameter, at) =>
        ts.isIdentifier(parameter.name) &&
        ts.idText(parameter.name) === names[at] &&
        parameter.initializer === undefined &&
        parameter.dotDotDotToken === undefined,
    )
  );
}

/** Whether `parameter` is the only one, plain, of the arrow function in `rt.fixedValues((rt) => …)`. */
function givenToFixedValues(parameter: ts.ParameterDeclaration): boolean {
  const made = parameter.parent;
  return (
    ts.isArrowFunction(made) &&
    made.parameters.length === 1 &&
    parameter.initializer === undefined &&
    parameter.dotDotDotToken === undefined &&
    ts.isCallExpression(made.parent) &&
    made.parent.arguments.length === 1 &&
    made.parent.expression.getText() === "rt.fixedValues"
  );
}

/**
 * Whether `use`, an `rt.<name>` that is not called, is an operand of `===` or `!==` or the value of a `return`: the
 * only places generated code reads an entry it does not call (`rt.EXIT`). Any other place (`new`, a template's tag,
 * `(0, rt.x)()`, a store, `delete`, `++`, a value passed on) could invoke or change what is read, so it is refused. A
 * returned value is not followed further (`emittedEntries`).
 */
function isComparedOrReturned(use: ts.Node): boolean {
  const parent = use.parent;
  if (ts.isReturnStatement(parent)) return parent.expression === use;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
  );
}

/**
 * The names `module` reads from `rt` that `library`, its entries by name, lacks, each as `rt.<name>`, and those it calls
 * that `library` has as no function, as `rt.<name>()`; empty when the library has them all.
 */
export function missingEntries(module: string, library: ReadonlyMap<string, unknown>): string[] {
  return missingFrom(emittedEntries(module), library);
}

/** `missingEntries` of names `emittedEntries` gave. */
export function missingFrom(
  names: ReadonlyMap<string, boolean>,
  library: ReadonlyMap<string, unknown>,
): string[] {
  const missing: string[] = [];
  for (const [name, called] of names) {
    if (!library.has(name)) missing.push(`rt.${name}`);
    else if (called && typeof library.get(name) !== "function") missing.push(`rt.${name}()`);
  }
  return missing;
}

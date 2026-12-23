/*
 * long-comment -- invariant: what the check reads, the closed forms it admits, and what it cannot see
 * A finished message is for people: no code decides by its words (#8077). A worded text is a `string` property that
 * `WORDED` names (a diagnostic's `message`, a refusal's `what`, an owed check's `target`), read in `src/` outside the
 * folders of `OUTSIDE`; a name whose text is put into one, and a parameter named `message`, hold one from their start,
 * but for a `target`, which begins as a place's plain name. A property typed as a closed list of literals is a tag and
 * may be compared. Where a worded text goes is a closed list: into a worded field, a longer text, a callback whose type
 * names the parameter `message`, or a name that is then followed: a variable, a field of `src/`, a parameter there, or a
 * function that returns it, by its calls; whether there is one may be asked (`undefined`, `null`, `""`, `typeof`), and
 * the work of making it charged by its length (`CHARGES`). Every other use is reported, right code too: a name that
 * holds a worded text once counts as one throughout, so give another text another name. What stands today is in
 * `LISTED`, which may only shrink.
 *
 * It cannot see a text taken out of a whole diagnostic (`JSON.stringify(d)`, a computed name, an `any`) or read back
 * from a list, a map or a promise, a field named in brackets or written by another operator than `=`, what a sentence
 * function gives before it is put anywhere, a sentence that reaches its message through a later assignment to a
 * variable, a callback that calls its `message` otherwise, a parameter of a type parameter's type, a call through an
 * interface, a field of another name read through another type than it was put in by, a sentence that begins in such a
 * field, or what later code does with a listed use's result or a new caller with a listed function. There only the
 * reworded compiles stand (`tests/helpers/type-core/rewording/`), for what their scripts publish.
 */
import { resolve, relative, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { refuseRunAlone } from "./run-alone.mjs";

refuseRunAlone(import.meta, "message-words");

/** What the check leaves out: the words' own home, and the code that runs a script, which reads no compiler message. */
const OUTSIDE = ["src/type-inference/core/messages/", "src/runtime/", "src/compiler/javascript/"];

const CORE = "src/type-inference/core/";
const PLAN = `${CORE}check-result/runtime-plan.ts`;
const PLACES = `${CORE}check-result/function-places.ts`;
const JOIN = `${CORE}check-result/invocation-checks.ts`;
const ROUTE = `${CORE}backend.ts`;
const RESULT = `${CORE}result.ts`;
const COPIES = `${CORE}check-result/changed-copies.ts`;
const USES = `${CORE}consumers/operations/uses.ts`;

/** The names a worded text goes by, each with where a declaration of it is one: the start of its file's path. */
const WORDED = new Map([
  ["message", "src/"],
  ["what", "src/type-inference/"],
  ["target", RESULT],
  ["on", RESULT],
  ["arguments", RESULT],
  ["gate", "src/diagnostics.ts"],
]);

/** Today's uses, each by its file, function and text, with the step of #8077 that removes it: it may only shrink. */
const LISTED = [
  // a check's place, read back from its label
  [PLAN, "fallbackSteps", "target === name", "3a"],
  [PLAN, "fallbackSteps", "target.startsWith(`${name}.`)", "3a"],
  [PLAN, "fallbackSteps", 'target.slice(name.length + 1).split(".")', "3a"],
  [PLAN, "runtimeChecks", "obligation.target === contracts.destination(store)", "5a"],
  [PLAN, "ownCheck", "obligation.target === destination", "5a"],
  [PLAN, "partChecksOf", "obligation.target.startsWith(`${destination}.`)", "5a"],
  [PLAN, "partChecksOf", 'obligation.target.slice(destination.length + 1).split(".")', "5a"],
  [
    `${CORE}admission/boundaries.ts`,
    "boundaryFor",
    "keptParts(admission.work, here.target, `${here.site.file}:${here.site.start}`)",
    "5a",
  ],
  [PLACES, "returnOwesNothing", "target !== `${this.contracts.destination(store)}.result`", "5c"],
  [
    PLACES,
    "#untypedBecause",
    "diagnostic.obligation.target !== this.contracts.destination(store)",
    "5c",
  ],
  [
    PLACES,
    "#untypedOverAllCalls",
    "diagnostic.obligation.target === this.contracts.destination(store)",
    "5c",
  ],
  // a refusal, known by its sentence
  [`${CORE}slice-syntax.ts`, "screenReads", "refusal.what === UNION_READ", "3c"],
  [
    `${CORE}check-result/slice-index.ts`,
    "OutsideContract.constructor",
    "LIMIT_REASONS.includes(what)",
    "3c",
  ],
  [ROUTE, "CandidateOutsideSlice.constructor", "LIMIT_REASONS.includes(what)", "3c"],
  [ROUTE, "outsideSlice", "outside.what === VALUE_DEPTH", "3c"],
  // a lost change's error, or the reason there is none, in one text
  [COPIES, "changedCopies", "found === NULL_ONLY", "3d"],
  [COPIES, "changedCopies", "found === NULL_ONLY", "3d"],
  [COPIES, "changedCopies", "found === UNPROVED", "3d"],
  // two attempts at one call, compared with their words
  [JOIN, "note", "keys.set(key, [from, to])", "5b"],
  // a finished message, found again or ordered by its text
  [`${CORE}check-result/check-result.ts`, "bySite", "a.message < b.message", "6"],
  [`${CORE}check-result/check-result.ts`, "bySite", "a.message > b.message", "6"],
  [ROUTE, "withRunChecked", "actionable.has(publishedKey(outside.file, list[at]!))", "6"],
  [ROUTE, "diagnostics", "left.get(mark)", "6"],
  [ROUTE, "diagnostics", "left.set(mark, n - 1)", "6"],
  [ROUTE, "heard", "marked.push(publishedKey(file, published))", "6"],
  [ROUTE, "heard", "actionable.add(publishedKey(file, published))", "6"],
  // the parser's and the name pass's report of one name; the type check's and the presentation check's of one value
  ["src/compiler.ts", "checkProject", "reported.has(diagnosticKey(diagnostic))", "6"],
  ["src/compiler.ts", "checkProject", "reported.has(diagnosticKey(diagnostic))", "6"],
  [
    "src/compiler.ts",
    "checkProject",
    "files[index]!.result.semanticDiagnostics.map(diagnosticKey)",
    "6",
  ],
  ["src/compiler.ts", "checkProject", "diagnostics.map(diagnosticKey)", "6"],
  // no message: words that `uses.ts` tells the graph's uses apart by, which only lack a type
  [USES, "uses", 'what === "index"', "3c"],
  [USES, "uses", 'what === "index"', "3c"],
  [USES, "uses", 'what === "range bound"', "3c"],
  [USES, "uses", 'what === "condition"', "3c"],
  [USES, "uses", 'what === "condition"', "3c"],
  [USES, "uses", 'what === "dict key"', "3c"],
  [USES, "uses", 'what === "dict key"', "3c"],
];

export function checkMessageWords(root) {
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  project.addSourceFilesAtPaths(resolve(root, "src/**/*.ts"));
  return messageWordDiagnostics(project.getProgram().compilerObject, root, LISTED);
}

/** The check's diagnostics for `program`'s files under `root`'s `src/`, but the uses `listed` holds. */
export function messageWordDiagnostics(program, root, listed) {
  const checker = program.getTypeChecker();
  const pathOf = (source) => relative(root, source.fileName).split(sep).join("/");
  const inSource = (node) => pathOf(node.getSourceFile()).startsWith("src/");
  const isChecked = (source) => !OUTSIDE.some((folder) => pathOf(source).startsWith(folder));
  /** Every name in `src/` by its text, so that a symbol's uses are found without asking each. */
  const named = new Map();
  const reads = [];
  const slots = [];
  const parameters = [];
  for (const source of program.getSourceFiles()) {
    if (!inSource(source)) continue;
    const checked = isChecked(source);
    const visit = (node) => {
      if (isName(node)) {
        const list = named.get(node.text);
        if (list === undefined) named.set(node.text, [node]);
        else list.push(node);
      }
      if (checked) {
        if (
          (ts.isPropertyAccessExpression(node) && WORDED.has(node.name.text)) ||
          (ts.isBindingElement(node) && WORDED.has((node.propertyName ?? node.name).text))
        )
          reads.push(node);
        const slot = slotOf(node);
        if (slot !== undefined && WORDED.has(slot.name) && slot.name !== "target") slots.push(slot);
        // (one that is also a field, `constructor(readonly what: string)`, holds what the field does)
        if (
          ts.isParameter(node) &&
          (node.name.text === "message" ||
            (ts.isParameterPropertyDeclaration(node, node.parent) &&
              WORDED.has(node.name.text) &&
              node.name.text !== "target" &&
              pathOf(source).startsWith(WORDED.get(node.name.text))))
        )
          parameters.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  /** Whether a type holds free text: a `string`, alone or in a union, not a closed list of literals. */
  const isText = (type) =>
    partsOf(type).some(
      (each) => (each.flags & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral)) !== 0,
    );
  /** Whether a text may stand behind a type: one that holds a text, or one that takes any, as `unknown` does. */
  const mayBeText = (type) =>
    isText(type) ||
    (type.flags & ts.TypeFlags.TypeParameter) !== 0 ||
    checker.isTypeAssignableTo(checker.getStringType(), type);
  /** Whether `type`'s property `name` holds a worded text. */
  const isWorded = (type, name) => {
    const receiver = checker.getNonNullableType(type);
    const property = checker.getPropertyOfType(receiver, name);
    if (property === undefined || !isText(checker.getTypeOfSymbol(property))) return false;
    if (
      property.declarations?.some((each) =>
        pathOf(each.getSourceFile()).startsWith(WORDED.get(name)),
      )
    )
      return true;
    // (an error's own message: one of `src/`'s classes, or a caught `Error`, which may be one; a `RangeError` is the
    // engine's)
    return (
      name === "message" &&
      partsOf(receiver).some(
        ({ symbol }) => symbol?.name === "Error" || symbol?.declarations?.some(inSource),
      )
    );
  };

  const found = [];
  const report = (node) => found.push(node);
  const followed = new Set();
  /** The uses of a declaration by its name, or by the name an import gives it, those names left out. */
  const usesOf = (name) => {
    const texts = new Set([name.text]);
    for (const { parent } of named.get(name.text) ?? [])
      if (isSpecifier(parent)) texts.add(parent.name.text);
    // (by declaration: a member read through an instance can have a symbol of its own, and a parameter property has two)
    return [...texts]
      .flatMap((text) => named.get(text) ?? [])
      .filter((use) => {
        if (use === name || isSpecifier(use.parent)) return false;
        if (isPicked(use))
          return (
            checker
              .getTypeAtLocation(use.parent.parent)
              .getProperty(use.text)
              ?.declarations?.includes(name.parent) ?? false
          );
        const at = ts.isShorthandPropertyAssignment(use.parent)
          ? checker.getShorthandAssignmentValueSymbol(use.parent)
          : checker.getSymbolAtLocation(use);
        return at !== undefined && (aliased(at).declarations?.includes(name.parent) ?? false);
      });
  };
  const aliased = (symbol) =>
    (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
  const followName = (name) => {
    if (followed.has(name)) return;
    followed.add(name);
    if (!isName(name)) return report(name);
    for (const use of usesOf(name)) {
      const { parent } = use;
      if (isPicked(use)) followName(parent.name);
      // (a field, read where it was not written; its other writes say nothing of this one)
      else if (memberAt(use) !== use) follow(memberAt(use));
      else if (!(ts.isPropertyAssignment(parent) && parent.name === use)) follow(use);
    }
  };
  /**
   * A text put into the property `name` of an object of type `type`: it is followed there, whatever the field is called,
   * where `src/` declares it; a worded field's reads are read already.
   */
  const followInto = (type, name, at) => {
    const types = partsOf(type);
    if (WORDED.has(name) && types.some((each) => isWorded(each, name))) return undefined;
    const declared = types
      .flatMap((each) => checker.getPropertyOfType(each, name)?.declarations ?? [])
      .filter((each) => inSource(each) && each.name !== undefined && isName(each.name));
    if (declared.length === 0) return report(at);
    for (const each of new Set(declared)) followName(each.name);
    return undefined;
  };
  /** Every use of the function or getter `declared`, whose result is a worded text. */
  const followResult = (declared, at) => {
    const holder = declared.parent;
    // (a function expression's own name is seen inside it alone)
    const name =
      ts.isVariableDeclaration(holder) ||
      ts.isPropertyDeclaration(holder) ||
      ts.isPropertyAssignment(holder)
        ? holder.name
        : declared.name;
    if (name === undefined) {
      const joined = joinOf(holder, "map");
      return joined === undefined ? report(at) : follow(joined);
    }
    return isName(name) ? followCalls(name, ts.isGetAccessorDeclaration(declared)) : report(at);
  };
  /** Every use of the function named `name`, or of a getter, as what it gives. */
  const followCalls = (name, getter = false) => {
    if (followed.has(name)) return;
    followed.add(name);
    for (const use of usesOf(name)) {
      const callee = memberAt(use);
      if (getter) follow(callee);
      else if (ts.isCallExpression(callee.parent) && callee.parent.expression === callee)
        follow(callee.parent);
      else if (!ts.isTypeNode(callee.parent)) {
        // (handed on: who calls it is seen where a function of `src/` takes it under a name)
        const taken = parameterOf(callee);
        if (taken !== undefined && isName(taken.name)) followCalls(taken.name);
        else report(callee.parent);
      }
    }
  };
  /** The parameter that takes the argument `node`, where a function of `src/` with a body declares it alone. */
  const parameterOf = (node) => {
    const call = node.parent;
    if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || call.expression === node)
      return undefined;
    const declared = bodyOf(checker.getResolvedSignature(call)?.declaration);
    if (declared === undefined || !inSource(declared)) return undefined;
    const parameters = declared.parameters.filter((each) => each.name.getText() !== "this");
    const parameter = parameters[call.arguments.indexOf(node)];
    return parameter?.dotDotDotToken === undefined ? parameter : undefined;
  };
  /** Where the worded text at `node` goes: on, by a form the check admits, else a finding. */
  const follow = (node) => {
    // (narrowed to something else than a text, as past a `typeof`)
    if (!mayBeText(checker.getTypeAtLocation(node))) return undefined;
    const up = node.parent;
    // (a cast to a closed list compares it with one)
    if (ts.isAsExpression(up) && !mayBeText(checker.getTypeAtLocation(up))) return report(up);
    if (
      ts.isParenthesizedExpression(up) ||
      ts.isAsExpression(up) ||
      ts.isNonNullExpression(up) ||
      ts.isSatisfiesExpression(up)
    )
      return follow(up);
    if (ts.isTemplateSpan(up)) return follow(up.parent);
    if (ts.isConditionalExpression(up)) return up.condition === node ? undefined : follow(up);
    if (
      ts.isTypeOfExpression(up) ||
      ts.isExpressionStatement(up) ||
      ts.isIfStatement(up) ||
      (ts.isPrefixUnaryExpression(up) && up.operator === ts.SyntaxKind.ExclamationToken)
    )
      return undefined;
    if (ts.isBinaryExpression(up)) {
      const kind = up.operatorToken.kind;
      if (ONWARD.has(kind)) return follow(up);
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken)
        return up.left === node ? undefined : follow(up);
      const other = up.left === node ? up.right : up.left;
      if (EQUALITY.has(kind) && isNothing(other)) return undefined;
      if (kind === ts.SyntaxKind.EqualsToken) return up.left === node ? undefined : followWrite(up);
      return report(up);
    }
    if (ts.isShorthandPropertyAssignment(up) || ts.isPropertyAssignment(up)) {
      if (up.initializer !== undefined && up.initializer !== node) return report(up);
      const name = up.name.text;
      return name === undefined ? report(up) : followInto(typeWith(up.parent, name), name, up);
    }
    if (ts.isArrayLiteralExpression(up)) {
      const joined = joinOf(up);
      return joined === undefined ? report(up) : follow(joined);
    }
    if (ts.isVariableDeclaration(up) || ts.isPropertyDeclaration(up)) return followName(up.name);
    if (ts.isReturnStatement(up) || (ts.isArrowFunction(up) && up.body === node)) {
      let declared = up;
      while (!ts.isFunctionLike(declared)) declared = declared.parent;
      return followResult(declared, up);
    }
    if ((ts.isCallExpression(up) || ts.isNewExpression(up)) && up.expression !== node) {
      const parameter = parameterOf(node);
      if (parameter !== undefined) return followName(parameter.name);
      return isErrorCall(up) || isReportCall(up, node) ? undefined : report(up);
    }
    if (ts.isPropertyAccessExpression(up) || ts.isElementAccessExpression(up))
      return isCharge(up) ? undefined : report(wholeOf(up));
    return report(up);
  };

  /** The declaration of a called signature that has the body: an overload's implementation, or itself. */
  const bodyOf = (declared) =>
    declared === undefined || declared.body !== undefined
      ? declared
      : declared.symbol?.declarations?.find((each) => each.body !== undefined);
  /** `super(…)` or `new Error(…)`: the text of an error the platform holds. */
  const isErrorCall = (call) =>
    call.expression.kind === ts.SyntaxKind.SuperKeyword ||
    (ts.isNewExpression(call) && call.expression.getText().endsWith("Error"));
  /** A text put into a variable or a field, which is followed there, as is the assignment's own value. */
  const followWrite = (write) => {
    const { left } = write;
    if (ts.isPropertyAccessExpression(left))
      followInto(checker.getTypeAtLocation(left.expression), left.name.text, write);
    else {
      const declared = ts.isIdentifier(left)
        ? checker.getSymbolAtLocation(left)?.declarations?.find((each) => each.name !== undefined)
        : undefined;
      if (declared === undefined) return report(write);
      followName(declared.name);
    }
    return follow(write);
  };
  /** A call of a callback whose type names the parameter `message`: `parameters` has those of the functions given. */
  const isReportCall = (call, node) => {
    const signature = checker.getResolvedSignature(call);
    return (
      signature?.parameters[call.arguments.indexOf(node)]?.name === "message" &&
      inSource(signature.declaration)
    );
  };
  /** The type that says what the property `name` of `object` is: the one its place asks for, or its own. */
  const typeWith = (object, name) => {
    const asked = ts.isObjectLiteralExpression(object)
      ? checker.getContextualType(object)
      : undefined;
    // (`unknown` has no such property, and of `Found | null` one part has)
    return asked !== undefined &&
      partsOf(asked).some((each) => checker.getPropertyOfType(each, name) !== undefined)
      ? asked
      : checker.getTypeAtLocation(object);
  };

  for (const read of reads) {
    const binding = ts.isBindingElement(read);
    const name = binding ? (read.propertyName ?? read.name).text : read.name.text;
    if (!isWorded(checker.getTypeAtLocation(binding ? read.parent : read.expression), name))
      continue;
    if (binding) followName(read.name);
    else follow(read);
  }
  /** Follows the name `value` is, or each it may be: one that holds a worded text, with those its callers hand on. */
  const held = new Set();
  const followHeld = (value) => {
    if (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isSatisfiesExpression(value)
    )
      return followHeld(value.expression);
    if (ts.isConditionalExpression(value)) {
      followHeld(value.whenTrue);
      return followHeld(value.whenFalse);
    }
    if (ts.isBinaryExpression(value) && ONWARD.has(value.operatorToken.kind)) {
      if (value.operatorToken.kind === ts.SyntaxKind.PlusToken) return undefined;
      followHeld(value.left);
      return followHeld(value.right);
    }
    if (!ts.isIdentifier(value)) return undefined;
    const symbol = ts.isShorthandPropertyAssignment(value.parent)
      ? checker.getShorthandAssignmentValueSymbol(value.parent)
      : checker.getSymbolAtLocation(value);
    const declared = symbol?.declarations?.[0];
    if (declared === undefined || !isChecked(declared.getSourceFile())) return undefined;
    if (ts.isParameter(declared)) return followTaken(declared);
    if (!ts.isVariableDeclaration(declared) || !isName(declared.name) || held.has(declared))
      return undefined;
    held.add(declared);
    if (!isText(checker.getTypeAtLocation(declared.name))) return undefined;
    followName(declared.name);
    return declared.initializer === undefined ? undefined : followHeld(declared.initializer);
  };
  const followTaken = (parameter) => {
    if (held.has(parameter) || !isName(parameter.name)) return;
    held.add(parameter);
    if (!isText(checker.getTypeAtLocation(parameter.name))) return;
    followName(parameter.name);
    const taker = parameter.parent;
    const name = ts.isConstructorDeclaration(taker)
      ? taker.parent.name
      : (taker.name ?? (ts.isVariableDeclaration(taker.parent) ? taker.parent.name : undefined));
    if (name === undefined || !isName(name)) return;
    const at = taker.parameters.indexOf(parameter);
    for (const use of usesOf(name)) {
      const callee = memberAt(use);
      const call = callee.parent;
      const argument =
        (ts.isCallExpression(call) || ts.isNewExpression(call)) && call.expression === callee
          ? call.arguments?.[at]
          : undefined;
      if (argument !== undefined && isChecked(call.getSourceFile())) followHeld(argument);
    }
  };
  for (const { of, name, value } of slots) {
    const type = typeWith(of, name);
    if (partsOf(type).some((each) => isWorded(each, name))) followHeld(value);
  }
  for (const parameter of parameters) followTaken(parameter);

  const diagnostics = [];
  const left = new Map();
  const keyOf = (file, within, text) => JSON.stringify([file, within, text]);
  for (const [file, within, text] of listed) {
    const key = keyOf(file, within, text);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  for (const node of new Set(found)) {
    const source = node.getSourceFile();
    const file = pathOf(source);
    const within = functionAround(node);
    const text = node.getText(source).replace(/\s+/g, " ");
    const key = keyOf(file, within, text);
    const count = left.get(key) ?? 0;
    if (count > 0) {
      left.set(key, count - 1);
      continue;
    }
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    diagnostics.push({
      fileName: file,
      line: line + 1,
      column: character + 1,
      message:
        `\`${text.slice(0, 120)}\` in ${within} decides by the words of a message (${[...WORDED.keys()].join(", ")}): ` +
        "carry the fact in a field of its own, with a closed type, and read that (#8077).",
    });
  }
  for (const [key, count] of left)
    if (count > 0) {
      const [file, within, text] = JSON.parse(key);
      diagnostics.push({
        fileName: file,
        line: 1,
        column: 1,
        message: `\`${text}\` in ${within} no longer decides by a message: remove its entry from LISTED (tools/oxlint/type-core/check-message-words.mjs).`,
      });
    }
  return diagnostics;
}

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);
const COMPARISONS = new Set([
  ...EQUALITY,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);
/** The operators whose result is the text on their side, or a longer one. */
const ONWARD = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
]);

const isName = (node) => ts.isIdentifier(node) || ts.isPrivateIdentifier(node);
const partsOf = (type) => (type.isUnion() ? type.types : [type]);
const isSpecifier = (node) => ts.isImportSpecifier(node) || ts.isExportSpecifier(node);

/** Whether `use` names the property an object pattern picks, as in `{ message }` and `{ message: words }`. */
const isPicked = (use) =>
  ts.isBindingElement(use.parent) &&
  ts.isObjectBindingPattern(use.parent.parent) &&
  (use.parent.propertyName ?? use.parent.name) === use;

/** The member that `use` names, as in `d.message`, or `use` itself where it names none. */
const memberAt = (use) =>
  ts.isPropertyAccessExpression(use.parent) && use.parent.name === use ? use.parent : use;

/** The field that `node` puts a value into: the object it is `of`, its `name` and the `value`. */
const slotOf = (node) => {
  if (ts.isShorthandPropertyAssignment(node))
    return { of: node.parent, name: node.name.text, value: node.name };
  if (ts.isPropertyAssignment(node))
    return { of: node.parent, name: node.name.text, value: node.initializer };
  return ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left)
    ? { of: node.left.expression, name: node.left.name.text, value: node.right }
    : undefined;
};

/** What no rewording changes: whether there is a text at all. */
const isNothing = (node) =>
  node.kind === ts.SyntaxKind.NullKeyword ||
  (ts.isIdentifier(node) && node.text === "undefined") ||
  (ts.isStringLiteral(node) && node.text === "");

/** The core's functions that charge an amount of work. */
const CHARGES = new Set(["charge", "keepText"]);

/** Whether `read` is a text's length handed straight to a charge. */
const isCharge = (read) =>
  ts.isPropertyAccessExpression(read) &&
  read.name.text === "length" &&
  ts.isCallExpression(read.parent) &&
  read.parent.expression !== read &&
  CHARGES.has((read.parent.expression.name ?? read.parent.expression).text);

/** The call that joins `list` into one text, `list.join(…)`, with `by` only where `list` is a call of that method. */
function joinOf(list, by) {
  if (by !== undefined) {
    const called = ts.isCallExpression(list) ? list.expression : undefined;
    if (called === undefined || !ts.isPropertyAccessExpression(called) || called.name.text !== by)
      return undefined;
  }
  const access = list.parent;
  return ts.isPropertyAccessExpression(access) &&
    access.expression === list &&
    access.name.text === "join" &&
    ts.isCallExpression(access.parent)
    ? access.parent
    : undefined;
}

/** The whole of what is done at once with the read `node`: its chain of members and calls, and their comparison. */
function wholeOf(node) {
  for (let at = node; ; at = at.parent) {
    const up = at.parent;
    const chained =
      (ts.isPropertyAccessExpression(up) ||
        ts.isElementAccessExpression(up) ||
        ts.isCallExpression(up) ||
        ts.isNonNullExpression(up) ||
        ts.isParenthesizedExpression(up)) &&
      up.expression === at;
    if (!chained && !(ts.isBinaryExpression(up) && COMPARISONS.has(up.operatorToken.kind)))
      return at;
  }
}

/** The name of the innermost named function around `node`, or `(module)`. */
function functionAround(node) {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (!ts.isFunctionLike(at)) continue;
    if (ts.isConstructorDeclaration(at)) return `${at.parent.name?.text ?? "class"}.constructor`;
    const name = at.name ?? (ts.isVariableDeclaration(at.parent) ? at.parent.name : undefined);
    if (name !== undefined) return name.getText();
  }
  return "(module)";
}

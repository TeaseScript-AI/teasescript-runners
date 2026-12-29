/**
 * The derivation inventory's guard, syntactic and scoped by name
 * (docs/specifications/type-inference-accepted-record/oracles.md#r4-182). `OBLIGATION_SITES` lists every derivation of
 * admission's that creates an obligation. A derivation of
 * `Admission`'s or `Consumers`' is a member of the class with a body (a method, a getter and setter pair as one, a
 * property holding a function), or a function of its declared files (`admissionFiles`, `consumersFiles`: the entry, the
 * parts in the folder beside it, and for `Admission` also `core/inherited/`, A4's folder) with a parameter typed as the
 * class: a method whose body moved there, known by its declaration. A module of `src/type-inference/core/` outside
 * those files with a function taking `Admission` and a reference the inventory cannot weigh is refused by name, in
 * place of each such reference. A public method whose one statement forwards to the function of its name is that
 * function, its arguments its own parameters. The guarded members are known by the compiler's symbols: every member of
 * `Admission` per the type checker (a constructor's parameter properties, accessors and overloads, each with all its
 * declarations), `readChecks` and `Consumers`' recording arrays among them, `boundaryCheck`, a parameter named `error`
 * in admission's files, and a derivation moved to a function. A reference is every name whose symbol is one, or an
 * alias of one: an import, a namespace's member, a destructuring's key in a declaration or an assignment, a shorthand
 * property; in a value position, a class's `extends` expression and an instantiation expression's (`f<T>`) included,
 * not a type's (an annotation, a type argument, an `implements` heritage) nor in code that emits nothing (an interface,
 * a function-like declaration without a body, a `declare` or `abstract` member, their computed keys included). The
 * check recognises a closed list of its forms: a direct call of a derivation, `R.m(…)` or `f(…)` as written, and an
 * exact forwarder's call; inside a derivation of admission's, a push `R.readChecks.push(…)`, a call `boundaryCheck(…)`
 * or a call of a parameter named `error` (each creating an obligation); inside a consumer derivation, a push onto a
 * recording array (`diagnostics`, `checks`), a conditional of them included; admission's own code using its
 * own state; a dot read of a `get` accessor `READS` lists, a read (no write, no `delete`); and the reads `LISTED_READS`
 * lists. Every other reference, anywhere in `src/type-inference/core/`, is reported as unproved by the name it
 * contains, whatever flows from it. The check rejects:
 * - a name that names more than one derivation;
 * - an `Admission` derivation that creates an obligation and is not an inventory entry, and a creation outside every
 *   derivation;
 * - a call from a consumer derivation that creates an obligation (one that records a diagnostic or a check, or calls
 *   one that does, directly) into an `Admission` derivation that is neither an inventory entry nor a read `READS` lists
 *   with why it creates none; a call of an `Admission` member that is no derivation; outside admission and every
 *   consumer derivation, a call of a derivation that is no listed read, and a recording;
 * - an inventory entry whose `runs` names other than one derivation across admission and the consumers;
 * - an `AdmissionHost` member, inherited ones included, that is not a host read `HOST_READS` lists with why it creates
 *   no obligation (a derivation returns what it leaves open to the consumers, which record it), so no new callback
 *   records one for admission whatever its wiring.
 * A listed host read or read is trusted by its reason. A reference the syntax does not name (an inherited member
 * reached through an inferred wrapper, a generic receiver, a computed name, a value passed through an aggregate or a
 * copy) is outside this check, a review matter against the closed forms
 * (docs/specifications/type-inference-accepted-record/oracles.md#r4-182).
 */

import { existsSync, readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { refuseRunAlone } from "./run-alone.mjs";

refuseRunAlone(import.meta, "obligation-inventory");

const ADMISSION = "src/type-inference/core/admission.ts";
const CONSUMERS = "src/type-inference/core/consumers.ts";
const CORE = "src/type-inference/core";

/** A folder's `.ts` files, sorted; none where there is no folder. */
function folderFiles(root, folder) {
  return existsSync(resolve(root, folder))
    ? readdirSync(resolve(root, folder))
        .filter((name) => name.endsWith(".ts"))
        .sort()
        .map((name) => `${folder}/${name}`)
    : [];
}

/** A split file's files: the entry, which holds the class, and its parts in the folder beside it, where there is one. */
function splitFiles(root, entry) {
  return [entry, ...folderFiles(root, entry.replace(/\.ts$/, ""))];
}

/**
 * The admission files: the entry, its parts, and `core/inherited/` (A4's state and resolver, whose functions take
 * `Admission`, #1072). A module taking `Admission` elsewhere is refused by name: its folder is added here, or it moves.
 */
export const admissionFiles = (root) => [
  ...splitFiles(root, ADMISSION),
  ...folderFiles(root, `${CORE}/admission/landings`),
  ...folderFiles(root, `${CORE}/admission/literals`),
  ...folderFiles(root, `${CORE}/admission/transfers`),
  ...folderFiles(root, `${CORE}/inherited`),
];

/** The consumers files: the entry and its parts. */
export const consumersFiles = (root) => [
  ...splitFiles(root, CONSUMERS),
  ...folderFiles(root, `${CORE}/consumers/operations`),
  ...folderFiles(root, `${CORE}/consumers/reports`),
  ...folderFiles(root, `${CORE}/consumers/stores`),
];

/** The `Admission` derivations those consumer derivations call that create no obligation, each with why. */
export const READS = new Map([
  ["admitted", "the admitted type at a path: a decision's answer, recorded by `decide`"],
  ["atCopy", "whether A2 found copies meeting at a path: where the error goes, a test"],
  ["boundaryAt", "records a store whose boundary `publish` forms: the obligation is that entry's"],
  ["cellSited", "C9's site for an item a store brings: a site, read"],
  ["compareLanded", "the member-answer oracle's comparison, a test seam inert outside it"],
  ["contributionSited", "C1's site for an item an add brings: a site, read"],
  [
    "decidedReturn",
    "the kinds that decided a returned variable, in place of what was stored: the items C1 compares",
  ],
  [
    "decisionStoppedAt",
    "whether a decided path's decision stopped at its demand allowance (a cursor's by its key): a test",
  ],
  [
    "decisionWork",
    "a decision's work record (its path a packet's for a cursor's, G3 stage 1): research data, no obligation",
  ],
  [
    "budgetUndecidedKey",
    "whether a decided path's decision met a literal element a stop left undecided (#2289: a test",
  ],
  ["destPath", "a store's destination path, an add's element: syntax"],
  ["groups", "the places and paths `decide` decides: its inputs"],
  [
    "inheritsWritten",
    "whether a copy's written type decides a path (A4): a decision's answer, recorded by `decide`",
  ],
  ["ingressSiteOf", "C1's site for external data a store brings: a site, read"],
  ["handleStoreOf", "a store into a handle's property and the kind of handle it reaches: a read"],
  [
    "judgeHandleStore",
    "whether r4-524 or r4-549 judges a store into a handle's property as a written place's: a test",
  ],
  [
    "admittedLevel",
    "the admitted type at a path as every answer reads a level: a decision's answer, recorded by `decide`",
  ],
  ["literalChildren", "a literal's children at a step: syntax"],
  ["namedExternalSite", "where a store's named external data enters: a site, read"],
  ["offendingAt", "the innermost offending expression of a contribution: a site, read"],
  ["ownIngress", "whether an item is the store's own ingress: a test"],
  ["ownReadItem", "whether external data is an operation's own read's alone: a test"],
  [
    "pathKinds",
    "a store's receiver with the kinds its path leads to after the right side: its values, read",
  ],
  ["reject", "records a rejected store (A6): the C1 error that rejects it is the consumer's own"],
  ["siteAt", "the site of an error for a store's contribution: a site, read"],
  ["sourceOrder", "a definition's place in source order"],
  [
    "stepsAt",
    "a decided path's steps (a cursor's made through the charged boundary) for a stop's stores: `stoppedStores` owes their checks",
  ],
  [
    "storeRequirement",
    "the complete type a store at a key a stop left undecided is checked against: the written type, else the start value's copy (`initialCopy`), recorded by `requiredStores`",
  ],
  ["storesAt", "the stores reaching a key: `decide`'s inputs"],
  ["storeReceiver", "a store's receiver, by its key or its expression: its values, read"],
  ["typedByDefault", "whether an ingress is typed by its default alone (F18): a test"],
  ["valueAt", "a store's value at a path: the items C1 compares"],
  ["wholeBelow", "the whole value a stored path lies below: a read"],
]);

/** The `AdmissionHost` members, each with why it creates no obligation. */
export const HOST_READS = new Map([["run", "runs a solver demand: an answer"]]);

/**
 * The members read outside admission's own code, by the forms the inventory recognises: [member, form,
 * file, why it creates no obligation]. A form is `length` (its `.length`), `for-of` (iterated), `spread` (spread into
 * an array), `operand` (an operand of arithmetic or a comparison), `variable` (a variable's whole initializer),
 * `argument` (a call's argument), `property` (an object literal's property value), `.<method>` (a call of the value's
 * own method), or `call` (a direct call of the derivation outside every consumer derivation). `readChecks` and the
 * recording arrays are listed here too: any other form of them is unproved.
 */
const LISTED_READS = [
  ["readChecks", "length", "stores.ts", "how many read checks a unit made: a count"],
  ["readChecks", "for-of", "answers.ts", "the published read checks, read after the walk"],
  [
    "newlyRejected",
    "variable",
    "answers.ts",
    "the stores this pass rejected, which A6's next pass takes",
  ],
  [
    "newlyRejected",
    "argument",
    "consumers.ts",
    "the stores this pass rejected, compared to decide whether admission settled",
  ],
  ["newlyRejected", ".get", "fresh.ts", "whether a store was rejected: a test"],
  [
    "unprovedOutside",
    ".values",
    "answers.ts",
    "#2727: the stores the candidate route refuses (class R), published for its refusal: creates none",
  ],
  [
    "cycleStores",
    ".values",
    "answers.ts",
    "#4007: the stores of a copy cycle the candidate route declines by name, published for its refusal: creates none",
  ],
  [
    "refused",
    ".has",
    "enclosing.ts",
    "whether the pass rejected a store at a stop, whose error stands: a test",
  ],
  ["boundaries", ".values", "answers.ts", "the published boundary checks, read after the walk"],
  ["boundaries", ".get", "answers.ts", "a key's published boundary checks, read after the walk"],
  [
    "rejections",
    "operand",
    "stores.ts",
    "a count of rejections, summed into a unit's emitted count",
  ],
  [
    "diagnostics",
    "for-of",
    "consumers.ts",
    "the store warnings admission made before the walk, whose stores' contracts the capture takes: their sites, read",
  ],
  ["diagnostics", "length", "stores.ts", "how many diagnostics a unit recorded: a count"],
  ["diagnostics", "spread", "answers.ts", "the recorded diagnostics, read after the walk"],
  ["diagnostics", "for-of", "answers.ts", "the recorded diagnostics, ranked after the walk"],
  [
    "cycling",
    ".has",
    "stores.ts",
    "whether a store is in a rejection cycle (A6): the constructor's input, read",
  ],
  [
    "admittedLevel",
    "call",
    "answers.ts",
    "the admitted type at a path, the answers' level reader: a decision's answer, read where the answer asks it",
  ],
  [
    "cellOfLiteral",
    "call",
    "answers.ts",
    "a literal's cell at a path as admission's fitting reads it (#4461): a decision's answer, read after the walk",
  ],
  [
    "drive",
    "call",
    "answers.ts",
    "runs that cell's inheriting answer to its end (#4461): the same read, no other answer",
  ],
];

export function checkObligationInventory(root) {
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  const admission = admissionFiles(root);
  const consumers = consumersFiles(root);
  const core = readdirSync(resolve(root, CORE), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .sort()
    .map((name) => `${CORE}/${name.split(sep).join("/")}`);
  for (const file of core) project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return obligationInventoryDiagnostics(project.getProgram().compilerObject, root, {
    admission,
    consumers,
    scope: core,
    reads: READS,
    hostReads: HOST_READS,
  });
}

/**
 * @param {ts.Program} program
 * @param {string} root
 * @param {{ admission: readonly string[], consumers: readonly string[], scope?: readonly string[], reads: ReadonlyMap<string, string>, hostReads: ReadonlyMap<string, string> }} files
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function obligationInventoryDiagnostics(program, root, files) {
  const checker = program.getTypeChecker();
  const diagnostics = [];
  const report = (node, message) => {
    const sourceFile = node.getSourceFile();
    const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    diagnostics.push({
      fileName: relative(root, sourceFile.fileName).split(sep).join("/"),
      line: location.line + 1,
      column: location.character + 1,
      message,
    });
  };
  const sourceOf = (file) => {
    const found = program.getSourceFile(resolve(root, file));
    if (found === undefined) throw new Error(`The inventory check reads ${file}.`);
    return found;
  };
  const declarationIn = (sourceFiles, test, what) => {
    let found = null;
    for (const sourceFile of sourceFiles)
      sourceFile.forEachChild((node) => {
        if (test(node)) found = node;
      });
    if (found === null) throw new Error(`No ${what} in ${sourceFiles[0].fileName} or beside it.`);
    return found;
  };
  const admissionFiles = files.admission.map(sourceOf);
  const consumerFiles = files.consumers.map(sourceOf);
  const scopeFiles = [
    ...new Set([...admissionFiles, ...consumerFiles, ...(files.scope ?? []).map(sourceOf)]),
  ];
  const admissionClass = declarationIn(
    admissionFiles,
    (node) => ts.isClassDeclaration(node) && node.name?.text === "Admission",
    "class Admission",
  );
  const consumersClass = declarationIn(
    consumerFiles,
    (node) => ts.isClassDeclaration(node) && node.name?.text === "Consumers",
    "class Consumers",
  );

  // a declaration's static name: an identifier's or a private name's, a quoted one or a computed literal's; else null
  const nameOf = (declaration) => {
    const name = declaration.name;
    if (name === undefined) return ts.isConstructorDeclaration(declaration) ? "constructor" : null;
    if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteralLike(name))
      return name.text;
    const key = ts.isComputedPropertyName(name) ? name.expression : undefined;
    return key !== undefined && (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key))
      ? key.text
      : null;
  };
  // the function a declaration is or holds: a method's, an accessor's, a function's; a property's or a variable's value
  const functionOf = (declaration) => {
    if (ts.isPropertyDeclaration(declaration) || ts.isVariableDeclaration(declaration)) {
      const value = declaration.initializer;
      return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
        ? value
        : undefined;
    }
    return ts.isFunctionLike(declaration) && declaration.body !== undefined
      ? declaration
      : undefined;
  };
  // whether a type is the class's instance, or names it (a union's or an intersection's member, a constraint)
  const mentions = (type, cls, seen = new Set()) => {
    if (type === undefined || seen.has(type)) return false;
    seen.add(type);
    if (type.getSymbol()?.declarations?.[0] === cls) return true;
    if (type.isUnionOrIntersection()) return type.types.some((part) => mentions(part, cls, seen));
    if (type.isTypeParameter()) return mentions(type.getConstraint(), cls, seen);
    return false;
  };
  const typedAs = (node, cls) =>
    node !== undefined && mentions(checker.getTypeAtLocation(node), cls);
  // a symbol, an alias (an import, a namespace's export) followed to what it stands for
  const resolved = (symbol) =>
    symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  // the symbol a name stands for, by the compiler
  const symbolOf = (name) => resolved(checker.getSymbolAtLocation(name));
  // every declaration of a symbol: its overloads, a getter and its setter
  const declarationsOf = (symbol) => symbol?.declarations ?? [];

  /**
   * A class's derivations, one per name, by declaration: a member with a body (getter and setter as
   * one, a property holding a function), or a function of its files with a parameter typed as the
   * class. A public method whose one statement is `return f(this, a, b);` or `f(this, a, b);` (own
   * parameters in order, no initializer, decorator or modifier; `f` of its name) is `f`.
   */
  const derivationsOf = (cls, sourceFiles, label) => {
    const declarations = [];
    for (const member of cls.members)
      if (functionOf(member) !== undefined && nameOf(member) !== null) declarations.push(member);
    const consider = (declaration) => {
      const fn = functionOf(declaration);
      if (
        fn !== undefined &&
        nameOf(declaration) !== null &&
        fn.parameters.some((parameter) => typedAs(parameter, cls))
      )
        declarations.push(declaration);
    };
    for (const sourceFile of sourceFiles)
      sourceFile.forEachChild((node) => {
        if (ts.isFunctionDeclaration(node)) consider(node);
        else if (ts.isVariableStatement(node))
          for (const declaration of node.declarationList.declarations) consider(declaration);
      });
    const known = new Set(declarations);
    // (the calls of the forwarders proved: their arguments are their own parameters)
    const forwarderCalls = new Set();
    const forwardsTo = (member) => {
      if (
        !ts.isMethodDeclaration(member) ||
        !ts.isIdentifier(member.name) ||
        (ts.getModifiers(member) ?? []).some(
          (modifier) => modifier.kind !== ts.SyntaxKind.PublicKeyword,
        ) ||
        (ts.getDecorators(member) ?? []).length > 0 ||
        member.parameters.some(
          (parameter) =>
            parameter.initializer !== undefined ||
            parameter.dotDotDotToken !== undefined ||
            !ts.isIdentifier(parameter.name),
        )
      )
        return undefined;
      const statements = member.body?.statements ?? [];
      const only = statements.length === 1 ? statements[0] : undefined;
      const call =
        only !== undefined && (ts.isReturnStatement(only) || ts.isExpressionStatement(only))
          ? only.expression
          : undefined;
      if (call === undefined || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression))
        return undefined;
      const [instance, ...rest] = call.arguments;
      if (
        instance?.kind !== ts.SyntaxKind.ThisKeyword ||
        rest.length !== member.parameters.length ||
        rest.some(
          (argument, index) =>
            !ts.isIdentifier(argument) ||
            checker.getSymbolAtLocation(argument)?.declarations?.[0] !== member.parameters[index],
        )
      )
        return undefined;
      const fn = declarationsOf(symbolOf(call.expression)).find((declaration) =>
        known.has(declaration),
      );
      const first = fn === undefined ? undefined : functionOf(fn)?.parameters[0];
      if (
        !known.has(fn) ||
        fn.parent === cls ||
        nameOf(fn) !== nameOf(member) ||
        first === undefined ||
        !typedAs(first, cls)
      )
        return undefined;
      forwarderCalls.add(call);
      return fn;
    };
    // (a getter and a setter of one name are one property)
    const accessors = new Map();
    for (const declaration of declarations)
      if (ts.isAccessor(declaration) && !accessors.has(nameOf(declaration)))
        accessors.set(nameOf(declaration), declaration);
    const identity = new Map(
      declarations.map((declaration) => [
        declaration,
        forwardsTo(declaration) ??
          (ts.isAccessor(declaration) ? accessors.get(nameOf(declaration)) : declaration),
      ]),
    );
    const parts = new Map();
    for (const declaration of declarations)
      parts.set(identity.get(declaration), [
        ...(parts.get(identity.get(declaration)) ?? []),
        declaration,
      ]);
    const byName = new Map();
    for (const derivation of parts.keys())
      byName.set(nameOf(derivation), [...(byName.get(nameOf(derivation)) ?? []), derivation]);
    for (const declaration of declarations) {
      const named = byName.get(nameOf(declaration));
      if (named.length > 1)
        report(
          declaration,
          `${label}.${nameOf(declaration)} names ${named.length} derivations: an inventory name names one, so rename all but one.`,
        );
    }
    return {
      derivations: [...parts.keys()],
      namedAll: (name) => byName.get(name) ?? [],
      // whether a call is a proved forwarder's
      forwards: (call) => forwarderCalls.has(call),
      // the derivation a declaration is part of
      of: (declaration) => (known.has(declaration) ? identity.get(declaration) : undefined),
      // the declaration of a derivation a node lies in, the innermost
      around: (node) => {
        for (let at = node; at !== undefined; at = at.parent) if (known.has(at)) return at;
        return undefined;
      },
      nodesIn: (derivation) => parts.get(derivation),
      parametersOf: (derivation) =>
        parts.get(derivation).flatMap((declaration) => [...functionOf(declaration).parameters]),
    };
  };

  const admission = derivationsOf(admissionClass, admissionFiles, "Admission");
  const consumer = derivationsOf(consumersClass, consumerFiles, "Consumers");
  // admission's own code: the class, and its derivations moved to functions
  const inAdmissionCode = (node) =>
    admission.around(node) !== undefined ||
    (() => {
      for (let at = node; at !== undefined; at = at.parent) if (at === admissionClass) return true;
      return false;
    })();

  /**
   * The direct callee of a call (docs/specifications/type-inference-accepted-record/oracles.md#r4-182: the closed
   * forms): `R.m(…)` or `f(…)`, the callee a member access or a name as written, no wrapper, no `call` or `apply`; the
   * symbol it stands for, an import followed.
   */
  const directCallee = (call) => {
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee)) return symbolOf(callee.name);
    if (ts.isIdentifier(callee)) return symbolOf(callee);
    return undefined;
  };
  // the derivation of a model a symbol names, by any of its declarations (an overload's implementation, an accessor's
  // pair), else undefined
  const derivationIn = (model, symbol) =>
    declarationsOf(symbol)
      .map((declaration) => model.of(declaration))
      .find((derivation) => derivation !== undefined);

  // the inventory: OBLIGATION_SITES' entries, by their method and the derivation that runs it
  const entries = new Map();
  for (const sourceFile of admissionFiles)
    sourceFile.forEachChild((node) => {
      if (!ts.isVariableStatement(node)) return;
      for (const declaration of node.declarationList.declarations) {
        if (declaration.name.getText() !== "OBLIGATION_SITES") continue;
        let list = declaration.initializer;
        while (list !== undefined && (ts.isAsExpression(list) || ts.isSatisfiesExpression(list)))
          list = list.expression;
        if (list === undefined || !ts.isArrayLiteralExpression(list)) continue;
        for (const element of list.elements) {
          if (!ts.isObjectLiteralExpression(element)) continue;
          const field = (key) =>
            element.properties.find(
              (property) => ts.isPropertyAssignment(property) && property.name.getText() === key,
            )?.initializer;
          const method = field("method");
          const runs = field("runs");
          if (method !== undefined && ts.isStringLiteral(method))
            entries.set(method.text, {
              node: element,
              runs: runs !== undefined && ts.isStringLiteral(runs) ? runs.text : null,
            });
        }
      }
    });
  if (entries.size === 0) report(admissionClass, "OBLIGATION_SITES lists no derivation.");

  /*
   * Guarded by symbol: all `Admission` members and declarations (including parameter properties and `readChecks`),
   * `Consumers`' recording arrays, `boundaryCheck`, admission's `error` parameters and its moved derivations. Each
   * reference, including aliases, must be a recognised form or is reported as unproved by name, whatever flows from it.
   */
  const RECORDS = ["diagnostics", "checks"];
  const guarded = new Map(); // symbol → { kind, name, label }
  const guard = (symbol, kind, name, label) => {
    if (symbol !== undefined && !guarded.has(symbol)) guarded.set(symbol, { kind, name, label });
  };
  const MEMBER = ts.SymbolFlags.Property | ts.SymbolFlags.Method | ts.SymbolFlags.Accessor;
  const membersOf = (cls) => {
    const symbol = checker.getSymbolAtLocation(cls.name);
    return [...(symbol?.members?.values() ?? []), ...(symbol?.exports?.values() ?? [])].filter(
      (member) => member.flags & MEMBER && !(member.flags & ts.SymbolFlags.Prototype),
    );
  };
  const memberName = (symbol) => nameOf(declarationsOf(symbol)[0] ?? {}) ?? symbol.getName();
  for (const member of membersOf(admissionClass))
    guard(member, "admission", memberName(member), `Admission.${memberName(member)}`);
  for (const member of membersOf(consumersClass))
    if (RECORDS.includes(memberName(member)))
      guard(member, "record", memberName(member), `Consumers.${memberName(member)}`);
  for (const sourceFile of admissionFiles) {
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "boundaryCheck")
        guard(checker.getSymbolAtLocation(node.name), "boundary", "boundaryCheck", "boundaryCheck");
      if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === "error")
        guard(checker.getSymbolAtLocation(node.name), "error", "error", "an error parameter");
      node.forEachChild(visit);
    };
    visit(sourceFile);
  }
  for (const derivation of admission.derivations)
    for (const declaration of admission.nodesIn(derivation))
      if (declaration.parent !== admissionClass && declaration.name !== undefined)
        guard(
          checker.getSymbolAtLocation(declaration.name),
          "moved",
          nameOf(declaration),
          `Admission.${nameOf(declaration)}`,
        );
  // (a transient symbol, a union's or an instantiation's property, stands for the members it is made of)
  const byDeclaration = new Map();
  for (const [symbol, entry] of guarded)
    for (const declaration of declarationsOf(symbol)) byDeclaration.set(declaration, entry);
  const guardOf = (symbol) =>
    symbol === undefined
      ? undefined
      : (guarded.get(symbol) ??
        (symbol.flags & ts.SymbolFlags.Transient
          ? declarationsOf(symbol)
              .map((declaration) => byDeclaration.get(declaration))
              .find((entry) => entry !== undefined)
          : undefined));

  const baseName = (sourceFile) => sourceFile.fileName.split("/").pop();
  // whether an expression is written: an assignment's or an update's target, a for-in/of's, or part of a destructuring
  // assignment's pattern
  const assignedTo = (expression) => {
    let at = expression;
    for (;;) {
      const parent = at.parent;
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isArrayLiteralExpression(parent) ||
        ts.isSpreadElement(parent) ||
        ts.isSpreadAssignment(parent) ||
        ts.isShorthandPropertyAssignment(parent) ||
        ts.isObjectLiteralExpression(parent) ||
        (ts.isPropertyAssignment(parent) && parent.initializer === at)
      ) {
        at = parent;
        continue;
      }
      if (ts.isBinaryExpression(parent))
        return (
          parent.left === at &&
          parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        );
      if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        return (
          parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken
        );
      if (ts.isForOfStatement(parent) || ts.isForInStatement(parent))
        return parent.initializer === at;
      return false;
    }
  };
  // whether an expression is `delete`'s operand: no read
  const deleted = (expression) => {
    let at = expression;
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
    return ts.isDeleteExpression(at.parent);
  };
  // whether a dot reference reads: neither written nor deleted
  const reads = (access) => !assignedTo(access) && !deleted(access);
  // the listed read form a dot reference `R.m` stands in, else null
  const readForm = (access) => {
    const parent = access.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === access)
      return parent.name.text === "length"
        ? "length"
        : ts.isCallExpression(parent.parent) && parent.parent.expression === parent
          ? `.${parent.name.text}`
          : null;
    if (ts.isForOfStatement(parent) && parent.expression === access) return "for-of";
    if (ts.isSpreadElement(parent)) return "spread";
    if (
      ts.isBinaryExpression(parent) &&
      [
        ts.SyntaxKind.PlusToken,
        ts.SyntaxKind.MinusToken,
        ts.SyntaxKind.LessThanToken,
        ts.SyntaxKind.GreaterThanToken,
        ts.SyntaxKind.LessThanEqualsToken,
        ts.SyntaxKind.GreaterThanEqualsToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(parent.operatorToken.kind)
    )
      return "operand";
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === access &&
      ts.isIdentifier(parent.name)
    )
      return "variable";
    if (ts.isCallExpression(parent) && parent.arguments.includes(access)) return "argument";
    if (ts.isPropertyAssignment(parent) && parent.initializer === access) return "property";
    return null;
  };
  const listed = (name, form, sourceFile) =>
    LISTED_READS.some(
      ([member, at, file]) => member === name && at === form && file === baseName(sourceFile),
    );
  // a push onto `R.m`, or onto a conditional of such arrays: the push call, else undefined
  const pushOf = (access) => {
    let at = access;
    while (ts.isConditionalExpression(at.parent) && at.parent.condition !== at) at = at.parent;
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
    const method = at.parent;
    return ts.isPropertyAccessExpression(method) &&
      method.expression === at &&
      method.name.text === "push" &&
      ts.isCallExpression(method.parent) &&
      method.parent.expression === method
      ? method.parent
      : undefined;
  };
  // a key's static text: an identifier's, a quoted one's, a computed literal's; else null
  const keyText = (key) => {
    const literal = ts.isComputedPropertyName(key) ? key.expression : key;
    return ts.isIdentifier(literal) ||
      ts.isPrivateIdentifier(literal) ||
      ts.isStringLiteralLike(literal) ||
      ts.isNumericLiteral(literal)
      ? literal.text
      : null;
  };
  /**
   * The guarded members a node names, by the compiler: the symbol of a name (an alias followed), the
   * property a destructuring's key reads, in a declaration (`const { m } = R`, a parameter's, nested) or an assignment
   * (`({ m } = R)`, `for ({ m } of …)`), and a shorthand property's value or target. Each is [the node reported, the
   * entry, the symbol].
   */
  const namedBy = (node) => {
    const parent = node.parent;
    const found = [];
    const add = (symbol, at = node) => {
      const named = resolved(symbol);
      const entry = guardOf(named);
      if (entry !== undefined && !found.some(([, seen]) => seen === entry))
        found.push([at, entry, named]);
    };
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(parent)) {
      const text = keyText(node.propertyName ?? node.name);
      if (text !== null) add(checker.getTypeAtLocation(parent).getProperty(text));
      return found;
    }
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ts.isObjectLiteralExpression(parent) &&
      assignedTo(parent)
    ) {
      const text = keyText(node.name);
      if (text !== null) add(checker.getTypeOfAssignmentPattern(parent).getProperty(text));
      // (a shorthand one's name is also the target it assigns)
      if (ts.isShorthandPropertyAssignment(node))
        add(checker.getShorthandAssignmentValueSymbol(node), node.name);
      return found;
    }
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node)) {
      // (a destructuring's keys are read above, by the property they name)
      if (
        (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node)) ||
        ((ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) &&
          parent.name === node &&
          ts.isObjectLiteralExpression(parent.parent) &&
          assignedTo(parent.parent))
      )
        return found;
      add(checker.getSymbolAtLocation(node));
      if (ts.isShorthandPropertyAssignment(parent) && parent.name === node)
        add(checker.getShorthandAssignmentValueSymbol(parent));
    }
    return found;
  };

  // every reference in the scope, classified: what it creates or records, what it calls, or what is unproved
  const creations = []; // [the call, the admission derivation around it, or undefined]
  const recordings = []; // [the push, the consumer derivation around it, or undefined]
  const admissionCalls = []; // [the call, the admission derivation called, the consumer derivation around it]
  const readsAsked = new Set();
  const unproved = (node, entry, form) =>
    report(
      node,
      `Unproved: ${entry.label} is named in a form the inventory does not recognise (${form}): use a listed form, or list it.`,
    );
  // a reference, by its syntactic form against the closed list
  const classify = (node, entry, symbol, sourceFile) => {
    const { kind, name } = entry;
    const parent = node.parent;
    if (
      ts.isBindingElement(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node)
    ) {
      unproved(node, entry, "a destructuring");
      return;
    }
    // (its own declaration: a property, a method, an accessor, a parameter property, an overload, a function)
    if (
      declarationsOf(symbol).some(
        (declaration) =>
          declaration.name === node ||
          (declaration.name !== undefined &&
            ts.isComputedPropertyName(declaration.name) &&
            declaration.name.expression === node),
      )
    )
      return;
    // (an import is named once, by what it imports: an unrenamed one is the binding, its uses checked)
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) {
      if (parent.propertyName !== undefined && parent.name === node) return;
      if (ts.isImportSpecifier(parent) && parent.propertyName === undefined) return;
      unproved(node, entry, ts.isImportSpecifier(parent) ? "an import alias" : "an export");
      return;
    }
    if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) {
      unproved(parent, entry, "an element access");
      return;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
      const access = parent;
      const callee = ts.isCallExpression(access.parent) && access.parent.expression === access;
      const form = assignedTo(access)
        ? "a write"
        : deleted(access)
          ? "a deletion"
          : (readForm(access) ?? "a value");
      if (kind === "moved" || kind === "boundary" || kind === "error")
        unproved(access, entry, "a namespace member");
      else if (kind === "record") {
        const push = pushOf(access);
        if (push !== undefined) recordings.push([push, consumer.around(access)]);
        else if (!listed(name, form, sourceFile)) unproved(access, entry, form);
      } else if (name === "readChecks") {
        const push = pushOf(access);
        if (push !== undefined) creations.push([push, admission.around(access)]);
        else if (!listed(name, form, sourceFile)) unproved(access, entry, form);
      } else if (inAdmissionCode(access));
      else if (callee) {
        const derivation = derivationIn(admission, symbol);
        if (derivation === undefined)
          report(
            access,
            `Unproved: Admission.${name} is called but is no derivation the inventory can name: make it one.`,
          );
        else admissionCalls.push([access.parent, derivation, consumer.around(access)]);
      } else if (
        // (only a listed getter's dot read, not a setter alone)
        reads(access) &&
        files.reads.has(name) &&
        declarationsOf(symbol).some((declaration) => ts.isGetAccessorDeclaration(declaration))
      ) {
        readsAsked.add(name);
        admissionCalls.push([access, derivationIn(admission, symbol), consumer.around(access)]);
      } else if (!listed(name, form, sourceFile)) unproved(access, entry, form);
      return;
    }
    if (ts.isIdentifier(node) && (kind === "moved" || kind === "boundary" || kind === "error")) {
      // (an exact forwarder's argument: its own parameter, handed to the function it is)
      if (
        ts.isCallExpression(parent) &&
        parent.arguments.includes(node) &&
        (admission.forwards(parent) || consumer.forwards(parent))
      )
        return;
      if (ts.isCallExpression(parent) && parent.expression === node) {
        if (kind !== "moved") creations.push([parent, admission.around(node)]);
        else if (!inAdmissionCode(node)) {
          const derivation = derivationIn(admission, symbol);
          if (derivation === undefined)
            report(
              node,
              `Unproved: Admission.${name} is called but is no derivation the inventory can name: make it one.`,
            );
          else admissionCalls.push([parent, derivation, consumer.around(node)]);
        }
        return;
      }
      unproved(node, entry, "a value");
      return;
    }
    if (inAdmissionCode(node) && kind === "admission" && name !== "readChecks") return;
    unproved(node, entry, "a reference");
  };
  /**
   * Excludes types (#1401), but instantiations and class `extends` expressions are values, not their type arguments.
   * Also excludes interfaces, bodyless functions and `declare` or `abstract` members, including their computed keys
   * and parameters (#1527). Other computed keys, including fields, accessors and method implementations, run.
   */
  const typeOnly = (node) =>
    ts.isInterfaceDeclaration(node) ||
    (ts.isFunctionLike(node) && node.body === undefined) ||
    (ts.isClassElement(node) &&
      (ts.getModifiers(node) ?? []).some(
        (modifier) =>
          modifier.kind === ts.SyntaxKind.DeclareKeyword ||
          modifier.kind === ts.SyntaxKind.AbstractKeyword,
      )) ||
    (ts.isExpressionWithTypeArguments(node)
      ? ts.isHeritageClause(node.parent) &&
        !(node.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(node.parent.parent))
      : ts.isTypeNode(node));
  for (const sourceFile of scopeFiles) {
    const visit = (node) => {
      if (typeOnly(node)) return;
      for (const [at, entry, symbol] of namedBy(node)) classify(at, entry, symbol, sourceFile);
      node.forEachChild(visit);
    };
    visit(sourceFile);
  }

  // 1. an Admission derivation that creates an obligation itself must be listed; a creation outside every derivation
  // is unproved
  const direct = new Map();
  for (const [call, around] of creations) {
    const derivation = around === undefined ? undefined : admission.of(around);
    if (derivation === undefined) {
      report(
        call,
        "An obligation is created outside every derivation of admission's: move it into one the inventory can name.",
      );
      continue;
    }
    const name = nameOf(derivation);
    if (direct.has(name)) continue;
    direct.set(name, derivation);
    if (!entries.has(name))
      report(derivation, `Admission.${name} creates an obligation; list it in OBLIGATION_SITES.`);
  }
  // (a listed read creates none directly)
  for (const name of files.reads.keys())
    if (direct.has(name))
      report(direct.get(name), `Admission.${name} creates an obligation; it is no read.`);

  // 2. the consumer derivations that create an obligation: those that record a diagnostic or a check, and, through
  // direct calls, their callers and the consumer derivations they call
  const creating = new Set();
  for (const [push, around] of recordings)
    if (around === undefined)
      report(
        push,
        "Unproved: a diagnostic or a check is recorded outside every consumer derivation: record it in one.",
      );
    else creating.add(consumer.of(around));
  // (a consumer derivation's direct calls of others, and its dot reads of a getter, which run it)
  const directCalls = (derivation) => {
    const out = [];
    for (const declaration of consumer.nodesIn(derivation)) {
      const visit = (node) => {
        if (ts.isCallExpression(node)) {
          const callee = derivationIn(consumer, directCallee(node));
          if (callee !== undefined) out.push(callee);
        } else if (ts.isPropertyAccessExpression(node) && reads(node)) {
          // (a getter's read, its pair found by symbol whatever the order of its declarations)
          const read = symbolOf(node.name);
          if (declarationsOf(read).some((at) => ts.isGetAccessorDeclaration(at))) {
            const getter = derivationIn(consumer, read);
            if (getter !== undefined) out.push(getter);
          }
        }
        node.forEachChild(visit);
      };
      visit(declaration);
    }
    return out;
  };
  for (let grown = true; grown;) {
    grown = false;
    for (const derivation of consumer.derivations)
      if (
        !creating.has(derivation) &&
        directCalls(derivation).some((callee) => creating.has(callee))
      ) {
        creating.add(derivation);
        grown = true;
      }
  }
  for (let grown = true; grown;) {
    grown = false;
    // oxlint-disable-next-line unicorn/no-useless-spread -- EVIDENCE: invariant: the loop adds to `creating`, so it iterates a copy.
    for (const derivation of [...creating])
      for (const callee of directCalls(derivation))
        if (!creating.has(callee)) {
          creating.add(callee);
          grown = true;
        }
  }
  const asked = new Set(readsAsked);
  for (const [call, derivation, around] of admissionCalls) {
    const from = around === undefined ? undefined : consumer.of(around);
    const name = nameOf(derivation);
    // (outside admission and every consumer derivation, only a listed read is called)
    if (from === undefined && !files.reads.has(name) && !listed(name, "call", call.getSourceFile()))
      report(
        call,
        `Unproved: Admission.${name} is called outside every consumer derivation: call it from one the inventory can weigh.`,
      );
    if (from === undefined || !creating.has(from)) continue;
    asked.add(name);
    if (!entries.has(name) && !files.reads.has(name))
      report(
        call,
        `Consumers.${nameOf(from)} calls Admission.${name}: list it in OBLIGATION_SITES or as a read with why it creates no obligation.`,
      );
  }

  // (a listed read the consumers no longer ask is stale)
  for (const name of files.reads.keys())
    if (!asked.has(name))
      report(admissionClass, `READS lists Admission.${name}, which no consumer method asks.`);

  // 3. each entry's `runs` names one derivation across admission and the consumers
  for (const [method, { node, runs }] of entries) {
    if (runs === null || runs === "the walk") continue;
    const candidates = [...consumer.namedAll(runs), ...admission.namedAll(runs)];
    if (candidates.length !== 1)
      report(
        node,
        `OBLIGATION_SITES lists ${runs} for ${method}, which names ${candidates.length} derivations across admission and the consumers: it must name one.`,
      );
  }

  // 4. every host member is a listed host read, and every listed one a member: the members of its type, inherited ones
  // included
  const host = declarationIn(
    admissionFiles,
    (node) => ts.isInterfaceDeclaration(node) && node.name.text === "AdmissionHost",
    "interface AdmissionHost",
  );
  const members = new Set();
  for (const member of checker.getTypeAtLocation(host).getProperties()) {
    const name = member.getName();
    members.add(name);
    if (!files.hostReads.has(name))
      report(
        member.declarations?.[0] ?? host,
        `AdmissionHost.${name} is no listed host read: list it with why it creates no obligation, or return what it decides to the consumers.`,
      );
  }
  for (const name of files.hostReads.keys())
    if (!members.has(name))
      report(host, `HOST_READS lists AdmissionHost.${name}, which the interface does not have.`);
  // (a module taking `Admission` outside its declared files, with references there the inventory cannot weigh: one
  // finding naming the rule in place of them)
  const declared = new Set([...admissionFiles, ...consumerFiles]);
  const fileNameOf = (sourceFile) => relative(root, sourceFile.fileName).split(sep).join("/");
  const flagged = new Set(diagnostics.map((diagnostic) => diagnostic.fileName));
  const outside = new Map();
  for (const sourceFile of scopeFiles) {
    if (declared.has(sourceFile) || !flagged.has(fileNameOf(sourceFile))) continue;
    sourceFile.forEachChild((node) => {
      const functions = ts.isFunctionDeclaration(node)
        ? [node]
        : ts.isVariableStatement(node)
          ? node.declarationList.declarations.map(functionOf).filter((fn) => fn !== undefined)
          : [];
      for (const fn of functions)
        if (!outside.has(sourceFile) && fn.parameters.some((p) => typedAs(p, admissionClass)))
          outside.set(sourceFile, fn);
    });
  }
  if (outside.size === 0) return diagnostics;
  const names = new Set([...outside.keys()].map(fileNameOf));
  const kept = diagnostics.filter((diagnostic) => !names.has(diagnostic.fileName));
  diagnostics.length = 0;
  diagnostics.push(...kept);
  for (const fn of outside.values())
    report(
      fn,
      "Unproved: a module taking Admission outside admission's declared files: add its folder to admissionFiles or move it.",
    );
  return diagnostics;
}

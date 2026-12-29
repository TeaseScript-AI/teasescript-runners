// Plants a twin of each kind of a family into a clean checkout and answers it only where the type check asks
// (`run.mjs`' header says what that shows). It asks the repository's own `tsc`, then edits at each error:
//
// - a `switch` on the asked value gets the twin's label beside its kind's;
// - a test of the asked value (`x.kind === "property"`) admits the twin too, in a condition around the error or in a
//   statement before it;
// - a record with a key per kind gets the twin's key, with its kind's value, a function given the twin as its kind;
// - a call of a function that takes one kind alone, or a few, which no test leads to, is given the twin as its kind.
//
// Then it takes each of those tests and labels back, alone, and leaves out those without which `tsc` still finds
// nothing: one that only stands before the error is no answer to it, and may be the place that forgets. Every other test
// keeps treating the twin as a kind it does not know, which is what a play then shows. An error of any other form, or
// one no such test leads to, stops the tool by name: it never guesses an answer.
//
//   node tools/kind-twins/plant.mjs TREE FAMILY OUT
//
// TREE is a disposable checkout with node_modules and no change of its own, which stays planted. OUT gets
// `planted.patch` and `asks.json`: `[{ file, place, code }]`, each place `tsc` asked at, once.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { FAMILIES } from "./families.mjs";

/** The module of the planted tree that gives a planted node as the kind it stands for. */
const SUPPORT = "src/kind-twins-support.ts";
/** Rounds of `tsc` and answers: an answer can bring up the next question. */
const MOST_ROUNDS = 20;

const DIAGNOSTIC = /^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$/u;
/** Errors that only the twins' own answers give once a name stands for its own kind alone: a test for no kind. */
const OWN_ANSWERS = new Set([2353, 2367, 2561, 2678]);
/** What the plays need of the planted build: the mark that says the compiler made a plan, given to a copy. */
const MARK = {
  file: "src/compiler.ts",
  text: `
export function adoptMark(copy: InstructionPlan, of: InstructionPlan): void {
  compiledPlans.set(copy, compiledPlans.get(of)!);
}
`,
};

export class Unanswered extends Error {}
/** A kind the family does not have. */
export class Unknown extends Error {}

/** The twins of `family` for the kinds `kinds`: one of each, and the family's own further ones. */
export function twinsOf(family, kinds) {
  return [
    ...kinds.map((kind) => ({ as: `t_${kind}`, of: kind })),
    ...(family.further ?? []).filter(({ of }) => kinds.includes(of)),
  ];
}

/** The family of a planted tree and its twins there, or `null` for a tree not planted to the end. */
export function plantedTwins(root) {
  const file = path.join(root, SUPPORT);
  // (a plant writes the mark last)
  if (
    !existsSync(file) ||
    !readFileSync(path.join(root, MARK.file), "utf8").includes("export function adoptMark(")
  )
    return null;
  const text = readFileSync(file, "utf8");
  const family = FAMILIES[/^\/\/ family (.*)$/mu.exec(text)[1]];
  const planted = JSON.parse(/ = (\{.*\});$/mu.exec(text)[1]);
  const kinds = [...new Set(Object.values(planted).map(([kind]) => kind))];
  return { family, twins: twinsOf(family, kinds).filter(({ as }) => as in planted) };
}

/** A tree's files, edited in memory and on disk alike. */
class Tree {
  constructor(root) {
    this.root = root;
    this.build = path.join(mkdtempSync(path.join(tmpdir(), "kind-twins-")), "tsc.json");
    this.ts = createRequire(path.join(root, "package.json"))("typescript");
  }

  read(file) {
    return readFileSync(path.join(this.root, file), "utf8");
  }

  write(file, text) {
    mkdirSync(path.dirname(path.join(this.root, file)), { recursive: true });
    writeFileSync(path.join(this.root, file), text);
  }

  /** Makes `edits`, `{ file, start, end, text }`, each once, from the last back. */
  edit(edits) {
    const byFile = Map.groupBy(edits, ({ file }) => file);
    for (const [file, own] of byFile) {
      const once = [...new Map(own.map((e) => [`${e.start}:${e.end}:${e.text}`, e])).values()];
      let text = this.read(file);
      for (const { start, end, text: put } of once.sort(
        (a, b) => b.start - a.start || b.end - a.end,
      ))
        text = text.slice(0, start) + put + text.slice(end);
      this.write(file, text);
    }
  }

  /** The errors of the repository's `tsc`, `{ file, line, column, code, message }`. */
  errors() {
    const run = spawnSync(
      path.join(this.root, "node_modules/.bin/tsc"),
      [
        "--noEmit",
        "--pretty",
        "false",
        "-p",
        "tsconfig.json",
        "--incremental",
        "--tsBuildInfoFile",
        this.build,
      ],
      { cwd: this.root, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    const found = run.stdout.split("\n").flatMap((line) => {
      const match = DIAGNOSTIC.exec(line);
      if (match === null) return [];
      const [, file, row, column, code, message] = match;
      return [{ file, line: Number(row), column: Number(column), code: Number(code), message }];
    });
    if (run.status !== 0 && found.length === 0)
      throw new Error(`tsc failed with no error to answer: ${run.stderr || run.stdout}`);
    return found;
  }

  config() {
    const { ts, root } = this;
    return ts.getParsedCommandLineOfConfigFile(
      path.join(root, "tsconfig.json"),
      { noEmit: true },
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (d) => {
          throw new Error(String(d.messageText));
        },
      },
    );
  }

  program(files) {
    return this.ts.createProgram(
      files.map((file) => path.join(this.root, file)),
      this.config().options,
    );
  }

  /** The type check kept in memory, for one file changed again and again: `put` writes a file, `fails` checks it. */
  service() {
    const { ts, root } = this;
    const { fileNames, options } = this.config();
    const versions = new Map();
    const service = ts.createLanguageService({
      ...ts.sys,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getScriptFileNames: () => fileNames,
      getScriptVersion: (file) => String(versions.get(file) ?? 0),
      getScriptSnapshot: (file) => {
        const text = ts.sys.readFile(file);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => root,
      getCompilationSettings: () => options,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
    });
    const fails = (at) =>
      service.getSyntacticDiagnostics(at).length + service.getSemanticDiagnostics(at).length > 0;
    return {
      put: (file, text) => {
        const at = path.join(root, file);
        versions.set(at, (versions.get(at) ?? 0) + 1);
        this.write(file, text);
      },
      fails: (file) => fails(path.join(root, file)),
      failsAnywhere: () => fileNames.some(fails),
    };
  }

  source(program, file) {
    return program.getSourceFile(path.join(this.root, file));
  }
}

/** The kinds that a type's key can be, `undefined` where one is not a literal. */
function kindsOf(checker, type, family) {
  const key = type.getProperty(family.key);
  const kind = key && checker.getTypeOfSymbol(key);
  const all = kind?.isUnion() ? kind.types : [kind];
  return all.every((one) => one?.isStringLiteral()) ? all.map(({ value }) => value) : undefined;
}

/**
 * Adds the twins to the model, those of `kind` alone where it is given: each member of the union, named or written out,
 * becomes one of its own and its twins.
 */
function plantModel(tree, family, kind) {
  const { ts } = tree;
  const program = tree.program([family.model]);
  const source = tree.source(program, family.model);
  const alias = source.statements.find(
    (s) => ts.isTypeAliasDeclaration(s) && s.name.text === family.union,
  );
  if (alias === undefined || !ts.isUnionTypeNode(alias.type))
    throw new Error(`${family.model} has no union ${family.union}.`);
  const checker = program.getTypeChecker();
  const edits = [];
  const members = new Map();
  let added = `
type KindTwin<Node, Kind> = Node extends unknown
  ? Omit<Node, "${family.key}"> & { readonly ${family.key}: Kind }
  : never;
`;
  for (const [at, type] of alias.type.types.entries()) {
    const written = type.getText(source);
    const named = ts.isTypeReferenceNode(type);
    const name = named ? written : `${family.union}${at + 1}`;
    const declared = named
      ? source.statements.find(
          (s) =>
            (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name.text === name,
        )?.name
      : type;
    const kinds = kindsOf(checker, checker.getTypeFromTypeNode(type), family);
    if (declared === undefined || kinds === undefined)
      throw new Error(
        `${family.union}'s ${written} is no type of ${family.model} with literal ${family.key}s.`,
      );
    members.set(name, kinds);
    edits.push({
      file: family.model,
      start: declared.getStart(source),
      end: declared.end,
      text: named ? `${name}Own` : name,
    });
    if (!named) added += `export type ${name}Own = ${written};\n`;
  }
  const all = twinsOf(family, [...new Set([...members.values()].flat())]);
  const twins = all.filter(({ as, of }) => kind === undefined || kind === of || kind === as);
  if (twins.length === 0) {
    const own = all.map(({ as, of }) => (as === `t_${of}` ? of : as));
    throw new Unknown(`${family.union} has no kind ${kind}: ${own.join(" ")}`);
  }
  for (const [name, kinds] of members) {
    const own = twins.filter(({ of }) => kinds.includes(of));
    own.forEach(({ as, adds = {} }) => {
      const fields = Object.entries(adds).map(
        ([field, type]) => ` & { readonly ${field}: ${type} }`,
      );
      added += `export type ${name}_${as} = KindTwin<${name}Own, "${as}">${fields.join("")};\n`;
    });
    added += `export type ${name} = ${[`${name}Own`, ...own.map(({ as }) => `${name}_${as}`)].join(" | ")};\n`;
  }
  tree.edit(edits);
  tree.write(family.model, tree.read(family.model) + added);
  tree.write(
    SUPPORT,
    `// family ${family.name}
const OF: Readonly<Record<string, readonly [string, readonly string[]]>> = ${JSON.stringify(
      Object.fromEntries(twins.map(({ as, of, adds }) => [as, [of, Object.keys(adds ?? {})]])),
    )};
const originals = new WeakMap<object, unknown>();
/** \`node\` as the kind it stands for; anything else as it is. */
export function original<T>(node: T): T {
  if (typeof node !== "object" || node === null) return node;
  const kind = (node as { readonly ${family.key}?: unknown }).${family.key};
  const twin = typeof kind === "string" ? OF[kind] : undefined;
  if (twin === undefined) return node;
  let found = originals.get(node);
  if (found === undefined) {
    const copy: Record<string, unknown> = { ...node, ${family.key}: twin[0] };
    for (const field of twin[1]) delete copy[field];
    originals.set(node, (found = copy));
  }
  return found as T;
}
`,
  );
  // (at once, so that `git reset --hard` also takes back a plant that was stopped)
  git(tree.root, "add", "--intent-to-add", SUPPORT);
  return { twins, members: [...members.keys()] };
}

/** The unit an error stands in, by name: a function, a method, a variable of the file; else the file. */
function placeOf(ts, node, source) {
  for (let at = node; at !== undefined; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name !== undefined)
      return at.name.getText(source);
    if (ts.isVariableDeclaration(at) && at.parent.parent.parent === source)
      return at.name.getText(source);
    if ((ts.isInterfaceDeclaration(at) || ts.isTypeAliasDeclaration(at)) && at.parent === source)
      return at.name.getText(source);
  }
  return "(file)";
}

class Answers {
  constructor(tree, family, twins) {
    this.tree = tree;
    this.ts = tree.ts;
    this.family = family;
    this.twins = twins;
    this.twinOf = new Map(twins.map((twin) => [twin.as, twin.of]));
    this.edited = new Set();
  }

  bare(node) {
    const { ts } = this;
    while (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node)
    )
      node = node.expression;
    return node;
  }

  /** The twins among `type`'s members that `fails` holds for. */
  asked(type, fails) {
    const members = type.isUnion() ? type.types : [type];
    const twins = members.flatMap((member) => {
      const kinds = kindsOf(this.checker, member, this.family) ?? [];
      const own = kinds.filter((kind) => this.twinOf.has(kind));
      return own.length > 0 && fails(member) ? own : [];
    });
    return [...new Set(twins)];
  }

  /** The value `node` reads the kind of (`x` of `x.kind`), as text, or `null`. */
  subject(node) {
    const at = this.bare(node);
    return this.ts.isPropertyAccessExpression(at) && at.name.text === this.family.key
      ? this.bare(at.expression).getText(this.source)
      : null;
  }

  /** The edits that admit `kinds` in the tests of `subject` inside `condition`. */
  inTests(condition, subject, kinds) {
    const { ts, source, file } = this;
    const edits = [];
    const visit = (node) => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        const equal = operator === ts.SyntaxKind.EqualsEqualsEqualsToken;
        if (
          (equal || operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
          this.subject(node.left) === subject &&
          ts.isStringLiteral(node.right)
        ) {
          const left = node.left.getText(source);
          const own = kinds.filter(
            (kind) => this.twinOf.get(kind) === node.right.text && !this.admits(node, kind),
          );
          if (own.length > 0) {
            const tests = [
              node.getText(source),
              ...own.map((kind) => `${left} ${equal ? "===" : "!=="} "${kind}"`),
            ];
            edits.push({
              file,
              start: node.getStart(source),
              end: node.end,
              text: `(${tests.join(equal ? " || " : " && ")})`,
            });
          }
          return;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(condition);
    return edits;
  }

  /** Whether `test` stands already in a group of tests that admits `kind`. */
  admits(test, kind) {
    let group = test;
    while (this.ts.isBinaryExpression(group.parent)) group = group.parent;
    return (
      group.getText(this.source).includes(`"${kind}"`) &&
      this.ts.isParenthesizedExpression(group.parent)
    );
  }

  inSwitch(statement, subject, kinds) {
    const { ts, source, file } = this;
    if (this.subject(statement.expression) !== subject) return [];
    const labels = statement.caseBlock.clauses.filter(
      (clause) => ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression),
    );
    const has = new Set(labels.map((clause) => clause.expression.text));
    return kinds.flatMap((kind) => {
      const own = has.has(kind)
        ? undefined
        : labels.find((clause) => clause.expression.text === this.twinOf.get(kind));
      return own === undefined
        ? []
        : [
            {
              file,
              start: own.getStart(source),
              end: own.getStart(source),
              text: `case "${kind}": `,
            },
          ];
    });
  }

  /** The edits that admit `kinds` in the tests of `subject` around `node` and before it: `takeBack` tells which lead to it. */
  leading(node, subject, kinds) {
    const { ts } = this;
    const edits = [];
    for (let at = node; at.parent !== undefined; at = at.parent) {
      const { parent } = at;
      if (ts.isBinaryExpression(parent) && at === parent.right)
        edits.push(...this.inTests(parent.left, subject, kinds));
      else if (ts.isConditionalExpression(parent) && at !== parent.condition)
        edits.push(...this.inTests(parent.condition, subject, kinds));
      else if (ts.isIfStatement(parent) && at !== parent.expression)
        edits.push(...this.inTests(parent.expression, subject, kinds));
      else if (ts.isWhileStatement(parent) && at === parent.statement)
        edits.push(...this.inTests(parent.expression, subject, kinds));
      else if (ts.isSwitchStatement(parent)) edits.push(...this.inSwitch(parent, subject, kinds));
      const list = parent.statements;
      if (list !== undefined && list.includes(at))
        for (const before of list.slice(0, list.indexOf(at)))
          if (ts.isIfStatement(before) || ts.isWhileStatement(before))
            edits.push(...this.inTests(before.expression, subject, kinds));
          else if (ts.isSwitchStatement(before))
            edits.push(...this.inSwitch(before, subject, kinds));
      if (ts.isFunctionLike(parent)) break;
    }
    return edits;
  }

  /** The edits that pass `given` as the kind it stands for, where only its twins fail `fails`. */
  asKind(given, fails) {
    const { file, source, checker } = this;
    const type = checker.getTypeAtLocation(given);
    const failing = (type.isUnion() ? type.types : [type]).filter(fails);
    const isTwin = (member) =>
      kindsOf(checker, member, this.family)?.every((kind) => this.twinOf.has(kind)) === true;
    if (failing.length === 0 || !failing.every(isTwin)) return [];
    this.needsOriginal.add(file);
    const start = given.getStart(source);
    return [
      { file, start, end: start, text: "(kindTwinOriginal(" },
      { file, start: given.end, end: given.end, text: ") as never)" },
    ];
  }

  /** The edits that give a record its twins' keys. */
  record(literal, node) {
    const { ts, checker, source, file } = this;
    const wanted = checker.getContextualType(literal);
    if (wanted === undefined) return [];
    const has = new Map(
      literal.properties
        .filter((p) => p.name !== undefined)
        .map((p) => [p.name.text ?? p.name.getText(source), p]),
    );
    const named = ts.isVariableDeclaration(node) ? node.name.getText(source) : null;
    return this.twins.flatMap(({ as, of }) => {
      const own = has.get(of);
      const key = wanted.getProperty(as);
      if (key === undefined || own === undefined || has.has(as)) return [];
      const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(own.symbol, own));
      let value;
      if (type.getCallSignatures().length > 0) {
        if (named === null) throw new Unanswered(`a record of functions without a name in ${file}`);
        this.needsOriginal.add(file);
        value = `((...given: unknown[]) => (${named}.${of} as (...given: unknown[]) => unknown)(...given.map((one) => kindTwinOriginal(one)))) as never`;
      } else if (ts.isPropertyAssignment(own)) value = own.initializer.getText(source);
      else return [];
      return [
        {
          file,
          start: own.getStart(source),
          end: own.getStart(source),
          text: `${as}: ${value},\n`,
        },
      ];
    });
  }

  /** The innermost node at `error`, and its position. */
  nodeAt(error) {
    const { ts, source } = this;
    const from = source.getPositionOfLineAndCharacter(error.line - 1, error.column - 1);
    let node = source;
    for (let next = node; next !== undefined;) {
      node = next;
      next = ts.forEachChild(node, (child) =>
        child.getStart(source) <= from && from < child.end ? child : undefined,
      );
    }
    return { node, from };
  }

  /** The edits that answer `error`; none where its form is not one this tool knows. */
  answer(error) {
    const { ts, checker, source } = this;
    const { node, from } = this.nodeAt(error);
    const up = (is) => {
      for (let at = node; at !== undefined; at = at.parent) if (is(at)) return at;
      return undefined;
    };
    const within = (value, fails) =>
      this.leading(
        value,
        this.bare(value).getText(source),
        this.asked(checker.getTypeAtLocation(value), fails),
      );
    switch (error.code) {
      case 1360: {
        const at = up((n) => ts.isSatisfiesExpression(n));
        if (at === undefined) return [];
        const record = this.bare(at.expression);
        if (ts.isObjectLiteralExpression(record))
          return this.record(
            record,
            up((n) => ts.isVariableDeclaration(n)),
          );
        const wanted = checker.getTypeFromTypeNode(at.type);
        return within(at.expression, (member) => !checker.isTypeAssignableTo(member, wanted));
      }
      case 2339: {
        const at = up((n) => ts.isPropertyAccessExpression(n));
        return at === undefined
          ? []
          : within(at.expression, (member) => member.getProperty(at.name.text) === undefined);
      }
      case 2345:
      case 2379: {
        // (an argument)
        const call = up(
          (n) =>
            ts.isCallExpression(n) &&
            n.arguments.some((a) => a.getStart(source) <= from && from < a.end),
        );
        const given = call?.arguments.find((a) => a.getStart(source) <= from && from < a.end);
        const wanted = given && checker.getContextualType(given);
        if (!wanted) return [];
        const fails = (member) => !checker.isTypeAssignableTo(member, wanted);
        const edits = within(given, fails);
        return edits.length > 0 ? edits : this.asKind(given, fails);
      }
      case 2322: {
        // (a value returned, by its statement, or assigned: the outermost read that starts there)
        const returned = ts.isReturnStatement(node) ? node.expression : undefined;
        let at = returned ?? up((n) => ts.isIdentifier(n) || ts.isPropertyAccessExpression(n));
        while (
          at !== undefined &&
          ts.isPropertyAccessExpression(at.parent) &&
          at.parent.expression === at
        )
          at = at.parent;
        const wanted = at && checker.getContextualType(at);
        return wanted ? within(at, (member) => !checker.isTypeAssignableTo(member, wanted)) : [];
      }
      case 2366: {
        const at = up((n) => ts.isFunctionLike(n));
        const edits = [];
        const visit = (n) => {
          if (ts.isSwitchStatement(n) && this.subject(n.expression) !== null) {
            const value = this.bare(n.expression).expression;
            edits.push(
              ...this.inSwitch(
                n,
                this.subject(n.expression),
                this.asked(checker.getTypeAtLocation(value), () => true),
              ),
            );
          }
          if (!ts.isFunctionLike(n) || n === at) ts.forEachChild(n, visit);
        };
        if (at !== undefined) visit(at);
        return edits;
      }
      case 2739:
      case 2740:
      case 2741: {
        const at = up((n) => ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n));
        let literal = at?.initializer;
        while (
          literal !== undefined &&
          (ts.isSatisfiesExpression(literal) || ts.isAsExpression(literal))
        )
          literal = literal.expression;
        return literal !== undefined && ts.isObjectLiteralExpression(literal)
          ? this.record(literal, at)
          : [];
      }
      default:
        return [];
    }
  }

  /** Answers `errors` once: their edits, and what they asked. */
  round(errors) {
    const files = [...new Set(errors.map(({ file }) => file))];
    const program = this.tree.program(files);
    this.checker = program.getTypeChecker();
    this.needsOriginal = new Set();
    const edits = [];
    const asks = [];
    const open = [];
    for (const error of errors) {
      this.file = error.file;
      this.source = this.tree.source(program, error.file);
      const own = this.answer(error);
      if (own.length === 0) open.push(error);
      edits.push(...own);
      asks.push(this.askOf(error));
    }
    // A test reads a plan it wrote itself and no play runs it, so what it asks is noted and left unchecked.
    const tests = new Set(open.map(({ file }) => file).filter((file) => file.startsWith("tests/")));
    if (edits.length === 0 && open.some(({ file }) => !tests.has(file)))
      throw new Unanswered(
        `no answer to what tsc asks:\n${open.map((e) => `${e.file}(${e.line},${e.column}): TS${e.code}: ${e.message}`).join("\n")}`,
      );
    this.tree.edit(edits);
    for (const { file } of edits) if (file.startsWith("src/")) this.edited.add(file);
    for (const file of this.needsOriginal) this.importOriginal(file);
    if (edits.length === 0)
      for (const file of tests) this.tree.write(file, `// @ts-nocheck\n${this.tree.read(file)}`);
    return asks;
  }

  askOf(error) {
    const place = placeOf(this.ts, this.nodeAt(error).node, this.source);
    return { file: error.file, place, code: error.code };
  }

  /** The tests and labels of `file` that `round` widened, with what each was, the last first. */
  widened(file) {
    const { ts, tree } = this;
    const source = ts.createSourceFile(file, tree.read(file), ts.ScriptTarget.Latest, true);
    this.source = source;
    const isTwin = (node) => ts.isStringLiteral(node) && this.twinOf.has(node.text);
    const tests = (node) =>
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        ? [...tests(node.left), ...tests(node.right)]
        : [node];
    const found = [];
    const visit = (node) => {
      const start = node.getStart(source);
      if (ts.isCaseClause(node) && isTwin(node.expression) && node.statements.length === 0)
        found.push({ start, end: node.end, own: "" });
      if (ts.isParenthesizedExpression(node)) {
        const [own, ...twins] = tests(node.expression);
        const added = (test) =>
          ts.isBinaryExpression(test) && this.subject(test.left) !== null && isTwin(test.right);
        if (twins.length > 0 && twins.every(added) && !added(own))
          found.push({ start, end: node.end, own: own.getText(source) });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found.sort((a, b) => b.start - a.start);
  }

  /** Takes back, each alone, the widened tests and labels without which nothing fails. */
  takeBack() {
    const service = this.tree.service();
    for (const file of this.edited)
      for (const { start, end, own } of this.widened(file)) {
        const text = this.tree.read(file);
        service.put(file, text.slice(0, start) + own + text.slice(end));
        if (service.fails(file) || service.failsAnywhere()) service.put(file, text);
      }
  }

  importOriginal(file) {
    const text = this.tree.read(file);
    if (text.includes("original as kindTwinOriginal")) return;
    const to = path.posix.relative(path.posix.dirname(file), SUPPORT).replace(/\.ts$/u, ".js");
    this.tree.write(
      file,
      `import { original as kindTwinOriginal } from "${to.startsWith(".") ? to : `./${to}`}";\n${text}`,
    );
  }

  /**
   * In the functions that only word a message (`family.words`) or that refuse any other kind aloud (`family.aloud`),
   * takes each node read into a variable, given to a callback or returned as the kind it stands for: a label that a new
   * kind lacks changes a message's words alone, which no play should count.
   */
  wordsAndRefusals() {
    const { ts, family, tree } = this;
    const present = [...(family.words ?? []), ...(family.aloud ?? [])].filter(({ file }) =>
      existsSync(path.join(tree.root, file)),
    );
    const program = tree.program(present.map(({ file }) => file));
    const checker = program.getTypeChecker();
    const edits = [];
    const touched = new Set();
    for (const { file, names } of present) {
      const source = tree.source(program, file);
      const left = new Set(names);
      const holdsTwins = (value) => {
        const type = checker.getTypeAtLocation(value);
        const kinds = (type.isUnion() ? type.types : []).filter((member) => {
          const key = member.getProperty(family.key);
          const kind = key && checker.getTypeOfSymbol(key);
          return kind?.isStringLiteral() && this.twinOf.has(kind.value);
        });
        // (more than one twin, or every one planted: with one kind planted alone, also a value a test has told)
        return kinds.length > 1 || kinds.length === this.twins.length;
      };
      const wrap = (value) => {
        if (!holdsTwins(value)) return;
        edits.push({
          file,
          start: value.getStart(source),
          end: value.getStart(source),
          text: "kindTwinOriginal(",
        });
        edits.push({ file, start: value.end, end: value.end, text: ")" });
        touched.add(file);
      };
      const ofParameters = ({ parameters, body }) => {
        const at = body.getStart(source) + 1;
        for (const { name } of parameters) {
          if (!holdsTwins(name)) continue;
          const text = ` ${name.text} = kindTwinOriginal(${name.text});`;
          edits.push({ file, start: at, end: at, text });
          touched.add(file);
        }
      };
      const inside = (node) => {
        if (ts.isArrowFunction(node) && ts.isBlock(node.body)) ofParameters(node);
        else if (ts.isVariableDeclaration(node) && node.initializer !== undefined)
          wrap(node.initializer);
        else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        )
          wrap(node.right);
        else if (ts.isReturnStatement(node) && node.expression !== undefined) wrap(node.expression);
        ts.forEachChild(node, inside);
      };
      const find = (node) => {
        if (
          (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
          left.delete(node.name?.getText(source))
        )
          inside(node);
        ts.forEachChild(node, find);
      };
      find(source);
      if (left.size > 0)
        throw new Error(
          `${file} has no ${[...left].join(", ")}, which family ${family.name} names.`,
        );
    }
    tree.edit(edits);
    for (const file of touched) this.importOriginal(file);
  }
}

/** Plants `family`, or its twins of `kind` alone, in the checkout `root`: the places `tsc` asked at, sorted, each once. */
export function plant(root, family, kind) {
  const tree = new Tree(root);
  const { twins, members } = plantModel(tree, family, kind);
  for (const { of, file, from, to } of family.answers ?? []) {
    if (of !== undefined && !twins.some((twin) => twin.of === of)) continue;
    const text = tree.read(file);
    if (text.split(from).length !== 2) throw new Unanswered(`${file} does not hold once: ${from}`);
    tree.write(
      file,
      text.replace(from, () => to),
    );
  }
  const answers = new Answers(tree, family, twins);
  const asks = [];
  let errors = tree.errors();
  for (let round = 0; errors.length > 0; round += 1) {
    if (round === MOST_ROUNDS) throw new Unanswered(`tsc still asks after ${MOST_ROUNDS} rounds.`);
    asks.push(...answers.round(errors));
    errors = tree.errors();
  }
  answers.takeBack();
  asks.push(...declaredAsks(tree, family, members, answers));
  answers.wordsAndRefusals();
  tree.write(MARK.file, tree.read(MARK.file) + MARK.text);
  const last = tree.errors();
  if (last.length > 0)
    throw new Error(`the planted tree does not type-check: ${JSON.stringify(last.slice(0, 5))}`);
  const once = new Map(asks.map((ask) => [`${ask.file} ${ask.place}`, ask]));
  return [...once.keys()].sort().map((key) => once.get(key));
}

/**
 * The places that name a kind's own type, as a function's result, which a new kind also has to be added to. They are
 * met with every other question answered and each name standing for its own kind alone again.
 */
function declaredAsks(tree, family, members, answers) {
  const wide = tree.read(family.model);
  tree.write(
    family.model,
    members
      .reduce(
        (text, name) =>
          text.replace(
            new RegExp(`^export type ${name} = .*$`, "mu"),
            `export type ${name} = ${name}Own;`,
          ),
        wide,
      )
      .replace(
        new RegExp(`(export type ${family.union} =)`, "u"),
        `$1 ${members.flatMap((name) => new RegExp(`^export type ${name} = (.*);$`, "mu").exec(wide)[1].split(" | ").slice(1)).join(" | ")}`,
      ),
  );
  const errors = tree.errors();
  const program = tree.program([...new Set(errors.map(({ file }) => file))]);
  // (binds the files, so that each node knows its parent)
  program.getTypeChecker();
  const asks = errors
    .filter(({ file, code }) => file !== SUPPORT && !OWN_ANSWERS.has(code))
    .map((error) => {
      answers.source = tree.source(program, error.file);
      return answers.askOf(error);
    });
  tree.write(family.model, wide);
  return asks;
}

const git = (tree, ...args) =>
  spawnSync("git", args, { cwd: tree, encoding: "utf8", maxBuffer: 1 << 28 });

/** Why `tree` cannot be planted, or `null`: only a checkout with no change of its own can. */
export function refusalOf(tree) {
  const { status, stdout } = git(tree, "status", "--porcelain", "--untracked-files=no");
  if (status !== 0) return `${tree} is no git checkout.`;
  if (stdout !== "") return `${tree} has changes of its own.`;
  return existsSync(path.join(tree, "node_modules/.bin/tsc"))
    ? null
    : `${tree} has no node_modules.`;
}

function main([root, name, out]) {
  const family = FAMILIES[name];
  if (root === undefined || family === undefined || out === undefined) {
    process.stderr.write(
      `usage: node tools/kind-twins/plant.mjs TREE ${Object.keys(FAMILIES).join("|")} OUT\n`,
    );
    return 2;
  }
  const tree = path.resolve(root);
  const refusal = refusalOf(tree);
  if (refusal !== null) {
    process.stderr.write(`${refusal}\n`);
    return 2;
  }
  mkdirSync(out, { recursive: true });
  try {
    const asks = plant(tree, family);
    writeFileSync(path.join(out, "planted.patch"), git(tree, "diff", "--binary", "HEAD").stdout);
    writeFileSync(path.join(out, "asks.json"), `${JSON.stringify(asks, null, 1)}\n`);
    process.stdout.write(`${name}: tsc asks at ${asks.length} places\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    writeFileSync(path.join(out, "unanswered.patch"), git(tree, "diff", "--binary", "HEAD").stdout);
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

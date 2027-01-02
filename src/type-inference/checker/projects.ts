/**
 * Reads a project: its files, their functions and globals, and the jumps between them. A file that something jumps
 * through is a body for each part between two labels. A `goto` is a call of the part behind it, after which nothing of
 * the body that it stands in runs any more.
 */
import type {
  CallFileStatement,
  EndStatement,
  Expression,
  FunctionDeclaration,
  GlobalStatement,
  GotoStatement,
  LetStatement,
  Statement,
  TransferTarget,
} from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { unwrap } from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import type { Body, Parameter, Step, Variable } from "./graph.js";
import { linesIn } from "./lines.js";
import { type Scope, scopeIn } from "./making.js";
import type { Reader, SourceFile } from "./reader.js";

interface File extends SourceFile {
  readonly number: number;
  /** Its lines with those inside functions and blocks. */
  readonly lines: readonly Statement[];
  readonly scope: Scope;
  readonly parts: { readonly body: Body; readonly statements: Statement[] }[];
  /** The number of the part behind each label. */
  readonly labels: Map<string, number>;
}
/** How many files a target that is worked out may lead to before nobody asks each of them. */
const MOST_TARGETS = 60;

export class Projects {
  readonly #reader: Reader;
  readonly #globals: Scope = scopeIn(null);
  readonly #files: readonly File[];
  readonly #functions: {
    readonly declaration: FunctionDeclaration;
    readonly own: Body;
    readonly file: File;
  }[] = [];
  readonly #hosts = new Map<string, Variable>();
  readonly #own = new Map<LetStatement, Variable>();
  /** Whether the files have parts: where there is more than one, or something jumps. */
  readonly #isProject: boolean;

  constructor(reader: Reader, files: readonly SourceFile[]) {
    this.#reader = reader;
    this.#files = files.map((file, number) => ({
      ...file,
      number,
      lines: linesIn(file.program.statements),
      scope: scopeIn(this.#globals),
      parts: [],
      labels: new Map(),
    }));
    this.#isProject = files.length > 1 || this.#files[0]!.lines.some(isJump);
  }
  get paths(): readonly string[] {
    return this.#files.map(({ path }) => path);
  }
  /** The variable of a line that a file's parts and functions see before the line is read. */
  ownOf(statement: LetStatement): Variable | null {
    return this.#own.get(statement) ?? null;
  }
  ofHost(name: string): Variable | undefined {
    return this.#hosts.get(name);
  }

  *read(): CompileTask<void> {
    const { making } = this.#reader;
    const main = making.body;
    for (const file of this.#files) {
      making.file = file.number;
      for (const each of file.lines)
        if (each.kind === "functionDeclaration") this.#hoist(each, file);
    }
    for (const file of this.#files) this.#makeGlobals(file, main);
    if (this.#isProject) for (const file of this.#files) this.#makeParts(file, main);
    yield* compileChild(making.inBody(main, this.#start(main)));
    for (const file of this.#files)
      for (const [index, { body, statements }] of file.parts.entries())
        yield* compileChild(making.inBody(body, this.#part(file, index, statements)));
    for (const { declaration, own, file } of this.#functions)
      yield* compileChild(making.inBody(own, this.#function(declaration, own, file.scope)));
  }
  /** What runs first: what the host gives, the start values of the globals, and then `main`. */
  *#start(main: Body): CompileTask<void> {
    const { making, objects, lines } = this.#reader;
    const first = this.#files[0]!;
    const { span } = first.program;
    for (const name of this.#reader.hostNames) {
      const variable = making.variable(name, null, false, main);
      this.#hosts.set(name, variable);
      const value = making.add("host", span, { name });
      making.add("store", span, { variable, value, isDeclaration: true, node: null });
    }
    const started = new Set<string>();
    for (const file of this.#files) {
      making.file = file.number;
      for (const each of file.lines) {
        if (each.kind !== "globalStatement" || started.has(each.name.name)) continue;
        started.add(each.name.name);
        // EVIDENCE: invariant: `#makeGlobals` made a variable for each of these names.
        const own = this.#globals.names.get(each.name.name) as Variable;
        yield* compileChild(objects.store(own, each.initial, file.scope, true, each.span, each));
      }
    }
    making.file = 0;
    if (this.#isProject) this.#goTo(first, 0, span);
    else
      for (const each of first.program.statements)
        yield* compileChild(lines.line(each, first.scope));
  }
  *#part(file: File, index: number, statements: readonly Statement[]): CompileTask<void> {
    for (const each of statements) yield* compileChild(this.#reader.line(each, file.scope));
    if (index + 1 < file.parts.length)
      this.#goTo(file, index + 1, statements.at(-1)?.span ?? file.program.span);
  }

  #makeGlobals(file: File, main: Body): void {
    const { making, objects } = this.#reader;
    making.file = file.number;
    for (const each of file.lines) {
      if (each.kind === "speakerDeclaration") this.#reader.expressions.speakers.add(each.name.name);
      if (each.kind !== "globalStatement" || this.#globals.names.has(each.name.name)) continue;
      const own = this.#variableOf(each, main);
      this.#globals.names.set(own.name, own);
      objects.follow(own, each.typeAnnotation, each.initial, file.scope);
    }
  }
  #variableOf(
    { name, typeAnnotation, constant }: LetStatement | GlobalStatement,
    main: Body,
  ): Variable {
    return this.#reader.making.variable(name.name, typeAnnotation, constant, main);
  }
  /** The parts of a file between the labels that something goes to. Its own variables live as long as the project here. */
  #makeParts(file: File, main: Body): void {
    const { making, objects } = this.#reader;
    making.file = file.number;
    const used = new Set(
      file.lines.flatMap((each) =>
        each.kind === "gotoStatement" && each.target.kind === "labelTarget"
          ? [each.target.label.name]
          : [],
      ),
    );
    const start = (name: string): void => {
      const body = making.newBody({ kind: "part", name, node: file.program });
      file.parts.push({ body, statements: [] });
    };
    start(file.path);
    for (const each of file.program.statements) {
      if (each.kind === "labelStatement" && used.has(each.name.name)) {
        file.labels.set(each.name.name, file.parts.length);
        start(`${file.path} ${each.name.name}`);
      }
      if (each.kind === "letStatement" && !file.scope.names.has(each.name.name)) {
        const own = this.#variableOf(each, main);
        file.scope.names.set(own.name, own);
        this.#own.set(each, own);
        objects.follow(own, each.typeAnnotation, each.initializer, file.scope);
      }
      file.parts.at(-1)!.statements.push(each);
    }
  }

  #hoist(declaration: FunctionDeclaration, file: File): void {
    const { making } = this.#reader;
    const { name } = declaration.name;
    const writtenResult = making.typeOf(declaration.returnTypeAnnotation);
    const own = making.newBody({ kind: "function", name, node: declaration, writtenResult });
    for (const [index, node] of declaration.parameters.entries()) {
      const variable = making.variable(node.name.name, node.typeAnnotation, false, own);
      const parameter: Parameter = { kind: "parameter", index, node, variable, fallback: null };
      variable.parameter = parameter;
      own.parameters.push(parameter);
    }
    (declaration.global ? this.#globals : file.scope).names.set(name, own);
    this.#functions.push({ declaration, own, file });
  }
  *#function(declaration: FunctionDeclaration, own: Body, outer: Scope): CompileTask<void> {
    const { making } = this.#reader;
    const reader = this.#reader;
    const scope = scopeIn(outer);
    for (const parameter of own.parameters) {
      const { defaultValue } = parameter.node;
      if (defaultValue !== null) {
        const found: { value: Step | null } = { value: null };
        const way = yield* making.wayOf(
          (function* () {
            found.value = yield* compileChild(reader.give(defaultValue, scope));
          })(),
        );
        if (found.value !== null) parameter.fallback = { value: found.value, way };
        if (found.value?.kind === "list") found.value.goesInto = parameter;
      }
      // (a default sees the parameters before its own)
      scope.names.set(parameter.variable.name, parameter.variable);
    }
    for (const each of declaration.body.statements)
      yield* compileChild(this.#reader.line(each, scope));
  }

  // Jumps.
  #goTo(file: File, part: number, span: SourceSpan): void {
    const callee = file.parts[part]!.body;
    this.#reader.making.add("call", span, { callee, args: [], nodes: [], node: null });
  }
  /** Nothing of this body runs any more; in a function or a block the whole chain that led there is left. */
  #leaves(span: SourceSpan): void {
    const { making } = this.#reader;
    if (making.body.kind === "part") making.add("return", span, { value: null, node: null });
    else making.add("exit", span, {});
  }
  *leave(
    statement: GotoStatement | CallFileStatement | EndStatement,
    scope: Scope,
  ): CompileTask<void> {
    const { making, interrupts } = this.#reader;
    const { span } = statement;
    const comesBack = statement.kind === "callFileStatement";
    // (a `goto` takes away what is not persistent, an `end` what its own file showed)
    if (statement.kind === "endStatement")
      interrupts.gone(null, interrupts.ofFile(making.file), span);
    if (statement.kind === "gotoStatement") interrupts.gone(null, interrupts.passing, span);
    if (statement.kind !== "endStatement")
      yield* compileChild(this.#transfer(statement.target, comesBack, scope, span));
    if (!comesBack) this.#leaves(span);
  }
  *#transfer(
    target: TransferTarget,
    comesBack: boolean,
    scope: Scope,
    span: SourceSpan,
  ): CompileTask<void> {
    const { making } = this.#reader;
    switch (target.kind) {
      case "labelTarget": {
        const file = this.#files[making.file]!;
        const part = file.labels.get(target.label.name);
        if (part !== undefined) this.#goTo(file, part, span);
        return;
      }
      case "fileTarget":
        return yield* compileChild(this.#oneOf(this.#filesAt([target.path]), comesBack, span));
      case "scriptTarget": {
        yield* compileChild(this.#reader.give(target.expression, scope));
        const path = pathOf(target.expression);
        const files = path === null ? [] : this.#filesAt(path);
        return yield* compileChild(this.#oneOf(files, comesBack, span));
      }
    }
  }
  /** The files that a path can name; it has a hole, or a `*`, for what is worked out in play. */
  #filesAt(path: readonly (string | null)[]): readonly File[] {
    const text = path.map((part) => part ?? "*").join("");
    const literal = (part: string): string => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    const pattern = plain(text).split("*").map(literal).join(".*");
    const match = new RegExp(`^${pattern}$`, "u");
    return this.#files.filter((file) => match.test(plain(file.path))).slice(0, MOST_TARGETS);
  }
  /** Goes to one of these files, and nobody knows which. A file that is not there stops the play (ADR 0022 §4.5). */
  *#oneOf(files: readonly File[], comesBack: boolean, span: SourceSpan): CompileTask<void> {
    const { making } = this.#reader;
    const [only] = files;
    if (only !== undefined && files.length === 1) return this.#goTo(only, 0, span);
    const goTo = (file: File): void => {
      this.#goTo(file, 0, span);
      // (each is a way of its own: behind a `goto` the others are not taken)
      if (!comesBack) this.#leaves(span);
    };
    for (const file of files) {
      const condition = making.valueOf(span, "boolean");
      const way = yield* making.wayOf(
        (function* () {
          goTo(file);
        })(),
      );
      const branch = { head: [], condition, test: null, runs: "maybe", way, span } as const;
      making.turn({ kind: "fork", branches: [branch], last: [], span });
    }
  }
}
const isJump = ({ kind }: Statement): boolean =>
  kind === "labelStatement" ||
  kind === "gotoStatement" ||
  kind === "callFileStatement" ||
  kind === "endStatement";
const plain = (path: string): string => path.toLowerCase().replace(/\.tease$/u, "");

/** The path that `script("…")` names, with null for what is worked out. */
function pathOf(whole: Expression): readonly (string | null)[] | null {
  const node = unwrap(whole);
  if (node.kind === "stringLiteral")
    return node.parts.map((part) => (part.kind === "stringText" ? part.value : null));
  if (node.kind !== "callExpression" || node.callee.kind !== "identifier") return null;
  const [first] = node.arguments;
  return node.callee.name === "script" && first !== undefined ? pathOf(first.value) : null;
}

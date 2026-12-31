import type {
  Block,
  ForStatement,
  FunctionDeclaration,
  GlobalStatement,
  Identifier,
  LabelStatement,
  LetStatement,
  Program,
  SpeakerDeclaration,
  Statement,
} from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { TEASESCRIPT_PROTECTED_NAMES } from "../language-facts.js";
import {
  PLAYER_DECLARATION,
  runsOnItsOwn,
  sessionDeclarations,
  setsDefaultSpeaker,
  someNode,
} from "../project-globals.js";
import {
  MAIN_FILE_PATH,
  textsMayName,
  textsMayReach,
  type UnreadablePackageFile,
} from "../project-paths.js";
import { isOwnRelease } from "../release.js";
import type { ProjectProgram, SemanticValidationOptions } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { PLAYER } from "../speaker-terms.js";
import { LEAVES_TYPES_CHECKABLE, semanticCode, type NamePassCode } from "./diagnostics.js";
import { ProjectFiles } from "./nearest-file.js";
import { SemanticScope, type Binding, type ProjectDeclaration } from "./scope.js";

/** What a file can declare at its top level for itself alone. */
export type FileNameKind = "variable" | "function";

/** Where a file declares a variable: with a `let` or `const`, as a loop's variable or as a parameter. */
export interface VariableDeclaration {
  readonly node: LetStatement | ForStatement | FunctionDeclaration;
  readonly span: SourceSpan;
  /** The block that the declaration stands in or whose variable it is, or `null` at the outer level of the file. */
  readonly block: Block | null;
}

/**
 * The names that a file declares, in its blocks and functions too, with its labels and the declarations refused: each
 * with its declarations, `null` for one that is no variable's.
 */
function declaredNames(
  program: Program,
): ReadonlyMap<string, readonly (VariableDeclaration | null)[]> {
  const names = new Map<string, (VariableDeclaration | null)[]>();
  const blocks = new Map<Statement, Block>();
  const add = (
    { name, span }: Identifier,
    node: VariableDeclaration["node"] | null = null,
    block: Block | null = null,
  ): void => {
    const declaration = node === null ? null : { node, span, block };
    const others = names.get(name);
    if (others === undefined) names.set(name, [declaration]);
    else others.push(declaration);
  };
  someNode(program, (node) => {
    // EVIDENCE: invariant: the parser gives each kind named here only to its own node; any other node takes no case.
    const declaration = node as
      | Block
      | ForStatement
      | FunctionDeclaration
      | GlobalStatement
      | LabelStatement
      | LetStatement
      | SpeakerDeclaration;
    switch (declaration.kind) {
      case "block":
        for (const statement of declaration.statements) blocks.set(statement, declaration);
        break;
      case "forStatement":
        add(declaration.variable, declaration, declaration.body);
        if (declaration.valueVariable !== null)
          add(declaration.valueVariable, declaration, declaration.body);
        break;
      case "functionDeclaration":
        for (const { name } of declaration.parameters) add(name, declaration, declaration.body);
        add(declaration.name);
        break;
      case "letStatement":
        add(declaration.name, declaration, blocks.get(declaration));
        break;
      case "globalStatement":
      case "labelStatement":
      case "speakerDeclaration":
        add(declaration.name);
    }
    return false;
  });
  return names;
}

/** The project scope: host globals, then the globals, speakers, and global functions of every file. */
export class ProjectNames {
  readonly scope = new SemanticScope();

  /** The top-level labels of each file, by path, which transfers may name. */
  readonly labels = new Map<string, ReadonlySet<string>>();

  /** The files that run nothing on their own: they hold declarations only. */
  readonly declarationsOnly = new Set<string>();

  readonly unreadable: readonly UnreadablePackageFile[];

  /** The tags of each file that runs something, by path, when they are known. */
  readonly tags = new Map<string, ReadonlyMap<string, number | null>>();

  /**
   * The Tease's own version, from the header of `main.tease`; `null` where that gives none, and `undefined` where it is
   * wrong or the project has no such file, which has an error of its own.
   */
  readonly ownVersion: string | null | undefined;

  #toldMissingVersion = false;

  /** Whether the Tease has no version and nothing asked before: one line is missing, however often a script needs it. */
  public tellsMissingVersion(): boolean {
    if (this.ownVersion !== null || this.#toldMissingVersion) return false;
    this.#toldMissingVersion = true;
    return true;
  }

  /** The files that tagged picks with the same facts may choose (see `taggedCandidates`), by those facts. */
  readonly taggedPicks = new Map<string, readonly string[]>();

  /**
   * The files that the script references the project makes may name: those of its `script(...)` calls and
   * `findScripts(...)` lists, also the files and folders the host could not load that such a call may name or reach
   * into; `null` once one may name any file, as a `script(...)` of a path computed otherwise than in a text with `${...}`.
   */
  referencedScripts: Set<string> | null = new Set();

  /**
   * The files and folders the host could not load that a media or image file known only when the script runs may name
   * or reach into: those a text with `${...}` may give; `null` once one may be any file.
   */
  computedMedia: Set<string> | null = new Set();

  /** The lists of files already in `referencedScripts`, each added once. */
  readonly #referred = new WeakSet<readonly string[]>();

  /** The files each `script(...)` text with `${...}` may name, by the texts around its `${...}`. */
  readonly #patterns = new Map<string, readonly string[]>();

  /** Adds files that a script reference may name, or any file with `null` (see `referencedScripts`). */
  public refer(paths: readonly string[] | null): void {
    if (this.referencedScripts === null || this.#referred.has(paths ?? [])) return;
    if (paths === null) {
      this.referencedScripts = null;
      return;
    }
    this.#referred.add(paths);
    for (const path of paths) this.referencedScripts.add(path);
  }

  /**
   * The files that a text with `${...}` may name (see `textsMayName`), with the files and folders the host could not
   * load that it may name or reach into. Each pattern is matched once.
   */
  public filesLike(texts: readonly string[]): readonly string[] {
    const key = JSON.stringify(texts);
    const known = this.#patterns.get(key);
    if (known !== undefined) return known;
    const files = [
      ...[...this.labels.keys()].filter((path) => textsMayName(texts, path)),
      ...this.unreadable.flatMap((entry) => (textsMayReach(texts, entry) ? [entry.path] : [])),
    ];
    this.#patterns.set(key, files);
    return files;
  }

  /**
   * Adds the files and folders the host could not load that a media file known only when the script runs may be or lie
   * in, by the texts around its `${...}`, or any with `null` (see `computedMedia`).
   */
  public referMedia(texts: readonly string[] | null): void {
    if (this.computedMedia === null) return;
    if (texts === null) {
      this.computedMedia = null;
      return;
    }
    for (const entry of this.unreadable)
      if (textsMayReach(texts, entry)) this.computedMedia.add(entry.path);
  }

  readonly diagnostics: Diagnostic[][];

  /** Each global and speaker declaration with its position in the session-start order. */
  readonly #orders = new Map<GlobalStatement | SpeakerDeclaration, number>();

  #setsDefaultSpeaker: boolean | undefined;

  public constructor(
    readonly files: readonly ProjectProgram[],
    options: SemanticValidationOptions,
  ) {
    this.diagnostics = files.map(() => []);
    this.unreadable = options.unreadableFiles ?? [];
    const main = files.find(({ path }) => path === MAIN_FILE_PATH);
    const version = main === undefined ? undefined : (main.version?.text ?? null);
    this.ownVersion = version == null || isOwnRelease(version) ? version : undefined;
    for (const { path, program } of files) {
      this.labels.set(
        path,
        new Set(
          program.statements.flatMap((statement) =>
            statement.kind === "labelStatement" ? [statement.name.name] : [],
          ),
        ),
      );
      if (!program.statements.some(runsOnItsOwn)) this.declarationsOnly.add(path);
    }
    for (const { path, tags } of files)
      if (tags !== undefined && tags !== null)
        this.tags.set(path, new Map(tags.map((tag) => [tag.name, tag.value])));
    for (const name of options.globals ?? []) this.scope.declare(name, { kind: "global" });
    const protectedNames = new Set([...TEASESCRIPT_PROTECTED_NAMES, ...(options.builtins ?? [])]);
    const declare = (
      name: Identifier,
      binding: Binding & { readonly project: ProjectDeclaration },
    ): void => {
      // A protected name is reported where the file's own statements are validated.
      if (protectedNames.has(name.name)) return;
      const existing = this.scope.resolve(name.name);
      if (existing === undefined) {
        this.scope.declare(name.name, binding);
        return;
      }
      if (existing.project === undefined) {
        this.report(
          binding.project.file,
          semanticCode.duplicateDeclaration,
          `'${name.name}' is already a global that the host gives every script. Choose another name.`,
          name.span,
        );
        return;
      }
      this.reportClash(name.name, binding.project, existing.project);
    };
    for (const [order, { file, declaration }] of sessionDeclarations(
      files.map((file) => file.program),
    ).entries()) {
      this.#orders.set(declaration, order);
      const speaker = declaration.kind === "speakerDeclaration";
      const binding = {
        kind: speaker ? "speaker" : "variable",
        constant: declaration.kind === "globalStatement" && declaration.constant,
        project: {
          file,
          span: declaration.name.span,
          description: speaker ? "speaker" : "global",
          order,
        },
      } as const;
      // The built-in speaker has a protected name, which no script declaration may take.
      if (declaration === PLAYER_DECLARATION) this.scope.declare(PLAYER, binding);
      else declare(declaration.name, binding);
    }
    for (const [file, { program }] of files.entries())
      for (const statement of program.statements)
        if (statement.kind === "functionDeclaration" && statement.global)
          declare(statement.name, {
            kind: "function",
            declaration: statement,
            project: {
              file,
              span: statement.name.span,
              description: "global function",
              order: null,
            },
          });
  }

  #projectFiles: ProjectFiles | null = null;

  public get projectFiles(): ProjectFiles {
    return (this.#projectFiles ??= new ProjectFiles(this.labels.keys()));
  }

  /** The names that a file declares, found for a file at the first question about it. */
  readonly #declaredNames = new Map<number, ReturnType<typeof declaredNames>>();

  /** Whether `file` declares `name` anywhere, also after its use, out of its reach, or where that is refused. */
  public declares(file: number, name: string): boolean {
    return this.#declared(file).has(name);
  }

  /** The one declaration of the variable `name` in `file`, or `null` where the name has another or none. */
  public onlyDeclaration(file: number, name: string): VariableDeclaration | null {
    const declared = this.#declared(file).get(name);
    return declared?.length === 1 ? declared[0]! : null;
  }

  /** Every declaration of the variable `name` in `file`, in its blocks and functions too. */
  public variableDeclarations(file: number, name: string): readonly VariableDeclaration[] {
    return (this.#declared(file).get(name) ?? []).filter((declared) => declared !== null);
  }

  #declared(file: number): ReturnType<typeof declaredNames> {
    let names = this.#declaredNames.get(file);
    if (names === undefined) {
      names = declaredNames(this.files[file]!.program);
      this.#declaredNames.set(file, names);
    }
    return names;
  }

  /** The first file whose top level declares each name. */
  #ownNames: Record<FileNameKind, Map<string, number>> | null = null;

  /**
   * The path of the first other file that declares the variable or function `name`, which is out of reach in `file`, or
   * `null`, also where `file` declares the name itself. A name out of reach is no global of the project, so that
   * declaration is that file's own.
   */
  public otherFileWith(kind: FileNameKind, name: string, file: number): string | null {
    if (this.#ownNames === null) {
      this.#ownNames = { variable: new Map(), function: new Map() };
      for (const [index, { program }] of this.files.entries())
        for (const statement of program.statements) {
          if (statement.kind !== "letStatement" && statement.kind !== "functionDeclaration")
            continue;
          const names = this.#ownNames[statement.kind === "letStatement" ? "variable" : "function"];
          if (!names.has(statement.name.name)) names.set(statement.name.name, index);
        }
    }
    const other = this.#ownNames[kind].get(name);
    return other === undefined || this.declares(file, name) ? null : this.files[other]!.path;
  }

  /** Whether a file sets the default speaker anywhere, which a message without `as` needs for its `speaker`. */
  public get setsDefaultSpeaker(): boolean {
    this.#setsDefaultSpeaker ??= setsDefaultSpeaker(this.files.map((file) => file.program));
    return this.#setsDefaultSpeaker;
  }

  /** The position of a global or speaker in the session-start order. */
  public order(declaration: GlobalStatement | SpeakerDeclaration): number {
    return this.#orders.get(declaration)!;
  }

  /** Whether `declaration` is the one its name stands for, rather than a clashing second one. */
  public owns(declaration: GlobalStatement | SpeakerDeclaration | FunctionDeclaration): boolean {
    const binding = this.scope.resolve(declaration.name.name);
    return binding?.project !== undefined && binding.project.span === declaration.name.span;
  }

  /** Where a declaration is, as seen from `file`: `line 3` or `line 3 of helpers.tease`. */
  public where(declaration: { readonly file: number; readonly span: SourceSpan }, file: number) {
    const line = `line ${declaration.span.start.line + 1}`;
    return declaration.file === file ? line : `${line} of ${this.files[declaration.file]!.path}`;
  }

  public reportClash(
    name: string,
    second: { readonly file: number; readonly span: SourceSpan; readonly description: string },
    first: ProjectDeclaration,
  ): void {
    const rule =
      "Globals, global functions, and speakers need a name of their own in the whole project. Rename one of them.";
    this.report(
      second.file,
      semanticCode.duplicateDeclaration,
      `'${name}' is already the name of the ${first.description} on ${this.where(first, second.file)}. ${rule}`,
      second.span,
    );
    this.report(
      first.file,
      semanticCode.duplicateDeclaration,
      `The ${first.description} '${name}' has the same name as the ${second.description} on ${this.where(second, first.file)}. ${rule}`,
      first.span,
    );
  }

  /** `checkable` marks an error that leaves the type check its basis (see `LEAVES_TYPES_CHECKABLE`). */
  public report(
    file: number,
    code: NamePassCode,
    message: string,
    span: SourceSpan,
    checkable = false,
  ): void {
    const diagnostic = createDiagnostic(DiagnosticSeverity.Error, code, message, span);
    if (checkable) LEAVES_TYPES_CHECKABLE.add(diagnostic);
    this.diagnostics[file]!.push(diagnostic);
  }
}

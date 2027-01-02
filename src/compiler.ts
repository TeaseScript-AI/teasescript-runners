import type { Block, FileTarget, Program, PropertyAccessExpression } from "./ast.js";
import { knownPresentationDiagnostics } from "./authored-presentation.js";
import { dayWaitWarnings } from "./day-waits.js";
import { ordinaryTagWarnings } from "./compiler/ordinary-tag-texts.js";
import { shortCircuitWarnings } from "./short-circuit-warnings.js";
import {
  createDiagnostic,
  DiagnosticSeverity,
  packageFileDiagnostic,
  type Diagnostic,
} from "./diagnostics.js";
import {
  compileStableProject,
  type InstructionPlan,
  type LoweringTrace,
  sourceTrace,
} from "./compiler/compile-program.js";
import { repeatsFunctions } from "./compiler/lowering/planned-bodies.js";
import { depthRefusal, STRUCTURE_DEPTH } from "./compiler/javascript/structure-depth.js";
import { parse } from "./parser.js";
import type { ScriptRepair } from "./parser/slip-reading.js";
import type { ScriptHeader } from "./script-header.js";
import { capturesTaggedPhotos, runsOnItsOwn } from "./project-globals.js";
import type { Tag } from "./tags.js";
import { type PlanValidationError, validateCapturedInstructionPlan } from "./plan/validation.js";
import {
  isValidatedImmutableInstructionPlan,
  markValidatedImmutableInstructionPlan,
} from "./plan/validated-immutable.js";
import { planLocationToSourceSpan } from "./plan/source-location.js";
import {
  packedFacts,
  statementFacts,
  type StatementFact,
  unpackedFacts,
} from "./compiler/statement-facts.js";
import { instructionSourcePath, type PlanImage } from "./plan/model.js";
import { imageCatalog, type CatalogImage, type ProjectImageFile } from "./image-catalog.js";
import { lastingIdOf } from "./lasting-id.js";
import { type Named, type PackageNames, readPackage, unreadableAt } from "./package-names.js";
import {
  compareProjectPaths,
  MAIN_FILE_PATH,
  type NamedPath,
  packagePathProblem,
  type ReadPath,
  type UnreadablePackageFile,
} from "./project-paths.js";
import { CORE_RUNTIME_BUILTINS, PROTECTED_NAME_CODE } from "./language-facts.js";
import { PlanControlFlow } from "./plan/control-flow.js";
import { Reachability, unusedUnreadableMessage, type ComputedTarget } from "./reachability.js";
import {
  type FileSemanticResult,
  type ProjectProgram,
  validateProjectSemantics,
  type SemanticValidationOptions,
} from "./semantic.js";
import { stopsTypeCheck } from "./semantic/diagnostics.js";
import { lastingIdFormErrors } from "./semantic/lasting-ids.js";
import { type TagIds, tagIdFormErrors, writtenTags } from "./semantic/tag-ids.js";
import { speakerFlowDiagnostics } from "./speaker-flow.js";
import {
  TypeAnalysisRefused,
  type AnalysisLimit,
  type PlannedBodies,
  type TypeAnalysisBackend,
} from "./type-inference/backend.js";
import { analyzeTypes } from "./type-inference/index.js";
import { CandidateOutsideSlice } from "./type-inference/core/backend.js";
import { parkedOf } from "./type-inference/core/check-result/parked-faults.js";
import { createSourcePosition, createSourceSpan } from "./source.js";
import { isNativeStackExhaustion } from "./stack-exhaustion.js";
import { DeadWays, placeKey } from "./way-facts.js";
import {
  type CheckedProject,
  unusedUnreadable,
  referencedFiles,
  computedTargets,
  fileCalls,
  calledFiles,
  type MissingProjectScene,
} from "./compiler/project-flow.js";

export interface CompileOptions extends SemanticValidationOptions {
  /** The package images and their XMP keywords, which tag queries search; none by default. */
  readonly images?: readonly ProjectImageFile[];
  /** The paths of the package's sounds and videos, for the errors about their names and lasting IDs; none by default. */
  readonly media?: readonly string[];
  /**
   * The type analysis's work limit, a positive whole number, which the creator may raise: past it the compilation is
   * refused with `TSC012` and no plan (ADR 0021 rule 1.10). Left out, 30,000,000 or 256 per syntax node, whichever is
   * larger (`docs/RESOURCE-LIMITS.md`, `compiler.core-work-allowance`). The legacy type checker counts no work.
   */
  readonly typeAnalysisWorkLimit?: number;
}

/** What every file of a project is checked with: the options, the built-ins, and the image catalog when given. */
interface ProjectCheckOptions extends CompileOptions {
  readonly imageCatalog?: readonly CatalogImage[];
  readonly capturesTaggedPhotos?: boolean;
  readonly scriptCatalog?: readonly {
    readonly path: string;
    readonly tags: readonly Tag[] | null;
  }[];
}

export interface CompilationResult {
  readonly program: Program;
  /** The file's `---` header, or `null` when it has none. */
  readonly header: ScriptHeader | null;
  readonly parserDiagnostics: readonly Diagnostic[];
  readonly semanticDiagnostics: readonly Diagnostic[];
  readonly diagnostics: readonly Diagnostic[];
  readonly plan: InstructionPlan | null;
}

/** One `.tease` file of a project, by its path relative to the package root. */
export interface ProjectSourceFile {
  readonly path: string;
  readonly source: string;
}

/** A diagnostic of one project file, at the host's `path` for it; `name` is what a script calls it, for a person to read. */
export interface ProjectDiagnostic extends Diagnostic {
  readonly path: string;
  readonly name: string;
}

/**
 * The compilation of one project file, by its path and name as in {@link ProjectDiagnostic}; `diagnostics` also holds
 * lowering diagnostics of this file.
 */
export interface ProjectFileCompilation extends Omit<CompilationResult, "plan"> {
  readonly path: string;
  readonly name: string;
}

export interface ProjectCompilationResult {
  /** The files with a valid package path, one of each name: `main.tease` first, then the others by name. */
  readonly files: readonly ProjectFileCompilation[];
  /** Every diagnostic of the project, with the path of its file. */
  readonly diagnostics: readonly ProjectDiagnostic[];
  /** One plan for all files, or `null` when any file has an error. */
  readonly plan: InstructionPlan | null;
  /** The scenes that the story leads to and the project does not have yet, in project order (ADR 0022 §4.5). */
  readonly missingScenes: readonly MissingProjectScene[];
}

export { CORE_RUNTIME_BUILTINS, PLATFORM_STANDARD_LIBRARY_PRELUDE } from "./language-facts.js";

/**
 * The deeply frozen plans compilations returned, by object, each with the facts of its statements that its lowering
 * recorded (`packedFacts`): a copy, however exact, is not among them. Only the debug form reads the facts (ADR 0028
 * point 1).
 */
const compiledPlans = new WeakMap<InstructionPlan, Int32Array>();

/**
 * Whether `plan` is a plan a compilation returned and marked, that object itself: the mark is given only where its
 * whole graph is frozen (`isValidatedImmutableInstructionPlan`). The JavaScript generator takes such a plan alone
 * (#3552).
 */
export function isCompiledPlan(plan: InstructionPlan): boolean {
  return compiledPlans.has(plan);
}

/**
 * The statements of a plan `isCompiledPlan` admits, as the compilation that marked it recorded them, by `start`
 * (`statementFacts`); `undefined` for any other plan, so also for a plan compiled in another process.
 */
export function compiledStatements(plan: InstructionPlan): readonly StatementFact[] | undefined {
  const packed = compiledPlans.get(plan);
  return packed === undefined ? undefined : unpackedFacts(packed);
}

/** Parses, validates, and compiles one source as the `main.tease` of a single-file project, without executing it. */
export function compileSource(source: string, options: CompileOptions = {}): CompilationResult {
  return compileSingleSource(source, options);
}

/**
 * Test-only: `compileSource` with the type analysis of `backend`, which throws the core's refusal
 * (`CandidateOutsideSlice`) where the production compile reports it as `TSC014`. `src/index.ts` does not export it.
 */
export function compileSourceWithBackend(
  source: string,
  options: CompileOptions,
  backend: TypeAnalysisBackend,
): CompilationResult {
  return compileSingleSource(source, options, backend);
}

function compileSingleSource(
  source: string,
  options: CompileOptions,
  backend?: TypeAnalysisBackend,
): CompilationResult {
  const { result, packageDiagnostics: others } = compileProjectFiles(
    [{ path: MAIN_FILE_PATH, source }],
    options,
    backend,
  );
  const { path: _path, name: _name, ...file } = result.files[0]!;
  // The diagnostics of the package name their file; the source's own follow them, as in the project.
  return Object.freeze({
    ...file,
    diagnostics:
      others.length === 0 ? file.diagnostics : Object.freeze([...others, ...file.diagnostics]),
    plan: result.plan,
  });
}

/**
 * Parses, validates, and compiles every file of a project into one plan, without executing it. The session starts
 * at the top of `main.tease`. Each file has its own top-level names and functions; globals, global functions, and
 * speakers belong to the whole project.
 */
export function compileProject(
  sources: readonly ProjectSourceFile[],
  options: CompileOptions = {},
): ProjectCompilationResult {
  return compileProjectFiles(sources, options).result;
}

/** Test-only: `compileProject` with the type analysis of `backend` (see `compileSourceWithBackend`). */
export function compileProjectWithBackend(
  sources: readonly ProjectSourceFile[],
  options: CompileOptions,
  backend: TypeAnalysisBackend,
): ProjectCompilationResult {
  return compileProjectFiles(sources, options, backend).result;
}

/**
 * `compileProject` for a check that nobody asked for, as an editor's while the creator types: its errors never tell
 * their repairs (`showProvenLines`), since the proof of one may cost a whole second compilation. `src/index.ts` does not
 * export it. `parseSource` gives the parse of each file's text, for a caller that keeps one.
 */
export function compileProjectUnasked(
  sources: readonly ProjectSourceFile[],
  options: CompileOptions = {},
  parseSource = parse,
): ProjectCompilationResult {
  return compileProjectFiles(sources, options, undefined, false, parseSource).result;
}

/**
 * A project compilation, and the share of its diagnostics that is about the package and not in a source. The types are
 * analysed by `backend`, else by the production default. With `showsLines`, its errors tell their repairs where these
 * are proved.
 */
function compileProjectFiles(
  sources: readonly ProjectSourceFile[],
  options: CompileOptions,
  backend?: TypeAnalysisBackend,
  showsLines = true,
  parseSource = parse,
): {
  readonly result: ProjectCompilationResult;
  readonly packageDiagnostics: readonly ProjectDiagnostic[];
} {
  // (a host's option, checked before anything reads it)
  const limit: unknown = options.typeAnalysisWorkLimit;
  if (
    limit !== undefined &&
    (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0)
  )
    throw new RangeError("typeAnalysisWorkLimit must be a positive whole number.");
  const { names, ...given } = readPackage(sources, options);
  const { files, diagnostics, unreadableStart } = checkProjectFiles(given.sources, names);
  const catalog = imageCatalog(given.images, names);
  const host: HostInput = {
    listDiagnostics: [...diagnostics, ...given.diagnostics],
    unreadableStart,
    catalog,
    names,
    // A host global or host function may give a script reference to any file (V30 §30).
    givesValues: (options.globals?.length ?? 0) > 0 || (options.builtins?.length ?? 0) > 0,
    options: {
      ...options,
      builtins: Object.freeze([...CORE_RUNTIME_BUILTINS, ...(options.builtins ?? [])]),
      // (an image whose path is an error counts here as it will once the path is right, and one that could not be loaded
      // as one that may match)
      ...(options.images === undefined
        ? {}
        : { imageCatalog: [...catalog.images, ...catalog.leftOut] }),
    },
    backend,
    parseSource,
  };
  return compileReadFiles(
    files.map(({ path, file }) => ({ path, source: file.source })),
    host,
    showsLines,
  );
}

/**
 * What a compilation takes of the host beside its files, prepared once for both runs of `compileReadFiles`. The images are
 * read by then, but a list of the host's in `options` may be read again.
 */
interface HostInput {
  /** The errors of the list of files and of their names. */
  readonly listDiagnostics: readonly ProjectDiagnostic[];
  /** What the host could not load that `main.tease` is or lies in, which `listDiagnostics` has. */
  readonly unreadableStart: readonly UnreadablePackageFile[];
  readonly catalog: ReturnType<typeof imageCatalog>;
  readonly names: PackageNames;
  readonly givesValues: boolean;
  readonly options: ProjectCheckOptions;
  readonly backend: TypeAnalysisBackend | undefined;
  readonly parseSource: typeof parse;
}

/**
 * The compilation of `sources`. It may run a second time (`showProvenLines`), from the text and the images that the first
 * run read, since a host's file may read otherwise then.
 */
function compileReadFiles(
  sources: readonly Pick<CompiledProjectFile, "path" | "source">[],
  host: HostInput,
  showsLines: boolean,
): ReturnType<typeof compileProjectFiles> {
  const { listDiagnostics, unreadableStart, catalog, names } = host;
  const { unreadable } = names;
  const files = sources.map(({ path, source }) => parseFile(path, source, host.parseSource));
  let plan: InstructionPlan | null = null;
  const checked = checkProject(
    files,
    {
      ...host.options,
      capturesTaggedPhotos: capturesTaggedPhotos(files.map((file) => file.result.program)),
      scriptCatalog: files.map((file) => ({ path: file.path.name, tags: scriptTags(file.result) })),
    },
    names,
    catalog.tagIds,
    host.backend,
  );
  const reported = new Set<UnreadablePackageFile>([
    ...unreadableStart,
    ...files.flatMap((file) => [...(file.unreadableNamed ?? [])]),
  ]);
  let unused: ReadonlySet<UnreadablePackageFile> = new Set();
  let reaches: SessionReaches | null = null;
  // An error of the image catalog leaves no plan, but no way through the code depends on it, so what the checks of the
  // plan find is told beside it. One can depend on a script file left out of the list, so these checks wait for a list
  // without errors, of names and lasting IDs too.
  if (listDiagnostics.length === 0 && checked !== null) {
    const trace: LoweringTrace = { origins: new Map(), statements: [] };
    plan = lowerProject(files, checked, catalog.images, trace);
    // Which code can run, the endings, and the flow of speaker properties follow the plan, which runs exactly as the
    // session will (V30 §30, §37), but for a `call` of a scene that is not there yet: a play stops there, and the checks
    // go on behind it.
    const lowered = plan;
    const deep = lowered === null ? null : depthRefusal(lowered);
    if (plan !== null)
      ({ plan, unused, reaches } = checkFlow(
        files,
        plan,
        trace,
        checked,
        catalog.images,
        host.givesValues,
        unreadable.filter((file) => !reported.has(file)),
      ));
    if (lowered !== null && deep !== null) {
      reportTooDeep(files, lowered, deep);
      plan = null;
    }
    if (hasErrors(catalog.diagnostics)) plan = null;
    // Only a plan whose whole graph is frozen: a backend's frozen part may hold a part it can still change.
    if (plan !== null && isValidatedImmutableInstructionPlan(plan))
      compiledPlans.set(plan, packedFacts(statementFacts(trace)));
  }
  const packageDiagnostics = [
    ...listDiagnostics,
    ...catalog.diagnostics,
    // A path or glob that names one reports it there instead.
    ...unreadable.flatMap((file) => {
      if (reported.has(file)) return [];
      const path = { given: file.given, name: file.path };
      return [
        unused.has(file)
          ? packageFileDiagnostic(
              path,
              DiagnosticSeverity.Warning,
              "TSV065",
              // (the advice is about the very folder that could not be read, which may share its name with one in use)
              unusedUnreadableMessage({ ...file, path: file.given }),
            )
          : packageFileDiagnostic(path, DiagnosticSeverity.Warning, "TSC011", file.reason),
      ];
    }),
  ];
  // (an error of the list of files or of an image stays, whatever a line repairs; without one, `files` is the whole list)
  if (showsLines && !hasErrors(packageDiagnostics)) showProvenLines(files, host);
  const results = files.map((file) => file.result);
  const result = Object.freeze({
    files: Object.freeze(results),
    diagnostics: Object.freeze([
      ...packageDiagnostics,
      ...results.flatMap(({ path, name, diagnostics }) =>
        diagnostics.map((diagnostic) => Object.freeze({ ...diagnostic, path, name })),
      ),
    ]),
    plan,
    missingScenes: Object.freeze(
      (files[0]?.missingScenes ?? []).map(({ what, name, places }) =>
        Object.freeze({
          what,
          name,
          places: Object.freeze(
            places.map(({ file, statement, span }) =>
              Object.freeze({
                path: results[file]!.path,
                span,
                canRun: reaches === null ? null : reaches(statement),
              }),
            ),
          ),
        }),
      ),
    ),
  });
  return { result, packageDiagnostics };
}

interface CompiledProjectFile {
  readonly path: ReadPath;
  result: ProjectFileCompilation;
  /** `result.program` as the name pass gives it to the later stages (`FileSemanticResult.program`). */
  program: Program;
  readonly source: string;
  /** `null` when parsing exhausted the call stack. */
  readonly parsed: ReturnType<typeof parse> | null;
  /** The files each glob target may pick, once the names are checked. */
  picks?: ReadonlyMap<FileTarget, readonly string[]>;
  /** Its targets that the project does not have yet, once the names are checked. */
  missing?: FileSemanticResult["missing"];
  /** The missing scenes of the whole project, once the names are checked. */
  missingScenes?: FileSemanticResult["missingScenes"];
  /** The files the host could not load that a path or glob written out in the file names, once the names are checked. */
  unreadableNamed?: FileSemanticResult["unreadableNamed"];
  /** The variables each timer, media, or button block shares with the code that created it. */
  captures?: ReadonlyMap<Block, readonly string[]>;
}

/**
 * The files with a valid package path, one of each name, in plan order, and a `TSC009` diagnostic for an invalid path, a
 * path that is listed twice, or a missing main; `readPackage` reports two paths of one name. A main that the host could
 * not load, or that lies in a folder it could not read, is a `TSC011` with the host's reason.
 */
function checkProjectFiles(
  sources: readonly Named<ProjectSourceFile>[],
  names: PackageNames,
): {
  readonly files: readonly Named<ProjectSourceFile>[];
  readonly diagnostics: readonly ProjectDiagnostic[];
  readonly unreadableStart: readonly UnreadablePackageFile[];
} {
  const diagnostics: ProjectDiagnostic[] = [];
  const report = (path: NamedPath, message: string, code: "TSC009" | "TSC011" = "TSC009") =>
    diagnostics.push(packageFileDiagnostic(path, DiagnosticSeverity.Error, code, message));
  const byName = new Map<string, Named<ProjectSourceFile>>();
  const reported = new Set<string>();
  for (const file of sources) {
    const { given, name } = file.path;
    const problem = packagePathProblem(name);
    if (problem !== null) {
      report(file.path, `'${given}' is not a package file path: ${problem}.`);
    } else if (byName.has(name)) {
      if (names.files.get(name)!.length === 1 && !reported.has(name)) {
        reported.add(name);
        report(file.path, `The project has more than one file '${given}'.`);
      }
    } else {
      byName.set(name, file);
    }
  }
  const unreadableStart = unreadableAt(names, MAIN_FILE_PATH);
  const start = byName.get(MAIN_FILE_PATH)?.path ?? { given: MAIN_FILE_PATH, name: MAIN_FILE_PATH };
  for (const { given, folder, reason } of unreadableStart)
    report(folder === true ? start : { ...start, given }, reason, "TSC011");
  if (unreadableStart.length === 0 && !byName.has(MAIN_FILE_PATH))
    report(start, `The project has no ${MAIN_FILE_PATH}. Every session starts there.`);
  const files = [...byName.values()].sort((left, right) =>
    compareProjectPaths(left.path.name, right.path.name),
  );
  return { files, diagnostics, unreadableStart };
}

/**
 * Tells the errors of the project as their repairs do (`ScriptRepair`), as with the author's own line as it should be: all
 * of them or none. It does so only where the project with exactly those repairs compiles, since nothing less proves them
 * right: a call may take no such name, and a block that ends earlier may leave a `break` behind. So such a project is
 * compiled once more, but not where the names alone already show that an error stays.
 */
function showProvenLines(files: readonly CompiledProjectFile[], host: HostInput): void {
  const repairs = new Map<string, ScriptRepair>();
  const others = new Set<string>();
  for (const { result, parsed } of files) {
    const errors = result.diagnostics.filter(
      ({ severity }) => severity === DiagnosticSeverity.Error,
    );
    if (errors.length === 0) continue;
    const repair = parsed?.repair ?? null;
    if (repair === null) {
      if (parsed === null || hasErrors(result.parserDiagnostics)) return;
      // (a name that it lacks may be one that the repair of another file gives back)
      others.add(result.path);
      continue;
    }
    if (repair.shown.size !== errors.length) return;
    if (!errors.every((each) => repair.shown.has(each))) return;
    repairs.set(result.path, repair);
  }
  if (repairs.size === 0) return;
  if (
    (others.size > 0 || repairs.size > 1) &&
    repairs.values().some(({ standsAlone }) => standsAlone)
  )
    return;
  if (others.size > 0 && namesStayWrong(files, repairs, others, host)) return;
  const repaired = files.map(({ path, source }) => ({
    path,
    source: repairs.get(path.given)?.source ?? source,
  }));
  if (compileReadFiles(repaired, host, false).result.plan === null) return;
  for (const file of files) {
    const shown = repairs.get(file.result.path)?.shown;
    if (shown === undefined) continue;
    const withLines = (diagnostics: readonly Diagnostic[]) =>
      Object.freeze(diagnostics.map((each) => shown.get(each) ?? each));
    file.result = Object.freeze({
      ...file.result,
      parserDiagnostics: withLines(file.result.parserDiagnostics),
      diagnostics: withLines(file.result.diagnostics),
    });
  }
}

/**
 * Whether the names of the project still have an error beside the repaired files: the declarations of every file, and the
 * statements of the files `others` alone.
 */
function namesStayWrong(
  files: readonly CompiledProjectFile[],
  repairs: ReadonlyMap<string, ScriptRepair>,
  others: ReadonlySet<string>,
  { options, names, catalog }: HostInput,
): boolean {
  const read = files.map((file) => {
    const repair = repairs.get(file.result.path);
    return repair === undefined ? file : parseFile(file.path, repair.source);
  });
  try {
    return validateProjectSemantics(
      read.map(namedFile),
      options,
      (index) => others.has(read[index]!.result.path),
      undefined,
      names,
      catalog.tagIds,
    ).some(({ diagnostics }) => hasErrors(diagnostics));
  } catch (error) {
    if (!isNativeStackExhaustion(error)) throw error;
    return true;
  }
}

function parseFile(path: ReadPath, source: string, parseSource = parse): CompiledProjectFile {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parseSource(source);
  } catch (error) {
    if (!isNativeStackExhaustion(error)) throw error;
    const result = stackExhaustionResult(path, source, null, null);
    return { path, result, program: result.program, source, parsed: null };
  }
  // The parser reports a protected declaration name where it reads it, since the name pass skips a file that does not
  // parse (`let timer = 5` before an unparsable `${timer}`). It is a problem of the names that leaves the syntax
  // whole, so it goes with them and the names of the file are still validated; the name pass's own report is dropped.
  const parserDiagnostics = Object.freeze(
    parsed.diagnostics.filter((diagnostic) => diagnostic.code !== PROTECTED_NAME_CODE),
  );
  // So does the form of a lasting ID, which the name pass checks in a file that parses.
  const semanticDiagnostics = Object.freeze([
    ...parsed.diagnostics.filter((diagnostic) => diagnostic.code === PROTECTED_NAME_CODE),
    ...(hasErrors(parserDiagnostics)
      ? [
          ...lastingIdFormErrors(parsed.program),
          ...tagIdFormErrors(writtenTags(parsed.program, parsed.headerTags)),
        ]
      : []),
  ]);
  return {
    path,
    result: Object.freeze({
      path: path.given,
      name: path.name,
      program: parsed.program,
      header: parsed.header,
      parserDiagnostics,
      semanticDiagnostics,
      diagnostics: Object.freeze([...parserDiagnostics, ...semanticDiagnostics]),
    }),
    program: parsed.program,
    source,
    parsed,
  };
}

/**
 * Validates the names of the files without syntax errors, then, when every file is free of errors that leave the type
 * check without a basis (see `stopsTypeCheck`), the types of the whole project, by `backend` or the production default.
 * Returns what the checks found for the lowering and the checks that follow the plan, or `null` when the project has an
 * error.
 */
function checkProject(
  files: CompiledProjectFile[],
  options: ProjectCheckOptions,
  packaged: PackageNames,
  pictureTags: TagIds,
  backend?: TypeAnalysisBackend,
): CheckedProject | null {
  let current = 0;
  const track = (file: number): void => {
    current = file;
  };
  try {
    const names = validateProjectSemantics(
      files.map(namedFile),
      options,
      (index) =>
        files[index]!.parsed !== null && !hasErrors(files[index]!.result.parserDiagnostics),
      track,
      packaged,
      pictureTags,
    );
    names.forEach((result, index) => {
      files[index]!.program = result.program;
      // The parser reported the file's protected declaration names already (see `parseFile`).
      const reported = new Set(files[index]!.result.semanticDiagnostics.map(diagnosticKey));
      addSemanticDiagnostics(
        files[index]!,
        result.diagnostics.filter((diagnostic) => !reported.has(diagnosticKey(diagnostic))),
      );
      files[index]!.picks = result.picks;
      files[index]!.missing = result.missing;
      files[index]!.missingScenes = result.missingScenes;
      files[index]!.unreadableNamed = result.unreadableNamed;
      files[index]!.captures = result.captures;
    });
    if (files.some((file) => file.parsed === null || file.result.diagnostics.some(stopsTypeCheck)))
      return null;
    // Types are checked once every name resolves, so a type message never repeats a name or structure error.
    const { checked: types, bodies } = analyzeTypes(
      {
        files: files.map((file) => ({
          path: file.path.name,
          program: file.program,
          source: file.source,
          ...(file.picks === undefined ? {} : { picks: file.picks }),
        })),
        options: {
          ...options,
          sharedWrites: new Map(names.flatMap((result) => [...result.sharedWrites])),
          written: {
            lets: new Set(names.flatMap((result) => [...result.writtenLets])),
            globals: new Set(names.flatMap((result) => [...result.writtenGlobals])),
          },
          speakers: new Map(names.flatMap((result) => [...result.speakers])),
        },
        onFile: track,
      },
      backend,
    );
    // (every file's before any is added: a presentation check asks the analysis's known values, which may still refuse
    // it, and a refused analysis reports nothing of its own, #2801)
    const typed = types.diagnostics.map((diagnostics, index) => {
      const { program } = files[index]!;
      // A presentation value the compiler knows is checked as its literal is (V30 §37). The type check reports the
      // problems of literals and of a value's kind too, so each problem is kept once.
      const reported = new Set(diagnostics.map(problemKey));
      const { stores } = types.speakerFlow;
      // (the named speakers are all that the receiver may be: one that may be a record too has none)
      const reaches = ({ span }: PropertyAccessExpression) =>
        (stores.get(placeKey(index, span))?.speakers.length ?? 0) > 0;
      return [
        ...diagnostics,
        ...names[index]!.checkPictureStores(reaches),
        ...ordinaryTagWarnings(program, types.known),
        ...knownPresentationDiagnostics(program, types.known, reaches, {
          cannotRun: (span) => types.ways.cannotRun.has(placeKey(index, span)),
          parked: parkedOf,
        }).filter((diagnostic) => !reported.has(problemKey(diagnostic))),
        ...dayWaitWarnings(program, files[index]!.source),
        ...shortCircuitWarnings(program, files[index]!.source),
      ];
    });
    typed.forEach((diagnostics, index) => addSemanticDiagnostics(files[index]!, diagnostics));
    return files.some((file) => hasErrors(file.result.diagnostics))
      ? null
      : {
          typeChecks: types.runtimeChecks,
          coreChecks: types.coreChecks ?? null,
          bodies: bodies ?? null,
          formShapes: types.formShapes,
          storageTypes: types.storageTypes,
          speakerFlow: types.speakerFlow,
          ways: types.ways,
          names,
          known: types.known,
          untoldWays: types.untoldWays,
        };
  } catch (error) {
    if (error instanceof TypeAnalysisRefused) {
      const file = files[error.file]!;
      file.result = withDiagnostic(
        file.result,
        createDiagnostic(
          DiagnosticSeverity.Error,
          "TSC012",
          refusalMessage(error.limit, error.place),
          error.span,
        ),
      );
      return null;
    }
    // (a test that names its backend reads the refusal itself)
    if (error instanceof CandidateOutsideSlice && backend === undefined) {
      const file = files[error.site.file]!;
      file.result = withDiagnostic(
        file.result,
        createDiagnostic(
          DiagnosticSeverity.Error,
          "TSC014",
          `The type checker does not cover ${error.what} yet, so this script cannot play.`,
          sourceSpanAt(file.source, error.site.start, error.site.end),
        ),
      );
      return null;
    }
    if (!isNativeStackExhaustion(error)) throw error;
    const file = files[current]!;
    file.result = stackExhaustionResult(
      file.path,
      file.source,
      file.result.program,
      file.result.header,
      file.parsed?.diagnostics,
    );
    return null;
  }
}

/** The codes of the type check's warnings on what a read gives: its value's type, that type as text, and its property. */
const READ_WARNINGS: ReadonlySet<string> = new Set(["TSV041", "TSV042", "TSV043"]);

/**
 * Removes the type check's warnings on a read that the flow check of speaker properties reports as an error, at the
 * property's name in the same access (#5735): it has no value whose type could be wrong.
 */
function withoutReadWarnings(file: CompiledProjectFile, errors: readonly Diagnostic[]): void {
  if (errors.length === 0) return;
  // the latest start of an error at each end offset
  const starts = new Map<number, number>();
  for (const error of errors)
    starts.set(
      error.span.end.offset,
      Math.max(starts.get(error.span.end.offset) ?? -1, error.span.start.offset),
    );
  const replaced = (diagnostic: Diagnostic): boolean =>
    READ_WARNINGS.has(diagnostic.code) &&
    diagnostic.severity === DiagnosticSeverity.Warning &&
    (starts.get(diagnostic.span.end.offset) ?? -1) >= diagnostic.span.start.offset;
  const semanticDiagnostics = Object.freeze(
    file.result.semanticDiagnostics.filter((d) => !replaced(d)),
  );
  file.result = Object.freeze({
    ...file.result,
    semanticDiagnostics,
    diagnostics: Object.freeze([...file.result.parserDiagnostics, ...semanticDiagnostics]),
  });
}

function addSemanticDiagnostics(
  file: CompiledProjectFile,
  diagnostics: readonly Diagnostic[],
): void {
  if (diagnostics.length === 0) return;
  const semanticDiagnostics = Object.freeze([...file.result.semanticDiagnostics, ...diagnostics]);
  file.result = Object.freeze({
    ...file.result,
    semanticDiagnostics,
    diagnostics: Object.freeze([...file.result.parserDiagnostics, ...semanticDiagnostics]),
  });
}

type SessionReaches = ReturnType<Reachability["sessionReaches"]>;

/**
 * The checks that follow the plan, with the ways the type check found possible. The plan where none errs, else `null`
 * with the files' diagnostics; the unloadable files and folders that no running code uses (`unusedUnreadable`); and
 * which statements a session reaches, `null` where a check ran out of stack. A line is one line, whichever body of its
 * function plays it, so the checks read a plan in which each function stands once.
 */
function checkFlow(
  files: CompiledProjectFile[],
  played: InstructionPlan,
  playedTrace: LoweringTrace,
  checked: CheckedProject,
  images: readonly PlanImage[],
  hostValues: boolean,
  unreadable: readonly UnreadablePackageFile[],
): {
  readonly plan: InstructionPlan | null;
  readonly unused: ReadonlySet<UnreadablePackageFile>;
  readonly reaches: SessionReaches | null;
} {
  try {
    let plan = played;
    let lowered = playedTrace;
    if (checked.bodies !== null && repeatsFunctions(checked.bodies)) {
      lowered = { origins: new Map(), statements: [] };
      plan = compileFiles(files, checked, null, images, lowered);
    }
    const trace = sourceTrace(lowered);
    const planFlow = new PlanControlFlow(plan);
    const programs = files.map((file) => file.program);
    const ways = new DeadWays(planFlow, trace.origins, checked.ways);
    const reachability = new Reachability(programs, planFlow, trace, ways);
    const { untoldWays } = checked;
    const untold =
      untoldWays &&
      new Reachability(
        programs,
        planFlow,
        trace,
        new DeadWays(planFlow, trace.origins, untoldWays),
      );
    const statementFlow = reachability.statementFlow();
    // Where computed targets may lead, found once for the checks that need it.
    let referenced: readonly number[] | null | undefined;
    const references = () =>
      referenced === undefined
        ? (referenced = referencedFiles(plan, checked.names, hostValues))
        : referenced;
    let found: ReadonlyMap<number, ComputedTarget> | undefined;
    const targets = () => (found ??= computedTargets(plan, trace, checked, references));
    const started = fileCalls(plan, trace, checked, targets);
    const called = calledFiles(started, files.length);
    const endings = reachability.endingWarnings(called);
    const returns = reachability.pendingCallDiagnostics(targets);
    const calls = reachability.runningFileDiagnostics(started, targets);
    const gotos = reachability.computedGotoDiagnostics(targets);
    const transfers = files.map((_, index) => [
      ...returns[index]!,
      ...calls[index]!,
      ...gotos[index]!,
    ]);
    const errors = files.map((_, index) => [
      // The initialization check at labels decides itself which functions and blocks run, by the calls and creations
      // in statements that can run (ADR 0022 §3.4).
      ...checked.names[index]!.checkInitialization(statementFlow),
      ...transfers[index]!.filter((diagnostic) => diagnostic.severity === DiagnosticSeverity.Error),
    ]);
    const reaches = reachability.sessionReaches(targets);
    const gaps = new Set(
      files[0]!.missingScenes?.flatMap(({ places }) => places.map(({ statement }) => statement)),
    );
    // An error may be why no way reaches an `exit`.
    if (
      !errors.some((diagnostics) => diagnostics.length > 0) &&
      !reachability.reachesExit(targets, reaches, gaps)
    ) {
      const main = files[0]!.result.program;
      endings[0]!.push(
        createDiagnostic(
          DiagnosticSeverity.Warning,
          "TSV053",
          "The Tease never reaches an 'exit', so its story has no end. Write 'exit' where the story should finish.",
          main.statements.at(-1)?.span ?? main.span,
        ),
      );
    }
    const unstarted = reachability.unstartedFileWarnings(targets, unreadable.length > 0, untold);
    const unused = unusedUnreadable(
      unreadable,
      // The files that a computed target which can run may start, `null` for any.
      unstarted.referencesRun
        ? references() === null
          ? null
          : checked.names[0]!.referencedScripts
        : new Set(),
      checked.names[0]!.computedMedia,
    );
    const warnings = reachability.warnings(
      files.map((file) =>
        file.result.diagnostics.flatMap((diagnostic) =>
          diagnostic.code === "TSV046" ? [diagnostic.span] : [],
        ),
      ),
      (file) => unstarted.files[file]!.length === 0,
      untold,
    );
    // In source order, and at the same place the loop that never ends before the missing exit that it causes, and a
    // warning before an error.
    files.forEach((file, index) =>
      addSemanticDiagnostics(
        file,
        [
          ...unstarted.files[index]!,
          ...warnings[index]!,
          ...transfers[index]!.filter(
            (diagnostic) => diagnostic.severity === DiagnosticSeverity.Warning,
          ),
          ...endings[index]!,
          ...errors[index]!,
        ].sort((left, right) => left.span.start.offset - right.span.start.offset),
      ),
    );
    if (errors.some((diagnostics) => diagnostics.length > 0))
      return { plan: null, unused, reaches };
    const flow = speakerFlowDiagnostics(
      planFlow,
      ways,
      () => reachability.parkedStarts(),
      checked.speakerFlow,
    );
    if (!flow.some((diagnostics) => diagnostics.length > 0))
      return { plan: played, unused, reaches };
    const missing = flow.map((diagnostics) =>
      diagnostics.filter(({ severity }) => severity === DiagnosticSeverity.Error),
    );
    flow.forEach((diagnostics, index) => {
      withoutReadWarnings(files[index]!, missing[index]!);
      addSemanticDiagnostics(files[index]!, diagnostics);
    });
    return { plan: missing.some((reads) => reads.length > 0) ? null : played, unused, reaches };
  } catch (error) {
    if (!isNativeStackExhaustion(error)) throw error;
    const main = files[0]!;
    main.result = stackExhaustionResult(
      main.path,
      main.source,
      main.result.program,
      main.result.header,
      main.parsed?.diagnostics,
    );
    return { plan: null, unused: new Set(), reaches: null };
  }
}

/**
 * Lowers the error-free files into one plan; a lowering diagnostic belongs to the file it arose in, a refusal of the
 * finished plan to its instruction's file, and a stack failure while it is validated to `main.tease`. `trace` receives
 * what the checks that follow the plan read it back as source with.
 */
function lowerProject(
  files: CompiledProjectFile[],
  checked: CheckedProject,
  images: readonly PlanImage[],
  trace: LoweringTrace,
): InstructionPlan | null {
  let current = files[0]!;
  let failure: ReturnType<typeof compiledPlanValidationDiagnostic>;
  try {
    const compiled = compileFiles(files, checked, checked.bodies, images, trace, (file) => {
      current = file;
    });
    current = files[0]!;
    failure = compiledPlanValidationDiagnostic(compiled);
    if (failure === null) return markValidatedImmutableInstructionPlan(compiled);
  } catch (error) {
    if (!isNativeStackExhaustion(error)) throw error;
    const parsed = current.parsed!;
    current.result = stackExhaustionResult(
      current.path,
      "",
      parsed.program,
      parsed.header,
      parsed.diagnostics,
    );
    return null;
  }
  const { path, diagnostic } = failure;
  const file = files.find((each) => each.path.name === path)!;
  file.result = withDiagnostic(file.result, diagnostic);
  return null;
}

/** The plan of the files, with `bodies` or with each function once; `onFile` hears which file is being lowered. */
function compileFiles(
  files: readonly CompiledProjectFile[],
  { typeChecks, coreChecks, formShapes, storageTypes }: CheckedProject,
  bodies: PlannedBodies | null,
  images: readonly PlanImage[],
  trace: LoweringTrace,
  onFile: (file: CompiledProjectFile) => void = () => {},
): InstructionPlan {
  return compileStableProject(
    files.map((file) => ({
      path: file.path.name,
      ...lastingIdOf(file.path),
      program: file.program,
      ...(file.picks === undefined ? {} : { picks: file.picks }),
      ...(file.captures === undefined ? {} : { captures: file.captures }),
      ...(file.missing === undefined ? {} : { missing: file.missing }),
      tags: scriptTags(file.result),
      version: file.result.header?.version?.text ?? null,
    })),
    typeChecks,
    (fileIndex) => onFile(files[fileIndex]!),
    images,
    formShapes,
    storageTypes,
    trace,
    coreChecks,
    bodies,
  );
}

function withDiagnostic(
  result: ProjectFileCompilation,
  diagnostic: Diagnostic,
): ProjectFileCompilation {
  return Object.freeze({
    ...result,
    diagnostics: Object.freeze([...result.diagnostics, diagnostic]),
  });
}

/** `TSC013`'s text: the owner's (2026-12-03, #5262). */
const STRUCTURE_DEPTH_REFUSAL = `This script nests code too deeply to play: at most ${STRUCTURE_DEPTH} levels, and each \`if\` counts as two. Reduce the nesting here.`;

/**
 * `TSC013` at `instruction` of `plan`, in that instruction's own file: the generated module could not hold the code
 * nested there (`STRUCTURE_DEPTH`).
 */
function reportTooDeep(
  files: CompiledProjectFile[],
  plan: InstructionPlan,
  instruction: number,
): void {
  const path = instructionSourcePath(plan, instruction);
  const file = files.find((each) => each.path.name === path)!;
  file.result = withDiagnostic(
    file.result,
    createDiagnostic(
      DiagnosticSeverity.Error,
      "TSC013",
      STRUCTURE_DEPTH_REFUSAL,
      planLocationToSourceSpan(plan.instructions[instruction]!.span),
    ),
  );
}

/** `TSC012`'s text past the work limit, by where most of the work was: the owner's (2026-11-16, #2801). */
const WORK_REFUSAL: Readonly<Record<"function" | "file", string>> = {
  function:
    "This script is too costly to analyse; most of the work was in this function. Simplify it, or raise the analysis limit.",
  file: "This script is too costly to analyse; most of the work was in this file. Simplify it, or raise the analysis limit.",
};

/** `TSC012`'s text for a statement nested past the nesting limit: the owner's for now (2026-11-17, #2801). */
const NESTING_REFUSAL = "This script nests statements too deeply to analyse. Simplify it.";

/** `TSC012`'s text for a read chain past the read depth: the owner's for now (2026-11-17, #2801). */
const READ_DEPTH_REFUSAL =
  "This script reads a value through too many levels to analyse. Simplify it.";

/** `TSC012`'s text for a value whose type nests past the analysis's depth (#6874). */
const VALUE_DEPTH_REFUSAL = "This script nests a type too deeply to analyse. Simplify it.";

/** `TSC012`'s text: the analysis passed `limit`, at a function or a file's top level (ADR 0021 rule 1.10). */
function refusalMessage(limit: AnalysisLimit, place: "function" | "file"): string {
  if (limit === "nesting") return NESTING_REFUSAL;
  if (limit === "read-depth") return READ_DEPTH_REFUSAL;
  if (limit === "value-depth") return VALUE_DEPTH_REFUSAL;
  return WORK_REFUSAL[place];
}

function stackExhaustionResult(
  { given, name }: NamedPath,
  source: string,
  parsedProgram: Program | null,
  header: ScriptHeader | null,
  parserDiagnostics: readonly Diagnostic[] = [],
): ProjectFileCompilation {
  const sourceSpan = parsedProgram?.span ?? sourceSpanAt(source, 0, source.length);
  const stackDiagnostic = createDiagnostic(
    DiagnosticSeverity.Error,
    "TSC007",
    "Compilation exhausted the JavaScript host's call stack while processing this source.",
    sourceSpan,
  );
  const frozenParserDiagnostics = Object.freeze([...parserDiagnostics]);
  const semanticDiagnostics = Object.freeze([]);
  return Object.freeze({
    path: given,
    name,
    program:
      parsedProgram ??
      Object.freeze({
        kind: "program",
        statements: Object.freeze([]),
        lastingIds: Object.freeze([]),
        span: sourceSpan,
      }),
    header,
    parserDiagnostics: frozenParserDiagnostics,
    semanticDiagnostics,
    diagnostics: Object.freeze([...frozenParserDiagnostics, stackDiagnostic]),
  });
}

/** The span of `source` from offset `start` to `end`, its lines counted as the lexer counts them. */
function sourceSpanAt(source: string, start: number, end: number) {
  let line = 0;
  let column = 0;
  let from = createSourcePosition(0, 0, 0);
  for (let offset = 0; offset < end; offset += 1) {
    if (offset === start) from = createSourcePosition(start, line, column);
    if (source[offset] === "\r" && source[offset + 1] === "\n") {
      offset += 1;
      line += 1;
      column = 0;
    } else if (source[offset] === "\n") {
      line += 1;
      column = 0;
    } else {
      column += 1;
    }
  }
  if (start >= end) from = createSourcePosition(end, line, column);
  return createSourceSpan(from, createSourcePosition(end, line, column));
}

/** The first plan validation error at an instruction, at that instruction's source; without one, the first of all. */
function compiledPlanValidationDiagnostic(
  plan: InstructionPlan,
): { readonly path: string; readonly diagnostic: Diagnostic } | null {
  const validation = validateCapturedInstructionPlan(plan);
  if (validation.valid) return null;
  const located = validation.errors.find((error) => errorInstruction(error) !== null);
  const { message } = located ?? validation.errors[0]!;
  const instruction = located === undefined ? null : errorInstruction(located);
  const main = plan.files[0]!;
  return {
    path: instruction === null ? main.path : instructionSourcePath(plan, instruction),
    diagnostic: createDiagnostic(
      DiagnosticSeverity.Error,
      "TSC006",
      `Compiled instruction plan is invalid: ${message}`,
      planLocationToSourceSpan(
        instruction === null ? main.sourceSpan : plan.instructions[instruction]!.span,
      ),
    ),
  };
}

/** The index of the instruction a plan validation error's path leads into, or `null` for a part outside them. */
function errorInstruction({ path }: PlanValidationError): number | null {
  const index = /^\$\.instructions\[(\d+)\]/u.exec(path)?.[1];
  return index === undefined ? null : Number(index);
}

/** A diagnostic's code, place, and text, which two reports of one problem share. */
function diagnosticKey({ code, span, message }: Diagnostic): string {
  return `${code} ${span.start.offset} ${span.end.offset} ${message}`;
}

/** A problem by its place and code, whether it is an error or, in code that cannot run, a warning in other words. */
function problemKey({ code, span }: Diagnostic): string {
  return `${code} ${span.start.offset} ${span.end.offset}`;
}

function hasErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === DiagnosticSeverity.Error);
}

function namedFile({ result: file, parsed }: CompiledProjectFile): ProjectProgram {
  return {
    path: file.name,
    program: file.program,
    tags: scriptTags(file),
    headerTags: parsed?.headerTags ?? [],
    version: file.header?.version ?? null,
  };
}

/**
 * The tags script tag queries match for a file: its header tags in name order, or `null` for a file of declarations
 * only, which runs nothing on its own and so is never picked or listed, as for globs (ADR 0022 §4.3).
 */
function scriptTags(file: ProjectFileCompilation): readonly Tag[] | null {
  if (!file.program.statements.some(runsOnItsOwn)) return null;
  return [...(file.header?.tags ?? [])].sort((left, right) => (left.name < right.name ? -1 : 1));
}

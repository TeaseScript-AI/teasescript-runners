import type {
  Block,
  FileTarget,
  FunctionDeclaration,
  InteractionExpression,
  Program,
} from "../ast.js";
import {
  INSTRUCTION_PLAN_FORMAT,
  INSTRUCTION_PLAN_VERSION,
  type CompiledFunctionDefinition,
  type Instruction,
  type InstructionPlan,
  type PlanFile,
  type PlanImage,
  type PlanMissing,
  type PlanRelease,
  type PlanTag,
  type TypeCheckPlan,
  type PreparedFormShape,
  type StorageTypePlan,
} from "../plan/model.js";
import { freezeInstructionPlan } from "../plan/freeze.js";
import { lastingIdOf } from "../lasting-id.js";
import { MAIN_FILE_PATH } from "../project-paths.js";
import { createSourceSpan } from "../source.js";
import { sourceSpanToPlanLocation } from "../plan/source-location.js";
import {
  NO_CORE_CHECKS,
  type CoreRuntimeChecks,
  type PlannedBodies,
  type RuntimeCheckSite,
} from "../type-inference/backend.js";
import {
  InstructionCompiler,
  type LoweringCounters,
  type LoweringTrace,
  type PendingDestination,
  type ProjectFunctions,
} from "./lowering/compiler.js";
import { FixedValues } from "./lowering/fixed-values.js";
import { checksOf, projectChecks } from "./lowering/planned-bodies.js";
import { runsOnItsOwn, sessionDeclarations } from "../project-globals.js";

export type { InstructionPlan } from "../plan/model.js";
export type { ControlOrigin, LoweringTrace } from "./lowering/compiler.js";
export { type SourceTrace, sourceTrace } from "./source-trace.js";
export { InstructionCompilationError } from "./errors.js";

/** One validated file of a project, in plan order: `main.tease` first, then the others by path. */
export interface StableProjectFile {
  readonly path: string;
  readonly lastingId?: string;
  readonly program: Program;
  /** The files each glob target may pick, from semantic validation. */
  readonly picks?: ReadonlyMap<FileTarget, readonly string[]>;
  /** The targets that the project does not have yet, from semantic validation. */
  readonly missing?: ReadonlyMap<FileTarget, PlanMissing>;
  /** The variables each timer, media, or button block shares with the code that created it. */
  readonly captures?: ReadonlyMap<Block, readonly string[]>;
  /** The tags of the file's header, in name order; `null` for a file of declarations only. */
  readonly tags?: readonly PlanTag[] | null;
  /** The version in the file's header, which only `main.tease` gives; `null` or left out for none. */
  readonly version?: string | null;
}

const planTag = (tag: PlanTag): PlanTag => ({
  name: tag.name,
  ...lastingIdOf(tag),
  value: tag.value,
});

/** Lowers the AST of a single-file project, the `main.tease` of `program`. */
export function compileStableProgram(
  program: Program,
  typeChecks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan> = new Map(),
): InstructionPlan {
  return compileStableProject([{ path: MAIN_FILE_PATH, program }], typeChecks);
}

/**
 * Lowers the validated AST of every project file: each file one block of instructions, its root statements, then its
 * functions and handlers. `main.tease`'s starts with the start values of every file's globals and speakers, in
 * session-start order. `images` is the validated image catalog, in path order. `bodies` hold the checks of each body in
 * place of `typeChecks` and `coreChecks`.
 */
export function compileStableProject(
  projectFiles: readonly StableProjectFile[],
  typeChecks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan> = new Map(),
  onFile: (fileIndex: number) => void = () => {},
  images: readonly PlanImage[] = [],
  formShapes: ReadonlyMap<InteractionExpression, PreparedFormShape> = new Map(),
  storageTypes: readonly StorageTypePlan[] = [],
  trace: LoweringTrace | null = null,
  coreChecks: CoreRuntimeChecks | null = null,
  bodies: PlannedBodies | null = null,
): InstructionPlan {
  const instructions: Instruction[] = [];
  const shared = projectChecks(typeChecks, coreChecks ?? NO_CORE_CHECKS);
  const checks = projectFiles.map((_, file) =>
    bodies === null ? shared : checksOf(bodies.files[file]!),
  );
  const fixed = new FixedValues(
    projectFiles.map(({ program }) => program),
    checks,
  );
  const functions: CompiledFunctionDefinition[] = [];
  const counters: LoweringCounters = { nextLoopId: 1, nextTemporaryId: 1 };
  const globalFunctions = new Map<string, FunctionDeclaration>();
  for (const { program } of projectFiles)
    for (const statement of program.statements)
      if (statement.kind === "functionDeclaration" && statement.global)
        globalFunctions.set(statement.name.name, statement);
  const project: ProjectFunctions = {
    global: globalFunctions,
    bodies: bodies?.functions ?? null,
    ids: new Map(),
    foreignCalls: [],
  };
  const files: PlanFile[] = [];
  const destinations: PendingDestination[] = [];
  for (const [fileIndex, projectFile] of projectFiles.entries()) {
    const { path, program, picks, missing, captures, tags } = projectFile;
    const declarations = program.statements.filter(
      (statement): statement is FunctionDeclaration => statement.kind === "functionDeclaration",
    );
    const compiler = new InstructionCompiler(
      declarations,
      checks[fileIndex],
      instructions,
      functions,
      counters,
      project,
      picks,
      captures,
      formShapes,
      trace,
      fixed,
      missing,
    );
    const startInstruction = instructions.length;
    if (fileIndex === 0)
      for (const { file, declaration } of sessionDeclarations(
        projectFiles.map((file) => file.program),
      )) {
        // (an enum's data, which each use of it refers to)
        if (declaration.kind === "globalStatement" && declaration.ofEnum !== undefined) continue;
        onFile(file);
        compiler.compileStartValue(declaration, file, checks[file]!);
      }
    // A file is entered after the start values, which run once, at the start of the session.
    const entryInstruction = instructions.length;
    onFile(fileIndex);
    compiler.compileStatements(
      program.statements.filter((statement) => statement.kind !== "functionDeclaration"),
    );
    // The `end` that closes the region stands where the file's own ending belongs, up to the end of the file: below its
    // last code or label, or its last declaration in a file of those only. A play that runs on to it stops there,
    // unless the file runs nothing and a call waits (`rt.end`).
    const last =
      program.statements.findLast(
        (statement) => statement.kind === "labelStatement" || runsOnItsOwn(statement),
      ) ?? program.statements.at(-1);
    const below = createSourceSpan((last ?? program).span.end, program.span.end);
    instructions.push({ kind: "end", span: sourceSpanToPlanLocation(below) });
    const rootEndInstruction = instructions.length;
    compiler.compileFunctions();
    compiler.resolveGotos();
    for (const destination of compiler.destinations) destinations.push(destination);
    files.push({
      path,
      ...lastingIdOf(projectFile),
      sourceSpan: sourceSpanToPlanLocation(program.span),
      startInstruction,
      entryInstruction,
      rootEndInstruction,
      endInstruction: instructions.length,
      labels: compiler.labels,
      tags: tags === null ? null : (tags ?? []).map(planTag),
    });
  }
  for (const { instruction, runs } of project.foreignCalls) {
    const call = instructions[instruction];
    const functionId = project.ids.get(runs);
    if (call?.kind !== "callFunction" || functionId === undefined)
      throw new TypeError("A call of a global function lost its target during compilation.");
    instructions[instruction] = { ...call, functionId };
  }
  // Every file has its entry now, so transfers can name any of them.
  const fileIndexByPath = new Map(files.map((file, index) => [file.path, index]));
  for (const { instruction, paths, pick } of destinations) {
    const options = paths.map((path) => {
      const file = fileIndexByPath.get(path) ?? -1;
      const target = files[file]?.entryInstruction;
      if (target === undefined) {
        throw new TypeError("Semantically invalid transfer reached compilation.");
      }
      return { file, target };
    });
    const pending = instructions[instruction];
    if (pending?.kind !== "transfer") {
      throw new TypeError("Semantically invalid transfer reached compilation.");
    }
    instructions[instruction] = { ...pending, destination: pick ? { pick: options } : options[0]! };
  }
  return freezeInstructionPlan({
    format: INSTRUCTION_PLAN_FORMAT,
    version: INSTRUCTION_PLAN_VERSION,
    files,
    images: images.map((image) => ({
      path: image.path,
      ...lastingIdOf(image),
      tags: image.tags.map(planTag),
    })),
    release: releaseOf(projectFiles),
    temporaryCount: counters.nextTemporaryId - 1,
    functions,
    instructions,
    storageTypes: storageTypes.map((entry) => ({ key: entry.key, type: entry.type })),
    fixed: fixed.values,
  });
}

/** The release that `main.tease`, the first file, gives. No script can save one (`TSV087`), so none updates by a save. */
function releaseOf([main]: readonly StableProjectFile[]): PlanRelease | null {
  const version = main?.version ?? null;
  return version === null ? null : { version, updatedBySave: false };
}

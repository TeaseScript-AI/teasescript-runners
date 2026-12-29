import { PlanControlFlow } from "./control-flow.js";
import { instructionExpressions } from "./instruction-expressions.js";
import { expressionPlanChildren } from "./expression-children.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "./model.js";
import { PLAYER } from "../speaker-terms.js";

/**
 * A variable of the program as generated code holds it: one per declaration in the source, whatever number of times
 * the session creates it (each call, loop round and file activation has its own). `root` is a top-level variable of a
 * file, `local` any other `let`, and `self` a media block's own handle (`let NAME = play… async { … }`).
 */
export interface Variable {
  /** Unique in the program; ids follow the walk: file roots, then author functions, then blocks. */
  readonly id: number;
  readonly name: string;
  readonly kind: "root" | "local" | "parameter" | "loop" | "self";
  /** The JavaScript identifier generated code gives it. */
  readonly js: string;
  /** Where the record that holds it is opened; a file's top-level variables are fields of its activation record. */
  readonly scope: VariableScope;
}

/**
 * Where a record of variables is opened: the region's entry (`at` is a file's `startInstruction`, or a function's or
 * block's `entryInstruction`), a scope block's `enterScope`, or a loop round's `loopStart`, opened again each round. A
 * variable's is the innermost of these around its declaration; an `if`'s ways, a `while`'s condition and a parameter
 * default's instructions open none.
 */
export interface VariableScope {
  readonly kind: "region" | "scope" | "loop";
  readonly at: number;
}

/** What a name refers to where it is read: a variable, or a global (a `global`, a speaker, or a host value) by name. */
export type NameTarget =
  | { readonly kind: "variable"; readonly variable: Variable }
  | { readonly kind: "global"; readonly name: string };

export interface PlanNames {
  readonly variables: readonly Variable[];
  /**
   * The names instruction `index` may read, each with what it refers to: the identifiers of its expressions (not a
   * call's callee, which names a builtin), an assignment's target name, a speaker it names, and for an instruction
   * that creates a block, the variables the block shares (its `captures`). Read before the instruction declares
   * anything.
   */
  readsAt(index: number): ReadonlyMap<string, NameTarget>;
  /** The variables instruction `index` binds when it runs: a `let`, a loop round's variables, a parameter. */
  declaredAt(index: number): readonly Variable[];
  /** The variables block `id` shares with the code that creates it, by name. */
  sharedBy(block: number): ReadonlyMap<string, Variable>;
  /** A media block's own handle, which the session binds as the block starts. */
  selfHandle(block: number): Variable | null;
}

/** Where a declaration stands: an instruction's field, or a parameter of a function. */
export type DeclarationSite =
  | { readonly instruction: number; readonly field: "name" | "variable" | "valueVariable" }
  | { readonly functionId: number; readonly parameterIndex: number };

/**
 * A name no compilation gives: a variable declared under a name already declared where it stands, or a block's shared
 * name that is no variable below the file's top level where the block is created.
 */
export type NameProblem =
  | { readonly kind: "declared"; readonly name: string; readonly site: DeclarationSite }
  | { readonly kind: "capture"; readonly instruction: number; readonly capture: number };

const NO_READS: ReadonlyMap<string, NameTarget> = new Map();
const NO_VARIABLES: readonly Variable[] = [];

/**
 * long-comment -- the order of the scopes a name is looked up in, and how the walk reads them from the instruction stream
 * Which variable each name of a plan refers to: the scopes of the running function, block or file top level,
 * innermost first; then for a block, the variables it shares; then, outside a global function, the top level of the
 * activation's file; then the globals.
 *
 * The scopes are read from the instruction stream in order: a region starts one, `enterScope` and `leaveScope` open and
 * close one, and a loop's round has one from its `loopStart` to its `target`. A nested scope cannot redeclare a name
 * it sees (V30 §14), so a name refers to the one variable of that name in scope. A top-level `let` that runs again
 * after a `goto` is the same instruction, so it sets the same variable. Each region is walked once, without recursion
 * on nesting.
 */
export function planNames(plan: InstructionPlan, flow = new PlanControlFlow(plan)): PlanNames {
  return walkNames(plan, flow).names;
}

/**
 * The name problems, in walk order, of a plan after its structure, label and loop checks. A name is taken where visible
 * in the region's scopes, among the block's shared variables, at its file's top level (as declared so far there and
 * where a block of it was created, whole in a file function's region), as a global, speaker or global function, or
 * outside a global function as a function of the file.
 */
export function planNameProblems(
  plan: InstructionPlan,
  flow = new PlanControlFlow(plan),
): readonly NameProblem[] {
  return walkNames(plan, flow).problems;
}

function walkNames(
  plan: InstructionPlan,
  flow: PlanControlFlow,
): { readonly names: PlanNames; readonly problems: readonly NameProblem[] } {
  const problems: NameProblem[] = [];
  const projectNames = new Set<string>();
  for (const instruction of plan.instructions)
    if (instruction.kind === "declareGlobal" || instruction.kind === "declareSpeaker")
      projectNames.add(instruction.name);
  const fileFunctions = plan.files.map(() => new Set<string>());
  for (const definition of plan.functions)
    if (definition.handler === null)
      (definition.global
        ? projectNames
        : fileFunctions[flow.fileOf(definition.entryInstruction)]!
      ).add(definition.name);
  const variables: Variable[] = [];
  const reads = new Map<number, Map<string, NameTarget>>();
  const declarations = new Map<number, Variable[]>();
  const shared = new Map<number, Map<string, Variable>>();
  const selfHandles = new Map<number, Variable>();
  const rootsOfFiles = plan.files.map(() => new Map<string, Variable>());
  /** For a block a file's top level creates, directly or through blocks: from which ID it may redeclare its file's names. */
  const laterFrom = new Map<number, number>();
  /** Blocks in the order their creating instructions were walked. */
  const blockQueue: number[] = [];

  const variable = (name: string, kind: Variable["kind"], scope: VariableScope): Variable => {
    const created: Variable = {
      id: variables.length,
      name,
      kind,
      js: `v${variables.length}`,
      scope,
    };
    variables.push(created);
    return created;
  };
  const declare = (index: number, declared: Variable): void => {
    const list = declarations.get(index);
    if (list === undefined) declarations.set(index, [declared]);
    else list.push(declared);
  };

  /** The region from `start` to `end`: a file's root region (`definition` null), or a function's. */
  const walk = (
    start: number,
    end: number,
    file: number,
    definition: InstructionPlan["functions"][number] | null,
  ): void => {
    const root = definition === null ? rootsOfFiles[file]! : null;
    const visible = new Map<string, Variable>();
    // Each scope's names with the variable each hides, the instruction at which a loop round's scope closes, and where
    // its record opens. Only a declaration validation refuses hides one.
    const scopes: {
      readonly names: { readonly name: string; readonly hidden: Variable | undefined }[];
      readonly closesAt: number | null;
      readonly opens: VariableScope;
    }[] = [{ names: [], closesAt: null, opens: { kind: "region", at: start } }];
    const blockShares = definition === null ? undefined : shared.get(definition.id);
    const fileRoot = definition === null || definition.global ? null : rootsOfFiles[file]!;
    const later = (definition === null ? undefined : laterFrom.get(definition.id)) ?? Infinity;
    const ownFunctions = definition?.global === true ? null : fileFunctions[file]!;
    const bind = (name: string, kind: Variable["kind"], site: DeclarationSite | null): Variable => {
      if (
        site !== null &&
        (visible.has(name) ||
          blockShares?.has(name) === true ||
          (fileRoot?.get(name)?.id ?? Infinity) < later ||
          projectNames.has(name) ||
          ownFunctions?.has(name) === true)
      )
        problems.push({ kind: "declared", name, site });
      const atRoot = root !== null && scopes.length === 1;
      const created = variable(name, atRoot ? "root" : kind, scopes.at(-1)!.opens);
      if (atRoot) root.set(name, created);
      scopes.at(-1)!.names.push({ name, hidden: visible.get(name) });
      visible.set(name, created);
      return created;
    };
    const parameters = (definition?.parameters ?? []).map((parameter, parameterIndex) =>
      bind(parameter.name, "parameter", { functionId: definition!.id, parameterIndex }),
    );
    if (definition?.selfHandle != null)
      selfHandles.set(definition.id, bind(definition.selfHandle, "self", null));
    const resolve = (name: string): NameTarget => {
      const found = visible.get(name) ?? blockShares?.get(name) ?? fileRoot?.get(name);
      return found === undefined ? { kind: "global", name } : { kind: "variable", variable: found };
    };
    const close = (): void => {
      const { names } = scopes.pop()!;
      for (let at = names.length - 1; at >= 0; at -= 1) {
        const { name, hidden } = names[at]!;
        if (hidden === undefined) visible.delete(name);
        else visible.set(name, hidden);
      }
    };

    for (let index = start; index < end; index += 1) {
      while (scopes.at(-1)!.closesAt === index) close();
      const instruction = plan.instructions[index]!;
      const names = namesRead(instruction);
      if (names.length > 0) {
        const read = new Map<string, NameTarget>();
        for (const name of names) read.set(name, resolve(name));
        reads.set(index, read);
      }
      const blocks = flow.handlersOf(index);
      if (blocks.length > 0) {
        // One map for all of a media instruction's blocks, which share the same variables.
        const blockShared = new Map<string, Variable>();
        capturesOf(instruction).forEach((name, capture) => {
          // A shared variable is looked up below the file's top level only.
          const found = visible.get(name) ?? blockShares?.get(name);
          if (found === undefined || found.kind === "root")
            problems.push({ kind: "capture", instruction: index, capture });
          else blockShared.set(name, found);
        });
        for (const block of blocks) {
          shared.set(block, blockShared);
          laterFrom.set(block, root === null ? later : variables.length);
          blockQueue.push(block);
        }
      }
      switch (instruction.kind) {
        case "enterScope":
          scopes.push({ names: [], closesAt: null, opens: { kind: "scope", at: index } });
          break;
        case "leaveScope":
          if (scopes.length === 1 || scopes.at(-1)!.closesAt !== null)
            throw new Error(`Instruction ${index} leaves a scope it did not enter.`);
          close();
          break;
        case "declareBinding":
          declare(index, bind(instruction.name, "local", { instruction: index, field: "name" }));
          break;
        case "loopStart":
          scopes.push({
            names: [],
            closesAt: instruction.target,
            opens: { kind: "loop", at: index },
          });
          if (instruction.loopKind === "for") {
            declare(
              index,
              bind(instruction.variable, "loop", { instruction: index, field: "variable" }),
            );
            if (instruction.valueVariable !== undefined)
              declare(
                index,
                bind(instruction.valueVariable, "loop", {
                  instruction: index,
                  field: "valueVariable",
                }),
              );
          }
          break;
        case "bindSuppliedParameter":
        case "bindDefaultParameter":
          declare(index, parameters[instruction.parameterIndex]!);
          break;
        case "declareGlobal":
        case "declareSpeaker":
        case "setDefaultSpeaker":
        case "copyPlayerProfile":
        case "prepareReference":
        case "validateAssignmentTarget":
        case "assign":
        case "validateCallReceiver":
        case "evaluate":
        case "jumpIfFalse":
        case "jump":
        case "loopControl":
        case "storeTemporary":
        case "prepareSaySpeaker":
        case "prepareSayContextualSpeaker":
        case "prepareSayText":
        case "prepareInteractionSpeaker":
        case "clearTemporary":
        case "clearTemporaries":
        case "callFunction":
        case "beginFunctionDefaults":
        case "prepareParameterDefault":
        case "enterFunctionBody":
        case "returnValue":
        case "returnVoid":
        case "say":
        case "wait":
        case "startTimer":
        case "showImage":
        case "showCamera":
        case "hideCamera":
        case "showPermanentButton":
        case "storageWrite":
        case "playMedia":
        case "stopAudio":
        case "interaction":
        case "capture":
        case "fileStore":
        case "lock":
        case "goto":
        case "transfer":
        case "end":
        case "exit":
          break;
        default:
          instruction satisfies never;
      }
    }
  };

  let queued = 0;
  /** Each block a walked region creates, after it, so that the variables it shares are known. */
  const walkQueued = (): void => {
    for (; queued < blockQueue.length; queued += 1)
      walkFunction(plan.functions[blockQueue[queued]! - 1]!);
  };
  plan.files.forEach((file, index) =>
    walk(file.startInstruction, file.rootEndInstruction, index, null),
  );
  for (const definition of plan.functions)
    if (definition.handler === null) walkFunction(definition);
  walkQueued();
  // A block no instruction creates never runs; it is walked without shared variables, then the blocks it creates. Plan
  // validation gives a forest by creation (`validateCreationForest`), so this walks every block exactly once.
  const created = new Set<number>();
  plan.instructions.forEach((_, index) => {
    for (const block of flow.handlersOf(index)) created.add(block);
  });
  for (const definition of plan.functions)
    if (definition.handler !== null && !created.has(definition.id)) {
      walkFunction(definition);
      walkQueued();
    }

  function walkFunction(definition: InstructionPlan["functions"][number]): void {
    walk(
      definition.entryInstruction,
      definition.endInstruction,
      flow.fileOf(definition.entryInstruction),
      definition,
    );
  }

  const names: PlanNames = {
    variables,
    readsAt: (index) => reads.get(index) ?? NO_READS,
    declaredAt: (index) => declarations.get(index) ?? NO_VARIABLES,
    sharedBy: (block) => shared.get(block) ?? new Map(),
    selfHandle: (block) => selfHandles.get(block) ?? null,
  };
  return { names, problems };
}

/** The variables the blocks an instruction creates share with the code that creates it. */
function capturesOf(instruction: Instruction): readonly string[] {
  return instruction.kind === "startTimer" ||
    instruction.kind === "showPermanentButton" ||
    instruction.kind === "playMedia"
    ? instruction.captures
    : [];
}

/** The names an instruction reads, in no particular order, each once. */
function namesRead(instruction: Instruction): readonly string[] {
  const names = new Set<string>(namesOutsideExpressions(instruction));
  for (const name of capturesOf(instruction)) names.add(name);
  const pending: ExpressionPlan[] = [...instructionExpressions(instruction)];
  while (pending.length > 0) {
    const expression = pending.pop()!;
    switch (expression.kind) {
      case "identifier":
        names.add(expression.name);
        break;
      case "call":
        // A callee name is a builtin's, which the engine does not look up among variables.
        if (expression.callee.kind !== "identifier") pending.push(expression.callee);
        for (const argument of expression.arguments) pending.push(argument.value);
        break;
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "debugMode":
      case "playerProfileField":
      case "temporary":
      case "preparedReference":
      case "list":
      case "set":
      case "object":
      case "dict":
      case "group":
      case "template":
      case "property":
      case "index":
      case "unary":
      case "unit":
      case "angleUnit":
      case "typeTest":
      case "binary":
      case "range":
      case "storageLoad":
      case "tagQuery":
        for (const child of expressionPlanChildren(expression)) pending.push(child);
        break;
      default:
        expression satisfies never;
    }
  }
  return [...names];
}

/**
 * The names an instruction reads outside its expressions and the captures of the blocks it creates (`capturesOf`): an
 * assignment's target, a speaker it names or changes. Every name the engine looks up while it runs an instruction is in
 * one of the three, except lookups that only refuse an inconsistent plan (a declaration or parameter whose name is
 * already visible) or only choose a fault's words; `names.test.ts` classifies each lookup site of the engine's source.
 * An instruction whose speaker was prepared into a temporary reads no speaker name: the `prepare…Speaker` instruction
 * that prepared it read the name.
 */
function namesOutsideExpressions(instruction: Instruction): readonly string[] {
  switch (instruction.kind) {
    case "assign":
    case "validateAssignmentTarget":
      return instruction.target.kind === "identifier" ? [instruction.target.name] : [];
    case "setDefaultSpeaker":
      return [instruction.name];
    case "say":
    case "interaction":
      return !("speaker" in instruction) ||
        instruction.speaker === null ||
        ("speakerTemporary" in instruction && instruction.speakerTemporary !== undefined)
        ? []
        : [instruction.speaker];
    case "prepareSaySpeaker":
    case "prepareInteractionSpeaker":
      return instruction.speaker === null ? [] : [instruction.speaker];
    case "copyPlayerProfile":
      // `player.copyFrom(playerProfile)` changes the built-in speaker, which the engine finds by its name.
      return [PLAYER];
    case "declareGlobal":
    case "declareSpeaker":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateCallReceiver":
    case "evaluate":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "storeTemporary":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "clearTemporary":
    case "clearTemporaries":
    case "callFunction":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "wait":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
    case "stopAudio":
    case "capture":
    case "fileStore":
    case "lock":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return [];
  }
  instruction satisfies never;
  return [];
}

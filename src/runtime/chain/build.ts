import { type CallSlot, callSlots } from "../../plan/call-slots.js";
import { blockStarts, buttonShows, mediaPlays } from "./creators.js";
import { PlanControlFlow } from "../../plan/control-flow.js";
import {
  beforePlace,
  instructionOfPlace,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import type { InstructionPlan, PlanSourceLocation, TypeCheckPlan } from "../../plan/model.js";
import { planNames, type Variable } from "../../plan/names.js";
import { type PlanRegion, type ResumeRows, resumeRows } from "../../plan/resume-rows.js";
import { type RegionSlot, regionSlots } from "../../plan/slot-order.js";
import { copySpan } from "../../plan/source-location.js";
import { sayStagesSelectively } from "../../plan/say-staging.js";
import { planWaits } from "../../plan/waits.js";
import type { SourceSpan } from "../../source.js";
import { validatedPlanSha256 } from "../debug/source-sidecar.js";
import type { Call, Void } from "../entries/await.js";
import type { Yield } from "../entries/yield.js";
import { RUNTIME_ABI } from "../entries/abi.js";
import type { Exit } from "../entries/library.js";
import type { Goto } from "../entries/transfers.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EventHold, EventHolds } from "../debug/event-holds.js";
import type { StatementStop, StatementStops } from "../debug/statement-stops.js";
import type { SaveCodeIdentity } from "../snapshot/save-envelope.js";
import { positiveSafeInteger } from "../snapshot/state.js";
import type { ChainFrame, LoopSourceSlot, RecordSlot, RegionSlotFacts } from "./chain.js";
import { type DebugEvents, debugEvents } from "./debug-events.js";
import { type DebugMarks, debugMarks } from "./debug-marks.js";
// A loaded build: a generated module's program, the places its table names, and what the runtime derives from the
// plan once, when the build is loaded. A session reads the plan to start fresh, and the transfer entries read the
// transfer at their place (`../entries/transfers.ts`).

/** A place of the generated table: an instruction of the plan, the file it stands in, and one span in it. */
export interface BuildPlace {
  readonly instruction: number;
  readonly file: number;
  readonly span: PlanSourceLocation;
}

/**
 * What the build load reads of a generated table: its places, the plan it was generated from, and the generator's
 * version and the engine interface level the code was generated for (`RUNTIME_ABI`), which a save of the build names;
 * `unadmitted`, which is no part of the code a save names; and the debug form's `debug` (`debug-marks.ts`). The load
 * reads every field as outside data and checks them before the runtime calls the module's program.
 */
export interface BuildTable {
  readonly places: readonly BuildPlace[];
  readonly planSha256: unknown;
  readonly generator?: unknown;
  readonly runtimeAbi?: unknown;
  readonly unadmitted?: unknown;
  readonly debug?: unknown;
}

/**
 * A region's function: it runs `frame` from its place and returns to the driver one of the closed list the chain's
 * README gives, told apart by identity: `rt.YIELD` or `rt.CALL` once it saved itself, from a function its return, a
 * value or `rt.VOID`, and from either `rt.GOTO` once a transfer's entry recorded it, `rt.EXIT` once `exit` halted the
 * session, and in a debug build what `d.stop` or `d.hold` gave.
 */
export type Region = (
  frame: ChainFrame,
) => Yield | Call | Goto | Void | Exit | NativeValue | StatementStop | EventHold;

/**
 * What a module's `program(rt)` returns: each file's root region, and each author function's and block's, by plan
 * function ID; a module of a plan without blocks may leave `blocks` out.
 */
export interface ProgramParts {
  readonly files: readonly Region[];
  readonly functions: Readonly<Record<number, Region>>;
  readonly blocks?: Readonly<Record<number, Region>>;
}

/**
 * A module's default export, called once per session with that session's library, and in a debug build with its
 * statement stops and event holds (`program(rt, d)`).
 */
export type ProgramFunction<Library> = (
  rt: Library,
  d?: StatementStops & EventHolds,
) => ProgramParts;

/**
 * Why the build load refuses a module: a table that says its module stops at the forms the generator does not admit
 * yet, which only a test loads.
 */
export type BuildRefusal = "unadmitted form";

/** What the build load refuses, by name. */
export class GeneratedBuildRefused extends Error {
  public readonly reason: BuildRefusal;

  public constructor(reason: BuildRefusal) {
    super(`The build is not admitted by this runtime: ${reason}.`);
    this.name = "GeneratedBuildRefused";
    this.reason = reason;
  }
}

/**
 * An author function's region: its entry place `2i` of its entry instruction, its slots, and each parameter's slot in
 * parameter order (`null` for one a block shares, a field of the region's record).
 */
export interface FunctionRegion {
  readonly entry: ResumePlace;
  readonly slots: RegionSlotFacts;
  readonly parameters: readonly (number | null)[];
}

/**
 * A block's region: its entry place, where the driver enters it and runs it at once, its slots, and where a media
 * block's own handle (`let NAME = playAudio async … { … }` reads `NAME`) lives: its slot, or the binding `name` of the
 * region's record, which an inner block shares; `null` for a block without one.
 */
export interface BlockRegion {
  readonly entry: ResumePlace;
  readonly slots: RegionSlotFacts;
  readonly self:
    { readonly slot: number } | { readonly record: number; readonly name: string } | null;
}

/**
 * The index of a function's or block's region record among `slots`, which the driver opens at the frame's push and a
 * block's start, or `null` where the region opens none: no variable of its own scope is one a block shares.
 */
export function regionRecordSlot(slots: RegionSlotFacts): number | null {
  for (const [index, record] of slots.records) if (record.scope.kind === "region") return index;
  return null;
}

/** An await's or a re-entry's instruction and the span its records name. */
export interface AwaitPlace {
  readonly instruction: number;
  readonly span: SourceSpan;
}

/** How a build is loaded: `unadmitted: "stop"` only by a test, which admits a table that says so. */
export interface BuildOptions {
  readonly unadmitted?: "stop";
}

export interface GeneratedBuild<Library> {
  readonly plan: InstructionPlan;
  /** The code a save of this build names: the plan's hash, and the table's generator and interface level. */
  readonly code: SaveCodeIdentity;
  readonly program: ProgramFunction<Library>;
  /** Whether its sessions hold `rt.unadmitted`: only for a table that says `unadmitted: "stop"`, which a test asked for. */
  readonly unadmitted: boolean;
  readonly debug: DebugMarks | null;
  /** The debug table's event rows (`debug-events.ts`), `null` exactly where `debug` is. */
  readonly events: DebugEvents | null;
  readonly places: readonly BuildPlace[];
  /** For each place, the span of its instruction and its file's source path. */
  readonly instructionSpans: readonly PlanSourceLocation[];
  /** For each place, whether its instruction, a say, stages selectively (`sayStagesSelectively`); else `undefined`. */
  readonly saySelective: readonly (boolean | undefined)[];
  /** Each instruction's region as a number (`frameRegion`). */
  readonly instructionRegions: Int32Array;
  /** For each place, its instruction's region number. */
  readonly placeRegions: Int32Array;
  readonly paths: readonly string[];
  /** The plan's await places, `2i + 1`, with their instruction and its span. */
  readonly awaits: ReadonlyMap<ResumePlace, AwaitPlace>;
  /** The plan's re-entries, `2i + 1` of a file store or a lock, which runs again there, with its instruction and span. */
  readonly reentries: ReadonlyMap<ResumePlace, AwaitPlace>;
  /**
   * `main.tease`'s start place, `2i` of its start instruction, where a fresh session starts its root frame before the
   * startup declarations, its activation entered at its entry (`roots[0]`).
   */
  readonly main: { readonly start: ResumePlace };
  /** Each file's root region, in the plan's file order. */
  readonly roots: readonly RootRegion[];
  /** The author functions' regions, by plan function ID. */
  readonly functions: ReadonlyMap<number, FunctionRegion>;
  /** The blocks' regions, by their handler's plan function ID: each entered at `2e`, `e` its entry instruction. */
  readonly blocks: ReadonlyMap<number, BlockRegion>;
  /** The blocks of the higher level, by their handler's plan function ID (`CompiledFunctionDefinition.higherLevel`). */
  readonly higherBlocks: ReadonlySet<number>;
  /** The author calls by their call place `2i` (`callSlots`). */
  readonly calls: ReadonlyMap<ResumePlace, CallSlot>;
  /** The plan's resume rows. */
  readonly rows: ResumeRows;
  /** The slot of the play's handle by each place of `rows.unstored`. */
  readonly unstoredHandles: ReadonlyMap<ResumePlace, number>;
  /** The unit rows' places before an instruction of `rows.untaken`. */
  readonly untakenUnits: ReadonlySet<number>;
  /**
   * The variables each block shares, by its handler's plan function ID: one per name of its `startTimer`'s,
   * `showPermanentButton`'s or `playMedia`'s `captures`, in that order, each its creator's (`sharedBy`); every block of
   * one play shares the same.
   */
  readonly captured: ReadonlyMap<number, readonly Variable[]>;
  /** A region's slot list (`regionSlots`), each region's computed once. */
  readonly regionSlots: (region: PlanRegion) => readonly RegionSlot[];
}

/** A place's written type as the store's check takes it, with its declaration's span. */
export interface WrittenType extends TypeCheckPlan {
  readonly span: PlanSourceLocation;
}

/**
 * A file's root region: its entry place, `2i` of its entry instruction, where a `goto` of the file starts it and where
 * its activation is entered; its slots; and its top-level variables by name, the fields its activation record may bind.
 * No file but `main.tease` has a startup (`validateStartupPrefix`), so every other file starts at its entry.
 */
export interface RootRegion {
  readonly entry: ResumePlace;
  readonly slots: RegionSlotFacts;
  readonly topLevel: ReadonlyMap<string, Variable>;
}

/** The plan's region `frame` runs: its file's root region, or its function's or block's handler's. */
export function regionOf(frame: ChainFrame): PlanRegion {
  return frame.kind === "root"
    ? { kind: "root", file: frame.activation.file }
    : { kind: "function", functionId: frame.functionId };
}

/** The number of the region `frame` runs, as `instructionRegions` numbers it. */
export function frameRegion(frame: ChainFrame): number {
  return frame.kind === "root" ? -1 - frame.activation.file : frame.functionId;
}

/**
 * Throws, a defect of generated code, unless `region`, the region number of the table place or resume place `place`
 * generated code named (`undefined` for none of the plan's), is `running`, the running frame's region number (`0`
 * while no region runs, which no place has).
 */
export function inRegion(
  running: number,
  region: number | undefined,
  place: number,
  kind: "place" | "resume place",
): void {
  if (region === running) return;
  throw new Error(
    region === undefined
      ? kind === "place"
        ? `Generated code named place ${place}, which its table does not have.`
        : `Generated code named resume place ${place}, which is no instruction's.`
      : `Generated code named ${kind} ${place}, which is not of the running frame's region.`,
  );
}

/**
 * The region number of the instruction whose resume place `2i` or `2i + 1` is `resumePlace`, whether or not a row names
 * it: `undefined` past the plan's instructions, and for a negative number or one that is no safe integer.
 */
export function instructionRegionOf(
  build: Pick<GeneratedBuild<unknown>, "instructionRegions">,
  resumePlace: number,
): number | undefined {
  return Number.isSafeInteger(resumePlace) && resumePlace >= 0
    ? build.instructionRegions[instructionOfPlace(resumePlace)]
    : undefined;
}

/** Each instruction's region number: its function's or block's ID, `−1 − f` in file `f`'s root region. */
function instructionRegions(plan: InstructionPlan): Int32Array {
  const regions = new Int32Array(plan.instructions.length);
  plan.files.forEach((file, index) =>
    regions.fill(-1 - index, file.startInstruction, file.rootEndInstruction),
  );
  for (const definition of plan.functions)
    regions.fill(definition.id, definition.entryInstruction, definition.endInstruction);
  return regions;
}

/** The slot facts of the region `frame` runs: its file's root region's, or its function's or block's. */
export function regionFacts(
  build: Pick<GeneratedBuild<unknown>, "roots" | "functions" | "blocks">,
  frame: ChainFrame,
): RegionSlotFacts {
  switch (frame.kind) {
    case "root":
      return build.roots[frame.activation.file]!.slots;
    case "function":
      return build.functions.get(frame.functionId)!.slots;
    case "block":
      return build.blocks.get(frame.functionId)!.slots;
  }
}

/**
 * Loads a build for `plan`, a validated plan: `table` is the generated table, `program` the module's. A table of
 * another plan, without a generator version and an interface level, each a positive whole number, or of another level
 * than this runtime's (`RUNTIME_ABI`), is refused before the runtime calls the module's program. Refuses, as
 * `GeneratedBuildRefused`, a table with `unadmitted` unless `options.unadmitted` asks for it.
 */
export function loadBuild<Library>(
  plan: InstructionPlan,
  table: BuildTable,
  program: ProgramFunction<Library>,
  options: BuildOptions = {},
): GeneratedBuild<Library> {
  const { places, generator, runtimeAbi } = table;
  if (!positiveSafeInteger(generator) || !positiveSafeInteger(runtimeAbi))
    throw new TypeError(
      "A generated table must give its generator and runtimeAbi, each a positive whole number.",
    );
  if (runtimeAbi !== RUNTIME_ABI)
    throw new TypeError(
      `The generated table needs engine interface ${runtimeAbi}; this runtime has ${RUNTIME_ABI}.`,
    );
  const planHash = validatedPlanSha256(plan);
  if (table.planSha256 !== planHash)
    throw new TypeError("The generated table belongs to another plan.");
  const unadmitted = Object.hasOwn(table, "unadmitted");
  if (unadmitted && (table.unadmitted !== "stop" || options.unadmitted !== "stop"))
    throw new GeneratedBuildRefused("unadmitted form");
  const flow = new PlanControlFlow(plan);
  for (const place of places) {
    const instruction = plan.instructions[place.instruction];
    if (instruction === undefined || plan.files[place.file] === undefined)
      throw new TypeError(
        "A generated table's place must name an instruction and a file of the plan.",
      );
    if (flow.fileOf(place.instruction) !== place.file)
      throw new TypeError("A generated table's place must name the file its instruction is in.");
  }
  const debug = debugMarks(plan, table.debug);
  const rows = resumeRows(plan, planWaits(plan));
  const awaits = new Map<ResumePlace, AwaitPlace>();
  const reentries = new Map<ResumePlace, AwaitPlace>();
  for (const [place, list] of rows.places)
    for (const [role, places] of [
      ["await", awaits],
      ["reentry", reentries],
    ] as const)
      if (list.some((row) => row.role === role)) {
        const instruction = instructionOfPlace(place);
        places.set(place, { instruction, span: copySpan(plan.instructions[instruction]!.span) });
      }
  const names = planNames(plan, flow);
  const captured = new Map<number, readonly Variable[]>();
  // One list per creating instruction: every block of one play shares it.
  const lists = new Map<number, readonly Variable[]>();
  for (const [block, at] of [...blockStarts(plan), ...buttonShows(plan), ...mediaPlays(plan)]) {
    const known = lists.get(at);
    if (known !== undefined) {
      captured.set(block, known);
      continue;
    }
    const instruction = plan.instructions[at]!;
    const shared = names.sharedBy(block);
    const list = ("captures" in instruction ? instruction.captures : []).map((name) => {
      const variable = shared.get(name);
      if (variable === undefined)
        throw new Error(`planNames lists no variable '${name}' a block shares.`);
      return variable;
    });
    lists.set(at, list);
    captured.set(block, list);
  }
  const regions = new Map<string, readonly RegionSlot[]>();
  const slotsOf = (region: PlanRegion): readonly RegionSlot[] => {
    const key = region.kind === "root" ? `root ${region.file}` : `function ${region.functionId}`;
    let slots = regions.get(key);
    if (slots === undefined) regions.set(key, (slots = regionSlots(plan, names, region)));
    return slots;
  };
  // Each `for` loop by loop ID: whether it binds a key and a value, and where its body is.
  const loops = new Map<number, Omit<LoopSourceSlot, "position">>();
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind === "loopStart" && instruction.loopKind === "for")
      loops.set(instruction.loopId, {
        pairs: instruction.valueVariable !== undefined,
        loopStart: index,
        target: instruction.target,
      });
  });
  const roots = plan.files.map((file, index): RootRegion => {
    const entry = beforePlace(file.entryInstruction);
    if (rows.places.get(entry)?.some((row) => row.role === "entry") !== true)
      throw new Error(`The root entry of ${file.path} is no resume place.`);
    return {
      entry,
      slots: slotFacts(slotsOf({ kind: "root", file: index }), loops),
      topLevel: new Map(
        names.variables
          .filter(
            (variable) => variable.kind === "root" && variable.scope.at === file.startInstruction,
          )
          .map((variable) => [variable.name, variable]),
      ),
    };
  });
  const { calls, parameters } = callSlots(plan, rows, slotsOf);
  const functions = new Map<number, FunctionRegion>();
  for (const [functionId, parameterSlots] of parameters) {
    const definition = plan.functions[functionId - 1]!;
    functions.set(functionId, {
      entry: beforePlace(definition.entryInstruction),
      slots: slotFacts(slotsOf({ kind: "function", functionId }), loops),
      parameters: parameterSlots,
    });
  }
  const numbered = instructionRegions(plan);
  const blocks = new Map<number, BlockRegion>();
  for (const definition of plan.functions)
    if (definition.handler !== null) {
      const slots = slotsOf({ kind: "function", functionId: definition.id });
      blocks.set(definition.id, {
        entry: beforePlace(definition.entryInstruction),
        slots: slotFacts(slots, loops),
        self: selfLocation(names.selfHandle(definition.id), slots),
      });
    }
  const unstoredHandles = new Map<ResumePlace, number>();
  if (rows.unstored.size > 0) {
    // Every region's slots are listed by now.
    const slotOf = new Map<number, number>();
    for (const slots of regions.values())
      slots.forEach((slot, at) => slot.kind === "temporary" && slotOf.set(slot.id, at));
    for (const [place, temporary] of rows.unstored)
      unstoredHandles.set(place, slotOf.get(temporary)!);
  }
  return {
    plan,
    code: { plan: `sha256:${planHash}`, generator, runtimeAbi },
    // The load reads nothing of the module but the program function it is given.
    program,
    unadmitted,
    debug,
    // EVIDENCE: validation: `debugMarks` admitted `table.debug` as a record of `marks`, `events` and its capability.
    events:
      debug === null
        ? null
        : debugEvents(plan, rows, (table.debug as { readonly events: unknown }).events, debug),
    places,
    instructionSpans: places.map((place) => plan.instructions[place.instruction]!.span),
    saySelective: places.map((place) => {
      const instruction = plan.instructions[place.instruction]!;
      return instruction.kind === "say" ? sayStagesSelectively(instruction) : undefined;
    }),
    paths: places.map((place) => plan.files[place.file]!.path),
    instructionRegions: numbered,
    placeRegions: Int32Array.from(places, (place) => numbered[place.instruction]!),
    awaits,
    reentries,
    main: { start: beforePlace(plan.files[0]!.startInstruction) },
    roots,
    functions,
    blocks,
    higherBlocks: new Set(
      plan.functions.flatMap(({ id, higherLevel }) => (higherLevel === true ? id : [])),
    ),
    calls,
    rows,
    unstoredHandles,
    untakenUnits: new Set(
      (debug?.units ?? []).flatMap(({ instruction, place }) =>
        rows.untaken.has(instruction) ? place : [],
      ),
    ),
    captured,
    regionSlots: slotsOf,
  };
}

/**
 * A region's slot facts from its `regionSlots`: its size, each `for` loop's source with its position slot, and each
 * prepared reference's slot with its `keepsRoot`, and each record slot.
 */
function slotFacts(
  slots: readonly RegionSlot[],
  loops: ReadonlyMap<number, Omit<LoopSourceSlot, "position">>,
): RegionSlotFacts {
  const positions = new Map<number, number>();
  slots.forEach((slot, index) => {
    if (slot.kind === "loop" && slot.part === "position") positions.set(slot.loopId, index);
  });
  const sources = new Map<number, LoopSourceSlot>();
  slots.forEach((slot, index) => {
    if (slot.kind !== "loop" || slot.part !== "source") return;
    const position = positions.get(slot.loopId);
    const loop = loops.get(slot.loopId);
    if (position === undefined || loop === undefined)
      throw new Error(`regionSlots lists no position or loopStart for loop ${slot.loopId}.`);
    sources.set(index, { position, ...loop });
  });
  const references = new Map<number, boolean>();
  const records = new Map<number, RecordSlot>();
  slots.forEach((slot, index) => {
    if (slot.kind === "temporary" && slot.holds.kind === "preparedReference")
      references.set(index, slot.holds.keepsRoot);
    else if (slot.kind === "record") records.set(index, slot);
  });
  return { size: slots.length, sources, references, records };
}

/** Where `self`, a media block's own handle, lives among its region's `slots` (`BlockRegion.self`). */
function selfLocation(self: Variable | null, slots: readonly RegionSlot[]): BlockRegion["self"] {
  if (self === null) return null;
  const slot = slots.findIndex((each) => each.kind === "variable" && each.variable.id === self.id);
  if (slot >= 0) return { slot };
  const record = slots.findIndex(
    (each) => each.kind === "record" && each.fields.some((field) => field.id === self.id),
  );
  if (record < 0)
    throw new Error(`regionSlots lists no slot or record for the handle '${self.name}'.`);
  return { record, name: self.name };
}

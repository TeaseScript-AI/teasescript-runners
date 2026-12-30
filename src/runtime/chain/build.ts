import {
  beforePlace,
  instructionOfPlace,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import type { InstructionPlan, PlanSourceLocation, TypeCheckPlan } from "../../plan/model.js";
import type { Variable } from "../../plan/names.js";
import {
  GENERATED_TABLE_VERSION,
  type GeneratedTable,
  LASTING_ID_TABLE_VERSION,
} from "../../plan/generated-table.js";
import type { ProgramCall, ProgramFacts, ProgramPlace } from "../../plan/program-facts.js";
import { readGeneratedTable } from "../../plan/read-program-facts.js";
import { type PlanRegion, regionNumber, type ResumeRows } from "../../plan/resume-rows.js";
import { copySpan } from "../../plan/source-location.js";
import type { RegionSlotFacts, VariableSlot } from "../../plan/table-slots.js";
import { positiveSafeInteger } from "../../session-formats.js";
import type { SourceSpan } from "../../source.js";
import { isRecord } from "../../values/records.js";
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
import type { ChainFrame } from "./chain.js";
import { type DebugEvents, debugEvents } from "./debug-events.js";
import { type DebugMarks, debugMarks } from "./debug-marks.js";

// A loaded build: a generated module's program, the places and facts its table holds, and what the runtime derives from
// those once, when the build is loaded. A play reads no plan.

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
 * yet, which only a test loads; or one of another release, which names another engine interface than this runtime's or
 * another version of the table, whatever its form.
 */
export type BuildRefusal = "unadmitted form" | "engine interface";

/** What the build load refuses, by name. */
export class GeneratedBuildRefused extends Error {
  public readonly reason: BuildRefusal;

  public constructor(reason: BuildRefusal, message: string) {
    super(message);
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
  readonly self: VariableSlot | null;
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
  readonly facts: ProgramFacts;
  /** The code a save of this build names: the plan's hash, and the table's generator and interface level. */
  readonly code: SaveCodeIdentity;
  readonly program: ProgramFunction<Library>;
  /** Whether its sessions hold `rt.unadmitted`: only for a table that says `unadmitted: "stop"`, which a test asked for. */
  readonly unadmitted: boolean;
  readonly debug: DebugMarks | null;
  /** The debug table's event rows (`debug-events.ts`), `null` exactly where `debug` is. */
  readonly events: DebugEvents | null;
  readonly places: readonly ProgramPlace[];
  /** For each place, the span of its instruction. */
  readonly instructionSpans: readonly PlanSourceLocation[];
  /** For each place, whether its instruction, a say, stages selectively (`sayStagesSelectively`); else `undefined`. */
  readonly saySelective: readonly (boolean | undefined)[];
  /** For each place, its instruction's region number (`frameRegion`). */
  readonly placeRegions: Int32Array;
  /** For each place, its file's source path. */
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
  /** The author calls by their call place `2i`. */
  readonly calls: ReadonlyMap<ResumePlace, ProgramCall>;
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
}

/** A place's written type as the store's check takes it, with its declaration's span. */
export interface WrittenType extends TypeCheckPlan {
  readonly span: PlanSourceLocation;
}

/**
 * A file's root region: its entry place, `2i` of its entry instruction, where a `goto` of the file starts it and where
 * its activation is entered; and its slots.
 * No file but `main.tease` has a startup (`validateStartupPrefix`), so every other file starts at its entry.
 */
export interface RootRegion {
  readonly entry: ResumePlace;
  readonly slots: RegionSlotFacts;
}

/** The plan's region `frame` runs: its file's root region, or its function's or block's handler's. */
function regionOf(frame: ChainFrame): PlanRegion {
  return frame.kind === "root"
    ? { kind: "root", file: frame.activation.file }
    : { kind: "function", functionId: frame.functionId };
}

/** The number of the region `frame` runs (`regionNumber`). */
export function frameRegion(frame: ChainFrame): number {
  return regionNumber(regionOf(frame));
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
  { facts }: Pick<GeneratedBuild<unknown>, "facts">,
  resumePlace: number,
): number | undefined {
  return Number.isSafeInteger(resumePlace) && resumePlace >= 0
    ? facts.regions[instructionOfPlace(resumePlace)]
    : undefined;
}

/** The slots of the region `frame` runs. */
export function regionFacts(
  { facts: { files, functions } }: Pick<GeneratedBuild<unknown>, "facts">,
  frame: ChainFrame,
): RegionSlotFacts {
  const region = regionOf(frame);
  return (region.kind === "root" ? files[region.file]! : functions[region.functionId - 1]!).slots;
}

/** `loadBuild` of the generated table that `text` is as JSON: what it parses, nobody else holds. */
export function loadBuildText<Library>(
  plan: InstructionPlan,
  text: string,
  program: ProgramFunction<Library>,
  options: BuildOptions = {},
): GeneratedBuild<Library> {
  let table: unknown;
  try {
    table = JSON.parse(text);
  } catch {
    throw new TypeError("A generated table is JSON.");
  }
  return loadBuild(plan, table, program, options);
}

/**
 * A build of `program` and `given`, its table's JSON, which it takes over; `plan` only says whether the table is of it.
 * The table's form is checked here, before `program` is called, and nowhere else: by `readGeneratedTable`, and the rows
 * of `debug` against its result, by `debugMarks` and `debugEvents`. What that leaves out: `src/plan/README.md`.
 */
export function loadBuild<Library>(
  plan: InstructionPlan,
  given: unknown,
  program: ProgramFunction<Library>,
  options: BuildOptions = {},
): GeneratedBuild<Library> {
  refuseOtherInterface(given);
  const { table, facts, debug: debugRows, temporaries } = readGeneratedTable(given);
  const code = codeOf(plan, table);
  const unadmitted = table.unadmitted !== undefined;
  if (unadmitted && options.unadmitted !== "stop")
    throw new GeneratedBuildRefused(
      "unadmitted form",
      "The build is not admitted by this runtime: unadmitted form.",
    );
  const debug = debugRows === null ? null : debugMarks(facts, temporaries, debugRows);
  const { rows, places, functions } = facts;
  return {
    facts,
    code,
    // The load reads nothing of the module but the program function it is given.
    program,
    unadmitted,
    debug,
    events: debugRows === null ? null : debugEvents(facts, rows, debugRows.events),
    places,
    instructionSpans: places.map((place) => facts.sites[place.instruction]!.span),
    saySelective: places.map((place) => {
      const site = facts.sites[place.instruction]!;
      return site.kind === "say" ? site.selective : undefined;
    }),
    paths: places.map((place) => facts.files[place.file]!.path),
    placeRegions: Int32Array.from(places, (place) => facts.regions[place.instruction]!),
    ...waitingPlaces(facts),
    main: { start: beforePlace(facts.files[0]!.startInstruction) },
    roots: facts.files.map(({ entryInstruction, slots }) => ({
      entry: beforePlace(entryInstruction),
      slots,
    })),
    ...calledRegions(facts),
    higherBlocks: new Set(functions.flatMap(({ id, higherLevel }) => (higherLevel ? id : []))),
    calls: facts.calls,
    rows,
    unstoredHandles: facts.unstoredHandles,
    untakenUnits: new Set(
      (debug?.units ?? []).flatMap(({ instruction, place }) =>
        rows.untaken.has(instruction) ? place : [],
      ),
    ),
    captured: new Map(
      functions.flatMap(({ id, handler, captured }) => (handler === null ? [] : [[id, captured]])),
    ),
  };
}

/** Refuses a table of another release, which names another engine interface or table version, whatever else it holds. */
function refuseOtherInterface(table: unknown): void {
  if (!isRecord(table)) return;
  const { runtimeAbi, version } = table;
  if (positiveSafeInteger(runtimeAbi) && runtimeAbi !== RUNTIME_ABI)
    throw new GeneratedBuildRefused(
      "engine interface",
      `The generated table needs engine interface ${runtimeAbi}; this runtime has ${RUNTIME_ABI}.`,
    );
  if (positiveSafeInteger(version) && version !== GENERATED_TABLE_VERSION)
    throw new GeneratedBuildRefused(
      "engine interface",
      version === LASTING_ID_TABLE_VERSION
        ? "This Tease gives names a lasting ID, as in 'score~k3x9m', which this Playroom does not keep yet."
        : `The generated table is of version ${version}; this runtime reads version ${GENERATED_TABLE_VERSION}.`,
    );
}

/** The code a save of `table`'s build names; refuses a table that is not of `plan`. */
function codeOf(plan: InstructionPlan, table: GeneratedTable): SaveCodeIdentity {
  const { generator, runtimeAbi } = table;
  const planHash = validatedPlanSha256(plan);
  if (table.planSha256 !== planHash)
    throw new TypeError("The generated table belongs to another plan.");
  return { plan: `sha256:${planHash}`, generator, runtimeAbi };
}

/** The places a frame waits at for a host's answer, by how it goes on there. */
function waitingPlaces({
  rows,
  sites,
}: ProgramFacts): Pick<GeneratedBuild<unknown>, "awaits" | "reentries"> {
  const awaits = new Map<ResumePlace, AwaitPlace>();
  const reentries = new Map<ResumePlace, AwaitPlace>();
  for (const [place, list] of rows.places)
    for (const { role } of list) {
      if (role !== "await" && role !== "reentry") continue;
      const instruction = instructionOfPlace(place);
      const waiting = { instruction, span: copySpan(sites[instruction]!.span) };
      (role === "await" ? awaits : reentries).set(place, waiting);
    }
  return { awaits, reentries };
}

function calledRegions(facts: ProgramFacts): Pick<GeneratedBuild<unknown>, "functions" | "blocks"> {
  const functions = new Map<number, FunctionRegion>();
  const blocks = new Map<number, BlockRegion>();
  for (const { id, handler, entryInstruction, parameterSlots, self, slots } of facts.functions) {
    const region = { entry: beforePlace(entryInstruction), slots };
    if (handler === null) functions.set(id, { ...region, parameters: parameterSlots });
    else blocks.set(id, { ...region, self });
  }
  return { functions, blocks };
}

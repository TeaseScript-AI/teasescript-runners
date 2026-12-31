import {
  argumentOpen,
  argumentPark,
  type OwnerCode,
  scopeOpening,
  slotOwner,
  suppliedParameter,
  tracedLoopValue,
  tracedWrite,
} from "./trace-hooks.js";
import type { TraceSite } from "./trace-declarations.js";
import { compiledStatements, isCompiledPlan } from "../../compiler.js";
import { planLabel } from "../../operand-labels.js";
import { continuationAnalysis } from "../../plan/continuation-analysis.js";
import { mayChangeValue } from "../../plan/effect-facts.js";
import { callFixedReferences } from "../../plan/held-roots.js";
import { beforePlace, type ResumePlace, startedPlace } from "../../plan/instruction-places.js";
import type { TableFacts } from "../../plan/program-facts.js";
import {
  type CompiledFunctionDefinition,
  type DeclarationKind,
  type ExpressionPlan,
  type Instruction,
  type InstructionPlan,
  startupDeclarations,
} from "../../plan/model.js";
import { sayStagesSelectively } from "../../plan/say-staging.js";
import type { RegionSlot } from "../../plan/slot-order.js";
import { speakerTemporaries } from "../../plan/speaker-temporaries.js";
import { type Construct, planStructure } from "../../plan/structure.js";
import { numberedPreparedInteraction } from "../../plan/temporary-uses.js";
import { slotLifetimes, type SlotLifetimes } from "../../plan/variable-initialization.js";
// The plan's digest, as Debug's source sidecar binds to it.
import { validatedPlanSha256 } from "../../plan/plan-hash.js";
import { constructCode, exitCode } from "./control.js";
import { functionRanges, type RegionRange, rootRanges } from "./structure-depth.js";
import {
  awaitCode,
  releaseHandoffCode,
  releaseWithoutBoundaryCode,
  booleanCheck,
  type ConstantPool,
  copyCode,
  entryCode,
  frameCode,
  holdCode,
  markEntryCode,
  unitEntryCode,
  reentryYieldCode,
  releaseCode,
  dueCode,
  wayDueCode,
  scopeCode,
  RETURN_VOID,
  unadmittedCode,
} from "./entries.js";
import { owned } from "./expression-steps.js";
import {
  expressionCode,
  FRAME_LOCALS,
  OperandLabels,
  slotDeclarations,
  slotName,
} from "./expressions.js";
import { writeJson } from "./json.js";
import type { GeneratedProgram, Look } from "./model.js";
import type { PlanNames, Variable } from "../../plan/names.js";
import { hostResult } from "../../plan/held-results.js";
import { hasRole } from "../../plan/instruction-roles.js";
import { type PlaceRegistry, ProgramTable } from "./places.js";
import { type GivenNumbers, holdTable } from "./held-table.js";
import { programModule } from "./program-module.js";
import { regionCode } from "./region.js";
import {
  PLACES,
  type Positions,
  POSITIONS,
  resumeDispatch,
  type ResumeDispatch,
} from "./resume-dispatch.js";
import { GenerationRefused, UncompiledPlan } from "./refusal.js";
import { debugPositions, debugStops, type DebugStops } from "./debug-stops.js";
import { defaultVisitCode, roundCode, visitCode, wayCode, writeCode } from "./visits.js";
import { statementMarks } from "./statement-marks.js";
import { type EventEdges, eventEdges } from "./event-edges.js";
import { blockStartAfter, type PlanRegion, reenters, wayPlaces } from "../../plan/resume-rows.js";
import type { PlanWaits } from "../../plan/waits.js";
import { type PlanAnalyses, planAnalyses, type SharedRow } from "../../plan/plan-analyses.js";
import { methodReceivers } from "../../plan/write-program-facts.js";
import {
  expressionContext,
  fieldAccess,
  fileExpression,
  handedSlot,
  instructionSite,
  resultWrite,
  slotAccess,
  temporarySlot,
  typeCheckCode,
  variableAccess,
  type VariableAccess,
  variableSlot,
} from "./instruction-parts.js";
import {
  assignmentCode,
  declarationCode,
  globalDeclarationCode,
  referenceCode,
  targetCode,
  temporaryCode,
} from "./stores.js";

/** What generating one plan's code reads and adds to, in the root region being written. */
export interface Generation {
  readonly plan: InstructionPlan;
  /** The region being written: a file's root, or an author function's. */
  readonly region: PlanRegion;
  /**
   * Each author function by its ID, with its region's frame slots (`regionSlots`) and each parameter's frame slot, `null`
   * for one a block shares.
   */
  readonly callees: ReadonlyMap<
    number,
    {
      readonly definition: CompiledFunctionDefinition;
      readonly slots: readonly RegionSlot[];
      readonly parameterSlots: readonly (number | null)[];
    }
  >;
  /** Each author call's arguments by its instruction (`callArguments`). */
  readonly calls: ReadonlyMap<number, CallArguments>;
  readonly names: PlanNames;
  readonly table: ProgramTable;
  /**
   * The region's frame slots (`regionSlots`), and each one's name by what it holds: `variable:<id>`,
   * `temporary:<id>` (`ExpressionContext`), or `loop:<loopId>:<part>`, a loop's state.
   */
  readonly slots: readonly RegionSlot[];
  readonly frameSlots: ReadonlyMap<string, string>;
  /** Each variable's index in `slots`, a prepared reference's `K.slot`. */
  readonly variableSlots: ReadonlyMap<number, number>;
  /** Each loop's state slots, by its ID, which its exit unsets. */
  readonly loopSlots: ReadonlyMap<number, readonly string[]>;
  /**
   * Each variable a block shares, which has no frame slot, by ID: the code of the record whose field it is (its frame's
   * record slot, or in a block `fr.captures[k]`, resolved when first asked), and the slot to unset where its scope
   * ends, if this frame's.
   */
  readonly records: ReadonlyMap<number, SharedField>;
  /** The record slot each scope block's `enterScope` and each loop's `loopStart` of the region opens, by its index. */
  readonly openers: ReadonlyMap<number, string>;
  /** Each block, by its ID, with the variables it shares (one row for all blocks of a play). */
  readonly shares: ReadonlyMap<number, SharedRow>;
  readonly waits: PlanWaits;
  /** Where each slot's lifetime ends (`slotLifetimes`), the plan's fact by which generated code unsets slots. */
  readonly lifetimes: SlotLifetimes;
  readonly labels: OperandLabels;
  /**
   * The most expression slots an instruction of the region uses, which its function declares once
   * (`fileExpression`).
   */
  expressionSlots: number;
  /** How many expression blocks have a label so far, which numbers the next. */
  blockLabels: number;
  /** Each consumer of a handed-off result, by its instruction, and the place `Q` of its release after it (`handOff`). */
  readonly boundaries: Map<number, ResumePlace>;
  /**
   * The boundaries met so far that end a construct holding no entered place, so no switch of its own: the walk writes
   * their case where the sequence around the construct goes on, as a destination's.
   */
  readonly ending: Set<ResumePlace>;
  /** The await's resume place `R` of each handed-off temporary whose consumer `handOff` accepted, by the temporary. */
  readonly handoffs: Map<number, ResumePlace>;
  readonly dispatches: boolean;
  /** The scale of the region's `case` labels and dispatch: the places, or the debug form's positions. */
  readonly positions: Positions;
  /** Whether the code is the counted form's, which tells its host's meter what runs (`meter.ts`). */
  readonly counted: boolean;
  /** The counted form's expressions whose values it tells its meter, in the order written; `null` in another form. */
  readonly looks: Look[] | null;
  /** In the debug form, each mark's number among the stops (`StatementStops`) by its position; else `null`. */
  readonly marks: ReadonlyMap<number, number> | null;
  /** In the debug form, each unit row's index in `debug.units` by its position, a mark's (`drawUnits`); else `null`. */
  readonly units: ReadonlyMap<number, number> | null;
  /** In the debug form, its event rows and the holds the regions write (`eventEdges`); else `null`. */
  readonly events: EventEdges | null;
  /** The event rows whose hold a region has written (`holdCode`), which every boundary and await row needs once. */
  readonly holdsWritten: Set<number>;
  /**
   * The resume places a block may start at whose case the construct walk writes where it reaches them, not their
   * instruction: both ways of a `"way"` head (`wayPlaces`) and the place after a default's bind.
   */
  readonly destinations: ReadonlySet<ResumePlace>;
  /** `destinations` on the scale of `positions`. */
  readonly destinationPositions: ReadonlySet<number>;
  /** What adds a constant to the plan's pool, `K` in the module (`constantCode`). */
  readonly pool: ConstantPool;
  /** Whether a form not built yet becomes `rt.unadmitted(K, P)` (`GenerationOptions`). */
  readonly stop: boolean;
  /** The temporaries that hold a prepared message's speaker. */
  readonly contextualTemporaries: ReadonlySet<number>;
  /** The temporaries that hold a prepared reference, each as `referenceHandles` describes it. */
  readonly handles: ReadonlyMap<number, Handle>;
  /** The instructions that write a variable a prepared reference still to be read is rooted at (`heldRootWrites`). */
  readonly held: ReadonlySet<number>;
  /** The prepared references whose variable no author call and no block changes (`callFixedReferences`). */
  readonly fixed: ReadonlySet<number>;
}

/**
 * A shared variable's field: its record's code, its name, the record slot its scope's end unsets, if any, and whether
 * a block shares it with its creator, which bound it before the block was created.
 */
export interface SharedField {
  readonly record: string;
  readonly name: string;
  readonly ends: string | null;
  readonly inherited: boolean;
}

/**
 * A map that resolves a key it lacks through `resolve` when first asked, and keeps what that gave. Its iteration and
 * `size` see only the keys resolved so far: read it by key.
 */
class Resolving<K, V> extends Map<K, V> {
  readonly #resolve: (key: K) => V | undefined;

  public constructor(resolve: (key: K) => V | undefined, entries: Iterable<readonly [K, V]> = []) {
    super(entries);
    this.#resolve = resolve;
  }

  public override get(key: K): V | undefined {
    if (super.has(key)) return super.get(key);
    const value = this.#resolve(key);
    if (value !== undefined) super.set(key, value);
    return value;
  }

  public override has(key: K): boolean {
    return this.get(key) !== undefined;
  }
}

/** A prepared reference's handle: whether its root keeps a copy (`continuationAnalysis`) and is a speaker's name alone. */
interface Handle {
  readonly keepsRoot: boolean;
  readonly speaker: boolean;
  /** Whether it holds a compound assignment's current value (`currentValueTemporaries`). */
  readonly currentValue: boolean;
  /** Its `prepareReference`'s instruction. */
  readonly at: number;
  /** The name where its path is a name alone, else `null`. */
  readonly name: string | null;
}

/** How the stage generates. */
export interface GenerationOptions {
  /**
   * `"stop"`: an instruction the stage does not admit yet is emitted as `rt.unadmitted(K, P)`, `K = { form,
   * instruction }` as `GenerationRefused` names them, `P` the instruction's place, and generation goes on. The table
   * then says `unadmitted: "stop"`. A test instrument, outside the stage's claim.
   */
  readonly unadmitted?: "stop";
  /**
   * `"debug"`: `program(rt, d)`, whose regions stop at each mark (`GeneratedTable.debug`) `d` asks for, from the
   * statements the plan's compilation recorded; its refusals come after the release form's; not with `unadmitted`.
   * `"counted"`: the release form's code and table, whose `program(rt, m)` tells `m` what runs (`Meter`).
   */
  readonly form?: "debug" | "counted";
}

/**
 * The program of the plan a compilation returned and marked (`isCompiledPlan`); any other throws `UncompiledPlan`
 * first. One form, generator version and plan JSON text give byte-equal output, the debug form's with equal recorded
 * statements too (ADR 0028 point 1). An unadmitted form throws `GenerationRefused`, debug with `unadmitted` a
 * `TypeError`, anything else is a defect; `regionSlots`' and `planNames`' order are under the version.
 */
export function generateJavaScript(
  plan: InstructionPlan,
  options: GenerationOptions = {},
): GeneratedProgram {
  if (!isCompiledPlan(plan)) throw new UncompiledPlan();
  if (options.form === "debug" && options.unadmitted !== undefined)
    throw new TypeError("The debug form is not generated under unadmitted.");
  const analyses = planAnalyses(plan);
  const { program, given } = generatedForm(plan, analyses, options);
  holdTable(program.table, analyses, given);
  return program;
}

/** The program in the form `options` ask for, not held yet against the numbers its module has (`holdTable`). */
function generatedForm(
  plan: InstructionPlan,
  analyses: PlanAnalyses,
  options: GenerationOptions,
): ReturnType<typeof generated> {
  const calls = new Map(
    plan.instructions.flatMap((instruction, index): [number, CallArguments][] =>
      instruction.kind === "callFunction"
        ? [[index, callArguments(instruction, analyses.parameterAt.get(instruction.functionId))]]
        : [],
    ),
  );
  if (options.form !== "debug")
    return generated(
      plan,
      analyses,
      calls,
      options.unadmitted === "stop",
      null,
      null,
      options.form === "counted",
    );
  // The release form's refusals first: the marks give the debug walk held shapes of its own, which could admit more.
  const release = generated(plan, analyses, calls, false, null, null);
  const stops = debugStops(plan, statementMarks(plan, compiledStatements(plan)));
  return generated(plan, analyses, calls, false, stops, {
    constants: release.constants,
    places: release.places,
    facts: release.facts,
  });
}

/**
 * The release form's constant pool, places and facts, which the debug form's begin with, so that a save of either form
 * names the same places and each entry takes the same constants; what only the debug form's code uses follows them.
 */
interface ReleaseNumbering {
  /** Each constant's JSON text with its index in the pool, in that order. */
  readonly constants: ReadonlyMap<string, number>;
  readonly places: PlaceRegistry;
  /** What a play reads of the plan, by those places: the same in both forms. */
  readonly facts: TableFacts;
}

/**
 * The program of `plan` in the release form, under the option where `stop`; where `counted`, in the counted form; or
 * with `stops` in the debug form: each mark an entered position of its region (`POSITIONS`), with its enter path and
 * continue case (`ControlHooks.mark`, or `ControlHooks.inside` in a loop), and so each unit row, at `mark`'s; the debug
 * form numbered after `release`. Gives the program, its constant pool and its numbers.
 */
function generated(
  plan: InstructionPlan,
  analyses: PlanAnalyses,
  calls: Generation["calls"],
  stop: boolean,
  stops: DebugStops | null,
  release: ReleaseNumbering | null,
  counted = false,
): ReleaseNumbering & { readonly program: GeneratedProgram; readonly given: GivenNumbers } {
  const { flow, names, waits, held, slotsOf, entered, shares } = analyses;
  const positions = stops === null ? PLACES : POSITIONS;
  const constants = new Map(release?.constants);
  // A capture's result is handed off as an ask's, so no read names its destination's slot (`frameSlotNames`).
  const handedOff = new Set(
    plan.instructions.flatMap((instruction) => {
      const result = hostResult(instruction);
      return result?.slot === "unset" ? [result.temporary] : [];
    }),
  );
  const destinations = destinationPlaces(plan, waits);
  const programTable = new ProgramTable(plan, validatedPlanSha256(plan), release);
  const shared = {
    shares,
    waits,
    events: stops === null ? null : eventEdges(plan, waits, flow),
    holdsWritten: new Set<number>(),
    destinations,
    destinationPositions: new Set([...destinations].map((place) => positions.of(place))),
    plan,
    names,
    table: programTable,
    labels: new OperandLabels(plan),
    pool: (value: unknown) => constantCode(constants, value),
    looks: counted ? [] : null,
    stop,
    contextualTemporaries: speakerTemporaries(plan),
    handles: referenceHandles(plan, declaredSpeakers(plan)),
    held,
    fixed: callFixedReferences(plan, flow, names),
    lifetimes: slotLifetimes(plan, names, flow),
    callees: new Map(
      plan.functions
        .filter((definition) => definition.handler === null)
        .map((definition) => {
          const slots = slotsOf({ kind: "function", functionId: definition.id });
          const held = new Map<string, number>();
          for (const [at, slot] of slots.entries())
            if (slot.kind === "variable" && slot.variable.kind === "parameter")
              held.set(slot.variable.name, at);
          const parameterSlots = definition.parameters.map(({ name }) => held.get(name) ?? null);
          return [definition.id, { definition, slots, parameterSlots }];
        }),
    ),
    calls,
  };
  // Each file's root region, in file order, with its own frame slots; pool and table are shared.
  // A region's code in the cases of the places a session enters it at, each running on into the next's.
  const written = (region: PlanRegion, regionRanges: readonly RegionRange[]) => {
    const places = entered(region);
    const ranges = regionRanges.map((range) => {
      const constructs = planStructure(plan.instructions, range);
      const inRange = places
        .filter((place) => place >= beforePlace(range.start) && place < beforePlace(range.end))
        .map((place) => positions.of(place));
      for (const position of stops?.positionsIn(range) ?? []) inRange.push(position);
      // The debug form's regions all dispatch: a position is no saved place.
      return {
        constructs,
        range,
        inRange,
        nested: stops !== null || insideConstruct(constructs, inRange),
      };
    });
    const slots = slotsOf(region);
    // A shared variable's record: one of the frame's slots, or one its block shares with its creator, resolved only when
    // asked: a play's row is every one of its blocks', so materialized each would grow with blocks times names.
    const row = region.kind === "function" ? shares.get(region.functionId) : undefined;
    const records = new Resolving<number, SharedField>((id) => {
      const at = row?.at.get(id);
      return at === undefined
        ? undefined
        : {
            record: `fr.captures[${String(at)}]`,
            name: row!.variables[at]!.name,
            ends: null,
            inherited: true,
          };
    });
    const openers = new Map<number, string>();
    slots.forEach((slot, at) => {
      if (slot.kind !== "record") return;
      const record = frameSlot(at);
      const ends = slot.scope.kind === "region" ? null : record;
      if (ends !== null) openers.set(slot.scope.at, record);
      for (const { id, name } of slot.fields)
        records.set(id, { record, name, ends, inherited: false });
    });
    const frameSlots = new Resolving<string, string>(
      (key) => (key.startsWith("record:") ? records.get(Number(key.slice(7)))?.record : undefined),
      frameSlotNames(slots, handedOff),
    );
    const generation: Generation = {
      ...shared,
      region,
      slots,
      records,
      openers,
      frameSlots,
      variableSlots: new Map(
        slots.flatMap((slot, at) =>
          slot.kind === "variable" ? [[slot.variable.id, at] as const] : [],
        ),
      ),
      loopSlots: loopSlotNames(slots),
      expressionSlots: 0,
      blockLabels: 0,
      boundaries: new Map(),
      ending: new Set(),
      handoffs: new Map(),
      dispatches: ranges.some(({ nested }) => nested),
      positions,
      counted,
      marks: stops?.markIndex ?? null,
      units: stops?.unitIndex ?? null,
    };
    const placed: number[] = [];
    const cases = ranges.map(({ constructs, range, inRange }) => {
      const code = rootCode(
        generation,
        constructs,
        resumeDispatch(constructs, range, inRange, positions),
      );
      for (const place of code.written) placed.push(place);
      return { place: positions.of(beforePlace(range.start)), code: code.lines };
    });
    return { region, generation, slots, cases, placed, dispatches: generation.dispatches };
  };
  // A session enters `main.tease` at its start place and, after the startup, at its entry; any other file only at its
  // entry, its start.
  const roots = plan.files.map((file, at) => written({ kind: "root", file: at }, rootRanges(file)));
  // An author function's region is entered at its entry by a call.
  const functions = plan.functions
    .filter((definition) => definition.handler === null)
    .map((definition) => ({
      definition,
      ...written({ kind: "function", functionId: definition.id }, functionRanges(definition)),
    }));
  // A timer's, button's or media block is a region entered at its entry, as a function's.
  const blocks = plan.functions
    .filter((definition) => definition.handler !== null)
    .map((definition) => ({
      definition,
      ...written({ kind: "function", functionId: definition.id }, functionRanges(definition)),
    }));
  // A variable slot of a kind no admitted form uses: only a refused form makes one, which is refused first, or, under
  // the option, is the call. Every temporary's and loop's slot is admitted.
  for (const { region, slots } of shared.stop ? [] : [...roots, ...functions, ...blocks])
    for (const slot of slots) {
      const refused =
        slot.kind !== "variable" ||
        slot.variable.kind === "local" ||
        slot.variable.kind === "loop" ||
        slot.variable.kind === "parameter" ||
        slot.variable.kind === "self"
          ? null
          : `slot:variable:${slot.variable.kind}`;
      if (refused !== null)
        throw new GenerationRefused(
          refused,
          region.kind === "root"
            ? plan.files[region.file]!.startInstruction
            : plan.functions.find(({ id }) => id === region.functionId)!.entryInstruction,
        );
    }
  // Every place a frame of a region is entered at has its case, and in the debug form every mark its continue case.
  // Under the option a call may hold a place with none.
  if (!shared.stop) {
    const written = new Set<number>();
    for (const { region, cases, placed } of [...roots, ...functions, ...blocks]) {
      const places = new Set([...cases.map(({ place }) => place), ...placed]);
      for (const place of placed) written.add(place);
      const missing = entered(region).find((place) => !places.has(positions.of(place)));
      if (missing !== undefined)
        throw new Error(
          `Region ${writeJson(region)} is entered at place ${missing}, which has no case.`,
        );
    }
    const unwritten = stops?.marks.find((mark) => !written.has(stops.positionOf(mark)));
    if (unwritten !== undefined)
      throw new Error(
        `The ${unwritten.phase} mark at instruction ${unwritten.instruction} has no continue case.`,
      );
    const unplaced = stops?.units.find((instruction) => !written.has(positions.mark(instruction)));
    if (unplaced !== undefined)
      throw new Error(`The unit row at instruction ${unplaced} has no continue case.`);
    const unheld = shared.events?.rows.findIndex(
      ({ role }, row) => (role === "boundary" || role === "await") && !shared.holdsWritten.has(row),
    );
    if (unheld !== undefined && unheld >= 0)
      throw new Error(`The event row ${unheld} has no hold in its region.`);
  }
  // What the check and Debug's prefix read is kept from the table's writer: this registry, and the list of marks.
  const places = programTable.places;
  const table = programTable.table(analyses, {
    ...(shared.stop ? { unadmitted: "stop" } : {}),
    ...(stops === null
      ? {}
      : {
          debug: {
            // (without the maps the rows are held against)
            ...debugPositions(flow, {
              marks: [...stops.marks],
              positionOf: stops.positionOf,
              units: stops.units,
            }),
            events: shared.events!.rows,
            receivers: methodReceivers(plan, programTable.place),
          },
        }),
  });
  const program: GeneratedProgram = {
    module: programModule(table, [...constants.keys()], {
      counted,
      files: roots.map(({ generation: region, slots, cases, dispatches }, at) =>
        regionCode({
          name: `file${at}`,
          description: `${plan.files[at]!.path}'s root region`,
          slots: slots.length,
          expressionSlots: region.expressionSlots,
          cases,
          dispatches,
          positions,
          traced: stops !== null,
        }).join("\n"),
      ),
      functions: new Map(
        functions.map(({ definition, generation: region, slots, cases, dispatches }) => [
          definition.id,
          regionCode({
            name: `f${definition.id}`,
            description: `${definition.name}'s region`,
            slots: slots.length,
            expressionSlots: region.expressionSlots,
            cases,
            dispatches,
            positions,
            traced: stops !== null,
          }).join("\n"),
        ]),
      ),
      blocks: new Map(
        blocks
          .map(({ definition, generation: region, slots, cases, dispatches }): [number, string] => [
            definition.id,
            regionCode({
              name: `b${definition.id}`,
              description: `${definition.name}'s region`,
              slots: slots.length,
              expressionSlots: region.expressionSlots,
              cases,
              dispatches,
              positions,
              traced: stops !== null,
            }).join("\n"),
          ])
          .sort(([left], [right]) => left - right),
      ),
    }),
    table,
    ...(shared.looks === null ? {} : { looks: shared.looks }),
  };
  return {
    program,
    given: {
      places,
      callees: shared.callees,
      calls: shared.calls,
      debug: stops === null ? null : { stops, events: shared.events! },
    },
    constants,
    places,
    facts: table.facts,
  };
}

/** Frame slot `index` of a region: its native local, or its element of `f` from `FRAME_LOCALS` on. */
function frameSlot(index: number): string {
  return index < FRAME_LOCALS ? `r${index}` : `f[${index}]`;
}

/**
 * Each of a region's frame slots by what it holds (`Generation.frameSlots`), but those of the temporaries in
 * `handedOff`: a capture's destination has a slot (`regionSlots` leaves out an ask's alone), which stays unset.
 */
function frameSlotNames(
  slots: readonly RegionSlot[],
  handedOff: ReadonlySet<number>,
): ReadonlyMap<string, string> {
  return new Map(
    slots.flatMap((slot, index): [string, string][] =>
      slot.kind === "variable"
        ? [[`variable:${slot.variable.id}`, frameSlot(index)]]
        : slot.kind === "temporary" && !handedOff.has(slot.id)
          ? [[`temporary:${slot.id}`, frameSlot(index)]]
          : slot.kind === "loop"
            ? [[`loop:${slot.loopId}:${slot.part}`, frameSlot(index)]]
            : [],
    ),
  );
}

/** Each loop's state slots in a region, by its ID (`Generation.loopSlots`). */
function loopSlotNames(slots: readonly RegionSlot[]): ReadonlyMap<number, readonly string[]> {
  const byLoop = new Map<number, string[]>();
  slots.forEach((slot, index) => {
    if (slot.kind !== "loop") return;
    const known = byLoop.get(slot.loopId);
    if (known === undefined) byLoop.set(slot.loopId, [frameSlot(index)]);
    else known.push(frameSlot(index));
  });
  return byLoop;
}

/**
 * The statements that unset the slots whose lifetime ends on the way from instruction `index` to `target`
 * (`endedOnWay`): a local's or loop variable's slot, the record slot of a scope or round whose shared variable it is,
 * once, and a loop's state.
 */
function endedCode(generation: Generation, index: number, target: number): string[] {
  const { variables, loops } = generation.lifetimes.endedOnWay(index, target);
  const ended = new Set<string>();
  for (const id of variables) {
    const field = generation.records.get(id);
    if (field === undefined) ended.add(variableSlot(generation, id, index));
    else if (field.ends !== null) ended.add(field.ends);
  }
  for (const id of loops) for (const slot of generation.loopSlots.get(id) ?? []) ended.add(slot);
  return [...ended].map((slot) => `${slot} = undefined;`);
}

/** The places of `Generation.destinations`. */
function destinationPlaces(plan: InstructionPlan, waits: PlanWaits): ReadonlySet<ResumePlace> {
  const places = new Set<ResumePlace>();
  plan.instructions.forEach((instruction, index) => {
    const start = blockStartAfter(plan.instructions, index, waits);
    if (start === "way") for (const place of wayPlaces(instruction, index)) places.add(place);
    if (start === "boundary" && instruction.kind === "bindDefaultParameter")
      places.add(beforePlace(index + 1));
  });
  return places;
}

/**
 * The due code of the `"way"` head at `index`, whose test left `value`: at the way `value` chose, at its true way's,
 * and at its false way's; `null` for another head.
 */
function wayDue(
  generation: Generation,
  index: number,
  value: string,
): {
  readonly selected: readonly string[];
  readonly whenTrue: readonly string[];
  readonly whenFalse: readonly string[];
} | null {
  const { instructions } = generation.plan;
  if (blockStartAfter(instructions, index, generation.waits) !== "way") return null;
  const [whenTrue, whenFalse] = wayPlaces(instructions[index]!, index);
  return {
    selected: wayDueCode(value, whenTrue, whenFalse),
    whenTrue: dueCode(whenTrue),
    whenFalse: dueCode(whenFalse),
  };
}

/** A variable's owner as the trace's hooks take it: a block-shared one's record, or its slot. */
function ownerOf(generation: Generation, variable: Variable): OwnerCode {
  const field = generation.records.get(variable.id);
  return field === undefined ? slotOwner(variable) : { owner: "record", record: field.record };
}

/** The opening of the record of the scope instruction `index` opens, where it holds a variable a block shares. */
function openedCode(generation: Generation, index: number): string[] {
  const slot = generation.openers.get(index);
  // In the debug form each opening has an identity of its own (`scopeOpening`): the record first, then the opening
  // with it (#3027).
  const opening =
    generation.marks === null
      ? []
      : [
          scopeOpening(
            instructionSite(generation, index, "opening"),
            generation.table.place(index),
            slot,
          ),
        ];
  return slot === undefined ? opening : [`${slot} = ${scopeCode()};`, ...opening];
}

/**
 * Whether a place lies inside a construct, `2·from < q < 2·to` (`resumeDispatch`), so the region dispatches on `p`.
 */
function insideConstruct(constructs: readonly Construct[], places: readonly number[]): boolean {
  // Disjoint intervals in order: only the predecessor by `low` can contain a place.
  const top = constructs.flatMap((construct) =>
    construct.kind === "run"
      ? []
      : [{ low: beforePlace(construct.from), high: beforePlace(construct.to) }],
  );
  const within = (place: number): boolean => {
    let low = 0;
    let high = top.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (top[middle]!.low < place) low = middle + 1;
      else high = middle;
    }
    return low > 0 && place < top[low - 1]!.high;
  };
  return places.some(within);
}

/**
 * The mark at `position`, by its number among the stops: its position, and its enter path (`ControlHooks.mark` and
 * `ControlHooks.inside`).
 */
function markAt(
  marks: ReadonlyMap<number, number>,
  position: number,
): { readonly position: number; readonly enter: readonly string[] } | null {
  const mark = marks.get(position);
  return mark === undefined ? null : { position, enter: [markEntryCode(mark)] };
}

/**
 * The unit row at `position`, by its index in `debug.units`: its position, and its enter path (`unitEntryCode`), whose
 * continue case the walk writes as a mark's.
 */
function unitAt(
  units: ReadonlyMap<number, number>,
  position: number,
): { readonly position: number; readonly enter: readonly string[] } | null {
  const unit = units.get(position);
  return unit === undefined ? null : { position, enter: [unitEntryCode(unit)] };
}

/** The code of a region, and the places of the cases its instructions wrote (`constructCode`). */
function rootCode(
  generation: Generation,
  constructs: readonly Construct[],
  dispatch: ResumeDispatch,
): { readonly lines: string[]; readonly written: readonly number[] } {
  const { instructions } = generation.plan;
  const { region } = generation;
  const labelled = new Set(
    region.kind === "root"
      ? generation.plan.files[region.file]!.labels.map(({ instruction }) => instruction)
      : [],
  );
  // A variable written while a reference prepared from it is still to be read (the slot root's ruling).
  const unheld = (index: number) => {
    if (generation.held.has(index))
      throw new GenerationRefused(`instruction:${instructions[index]!.kind}:held-root`, index);
  };
  const { lines, written } = constructCode(
    constructs,
    {
      instructions,
      instruction: (index, depth, switched) => {
        unheld(index);
        const boundary = generation.boundaries.get(index);
        // A block may start at the boundary after the instruction (`dueCode`), whose case is the walk's after a default's
        // bind (`Generation.destinations`), and in a sequence that is no switch's, which the boundary then ends. After a
        // call, a return or a file transfer it starts where the driver installs.
        const place = beforePlace(index + 1);
        let due: string[] | null = null;
        if (
          boundary === undefined &&
          blockStartAfter(instructions, index, generation.waits) === "boundary"
        ) {
          if (!switched) generation.ending.add(place);
          due =
            switched && !generation.destinations.has(place) ? resumeCase(generation, place) : [];
        }
        // The visit of a step that runs again at its re-entry stands there, after `case R:` (`reentryCode`).
        const code = [
          ...(reenters(instructions[index]!) ? [] : visitCode(generation, RUN_VISIT, index)),
          ...instructionCode(generation, instructions[index]!, index, depth),
        ];
        if (boundary !== undefined) return [...code, ...released(generation, index - 1, boundary)];
        // In the debug form an event hold stands before the boundary's due question (`eventEdges`).
        if (due === null) return code;
        const held = heldAt(generation, generation.events?.boundaries.get(index));
        return [...code, ...held, ...dueCode(place), ...due];
      },
      omitted: (index) => {
        const instruction = instructions[index]!;
        if (instruction.kind !== "prepareParameterDefault")
          throw new Error(`Instruction ${index} prepares no parameter's default.`);
        return parameterAccess(
          generation,
          instruction.functionId,
          instruction.parameterIndex,
          index,
        ).unset;
      },
      defaultVisit: (index) => defaultVisitCode(generation, index),
      visit: (index, site) => visitCode(generation, site, index),
      opens: (index) => openedCode(generation, index),
      condition: (index, depth) => conditionCode(generation, index, depth),
      ways: (index, value) => wayDue(generation, index, value),
      destinations: generation.destinationPositions,
      destination: (index) =>
        generation.destinations.has(beforePlace(index)) || generation.ending.has(beforePlace(index))
          ? {
              place: generation.positions.of(beforePlace(index)),
              lines: resumeCase(generation, beforePlace(index)),
            }
          : null,
      loop: (index, depth, label) => {
        unheld(index);
        return loopCode(generation, index, depth, label);
      },
      ended: (index, target) => endedCode(generation, index, target),
      label: (index) => {
        if (!labelled.has(index) || region.kind !== "root") return null;
        // A range's start has its region's case (`regionCode`).
        const file = generation.plan.files[region.file]!;
        if (index === file.startInstruction || index === file.entryInstruction) return null;
        return {
          place: generation.positions.of(beforePlace(index)),
          lines: resumeCase(generation, beforePlace(index)),
        };
      },
      mark: (index) =>
        generation.marks === null
          ? null
          : (markAt(generation.marks, generation.positions.mark(index)) ??
            unitAt(generation.units!, generation.positions.mark(index))),
      inside: (index) =>
        generation.marks === null
          ? null
          : markAt(generation.marks, generation.positions.inside(index)),
      flatLabels: generation.marks !== null,
      unadmitted: (refusal) => [unadmittedCall(generation, refusal)],
      dispatch,
    },
    "    ",
  );
  // Align top-sequence cases with frame entry cases.
  return {
    lines: lines.map((line) => (/^ {4}case \d+:$/u.test(line) ? line.slice(2) : line)),
    written,
  };
}

/**
 * The closed set of instructions the stage admits besides the constructs (`constructCode`). Every other instruction,
 * and every other form of these, is refused by its kind's name and the form's detail. An instruction's expression slots
 * are its region's, or its say callback's, shared by every instruction there and written by each expression before it
 * reads them (`checkSlotWrites`): a value that outlives an instruction is in a frame slot.
 */
function instructionCode(
  generation: Generation,
  instruction: Instruction,
  index: number,
  depth: number,
): string[] {
  switch (instruction.kind) {
    // Only a root region's `exit` has an exit row (`resumePlaces`) and an explicit save before it.
    case "exit":
      return [
        ...(generation.region.kind === "root"
          ? [`${frameCode("save", "fr", String(beforePlace(index)), "V()")};`]
          : []),
        `return ${entryCode(generation.pool, "exit", null, generation.table.place(index))};`,
      ];
    case "callFunction":
      return callCode(generation, instruction, index, depth);
    // A callee's entry: a supplied parameter holds its argument in its slot, or its region record's field where a block
    // shares it; an omitted one is unset.
    case "bindSuppliedParameter": {
      const { bound } = parameterAccess(
        generation,
        instruction.functionId,
        instruction.parameterIndex,
        index,
      );
      const declare = `if (${bound}) ${parameterDeclare(generation, instruction, index)}`;
      if (generation.marks === null && !generation.counted) return [declare];
      const access = parameterAccess(
        generation,
        instruction.functionId,
        instruction.parameterIndex,
        index,
      );
      if (generation.counted)
        return [
          declare,
          ...writeCode(generation, index, "undefined", access.read).map(
            (told) => `if (${bound}) ${told}`,
          ),
        ];
      // The supplied parameter's record, from its argument.
      const variable = parameterVariable(
        generation,
        instruction.functionId,
        instruction.parameterIndex,
        index,
      );
      return [
        declare,
        suppliedParameter(
          instructionSite(generation, index, "supplied"),
          generation.pool,
          generation.table.place(index),
          variable.name,
          ownerOf(generation, variable),
          bound,
          access.read,
        ),
      ];
    }
    case "beginFunctionDefaults":
    case "enterFunctionBody":
      return [];
    case "bindDefaultParameter":
      return defaultCode(generation, instruction, index, depth);
    case "returnValue":
      return returnCode(generation, instruction, index, depth);
    case "returnVoid":
      return [RETURN_VOID];
    case "say":
      return sayCode(generation, instruction, index, depth);
    case "wait":
      return waitCode(generation, instruction, index, depth);
    case "startTimer":
      return startTimerCode(generation, instruction, index, depth);
    case "showPermanentButton":
      return buttonCode(generation, instruction, index, depth);
    case "storageWrite":
      return storageWriteCode(generation, instruction, index, depth);
    case "playMedia":
      return mediaCode(generation, instruction, index, depth);
    case "stopAudio":
      return [`${entryCode(generation.pool, "stopAudio", null, generation.table.place(index))};`];
    case "interaction":
      return askCode(generation, instruction, index);
    case "capture":
      return captureCode(generation, instruction, index, depth);
    case "fileStore":
    case "lock":
      return reentryCode(generation, instruction, index, depth);
    case "showCamera": {
      const call = entryCode(
        generation.pool,
        "showCamera",
        { placement: instruction.placement },
        generation.table.place(index),
      );
      const { destinationTemporary } = instruction;
      return destinationTemporary === null
        ? [`${call};`]
        : [
            `${temporarySlot(generation, destinationTemporary, index)} = ${call};`,
            ...resultWrite(generation, destinationTemporary, index),
          ];
    }
    case "hideCamera":
      return [`${entryCode(generation.pool, "hideCamera", null, generation.table.place(index))};`];
    case "prepareInteractionSpeaker": {
      const call = entryCode(
        generation.pool,
        "prepareInteractionSpeaker",
        { speaker: instruction.speaker },
        generation.table.place(index),
      );
      return [`${temporarySlot(generation, instruction.destinationTemporary, index)} = ${call};`];
    }
    case "prepareSayText": {
      const value = fileExpression(generation, instruction.value, index, depth);
      const place = generation.table.place(index, instruction.value.span);
      const call = entryCode(
        generation.pool,
        "prepareSayText",
        { field: instruction.field === true },
        place,
        value.value,
      );
      const stored = [
        `${temporarySlot(generation, instruction.destinationTemporary, index)} = ${call};`,
        ...resultWrite(generation, instruction.destinationTemporary, index),
      ];
      return value.statements.length === 0
        ? stored
        : ["{", ...[...value.statements, ...stored].map((each) => `  ${each}`), "}"];
    }
    case "declareSpeaker":
      return speakerDeclarationCode(generation, instruction, index, depth);
    case "setDefaultSpeaker":
      return [
        `${entryCode(generation.pool, "setDefaultSpeaker", { name: instruction.name }, generation.table.place(index))};`,
      ];
    case "copyPlayerProfile":
      return [
        `${entryCode(generation.pool, "copyPlayerProfile", null, generation.table.place(index))};`,
      ];
    case "prepareSaySpeaker":
      return [
        `${temporarySlot(generation, instruction.destinationTemporary, index)} = ${entryCode(
          generation.pool,
          "prepareSaySpeaker",
          { speaker: instruction.speaker },
          generation.table.place(index),
        )};`,
      ];
    case "prepareSayContextualSpeaker":
      return [
        `${temporarySlot(generation, instruction.destinationTemporary, index)} = ${entryCode(
          generation.pool,
          "prepareSayContextualSpeaker",
          null,
          generation.table.place(index),
          handedSlot(generation, "contextualSpeaker", instruction.speakerTemporary, index),
        )};`,
      ];
    case "declareBinding":
      return declarationCode(generation, instruction, index, depth);
    case "declareGlobal":
      return globalDeclarationCode(generation, instruction, index, depth);
    case "prepareReference":
      return referenceCode(generation, instruction, index, depth);
    // The check of a prepared receiver before its call's arguments run, of the value it leads to then.
    case "validateCallReceiver": {
      const { receiver } = instruction;
      if (receiver.kind !== "preparedReference")
        throw new GenerationRefused("instruction:validateCallReceiver:receiver", index);
      const handle = temporarySlot(generation, receiver.temporaryId, index);
      const place = generation.table.place(index);
      return [
        `${entryCode(generation.pool, "validateReceiver", { method: instruction.method }, place, handle)};`,
      ];
    }
    case "validateAssignmentTarget":
      return targetCode(generation, instruction, index, depth);
    case "assign":
      return instruction.target.kind === "identifier"
        ? assignmentCode(generation, instruction, index, depth)
        : targetCode(generation, instruction, index, depth);
    case "storeTemporary":
      return temporaryCode(generation, instruction, index, depth);
    case "evaluate": {
      const value = fileExpression(generation, instruction.expression, index, depth);
      return value.statements.length === 0
        ? []
        : ["{", ...value.statements.map((line) => `  ${line}`), "}"];
    }
    case "showImage": {
      if (instruction.image === null)
        return [`${entryCode(generation.pool, "hideImage", null, generation.table.place(index))};`];
      const value = fileExpression(generation, instruction.image, index, depth);
      const call = `${entryCode(generation.pool, "showImage", null, generation.table.place(index), value.value)};`;
      return value.statements.length === 0
        ? [call]
        : ["{", ...[...value.statements, call].map((line) => `  ${line}`), "}"];
    }
    // A cleared temporary's slot is unset, as a save requires of a slot whose lifetime ended, a handle's after its
    // release. A handed-off result's destination has no slot named (`frameSlotNames`).
    case "clearTemporary":
    case "clearTemporaries":
      return (
        instruction.kind === "clearTemporary" ? [instruction.temporaryId] : instruction.temporaryIds
      ).flatMap((id) =>
        generation.handles.has(id)
          ? releaseLines(generation, id, index)
          : generation.frameSlots.has(`temporary:${id}`)
            ? [`${temporarySlot(generation, id, index)} = undefined;`]
            : [],
      );
    // Generated code returns what `end` returns; the entry tells a file's closing `end` from a written one by its place.
    case "end":
      return [`return ${entryCode(generation.pool, "end", null, generation.table.place(index))};`];
    // A `goto` of a file hands the driver its destination with no save or clear before it: the driver drops this frame.
    // A file `call` keeps it (`fileCallCode`).
    case "transfer": {
      const { destination } = instruction;
      if (instruction.mode === "call") return fileCallCode(generation, instruction, index, depth);
      const place = generation.table.place(index);
      // A plain or picked destination is the plan's at the place; a computed one is its value, evaluated first.
      if (!("value" in destination))
        return [`return ${entryCode(generation.pool, "gotoFile", null, place)};`];
      const value = fileExpression(generation, destination.value, index, depth);
      const call = `return ${entryCode(generation.pool, "gotoFile", null, place, value.value)};`;
      return value.statements.length === 0
        ? [call]
        : ["{", ...[...value.statements, call].map((line) => `  ${line}`), "}"];
    }
    // A `goto` of a label unsets nothing and ends no loop, though `endedOnWay` gives slots on its way: the driver clears
    // them on `rt.GOTO` (`TransferEntries`' contract), and a jump that fails has not happened.
    case "goto":
      return [
        `return ${entryCode(generation.pool, "gotoLabel", null, generation.table.place(index))};`,
      ];
    // The constructs, which `constructCode` writes around their instructions.
    case "enterScope":
    case "leaveScope":
    case "jump":
    case "jumpIfFalse":
    case "loopStart":
    case "loopControl":
    case "prepareParameterDefault":
      break;
    default:
      instruction satisfies never;
  }
  throw new GenerationRefused(`instruction:${instruction.kind}`, index);
}

/**
 * A `say`: `rt.say` stages the message, runs the text's callback or uses the prepared text it was passed, then a pacing
 * value's callback, and emits it, shown by the speaker it names, the one `prepareSaySpeaker` prepared, or the default
 * one, which the runtime finds by its ID. Whether it stages selectively is decided by `sayStagesSelectively`. A say used
 * as a value writes its message's handle into its destination's slot; a paced one's await follows.
 */
function sayCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "say" }>,
  index: number,
  depth: number,
): string[] {
  const { pacing } = instruction;
  const resume = pacing === "instant" ? [] : awaitOf(generation, index);
  // A presentation is a read of the temporary the plan stores it in, so its evaluation before the text's changes no
  // order; no compilation gives another.
  const { presentation } = instruction;
  if (presentation !== null && presentation.kind !== "temporary")
    throw new GenerationRefused("instruction:say:presentation", index);
  // A prepared text is the slot `prepareSayText` wrote, in place of the callback.
  const { textTemporary } = instruction;
  const text =
    textTemporary === undefined
      ? callbackCode(generation, instruction.value, index, depth)
      : handedSlot(generation, "sayText", textTemporary, index);
  // The operands not given are `undefined`, up to the last one given: the pacing, the presentation, the prepared speaker.
  const operands = [
    typeof pacing === "string" ? "undefined" : callbackCode(generation, pacing, index, depth),
    presentation === null
      ? "undefined"
      : handedSlot(generation, "sayPresentation", presentation.temporaryId, index),
    instruction.speakerTemporary === undefined
      ? "undefined"
      : handedSlot(generation, "saySpeaker", instruction.speakerTemporary, index),
  ];
  while (operands.at(-1) === "undefined") operands.pop();
  const call = entryCode(
    generation.pool,
    "say",
    {
      selective: sayStagesSelectively(instruction),
      ...(pacing === "instant"
        ? { pacing }
        : { pacing: pacing === "smart" ? pacing : "value", resume: startedPlace(index) }),
      skipPolicy: instruction.skipPolicy,
      literal: textTemporary === undefined && instruction.value.kind === "literal",
      text: generation.table.place(index, instruction.value.span),
      speaker: instruction.speaker,
      prepared: instruction.speakerTemporary !== undefined,
      presentation: presentation !== null,
      preparedText: textTemporary !== undefined,
      ...(instruction.destinationTemporary === undefined ? {} : { handle: true as const }),
    },
    generation.table.place(index),
    text,
    ...operands,
  );
  const destination =
    instruction.destinationTemporary === undefined
      ? ""
      : `${temporarySlot(generation, instruction.destinationTemporary, index)} = `;
  return [
    ...`${destination}${call};`.split("\n"),
    ...resultWrite(generation, instruction.destinationTemporary, index),
    ...resume,
  ];
}

/**
 * An ask: `rt.interaction(K, P)` with a static UI, or with a prepared one `rt.interaction(K, P, s, o0, o1, …)`, its
 * speaker's slot, then its operands' slots in the order `numberedPreparedInteraction` numbers `K.prepared`'s fields by;
 * then its await.
 */
function askCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "interaction" }>,
  index: number,
): string[] {
  const resumed = awaitOf(generation, index);
  const { interactionKind, expectedResult, target, destinationTemporary } = instruction;
  if (destinationTemporary !== null) handOff(generation, destinationTemporary, index);
  const resume = startedPlace(index);
  const place = generation.table.place(index);
  let call: string;
  if ("preparedUi" in instruction) {
    const { descriptor: prepared, operands } = numberedPreparedInteraction(instruction.preparedUi);
    const constant = { interactionKind, expectedResult, target, prepared, resume };
    const slots = [
      handedSlot(generation, "interactionSpeaker", instruction.speakerTemporary, index),
      ...operands.map((id) => handedSlot(generation, "interactionPayload", id, index)),
    ];
    call = entryCode(generation.pool, "interaction", constant, place, ...slots);
  } else {
    const { speaker, ui } = instruction;
    const constant = { interactionKind, expectedResult, target, speaker, ui, resume };
    call = entryCode(generation.pool, "interaction", constant, place);
  }
  return [`${call};`, ...resumed];
}

/**
 * A `takePhoto()`: `rt.capture(K, P)`, or with its tags `rt.capture(K, P, tags)` after their operand's lines, `K.tags`
 * the place of their span, where the entry reports tags it refuses (`TSR083`); then its await, and its result handed
 * off as a value ask's.
 */
function captureCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "capture" }>,
  index: number,
  depth: number,
): string[] {
  const resumed = awaitOf(generation, index);
  handOff(generation, instruction.destinationTemporary, index);
  const { tags } = instruction;
  const constant = {
    capture: instruction.capture,
    tags: tags === null ? null : generation.table.place(index, tags.span),
    resume: startedPlace(index),
  };
  const place = generation.table.place(index);
  if (tags === null)
    return [`${entryCode(generation.pool, "capture", constant, place)};`, ...resumed];
  const value = fileExpression(generation, tags, index, depth);
  const call = `${entryCode(generation.pool, "capture", constant, place, value.value)};`;
  return [
    ...(value.statements.length === 0
      ? [call]
      : ["{", ...[...value.statements, call].map((line) => `  ${line}`), "}"]),
    ...resumed,
  ];
}

/**
 * A file conversion or a lock's step, which the driver runs again at `case R:` (`R = 2i + 1`) with each host answer, so
 * no `rt.await` follows it. Its operands are temporaries or literals (`lowerFileStoreTask`, `lowerLockTask`), already
 * evaluated, so every run reads the same values.
 */
function reentryCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "fileStore" | "lock" }>,
  index: number,
  depth: number,
): string[] {
  const resume = startedPlace(index);
  const statements: string[] = [];
  let from = 0;
  // Each operand's code, in the entry's order; one the source leaves out is `undefined`.
  const code = (operand: ExpressionPlan | null): string => {
    if (operand === null) return "undefined";
    const written = fileExpression(generation, operand, index, depth, from);
    statements.push(...written.statements);
    from = Math.max(from, written.slots);
    return written.value;
  };
  const place = generation.table.place(index);
  const constant = { resume };
  const call =
    instruction.kind === "fileStore"
      ? instruction.files === null
        ? entryCode(generation.pool, "fileStore", constant, place, code(instruction.value))
        : entryCode(
            generation.pool,
            "fileStore",
            constant,
            place,
            code(instruction.value),
            code(instruction.files),
          )
      : entryCode(
          generation.pool,
          "lock",
          constant,
          place,
          code(instruction.value),
          code(instruction.password),
          code(instruction.publicKey),
          code(instruction.key),
          code(instruction.timeLock),
          code(instruction.passwordField?.hint ?? null),
        );
  const result = slotName(from);
  generation.expressionSlots = Math.max(generation.expressionSlots, from + 1);
  const destination = temporarySlot(generation, instruction.destinationTemporary, index);
  const taken =
    instruction.defaultTemporary === null
      ? `${destination} = ${result};`
      : `[${destination}, ${temporarySlot(generation, instruction.defaultTemporary, index)}] = ${result};`;
  const entry = [...statements, `${result} = ${call};`];
  const boundary = beforePlace(index + 1);
  return [
    ...resumeCase(generation, resume),
    // Each re-entry visits: the driver enters at `case R:` with each host answer (#3027 step 7).
    ...visitCode(generation, instructionSite(generation, index, "re-entry"), index),
    ...(statements.length === 0 ? entry : ["{", ...entry.map((line) => `  ${line}`), "}"]),
    ...reentryYieldCode(result, resume),
    taken,
    ...resultWrite(generation, instruction.destinationTemporary, index),
    ...resultWrite(generation, instruction.defaultTemporary, index),
    ...released(generation, index, boundary),
  ];
}

/**
 * The release at `boundary` of what instruction `step` handed off: a boundary, or the release alone where the blocks
 * the step held back start after a later instruction (`PlanWaits.takerOfHeldResult`).
 */
function released(generation: Generation, step: number, boundary: ResumePlace): string[] {
  return generation.waits.takerOfHeldResult(step) === null
    ? [...releaseHandoffCode(boundary), ...resumeCase(generation, boundary)]
    : [releaseWithoutBoundaryCode(boundary)];
}

/**
 * A result instruction `index` hands off in `destination`, which has no slot named: its consumer, the next instruction,
 * must be a plain store of it (no check, default or repair), which reads it as `rt.take(R)` (the `temporary` step);
 * after the consumer, at `Q = 2(index + 2)`, the handoff is released (`released`).
 */
function handOff(generation: Generation, destination: number, index: number): void {
  const consumer = generation.plan.instructions[index + 1];
  if (
    !hasRole(consumer, "temporary") ||
    consumer.value.kind !== "temporary" ||
    consumer.value.temporaryId !== destination ||
    consumer.expectBoolean ||
    consumer.defaultTemporary !== undefined ||
    consumer.defaultOf !== undefined ||
    consumer.typeCheck !== undefined ||
    consumer.fallbackCheck !== undefined ||
    consumer.repair !== undefined
  )
    throw new GenerationRefused(
      `instruction:${generation.plan.instructions[index]!.kind}:consumer`,
      index,
    );
  generation.handoffs.set(destination, startedPlace(index));
  generation.boundaries.set(index + 1, beforePlace(index + 2));
}

/**
 * The await of instruction `index`: its resume case `R = 2i + 1` and `awaitCode`, then in the debug form its event hold
 * (`eventEdges`), before any consumer's `rt.take(R)`.
 */
function awaitOf(generation: Generation, index: number): string[] {
  return [
    ...resumeCase(generation, startedPlace(index)),
    ...awaitCode(startedPlace(index)),
    ...heldAt(generation, generation.events?.awaits.get(index)),
  ];
}

/** The hold of event row `row`, recorded as written once, or nothing without one. */
function heldAt(generation: Generation, row: number | undefined): string[] {
  if (row === undefined) return [];
  if (generation.holdsWritten.has(row))
    throw new Error(`The event row ${row} has its hold written twice.`);
  generation.holdsWritten.add(row);
  return [holdCode(row)];
}

/**
 * The only writer of an instruction's or a label's resume case: an instruction returns its lines unwrapped at its own top
 * level (the walk does not check that); the walk writes a label's (`ControlHooks.label`). Its label is the place's
 * position (`Generation.positions`). With dispatch, the case clears `p`: the case labels before each construct around
 * the place leave it set, so it selects every switch on the way down (`constructCode`).
 */
function resumeCase(generation: Generation, place: ResumePlace): string[] {
  const label = `case ${String(generation.positions.of(place))}:`;
  return generation.dispatches ? [label, "p = -1;"] : [label];
}

/** Parameter `parameterIndex` of function `functionId`, in its own region: its frame slot, or its region record's field. */
function parameterAccess(
  generation: Generation,
  functionId: number,
  parameterIndex: number,
  index: number,
): VariableAccess {
  const callee = generation.callees.get(functionId);
  const at = callee?.parameterSlots[parameterIndex];
  if (callee === undefined || at === undefined)
    throw new Error(`Instruction ${index} binds no parameter of an author function.`);
  if (at !== null) return slotAccess(frameSlot(at));
  const { name } = callee.definition.parameters[parameterIndex]!;
  for (const field of generation.records.values())
    if (field.name === name && field.ends === null && !field.inherited) return fieldAccess(field);
  throw new Error(`Instruction ${index} binds parameter '${name}', which no record holds.`);
}

/**
 * A file `call`: for a computed destination `rt.beginCallFile`, the depth check, then its value; then `SAVE(2i)` and
 * `rt.callFile`, for which the driver pushes the destination's fresh root frame, and the case `2(i + 1)` the frame
 * resumes at when an `end` returns to it (`resumeCase`). Nothing is unset before it. No compilation makes one last in
 * its construct: a scope or loop ends in its closing instruction, a root, a function or a handler in its epilogue.
 */
function fileCallCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "transfer" }>,
  index: number,
  depth: number,
): string[] {
  const place = generation.table.place(index);
  const save = `${frameCode("save", "fr", String(beforePlace(index)), "V()")};`;
  const resume = resumeCase(generation, beforePlace(index + 1));
  const { destination } = instruction;
  if (!("value" in destination))
    return [save, `return ${entryCode(generation.pool, "callFile", null, place)};`, ...resume];
  const begin = `${entryCode(generation.pool, "beginCallFile", null, place)};`;
  const value = fileExpression(generation, destination.value, index, depth);
  const call = `return ${entryCode(generation.pool, "callFile", null, place, value.value)};`;
  return [
    "{",
    ...[begin, ...value.statements, save, call].map((line) => `  ${line}`),
    "}",
    ...resume,
  ];
}

/** An author call's arguments by the number of their parameter among the callee's. */
interface CallArguments {
  /** In the order the call writes and evaluates them. */
  readonly written: readonly number[];
  /**
   * Each argument by its number in `written`, in the parameters' order, in which `rt.call` takes them; `null` where that
   * is the order they are written in.
   */
  readonly order: readonly number[] | null;
  /** The parameters in their own order. */
  readonly supplied: readonly number[];
}

function callArguments(
  { arguments: given }: Extract<Instruction, { kind: "callFunction" }>,
  parameterAt: ReadonlyMap<string, number> | undefined,
): CallArguments {
  const written = given.map(({ parameterName }) => {
    const at = parameterAt?.get(parameterName);
    if (at === undefined)
      throw new Error(`A call gives '${parameterName}', no parameter of its callee.`);
    return at;
  });
  if (written.every((at, nth) => nth === 0 || written[nth - 1]! < at))
    return { written, order: null, supplied: written };
  const order = [...written.keys()].sort((left, right) => written[left]! - written[right]!);
  return { written, order, supplied: order.map((nth) => written[nth]!) };
}

/**
 * An author call: its arguments in written order, each but a literal held in its slot, copied but for a value of its
 * own, then each argument's check; then `SAVE(2i)`, `rt.call` with the supplied arguments in parameter order, and the
 * case `2(i + 1)` the caller resumes at (`resumeCase`). Lowering writes no call last in its construct: its statement's
 * instruction, which reads its value, follows it (#3429).
 */
function callCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "callFunction" }>,
  index: number,
  depth: number,
): string[] {
  const resume = resumeCase(generation, beforePlace(index + 1));
  const { written, order } = generation.calls.get(index)!;
  // Each argument's lines are one part, flattened once: a wide operand overflows `push`'s spread arguments. Each
  // argument stays in its slot while the next is walked in the slots after it.
  const parts: (readonly string[])[] = [];
  const values: string[] = [];
  let from = 0;
  // Each source argument under a collector of its own, parked for the driver once copied.
  const traced = generation.marks !== null;
  // No place in the release form, whose table registers places on demand (`ProgramTable.place`).
  const callPlace = traced ? generation.table.place(index) : -1;
  for (const [ordinal, argument] of instruction.arguments.entries()) {
    const code = fileExpression(generation, argument.value, index, depth, from);
    const copied = !owned(argument.value, code.literal);
    parts.push(
      traced ? [argumentOpen(instructionSite(generation, index, "argument"), callPlace)] : [],
      code.statements,
      copied ? [`${code.value} = ${copyCode(code.value)};`] : [],
      traced
        ? [
            argumentPark(
              instructionSite(generation, index, "argument"),
              callPlace,
              ordinal,
              written[ordinal]!,
            ),
          ]
        : [],
    );
    from = Math.max(from, code.slots);
    values.push(code.value);
  }
  for (const [n, argument] of instruction.arguments.entries())
    if (argument.typeCheck !== undefined)
      parts.push([
        typeCheckCode(
          generation,
          argument.typeCheck,
          generation.table.place(index, argument.value.span),
          values[n]!,
        ),
      ]);
  const lines = parts.flat();
  const args = order === null ? values : order.map((nth) => values[nth]!);
  const call = [
    `${frameCode("save", "fr", String(beforePlace(index)), "V()")};`,
    `return ${frameCode("call", String(generation.table.place(index)), `[${args.join(", ")}]`)};`,
  ];
  return [
    ...(lines.length === 0 ? call : ["{", ...[...lines, ...call].map((line) => `  ${line}`), "}"]),
    ...resume,
  ];
}

/**
 * A parameter's binding: `TSR001` when the session's globals hold its name (a host value under it),
 * `declareParameter`.
 */
function parameterDeclare(
  generation: Generation,
  instruction: { readonly functionId: number; readonly parameterIndex: number },
  index: number,
): string {
  const parameter = generation.callees.get(instruction.functionId)?.definition.parameters[
    instruction.parameterIndex
  ];
  if (parameter === undefined)
    throw new Error(`Instruction ${index} binds no parameter of an author function.`);
  const { name } = parameter;
  return `${entryCode(generation.pool, "declareParameter", { name }, generation.table.place(index))};`;
}

/**
 * A parameter's default, run only when it was left out: its value, its check, its binding's check, and its slot set as
 * any store is.
 */
function defaultCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "bindDefaultParameter" }>,
  index: number,
  depth: number,
): string[] {
  const parameter = parameterAccess(
    generation,
    instruction.functionId,
    instruction.parameterIndex,
    index,
  );
  const value = fileExpression(generation, instruction.value, index, depth);
  const check =
    instruction.typeCheck === undefined
      ? []
      : [
          typeCheckCode(
            generation,
            instruction.typeCheck,
            generation.table.place(index, instruction.value.span),
            value.value,
          ),
        ];
  const stored = owned(instruction.value, value.literal) ? value.value : copyCode(value.value);
  return [
    "{",
    ...[
      ...value.statements,
      ...check,
      parameterDeclare(generation, instruction, index),
      ...writeCode(generation, index, "undefined", value.value),
      parameter.store(stored),
      // The defaulted parameter's record.
      ...(generation.marks === null
        ? []
        : [
            tracedWrite(
              instructionSite(generation, index, "bind"),
              generation.pool,
              generation.table.place(index),
              "parameter",
              parameterVariable(
                generation,
                instruction.functionId,
                instruction.parameterIndex,
                index,
              ).name,
              ownerOf(
                generation,
                parameterVariable(
                  generation,
                  instruction.functionId,
                  instruction.parameterIndex,
                  index,
                ),
              ),
              parameter.read,
            ),
          ]),
    ].map((line) => `  ${line}`),
    "}",
  ];
}

/** The variable of a function's parameter, as `planNames` declares it at instruction `index`. */
function parameterVariable(
  generation: Generation,
  functionId: number,
  parameterIndex: number,
  index: number,
): Variable {
  const { name } = generation.callees.get(functionId)!.definition.parameters[parameterIndex]!;
  const declared = generation.names.declaredAt(index).find((each) => each.name === name);
  if (declared === undefined)
    throw new Error(`Instruction ${index} declares no parameter '${name}'.`);
  return declared;
}

/** A function's `return` of a value: its value and check; the driver copies it into the caller's destination. */
function returnCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "returnValue" }>,
  index: number,
  depth: number,
): string[] {
  const value = fileExpression(generation, instruction.value, index, depth);
  const check =
    instruction.typeCheck === undefined
      ? []
      : [
          typeCheckCode(
            generation,
            instruction.typeCheck,
            generation.table.place(index, instruction.value.span),
            value.value,
          ),
        ];
  return [
    "{",
    ...[...value.statements, ...check, `return ${value.value};`].map((line) => `  ${line}`),
    "}",
  ];
}

/**
 * A `save` or `delete`, in this order: its value (none for `delete`), held in its slot and copied when its key may
 * change a value in place, unless nothing else holds it; then its key,
 * the write at the instruction's place, and its await, where a write to persistent storage waits for the host. A value
 * or key of the plan kind `literal` (a string, a number, a boolean or `null`) is written inline, in no slot.
 */
function storageWriteCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "storageWrite" }>,
  index: number,
  depth: number,
): string[] {
  const resumed = awaitOf(generation, index);
  const { key, value } = instruction;
  const constant = {
    key: generation.table.place(index, key.span),
    value: value === null ? null : generation.table.place(index, value.span),
    resume: startedPlace(index),
  };
  // Lines are joined by array literals, not `push`, whose spread arguments a wide operand would overflow.
  let lines: readonly string[] = [];
  let stored = "null";
  let from = 0;
  if (value !== null) {
    const code = fileExpression(generation, value, index, depth);
    lines = code.statements;
    stored = code.value;
    if (!code.literal) {
      // The value stays in its slot while the key is walked in the slots after the value's.
      if (mayChangeValue(key) && !owned(value, false))
        lines = [...lines, `${stored} = ${copyCode(stored)};`];
      from = code.slots;
    }
  }
  const keyCode = fileExpression(generation, key, index, depth, from);
  const place = generation.table.place(index);
  const call = entryCode(generation.pool, "storageWrite", constant, place, stored, keyCode.value);
  lines = [...lines, ...keyCode.statements, `${call};`];
  return [
    ...(lines.length === 1 ? lines : ["{", ...lines.map((line) => `  ${line}`), "}"]),
    ...resumed,
  ];
}

/**
 * A play of audio or video, in this order: each operand the plan writes, `null` for an omitted one, then each cue's
 * position in block order, each held in its slot while the next is walked; then `playMedia` with the positions and one
 * record per name its blocks share, the handle into the destination's slot, and its await. A `literal` operand (a
 * string, a number, a boolean or `null`) is written inline, in no slot.
 */
function mediaCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "playMedia" }>,
  index: number,
  depth: number,
): string[] {
  const resumed = awaitOf(generation, index);
  const { file, repeat, startAt, endAt, volume } = instruction;
  const place = (expression: ExpressionPlan | null) =>
    expression === null ? null : generation.table.place(index, expression.span);
  const constant = {
    media: instruction.media,
    async: instruction.async,
    resume: startedPlace(index),
    file: place(file)!,
    repeat:
      repeat.kind === "times"
        ? { kind: "times" as const, count: place(repeat.count)! }
        : repeat.kind === "value"
          ? { kind: "value" as const, value: place(repeat.value)! }
          : repeat,
    startAt: place(startAt),
    endAt: place(endAt),
    volume: place(volume),
    cues: instruction.cues.map((cue) => ({
      kind: cue.kind,
      functionId: cue.functionId,
      offset: place(cue.offset)!,
    })),
    finish: instruction.finishFunctionId,
  };
  const repeated =
    repeat.kind === "times" ? repeat.count : repeat.kind === "value" ? repeat.value : null;
  // Each operand's lines are one part, flattened once: a wide operand overflows `push`'s spread arguments.
  const parts: (readonly string[])[] = [];
  const values: string[] = [];
  let from = 0;
  const operands = [
    file,
    repeated,
    startAt,
    endAt,
    volume,
    ...instruction.cues.map((cue) => cue.offset),
  ];
  for (const operand of operands) {
    if (operand === null) {
      values.push("null");
      continue;
    }
    const code = fileExpression(generation, operand, index, depth, from);
    parts.push(code.statements);
    values.push(code.value);
    from = Math.max(from, code.slots);
  }
  const call = entryCode(
    generation.pool,
    "playMedia",
    constant,
    generation.table.place(index),
    values[0]!,
    values[1]!,
    values[2]!,
    values[3]!,
    values[4]!,
    `[${values.slice(5).join(", ")}]`,
    capturesCode(generation, instruction, index),
  );
  const handle =
    instruction.destinationTemporary === null
      ? ""
      : `${temporarySlot(generation, instruction.destinationTemporary, index)} = `;
  const lines = [
    ...parts.flat(),
    `${handle}${call};`,
    ...resultWrite(generation, instruction.destinationTemporary, index),
  ];
  return [
    ...(lines.length === 1 ? lines : ["{", ...lines.map((line) => `  ${line}`), "}"]),
    ...resumed,
  ];
}

/**
 * A `wait` or a blocking `timer`: the duration, then a timer's display and label, each checked where it is an
 * expression, then the request and its await. Each operand's walk starts at expression slot 0, so an earlier operand's
 * value is held in a slot above every later walk's.
 */
function waitCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "wait" }>,
  index: number,
  depth: number,
): string[] {
  const resume = awaitOf(generation, index);
  const constant = {
    unit: instruction.unit,
    duration: generation.table.place(index, instruction.duration.span),
    resume: startedPlace(index),
  };
  const place = generation.table.place(index);
  if (instruction.command === "wait") {
    const duration = fileExpression(generation, instruction.duration, index, depth);
    return [
      ...duration.statements,
      `${entryCode(generation.pool, "wait", constant, place, duration.value)};`,
      ...resume,
    ];
  }
  const { lines, values } = timerOperands(generation, instruction, index, depth);
  const call = entryCode(generation.pool, "timer", constant, place, ...values);
  return [...lines, `${call};`, ...resume];
}

/**
 * A timer's duration, display and label, evaluated in that order; a display or label that is an expression is checked
 * as it is evaluated, the duration by the entry that takes all three (`rt.timer`, `rt.startTimer`). Each operand's walk
 * starts at expression slot 0, so an earlier operand's value is held in a slot above every later walk's.
 */
function timerOperands(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "wait" | "startTimer" }>,
  index: number,
  depth: number,
): { readonly lines: string[]; readonly values: [string, string, string] } {
  const { display, label } = instruction;
  const walk = (expression: ExpressionPlan) => fileExpression(generation, expression, index, depth);
  const duration = walk(instruction.duration);
  const shown = typeof display === "string" ? null : walk(display);
  const named = label === null ? null : walk(label);
  const lines = [...duration.statements];
  const append = (statements: readonly string[]): void => {
    for (const line of statements) lines.push(line);
  };
  // The duration's slot is above both later walks', the checked display's above the label's and apart from it.
  const later = Math.max(shown?.slots ?? 0, named?.slots ?? 0);
  const held = (at: number, value: string): string => {
    generation.expressionSlots = Math.max(generation.expressionSlots, at + 1);
    lines.push(`${slotName(at)} = ${value};`);
    return slotName(at);
  };
  const durationValue =
    shown === null && named === null ? duration.value : held(later, duration.value);
  // Only a static display is written as JSON; an expression's code is its walk's.
  let displayValue = shown === null ? JSON.stringify(display) : "";
  if (shown !== null && typeof display !== "string") {
    append(shown.statements);
    const check = entryCode(
      generation.pool,
      "timerDisplay",
      null,
      generation.table.place(index, display.span),
      shown.value,
    );
    displayValue = held(Math.max(later + 1, named?.slots ?? 0), check);
  }
  let labelValue = "null";
  if (named !== null && label !== null) {
    append(named.statements);
    labelValue = entryCode(
      generation.pool,
      "timerLabel",
      null,
      generation.table.place(index, label.span),
      named.value,
    );
  }
  return { lines, values: [durationValue, displayValue, labelValue] };
}

/**
 * `timer async`: its operands as a blocking timer's (`timerOperands`), then `rt.startTimer` with one record per name of
 * its `captures`, its handle into the destination's slot when the timer is a value.
 */
function startTimerCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "startTimer" }>,
  index: number,
  depth: number,
): string[] {
  const constant = {
    unit: instruction.unit,
    duration: generation.table.place(index, instruction.duration.span),
    repeat: instruction.repeat,
    persist: instruction.persist,
    block: instruction.handlerFunctionId,
  };
  const { lines, values } = timerOperands(generation, instruction, index, depth);
  const call = entryCode(
    generation.pool,
    "startTimer",
    constant,
    generation.table.place(index),
    ...values,
    capturesCode(generation, instruction, index),
  );
  return [
    ...lines,
    `${handleInto(generation, instruction.destinationTemporary, index)}${call};`,
    ...resultWrite(generation, instruction.destinationTemporary, index),
  ];
}

/**
 * `showPermanentButton`: its text, then its `background`, `undefined` without one, then `rt.showPermanentButton` with one
 * record per name of its `captures`, its handle into the destination's slot when the button is a value.
 */
function buttonCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "showPermanentButton" }>,
  index: number,
  depth: number,
): string[] {
  const text = fileExpression(generation, instruction.text, index, depth);
  const background =
    instruction.background === null
      ? null
      : fileExpression(generation, instruction.background, index, depth, text.slots);
  const call = entryCode(
    generation.pool,
    "showPermanentButton",
    { persist: instruction.persist, block: instruction.handlerFunctionId },
    generation.table.place(index),
    text.value,
    background?.value ?? "undefined",
    capturesCode(generation, instruction, index),
  );
  const lines = [
    ...text.statements,
    ...(background?.statements ?? []),
    `${handleInto(generation, instruction.destinationTemporary, index)}${call};`,
    ...resultWrite(generation, instruction.destinationTemporary, index),
  ];
  return lines.length === 1 ? lines : ["{", ...lines.map((line) => `  ${line}`), "}"];
}

/** `<slot> = ` for a destination temporary, or nothing. */
function handleInto(generation: Generation, destination: number | null, index: number): string {
  return destination === null ? "" : `${temporarySlot(generation, destination, index)} = `;
}

/**
 * The records a timer's, button's or play's blocks share, `[c0, …]`: for each name of `captures`, the record of the
 * variable it names where the instruction stands, the frame's own or one its block shares.
 */
function capturesCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "startTimer" | "showPermanentButton" | "playMedia" }>,
  index: number,
): string {
  const reads = generation.names.readsAt(index);
  const records = instruction.captures.map((name) => {
    const target = reads.get(name);
    const field =
      target?.kind === "variable" ? generation.records.get(target.variable.id) : undefined;
    if (field === undefined)
      throw new Error(
        `Instruction ${index} shares '${name}', which no record of its region holds.`,
      );
    return field.record;
  });
  return `[${records.join(", ")}]`;
}

/**
 * The callback that evaluates `value` for an entry that calls it: a function of its own, so it declares its own
 * expression slots. No line of generated code holds a line break of its own, so a call that holds one splits into its
 * lines.
 */
function callbackCode(
  generation: Generation,
  value: ExpressionPlan,
  index: number,
  depth: number,
): string {
  const code = expressionCode(value, expressionContext(generation, index, depth));
  return [
    "() => {",
    ...[...slotDeclarations(code.slots), ...code.statements].map((line) => `  ${line}`),
    `  return ${code.value};`,
    "}",
  ].join("\n");
}

/**
 * A speaker's declaration: `rt.declareSpeaker` stages the state, declares the speaker and calls one callback per
 * property, in the plan's order, each evaluating its start value at the property's place. A declaration of another
 * file than `main.tease` runs at the startup, in `main.tease`'s root region, at its own file's place.
 */
function speakerDeclarationCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "declareSpeaker" }>,
  index: number,
  depth: number,
): string[] {
  const callbacks = instruction.properties.map((property) =>
    callbackCode(generation, property.value, index, depth),
  );
  const call = entryCode(
    generation.pool,
    "declareSpeaker",
    {
      name: instruction.name,
      properties: instruction.properties.map((property) => ({
        name: property.name,
        place: generation.table.place(index, property.span),
      })),
    },
    generation.table.place(index),
    `[${callbacks.join(", ")}]`,
  );
  return `${call};`.split("\n");
}

/** What each declaration of the start declares. */
const DECLARES: Readonly<Record<DeclarationKind, "speaker" | "global">> = {
  declareSpeaker: "speaker",
  declareGlobal: "global",
};

function declaredSpeakers(plan: InstructionPlan): ReadonlySet<string> {
  return new Set(
    startupDeclarations(plan.instructions).flatMap(({ kind, name }) =>
      DECLARES[kind] === "speaker" ? name : [],
    ),
  );
}

/** `Generation.handles`: every `prepareReference`'s temporary. */
function referenceHandles(
  plan: InstructionPlan,
  speakers: ReadonlySet<string>,
): ReadonlyMap<number, Handle> {
  const prepared = plan.instructions.flatMap((instruction, index) =>
    hasRole(instruction, "reference") ? [[instruction, index] as const] : [],
  );
  if (prepared.length === 0) return new Map();
  const { preparedReferenceTemporaries: keepsRoot, currentValueTemporaries } =
    continuationAnalysis(plan);
  return new Map(
    prepared.map(([{ expression, destinationTemporary }, at]) => [
      destinationTemporary,
      {
        keepsRoot: keepsRoot.get(destinationTemporary) === true,
        speaker: expression.kind === "identifier" && speakers.has(expression.name),
        currentValue: currentValueTemporaries.has(destinationTemporary),
        at,
        name: expression.kind === "identifier" ? expression.name : null,
      },
    ]),
  );
}

const RUN_VISIT: TraceSite = { of: "construct", kind: "run", variant: "instruction" };

/** The release of the handle in temporary `id`, where the plan clears it, and the unset of its slot. */
function releaseLines(generation: Generation, id: number, index: number): string[] {
  const slot = temporarySlot(generation, id, index);
  // Its slot is empty where the plan clears it again (a loop's head, each round and after the loop) or where an `and`,
  // `or` or `otherwise` skipped its preparation; there is nothing to release then.
  return [`if (${slot} !== undefined) ${releaseCode(slot)};`, `${slot} = undefined;`];
}

/**
 * The condition of instruction `index`, a `jumpIfFalse` or a `while`'s `loopStart`: its statements, then the check
 * that it is true or false (`TSR026` at the condition, which it names as a condition does), and the value it leaves.
 */
function conditionCode(
  generation: Generation,
  index: number,
  depth: number,
): { readonly statements: readonly string[]; readonly value: string } {
  const instruction = generation.plan.instructions[index]!;
  let condition: ExpressionPlan;
  if (instruction.kind === "jumpIfFalse") condition = instruction.condition;
  else if (instruction.kind === "loopStart") condition = instruction.expression;
  else throw new Error(`Instruction ${index} has no condition.`);
  const code = fileExpression(generation, condition, index, depth);
  const check = booleanCheck(
    generation.pool,
    "condition",
    generation.labels.condition(condition),
    generation.table.place(index, condition.span),
    code.value,
  );
  const site = instructionSite(
    generation,
    index,
    instruction.kind === "loopStart" ? "while test" : "test",
  );
  return {
    statements: [
      ...visitCode(generation, site, index),
      ...code.statements,
      check,
      ...wayCode(generation, site, index, code.value),
    ],
    value: code.value,
  };
}

/**
 * A `repeat` or `for` loop's `loopStart` at `index`, labelled `label`: its expression evaluated once, then checked by
 * its entry at the expression's place, where its faults stand, before the loop's state is installed; and each
 * round's update, both before the body, then, where the expression may make a block due, its due code at the place
 * the round leads to (`wayPlaces`): past the loop, its state ended, or in the round taken.
 */
function loopCode(
  generation: Generation,
  index: number,
  depth: number,
  label: string,
): { readonly entry: readonly string[]; readonly round: readonly string[] } {
  const instruction = generation.plan.instructions[index]!;
  if (instruction.kind !== "loopStart") throw new Error(`Instruction ${index} starts no loop.`);
  if (instruction.loopKind === "while")
    throw new Error(`Instruction ${index} is a while's loopStart.`);
  const { expression, loopId } = instruction;
  // The way out when no round is left, which ends the loop's state.
  const ended = endedCode(generation, index, instruction.target);
  // A due check follows each `loopStart`; only the first round's evaluates the expression, which may make one due.
  const ways =
    blockStartAfter(generation.plan.instructions, index, generation.waits) === "way"
      ? wayPlaces(instruction, index)
      : null;
  const whenTrue = ways === null ? [] : dueCode(ways[0]);
  const whenFalse = ways === null ? [] : dueCode(ways[1]);
  const state = (part: string): string => {
    const slot = generation.frameSlots.get(`loop:${loopId}:${part}`);
    if (slot === undefined) throw new Error(`regionSlots lists no ${part} for loop ${loopId}.`);
    return slot;
  };
  const code = fileExpression(generation, expression, index, depth);
  const place = generation.table.place(index, expression.span);
  const subject = planLabel(expression, generation.plan);
  // The loop's entry visits its `loopStart`; each round asks to visit it again (`t.round`).
  const traced = generation.marks !== null;
  const visitPlace = traced ? generation.table.place(index) : -1;
  const evaluation = [
    ...visitCode(generation, instructionSite(generation, index, "entry"), index),
    ...code.statements,
  ];
  if (instruction.loopKind === "repeat") {
    const remaining = state("remaining");
    const over = `${remaining} === 0`;
    return {
      entry: [
        ...evaluation,
        `${remaining} = ${entryCode(generation.pool, "repeatCount", { label: subject }, place, code.value)};`,
      ],
      round: [
        ...roundCode(generation, index, over),
        ...exitCode(over, label, [...ended, ...whenFalse]),
        `${remaining} -= 1;`,
        ...openedCode(generation, index),
        ...whenTrue,
      ],
    };
  }
  const { variable, valueVariable } = instruction;
  const access = (name: string): VariableAccess => {
    const declared = generation.names.declaredAt(index).find((each) => each.name === name);
    if (declared === undefined) throw new Error(`Loop ${loopId} declares no ${name}.`);
    return variableAccess(generation, declared.id, index);
  };
  const bound = (name: string): string => access(name).read;
  const bind = (name: string, value: string): string => access(name).store(value);
  const source = state("source");
  const position = state("position");
  const over = `${position} >= ${source}.length`;
  const facts = { label: subject, variable, valueVariable: valueVariable ?? null };
  const names = [variable, ...(valueVariable === undefined ? [] : [valueVariable])];
  const loopValues: string[] = traced
    ? names.map((name) => {
        const declared = generation.names.declaredAt(index).find((each) => each.name === name)!;
        return tracedLoopValue(
          instructionSite(generation, index, "bind"),
          generation.pool,
          visitPlace,
          name,
          ownerOf(generation, declared),
          bound(name),
          source,
          position,
        );
      })
    : names.flatMap((name, nth) => writeCode(generation, index, "undefined", bound(name), nth));
  return {
    entry: [
      ...evaluation,
      `${source} = ${entryCode(generation.pool, "forSource", facts, place, code.value)};`,
      `${position} = 0;`,
    ],
    // Each bind's loop value, key then value, read back from its variable, before the round clears its cells.
    round: [
      ...roundCode(generation, index, over),
      ...exitCode(over, label, [...ended, ...whenFalse]),
      ...openedCode(generation, index),
      // Once bound, the round's cells are set to `null`, so the source references no value a round took. A single
      // variable's number keeps its cell: it references nothing, and one `null` in a list of non-integer numbers makes
      // V8 box the whole array. A key and value pair's cells are always set.
      ...(valueVariable === undefined
        ? [
            bind(
              variable,
              `${source}.items === null ? ${source}.start + ${position} : ${source}.items[${position} - ${source}.base]`,
            ),
            ...loopValues,
            `if (typeof ${bound(variable)} !== "number") ${source}.items[${position} - ${source}.base] = null;`,
          ]
        : [
            bind(variable, `${source}.items[2 * (${position} - ${source}.base)]`),
            bind(valueVariable, `${source}.items[2 * (${position} - ${source}.base) + 1]`),
            ...loopValues,
            `${source}.items[2 * (${position} - ${source}.base)] = null;`,
            `${source}.items[2 * (${position} - ${source}.base) + 1] = null;`,
          ]),
      `${position} += 1;`,
      ...whenTrue,
    ],
  };
}

/**
 * The call that stands for the instruction whose form `refusal` names (`control.ts`'s hooks), under `unadmitted:
 * "stop"` (`unadmittedStatement`). Any other exception, or any refusal without the option, is thrown again.
 */
function unadmittedCall(generation: Generation, refusal: unknown): string {
  if (!generation.stop || !(refusal instanceof GenerationRefused)) throw refusal;
  return unadmittedStatement(generation, refusal);
}

/** `rt.unadmitted(K, P);`: `K` the form and instruction `refusal` names, `P` that instruction's place. */
function unadmittedStatement(generation: Generation, refusal: GenerationRefused): string {
  const constant = { form: refusal.form, instruction: refusal.instruction };
  return `${unadmittedCode(generation.pool, constant, generation.table.place(refusal.instruction))};`;
}

/** `K[n]` for `value`, a JSON-safe constant, added to `constants` unless an equal one is there. */
function constantCode(constants: Map<string, number>, value: unknown): string {
  const text = writeJson(value);
  let index = constants.get(text);
  if (index === undefined) {
    index = constants.size;
    constants.set(text, index);
  }
  return `K[${index}]`;
}

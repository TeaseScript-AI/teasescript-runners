import { compiledStatements, isCompiledPlan } from "../../compiler.js";
import { continuationAnalysis } from "../../plan/continuation-analysis.js";
import { callFixedReferences } from "../../plan/held-roots.js";
import { beforePlace, type ResumePlace } from "../../plan/instruction-places.js";
import type { TableFacts } from "../../plan/program-facts.js";
import {
  type DeclarationKind,
  type InstructionPlan,
  startupDeclarations,
} from "../../plan/model.js";
import type { RegionSlot } from "../../plan/slot-order.js";
import { speakerTemporaries } from "../../plan/speaker-temporaries.js";
import { type Construct, planStructure } from "../../plan/structure.js";
import { slotLifetimes } from "../../plan/variable-initialization.js";
// The plan's digest, as Debug's source sidecar binds to it.
import { validatedPlanSha256 } from "../../plan/plan-hash.js";
import { functionRanges, type RegionRange, rootRanges } from "./structure-depth.js";
import { OperandLabels } from "./expressions.js";
import { writeJson } from "./json.js";
import type { GeneratedProgram } from "./model.js";
import { hostResult } from "../../plan/held-results.js";
import { hasRole } from "../../plan/instruction-roles.js";
import { type PlaceRegistry, ProgramTable } from "./places.js";
import { type GivenNumbers, holdTable } from "./held-table.js";
import { programModule } from "./program-module.js";
import { fixedValuesCode } from "./fixed-values.js";
import { regionCode } from "./region.js";
import { PLACES, POSITIONS, resumeDispatch } from "./resume-dispatch.js";
import { GenerationRefused, UncompiledPlan } from "./refusal.js";
import { debugPositions, debugStops, type DebugStops } from "./debug-stops.js";
import { statementMarks } from "./statement-marks.js";
import { eventEdges } from "./event-edges.js";
import { blockStartAfter, type PlanRegion, wayPlaces } from "../../plan/resume-rows.js";
import type { PlanWaits } from "../../plan/waits.js";
import { type PlanAnalyses, planAnalyses } from "../../plan/plan-analyses.js";
import { methodReceivers } from "../../plan/write-program-facts.js";
import type { Generation, SharedField, Handle, CallArguments } from "./generation-state.js";
import { frameSlot } from "./instructions/instruction-parts.js";
import { rootCode } from "./region-walk.js";
import { callArguments } from "./instructions/calls.js";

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
  const fixed = fixedValuesCode(plan, shared.pool, programTable);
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
      fixed,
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
      fixedPlaces: programTable.fixedPlaces,
      callees: shared.callees,
      calls: shared.calls,
      debug: stops === null ? null : { stops, events: shared.events! },
    },
    constants,
    places,
    facts: table.facts,
  };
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

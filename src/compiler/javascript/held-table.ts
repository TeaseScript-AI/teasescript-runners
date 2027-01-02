import type { DebugRows, GeneratedTable } from "../../plan/generated-table.js";
import { lastingIdOf } from "../../lasting-id.js";
import { decrypts } from "../../lock-rules.js";
import { storedLoad, temporaryRead } from "../../plan/expression-children.js";
import { rangedDuration, timerDraws } from "../../plan/instruction-draws.js";
import {
  storeTarget,
  transferDestination,
  type ValueStore,
  valueStore,
} from "../../plan/instruction-expressions.js";
import { beforePlace, startedPlace } from "../../plan/instruction-places.js";
import { callsFunction } from "../../plan/instruction-roles.js";
import {
  type ExpressionPlan,
  type Instruction,
  mainSourceSpan,
  type PlanSourceLocation,
  startupDeclarations,
} from "../../plan/model.js";
import type { Variable } from "../../plan/names.js";
import type { PlanAnalyses } from "../../plan/plan-analyses.js";
import type { ProgramCall, ProgramFacts, ProgramSite, SiteOf } from "../../plan/program-facts.js";
import { readGeneratedTable } from "../../plan/read-program-facts.js";
import type { PlanRegion } from "../../plan/resume-rows.js";
import { sayStagesSelectively } from "../../plan/say-staging.js";
import type { RegionSlot } from "../../plan/slot-order.js";
import type { RegionSlotFacts, VariableSlot } from "../../plan/table-slots.js";
import type { DebugStops } from "./debug-stops.js";
import type { EventEdges } from "./event-edges.js";
import type { Generation } from "./generation-state.js";
import { type PlaceRegistry, sameSpan } from "./places.js";
import { POSITIONS } from "./resume-dispatch.js";
import type { StatementMark } from "./statement-marks.js";

/** The numbers the generator itself gave while it wrote the module, which no analysis of the plan has. */
export interface GivenNumbers {
  readonly places: Pick<PlaceRegistry, "idOf" | "holds" | "count">;
  readonly fixedPlaces: Pick<PlaceRegistry, "list">;
  /** Each author function's parameters' slots, and each call's arguments, as the module has them. */
  readonly callees: ReadonlyMap<number, { readonly parameterSlots: readonly (number | null)[] }>;
  readonly calls: Generation["calls"];
  /** The debug form's; else `null`. */
  readonly debug: { readonly stops: DebugStops; readonly events: EventEdges } | null;
}

/**
 * Throws, a defect of the table's writer, where `table`, read back as a play reads it, says something else than the
 * plan's analyses and the numbers given in the generation (README, "The table is read back").
 */
export function holdTable(
  table: GeneratedTable,
  analyses: PlanAnalyses,
  given: GivenNumbers,
): void {
  const { debug } = given;
  const {
    facts: { places, ...facts },
    debug: rows,
    fixed,
  } = readBack(table);
  const at = difference(facts, planFacts(analyses, given), new Map());
  if (at !== null) fault(`facts${at}`);
  holdPlaces(places, analyses, given.places);
  const values = analyses.flow.plan.fixed;
  const written = given.fixedPlaces
    .list()
    .map(({ instruction: value, span }) => ({ file: values[value]!.file, span }));
  const wrong = difference(fixed, written, new Map());
  if (wrong !== null) fault(`fixed${wrong}`);
  if (rows === null || debug === null) {
    if (rows !== debug) fault("debug");
  } else holdStops(rows, debug.stops, debug.events);
}

function readBack(table: GeneratedTable): ReturnType<typeof readGeneratedTable> {
  try {
    return readGeneratedTable(table);
  } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause;
    throw new Error(`The compiler wrote a wrong table. ${cause.message}`, { cause });
  }
}

function fault(row: string): never {
  throw new Error(
    `The compiler wrote a wrong table. A play would find something else at its ${row} than the module means.`,
  );
}

/** Each place is the one its number was given for, and leads into that instruction's file. */
function holdPlaces(
  found: ProgramFacts["places"],
  { flow }: PlanAnalyses,
  given: GivenNumbers["places"],
): void {
  found.forEach((place, row) => {
    if (!given.holds(row, place) || place.file !== flow.fileOf(place.instruction))
      fault(`facts.places[${row}]`);
  });
  if (found.length !== given.count) fault(`facts.places[${found.length}]`);
}

/** What a play has to find but its places, from the plan's own analyses and the numbers given. */
function planFacts(analyses: PlanAnalyses, given: GivenNumbers): Omit<ProgramFacts, "places"> {
  const { flow, names, layout, shares, rows } = analyses;
  const { plan } = flow;
  const { instructions } = plan;
  const loops = new Map<number, Variable[]>();
  for (const variable of names.variables)
    if (variable.kind === "loop") {
      const bound = loops.get(variable.scope.at);
      if (bound === undefined) loops.set(variable.scope.at, [variable]);
      else bound.push(variable);
    }
  const temporaries = new Map<number, number>();
  const slotsOf = (region: PlanRegion): RegionSlotFacts => {
    const list = analyses
      .slotsOf(region)
      .map((slot) =>
        slot.kind === "loop" ? { ...slot, loopId: flow.loopStart(slot.loopId)! } : slot,
      );
    const sources = new Map<number, ReturnType<RegionSlotFacts["sources"]["get"]> & object>();
    const references = new Map<number, boolean>();
    const records = new Map<number, Extract<RegionSlot, { readonly kind: "record" }>>();
    list.forEach((slot, at) => {
      if (slot.kind === "record") records.set(at, slot);
      else if (slot.kind === "temporary") {
        temporaries.set(slot.id, at);
        if (slot.holds.kind === "preparedReference") references.set(at, slot.holds.keepsRoot);
      } else if (slot.kind === "loop" && slot.part === "source") {
        const loopStart = slot.loopId;
        const loop = instructions[loopStart]!;
        if (loop.kind === "loopStart")
          sources.set(at, {
            position: at + 1,
            pairs: loops.get(loopStart)!.length === 2,
            loopStart,
            target: loop.target,
          });
      }
    });
    return { list, sources, references, records };
  };
  const files = plan.files.map((file, at) => ({
    path: file.path,
    ...lastingIdOf(file),
    tags: file.tags,
    startInstruction: file.startInstruction,
    entryInstruction: file.entryInstruction,
    rootEndInstruction: file.rootEndInstruction,
    endInstruction: file.endInstruction,
    slots: slotsOf({ kind: "root", file: at }),
  }));
  const functions = plan.functions.map((definition) => {
    const { id, name, handler, entryInstruction, endInstruction } = definition;
    const slots = slotsOf({ kind: "function", functionId: id });
    const self = names.selfHandle(id);
    return {
      id,
      name,
      ...lastingIdOf(definition),
      creator: shares.get(id)?.creator ?? null,
      handler,
      higherLevel: definition.higherLevel === true,
      file: flow.fileOf(entryInstruction),
      entryInstruction,
      endInstruction,
      parameters: definition.parameters.map((parameter) => parameter.name),
      // (a block has none)
      parameterSlots: given.callees.get(id)?.parameterSlots ?? [],
      self: self === null ? null : variableSlot(slots.list, self),
      captured: shares.get(id)?.variables ?? [],
      slots,
    };
  });
  const calls = new Map<ProgramCall["place"], ProgramCall>();
  instructions.forEach((instruction, at) => {
    if (!callsFunction(instruction)) return;
    const { functionId } = instruction;
    const place = beforePlace(at);
    calls.set(place, {
      place,
      functionId,
      supplied: given.calls.get(at)!.supplied,
      destination: temporaries.get(instruction.destinationTemporary)!,
    });
  });
  return {
    mainSpan: mainSourceSpan(plan),
    startup: startupDeclarations(instructions).map(({ name }) => name),
    images: plan.images,
    release: plan.release,
    storageTypes: plan.storageTypes,
    files,
    functions,
    sites: planSites(analyses, given),
    regions: Array.from(layout.regions),
    variables: names.variables,
    draws: analyses.draws,
    loops,
    calls,
    rows,
    unstoredHandles: new Map(
      [...rows.unstored].map(([place, temporary]) => [place, temporaries.get(temporary)!]),
    ),
  };
}

function variableSlot(list: readonly RegionSlot[], { id, name }: Variable): VariableSlot {
  const slot = list.findIndex((each) => each.kind === "variable" && each.variable.id === id);
  if (slot >= 0) return { slot };
  const record = list.findIndex(
    (each) => each.kind === "record" && each.fields.some((field) => field.id === id),
  );
  return { record, name };
}

/**
 * Each instruction as a play has to find it: a second mapping of its fields beside the writer's (`siteFacts`), from
 * which it takes nothing, so that a mistake there shows.
 */
function planSites(
  { flow, layout, shares }: PlanAnalyses,
  { places, calls }: GivenNumbers,
): readonly ProgramSite[] {
  const { instructions } = flow.plan;
  const handles = new Map(layout.handles.map(({ play, temporary }) => [play, temporary]));
  const captures = (block: number | null | undefined) =>
    block === null || block === undefined ? [] : shares.get(block)!.variables.map(({ id }) => id);
  return instructions.map((instruction, at): ProgramSite => {
    const { span } = instruction;
    const place = (operand: ExpressionPlan) =>
      places.idOf(at, operand.span) ?? fault(`facts.sites[${at}]`);
    const optional = (operand: ExpressionPlan | null) => (operand === null ? null : place(operand));
    const loaded = (store: ValueStore) => {
      const load = storedLoad(store.value);
      return load === null ? null : { load: place(load), checks: storeChecks(store) };
    };
    switch (instruction.kind) {
      case "declareGlobal": {
        const { kind, name, file } = instruction;
        const id = lastingIdOf(instruction);
        return { kind, span, name, ...id, declaredIn: file, loaded: loaded(instruction) };
      }
      case "declareSpeaker":
        return {
          kind: instruction.kind,
          span,
          name: instruction.name,
          ...lastingIdOf(instruction),
          declaredIn: instruction.file,
        };
      case "declareBinding":
        return { kind: instruction.kind, span, loaded: loaded(instruction) };
      case "assign": {
        const { kind, target } = instruction;
        return { kind, span, loaded: loaded(instruction), index: elementIndex(target) };
      }
      case "validateAssignmentTarget":
        return { kind: instruction.kind, span, index: elementIndex(instruction.target) };
      case "jumpIfFalse":
      case "jump":
      case "goto":
        return { kind: instruction.kind, span, target: instruction.target };
      case "loopStart": {
        const { kind, loopKind, target } = instruction;
        return { kind, span, loopKind, target };
      }
      case "storeTemporary": {
        const { kind, value, temporaryId, defaultTemporary } = instruction;
        const load = storedLoad(value);
        const store = valueStore(instructions[at + 1]);
        return {
          kind,
          span,
          probe: load === null || defaultTemporary === undefined ? null : place(load),
          checks:
            store === null || temporaryRead(store.value) !== temporaryId
              ? null
              : storeChecks(store),
        };
      }
      case "callFunction": {
        const { kind, functionId, destinationTemporary } = instruction;
        return {
          kind,
          span,
          functionId,
          arguments: calls.get(at)!.written,
          destination: destinationTemporary,
        };
      }
      case "say": {
        const { kind, textTemporary, presentation } = instruction;
        return {
          kind,
          span,
          waits: layout.waitsAt(at),
          selective: sayStagesSelectively(instruction),
          text: textTemporary ?? null,
          presentation: presentation === null ? null : temporaryRead(presentation),
        };
      }
      case "wait": {
        const { kind, command, duration } = instruction;
        return {
          kind,
          span,
          command,
          ranged: rangedDuration(instruction) === null ? null : place(duration),
        };
      }
      case "startTimer": {
        const { kind, handlerFunctionId: block, duration } = instruction;
        return {
          kind,
          span,
          block,
          duration: place(duration),
          draws: timerDraws(instruction),
          captures: captures(block),
        };
      }
      case "showPermanentButton": {
        const { kind, handlerFunctionId: block, persist } = instruction;
        return { kind, span, block, persist, captures: captures(block) };
      }
      case "playMedia": {
        const { kind, media, async, file, repeat, cues, finishFunctionId: finish } = instruction;
        return {
          kind,
          span,
          media,
          async,
          file: place(file),
          repeat:
            repeat.kind === "value"
              ? { kind: repeat.kind, value: place(repeat.value) }
              : repeat.kind === "times"
                ? { kind: repeat.kind, count: place(repeat.count) }
                : { kind: repeat.kind },
          startAt: optional(instruction.startAt),
          endAt: optional(instruction.endAt),
          volume: optional(instruction.volume),
          cues: cues.map((cue) => ({
            kind: cue.kind,
            offset: place(cue.offset),
            block: cue.functionId,
          })),
          finish,
          captures: captures(cues[0]?.functionId ?? finish),
          handle: handles.get(at) ?? null,
        };
      }
      case "interaction":
        return { kind: instruction.kind, span, destination: instruction.destinationTemporary };
      case "capture":
        return { kind: instruction.kind, span, destination: instruction.destinationTemporary };
      case "fileStore":
        return { kind: instruction.kind, span, call: storeCall(instruction) };
      case "lock": {
        const { kind, call, key, password, passwordField } = instruction;
        const field = passwordField?.hint === null ? "field" : "hintedField";
        return {
          kind,
          span,
          call: decrypts(call) ? { kind: call, key: key !== null } : { kind: call },
          password: passwordField !== null ? field : password === null ? null : "written",
        };
      }
      case "transfer": {
        const { kind, mode } = instruction;
        return { kind, span, mode, destination: transferDestination(instruction) };
      }
      // (a kind that `SITES` gives fields does not fit here)
      default:
        return { kind: instruction.kind, span };
    }
  });
}

function storeChecks({ typeCheck, partChecks }: ValueStore) {
  return { typeCheck: typeCheck ?? null, partChecks: partChecks ?? null };
}

/** The temporary that holds the index of the element a store writes, where it writes one. */
function elementIndex(target: Parameters<typeof storeTarget>[0]): number | null {
  const { element } = storeTarget(target);
  return element === null ? null : temporaryRead(element.index);
}

function storeCall({
  call,
  files,
  expected,
}: Extract<Instruction, { readonly kind: "fileStore" }>): SiteOf<"fileStore">["call"] {
  switch (call) {
    case "fromJson":
      return { kind: call, files: files !== null, expected: expected ?? null };
    case "toJson":
      return { kind: call, files: files !== null };
    default:
      return { kind: call };
  }
}

function holdStops(debug: DebugRows, stops: DebugStops, events: EventEdges): void {
  let marks = 0;
  debug.marks.forEach((row, at) => {
    for (const [position, mark] of marksOf(row)) {
      if (stops.markIndex.get(position) !== marks || difference(mark, stops.marks[marks]) !== null)
        fault(`debug.marks[${at}]`);
      marks += 1;
    }
  });
  if (marks !== stops.markIndex.size) fault(`debug.marks[${debug.marks.length}]`);
  debug.units.forEach(({ instruction }, at) => {
    if (stops.unitIndex.get(POSITIONS.mark(instruction)) !== at) fault(`debug.units[${at}]`);
  });
  if (debug.units.length !== stops.unitIndex.size) fault(`debug.units[${debug.units.length}]`);
  // (a row only the driver holds at has no number in the module)
  for (const [role, written, resumeOf] of [
    ["boundary", events.boundaries, (index: number) => beforePlace(index + 1)],
    ["await", events.awaits, startedPlace],
  ] as const)
    for (const [index, at] of written) {
      if (difference(debug.events[at], { role, resume: resumeOf(index) }) !== null)
        fault(`debug.events[${at}]`);
    }
}

/** The marks a row stands for, each with its position: a loop's entry and each round's, or one. */
function marksOf(row: DebugRows["marks"][number]): readonly (readonly [number, StatementMark])[] {
  const { kind, span } = row;
  if (kind === "rounds") {
    const { entry, round } = row;
    return [
      [POSITIONS.mark(entry), { phase: "entry", instruction: entry, span }],
      [POSITIONS.inside(round), { phase: "round", instruction: round, span }],
    ];
  }
  const { instruction } = row;
  const position = kind === "test" && row.inside ? POSITIONS.inside : POSITIONS.mark;
  return [[position(instruction), { phase: kind, instruction, span }]];
}

/**
 * Where `found` first differs from `own`, two values of one type made of JSON data, maps and sets, else `null`: a key
 * only one of them has is a difference too. `equal` keeps each list of `own` with the one it was found equal to, so that
 * the variables that all blocks of a play share are compared once.
 */
// DEPTH: a path of `ProgramFacts`; what nests with the source, a stored type, is one object of the plan in both.
function difference(found: unknown, own: unknown, equal?: Map<unknown, unknown>): string | null {
  if (Object.is(found, own)) return null;
  if (typeof found !== "object" || typeof own !== "object" || found === null || own === null)
    return "";
  if (Array.isArray(own)) {
    if (!Array.isArray(found)) return "";
    if (equal?.get(own) === found) return null;
    for (let at = 0; at < Math.max(found.length, own.length); at += 1) {
      const within = difference(found[at], own[at], equal);
      if (within !== null) return `[${at}]${within}`;
    }
    equal?.set(own, found);
    return null;
  }
  if (own instanceof Set)
    return found instanceof Set ? difference([...found], [...own], equal) : "";
  if (own instanceof Map) {
    if (!(found instanceof Map)) return "";
    for (const [key, value] of own) {
      const within = found.has(key) ? difference(found.get(key), value, equal) : "";
      if (within !== null) return `[${String(key)}]${within}`;
    }
    if (found.size === own.size) return null;
    return `[${String([...found.keys()].find((key) => !own.has(key)))}]`;
  }
  // EVIDENCE: narrowing: two objects that are no list, map or set, read by the names the second has.
  const [left, right] = [found, own] as Record<string, unknown>[];
  let count = 0;
  for (const key in right) {
    count += 1;
    // EVIDENCE: validation: every `span` of `ProgramFacts` is a `PlanSourceLocation`, which the reader made or the plan has.
    if (
      key === "span" &&
      sameSpan(left!.span as PlanSourceLocation, right.span as PlanSourceLocation)
    )
      continue;
    const within = difference(left![key], right[key], equal);
    if (within !== null) return `.${key}${within}`;
  }
  const names = Object.keys(left!);
  return names.length === count ? null : `.${names.find((key) => !Object.hasOwn(right!, key))}`;
}

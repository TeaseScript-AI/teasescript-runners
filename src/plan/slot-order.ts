import { continuationAnalysis, type ContinuationAnalysis } from "./continuation-analysis.js";
import type { Instruction, InstructionPlan } from "./model.js";
import type { PlanNames, Variable, VariableScope } from "./names.js";
import type { PlanRegion } from "./resume-rows.js";
import { instructionKilledTemporaries, requiredInstructionTemporaries } from "./temporary-uses.js";

/**
 * long-comment -- the one total order of a region's slots, which the generator and every reader of a saved frame follow and no single place of the code states
 * The slots a frame of a region keeps, in one total order: the generator numbers a region's slots by it, and so does
 * everything that reads a saved frame (the save's reader, and `restoredHandle` for a prepared reference's root token).
 *
 * The order is the kind of its call, where the region has several, then the region's instructions in plan order and,
 * within one instruction, what it binds or sets before what it reads: the variables it declares, in `planNames`' order,
 * each once (a block's own handle first, at its entry);
 * then each temporary at the first instruction that sets, clears or reads it, those it sets or clears first, each in
 * the plan's field order, but an interaction's destination, which is no slot; then a loop's state at its `loopStart`
 * (a `repeat` loop's rounds left; a `for` loop's source,
 * then its position). A variable is not a slot when it lives in a record: every top-level variable of a file is a field
 * of its activation record, which is the activation's and no slot of its frame; a variable a block shares is a field of
 * the record its `scope` names. That record is one slot, before what its opener binds: a region's at its entry, before
 * the block's own handle, a scope block's at its `enterScope`, a loop round's at its `loopStart`; its fields in
 * `planNames`' order. A record with no shared variable has no slot. A region's record and a scope block's are two slots
 * when both open at its first instruction. The order uses the declarations `planNames` gives, their ids, their scopes
 * and the variables blocks share, and none of the reads it resolves.
 *
 * A temporary slot has a kind, what it holds when it is set (`TemporaryKind`).
 */
export type RegionSlot =
  | { readonly kind: "callKind" }
  | { readonly kind: "variable"; readonly variable: Variable }
  | { readonly kind: "temporary"; readonly id: number; readonly holds: TemporaryKind }
  | {
      readonly kind: "loop";
      readonly loopId: number;
      readonly part: "remaining" | "source" | "position";
    }
  | {
      readonly kind: "record";
      readonly scope: VariableScope;
      readonly fields: readonly Variable[];
    };

/**
 * What a temporary holds when set, as the plan decides it: a prepared reference (one that keeps its root, or not), a
 * say's prepared speaker, text or contextual speaker (a speaker or, where the plan allows it, nothing), or any value.
 */
export type TemporaryKind =
  | { readonly kind: "value" }
  | { readonly kind: "preparedReference"; readonly keepsRoot: boolean }
  | { readonly kind: "preparedText" }
  | { readonly kind: "preparedSpeaker" | "preparedContextualSpeaker"; readonly nullable: boolean };

export function temporaryKind(analysis: ContinuationAnalysis, id: number): TemporaryKind {
  const keepsRoot = analysis.preparedReferenceTemporaries.get(id);
  if (keepsRoot !== undefined) return { kind: "preparedReference", keepsRoot };
  const say = analysis.preparedSayTemporaryOwnership;
  if (say.textIds.has(id)) return { kind: "preparedText" };
  if (say.outputSpeakerIds.has(id))
    return { kind: "preparedSpeaker", nullable: say.nullableOutputSpeakerIds.has(id) };
  if (say.contextualSpeakerIds.has(id))
    return {
      kind: "preparedContextualSpeaker",
      nullable: say.nullableContextualSpeakerIds.has(id),
    };
  return { kind: "value" };
}

/**
 * The variables blocks share, once per plan's names, since every region's slots read them: their IDs, and the variables
 * in `names.variables`' order, stably sorted by where their scope opens, so a region finds its own by a search.
 */
const sharedSets = new WeakMap<
  PlanNames,
  { readonly ids: ReadonlySet<number>; readonly byOpener: readonly Variable[] }
>();

function sharedVariables(
  plan: InstructionPlan,
  names: PlanNames,
): { readonly ids: ReadonlySet<number>; readonly byOpener: readonly Variable[] } {
  let shared = sharedSets.get(names);
  if (shared === undefined) {
    const ids = new Set<number>();
    // (all blocks of one play share one map: each map once)
    const maps = new Set<ReadonlyMap<string, Variable>>();
    for (const definition of plan.functions)
      if (definition.handler !== null) maps.add(names.sharedBy(definition.id));
    for (const map of maps) for (const variable of map.values()) ids.add(variable.id);
    const byOpener = names.variables
      .filter((variable) => ids.has(variable.id))
      .sort((left, right) => left.scope.at - right.scope.at);
    shared = { ids, byOpener };
    sharedSets.set(names, shared);
  }
  return shared;
}

export function regionSlots(
  plan: InstructionPlan,
  names: PlanNames,
  region: PlanRegion,
): readonly RegionSlot[] {
  const { start, end } = regionBounds(plan, region);
  const analysis = continuationAnalysis(plan);
  const { ids: shared, byOpener } = sharedVariables(plan, names);
  const slots: RegionSlot[] = [];
  if (region.kind === "function" && plan.functions[region.functionId - 1]!.callKinds !== undefined)
    slots.push({ kind: "callKind" });
  // The variables blocks share, by the record that holds them; a record is placed once, at its opener.
  const records = new Map<string, Variable[]>();
  let low = 0;
  for (let high = byOpener.length; low < high;) {
    const middle = (low + high) >> 1;
    if (byOpener[middle]!.scope.at < start) low = middle + 1;
    else high = middle;
  }
  for (let at = low; at < byOpener.length && byOpener[at]!.scope.at < end; at += 1) {
    const variable = byOpener[at]!;
    const key = recordKey(variable.scope);
    const fields = records.get(key);
    if (fields === undefined) records.set(key, [variable]);
    else fields.push(variable);
  }
  const record = (scope: VariableScope): void => {
    const key = recordKey(scope);
    const fields = records.get(key);
    if (fields === undefined) return;
    records.delete(key);
    slots.push({ kind: "record", scope, fields });
  };
  // A variable is listed once, where it is first declared: a parameter with a default is bound by either of two
  // instructions, a loop's variable at each round.
  const listed = new Set<number>();
  const keeps = (variable: Variable): boolean => {
    if (variable.kind === "root" || shared.has(variable.id) || listed.has(variable.id))
      return false;
    listed.add(variable.id);
    return true;
  };
  record({ kind: "region", at: start });
  if (region.kind === "function") {
    const own = names.selfHandle(region.functionId);
    if (own !== null && keeps(own)) slots.push({ kind: "variable", variable: own });
  }
  // An interaction's destination is never one: plan validation keeps every other producer from it.
  const temporaries = new Set<number>();
  for (let index = start; index < end; index += 1) {
    const instruction = plan.instructions[index]!;
    if (instruction.kind === "interaction" && instruction.destinationTemporary !== null)
      temporaries.add(instruction.destinationTemporary);
  }
  const temporary = (id: number): void => {
    if (temporaries.has(id)) return;
    temporaries.add(id);
    slots.push({ kind: "temporary", id, holds: temporaryKind(analysis, id) });
  };
  for (let index = start; index < end; index += 1) {
    const instruction = plan.instructions[index]!;
    if (instruction.kind === "enterScope") record({ kind: "scope", at: index });
    if (instruction.kind === "loopStart") record({ kind: "loop", at: index });
    for (const variable of names.declaredAt(index))
      if (keeps(variable)) slots.push({ kind: "variable", variable });
    for (const id of instructionKilledTemporaries(instruction)) temporary(id);
    for (const id of requiredInstructionTemporaries(instruction, null)) temporary(id);
    if (instruction.kind === "loopStart")
      for (const part of loopParts(instruction))
        slots.push({ kind: "loop", loopId: instruction.loopId, part });
  }
  const unopened = [...records.keys()];
  if (unopened.length > 0)
    throw new Error(`No instruction of the region opens the record ${unopened.join(", ")}.`);
  return slots;
}

function recordKey(scope: VariableScope): string {
  return `${scope.kind} ${scope.at}`;
}

function loopParts(
  instruction: Extract<Instruction, { kind: "loopStart" }>,
): readonly ("remaining" | "source" | "position")[] {
  if (instruction.loopKind === "repeat") return ["remaining"];
  if (instruction.loopKind === "for") return ["source", "position"];
  return [];
}

function regionBounds(
  plan: InstructionPlan,
  region: PlanRegion,
): { readonly start: number; readonly end: number } {
  if (region.kind === "root") {
    const file = plan.files[region.file];
    if (file === undefined) throw new Error(`The plan has no file ${region.file}.`);
    return { start: file.startInstruction, end: file.rootEndInstruction };
  }
  const definition = plan.functions[region.functionId - 1];
  if (definition === undefined) throw new Error(`The plan has no function ${region.functionId}.`);
  return { start: definition.entryInstruction, end: definition.endInstruction };
}

import { PlanControlFlow } from "./control-flow.js";
import { solveForward } from "./dataflow.js";
import { hasRole } from "./instruction-roles.js";
import { producedTemporaryIds } from "./instruction-stream-analyses/instruction-facts.js";
import type { InstructionPlan } from "./model.js";
import { type StoredSet, StoredTemporaries, temporaryRuns } from "./temporary-runs.js";
import { instructionKilledTemporaries } from "./temporary-uses.js";
import { recordValidationTestWork } from "../validation-testing.js";

/** An author call whose destination temporary some path to the call leaves set. */
export interface OccupiedCallDestination {
  readonly instruction: number;
  readonly temporaryId: number;
}

/**
 * Every author call (`callFunction`) that some path reaches with its destination temporary set, in plan order. The
 * paths are `unsetTemporaryReads`'. A call on code no path reaches is not reported. It is solved as its complement, the
 * destinations certainly unset, so the runs' sets are joined by intersection as `unsetTemporaryReads`' are. It depends
 * on each instruction's own check, nesting jumps, labels where they may stand and loop controls of their innermost loop.
 */
export function occupiedCallDestinations(
  plan: InstructionPlan,
  flow: PlanControlFlow = new PlanControlFlow(plan),
): readonly OccupiedCallDestination[] {
  const instructions = plan.instructions;
  const count = instructions.length;
  // Only destinations are tracked, each in a dense slot: the plan's `temporaryCount` only bounds the IDs.
  const slotOf = new Map<number, number>();
  const idOf: number[] = [];
  for (const instruction of instructions)
    if (hasRole(instruction, "call") && !slotOf.has(instruction.destinationTemporary)) {
      slotOf.set(instruction.destinationTemporary, idOf.length);
      idOf.push(instruction.destinationTemporary);
    }
  if (idOf.length === 0) return [];

  const { instructionOf, ways, seeds, runOf, runStarts, runCount } = temporaryRuns(plan, flow);
  const runEnd = (run: number): number =>
    runStarts[run]! >= count ? runStarts[run]! + 1 : Math.min(runStarts[run + 1] ?? count, count);

  // Each run once, with a mutable mark per destination: whether the run set or cleared it last, and what a call in the
  // run finds before that.
  const markedBy = new Int32Array(idOf.length).fill(-1);
  const stored = new Uint8Array(idOf.length);
  /** A call whose run has not touched its destination yet, as (run, instruction, slot): its run's start decides. */
  const exposed: number[] = [];
  /** A call whose own run set its destination before it, by instruction. */
  const setInRun: number[] = [];
  const runStores: (readonly number[])[] = [];
  const runClears: (readonly number[])[] = [];
  let touched: number[] = [];
  let run = 0;
  const mark = (temporaryId: number, value: number): void => {
    const at = slotOf.get(temporaryId);
    if (at === undefined) return;
    if (markedBy[at] !== run) {
      markedBy[at] = run;
      touched.push(at);
    }
    stored[at] = value;
  };
  for (; run < runCount; run += 1) {
    touched = [];
    for (let node = runStarts[run]!, end = runEnd(run); node < end; node += 1) {
      const at = instructionOf(node);
      const instruction = instructions[at]!;
      if (hasRole(instruction, "call")) {
        const slot = slotOf.get(instruction.destinationTemporary)!;
        if (markedBy[slot] !== run) exposed.push(run, at, slot);
        else if (stored[slot] === 1) setInRun.push(at);
      }
      for (const temporaryId of instructionKilledTemporaries(instruction)) mark(temporaryId, 0);
      // The list reads unvalidated records; a shallow copy is one without a type assertion.
      for (const temporaryId of producedTemporaryIds({ ...instruction })) mark(temporaryId, 1);
    }
    runStores.push(touched.filter((at) => stored[at] === 1));
    runClears.push(touched.filter((at) => stored[at] === 0));
  }

  // Only a destination some call reads at its run's start needs a state across runs; those are numbered densely again.
  const crossingOf = new Int32Array(idOf.length).fill(-1);
  let crossing = 0;
  for (let index = 2; index < exposed.length; index += 3) {
    if (crossingOf[exposed[index]!] !== -1) continue;
    crossingOf[exposed[index]!] = crossing;
    crossing += 1;
  }
  const crossingOnly = (slots: readonly number[]): readonly number[] =>
    slots.flatMap((at) => (crossingOf[at] === -1 ? [] : [crossingOf[at]!]));
  const stores = runStores.map(crossingOnly);
  const clears = runClears.map(crossingOnly);

  // The sets hold the destinations certainly unset; a path starts with every one of them.
  const trie = new StoredTemporaries(crossing);
  const all = trie.below(crossing);
  const runWays = runStarts.map((_, each) =>
    ways[runEnd(each) - 1]!.map((way) => ({ node: runOf[way.node]!, edge: way.carries })),
  );
  let visits = 0;
  const states = solveForward<StoredSet, boolean>(
    {
      nodeCount: runCount,
      successors: (each) => runWays[each]!,
      join: (left, right) => trie.intersect(left, right),
      equals: (left, right) => left === right,
      transfer: (each, carries, state) => {
        visits += 1;
        if (!carries) return all;
        let out = state;
        for (const id of clears[each]!) out = trie.with(out, id, true);
        for (const id of stores[each]!) out = trie.with(out, id, false);
        return out;
      },
    },
    seeds.filter((seed) => seed < count).map((seed) => [runOf[seed]!, all] as const),
  );

  const found: OccupiedCallDestination[] = [];
  for (let index = 0; index < exposed.length; index += 3) {
    const state = states[exposed[index]!];
    if (state === null || state === undefined) continue;
    const slot = exposed[index + 2]!;
    // A path that changed nothing leaves every destination unset.
    if (state !== all && !trie.has(state, crossingOf[slot]!))
      found.push({ instruction: exposed[index + 1]!, temporaryId: idOf[slot]! });
  }
  for (const at of setInRun) {
    const state = states[runOf[at]!];
    const instruction = instructions[at]!;
    if (state !== null && state !== undefined && hasRole(instruction, "call"))
      found.push({ instruction: at, temporaryId: instruction.destinationTemporary });
  }
  recordValidationTestWork("occupiedDestinationRuns", runCount);
  recordValidationTestWork("occupiedDestinationCrossing", crossing);
  recordValidationTestWork("occupiedDestinationVisits", visits);
  recordValidationTestWork("occupiedDestinationTrieNodes", trie.made);
  recordValidationTestWork("occupiedDestinationTrieReads", trie.read);
  return found.sort((left, right) => left.instruction - right.instruction);
}

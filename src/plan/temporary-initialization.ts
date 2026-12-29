import { PlanControlFlow } from "./control-flow.js";
import { solveForward } from "./dataflow.js";
import { callsFunction } from "./instruction-roles.js";
import { producedTemporaryIds } from "./instruction-stream-analyses/instruction-facts.js";
import type { Instruction, InstructionPlan } from "./model.js";
import { EMPTY, type StoredSet, StoredTemporaries, temporaryRuns } from "./temporary-runs.js";
import { instructionKilledTemporaries } from "./temporary-uses.js";
import { recordValidationTestWork } from "../validation-testing.js";

/** A read of a temporary that some path from the start of its region reaches with the temporary unset. */
export interface UnsetTemporaryRead {
  readonly instruction: number;
  readonly temporaryId: number;
  /**
   * The fact the read relied on: `loopEntry`, the expression a `repeat` or `for` loopStart reads when the loop starts;
   * `callResult`, a temporary a user call's return sets; `store`, any other producer.
   */
  readonly fact: "loopEntry" | "callResult" | "store";
}

/**
 * Every read of a temporary that some path along `temporaryRuns`' ways reaches without a store, in plan order
 * (instruction, then temporary), every branch counted as taken. It depends on a plan that validates; a loop control
 * that does not name its innermost loop, which faults when it runs, can add reports and hides none.
 */
export function unsetTemporaryReads(
  plan: InstructionPlan,
  flow: PlanControlFlow = new PlanControlFlow(plan),
): readonly UnsetTemporaryRead[] {
  const instructions = plan.instructions;
  const count = instructions.length;
  const { instructionOf, readsOf, ways, seeds, runOf, runStarts, runCount } = temporaryRuns(
    plan,
    flow,
  );
  // A run of instructions ends where the next run starts; the re-entries, after them all, are a node each.
  const runEnd = (run: number): number =>
    runStarts[run]! >= count ? runStarts[run]! + 1 : Math.min(runStarts[run + 1] ?? count, count);

  // Each run once, with a mutable mark per temporary: what it reads before storing, what it reads after a clear, and
  // what it leaves stored or cleared. Temporaries get dense slots as they are met: `temporaryCount` only bounds the
  // IDs, and a valid plan may give any bound up to the largest safe integer.
  const slotOf = new Map<number, number>();
  const idOf: number[] = [];
  const markedBy: number[] = [];
  const stored: number[] = [];
  const slot = (temporaryId: number): number => {
    let found = slotOf.get(temporaryId);
    if (found === undefined) {
      found = idOf.length;
      slotOf.set(temporaryId, found);
      idOf.push(temporaryId);
      markedBy.push(-1);
      stored.push(0);
    }
    return found;
  };
  const exposed: number[] = [];
  const unset: number[] = [];
  const runStores: (readonly number[])[] = [];
  const runClears: (readonly number[])[] = [];
  let readsChecked = 0;
  let touched: number[] = [];
  let run = 0;
  const mark = (temporaryId: number, value: number): void => {
    const at = slot(temporaryId);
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
      for (const temporaryId of readsOf(node)) {
        readsChecked += 1;
        const read = slot(temporaryId);
        if (markedBy[read] !== run) exposed.push(run, at, read);
        else if (stored[read] === 0) unset.push(at, temporaryId);
      }
      for (const temporaryId of instructionKilledTemporaries(instruction)) mark(temporaryId, 0);
      for (const temporaryId of storedBy(instruction)) mark(temporaryId, 1);
    }
    runStores.push(touched.filter((at) => stored[at] === 1));
    runClears.push(touched.filter((at) => stored[at] === 0));
  }

  // Only a temporary some run reads before storing it needs a state across runs; those are numbered densely again,
  // which bounds the trie.
  const crossingOf = new Array<number>(idOf.length).fill(-1);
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

  const trie = new StoredTemporaries(crossing);
  const runWays = runStarts.map((_, run) =>
    ways[runEnd(run) - 1]!.map((way) => ({ node: runOf[way.node]!, edge: way.carries })),
  );
  let visits = 0;
  const states = solveForward<StoredSet, boolean>(
    {
      nodeCount: runCount,
      successors: (run) => runWays[run]!,
      join: (left, right) => trie.intersect(left, right),
      equals: (left, right) => left === right,
      transfer: (run, carries, state) => {
        visits += 1;
        if (!carries) return EMPTY;
        let out = state;
        for (const temporaryId of clears[run]!) out = trie.with(out, temporaryId, false);
        for (const temporaryId of stores[run]!) out = trie.with(out, temporaryId, true);
        return out;
      },
    },
    seeds.filter((seed) => seed < count).map((seed) => [runOf[seed]!, EMPTY] as const),
  );

  const found: [number, number][] = [];
  for (let index = 0; index < exposed.length; index += 3) {
    const state = states[exposed[index]!];
    const read = exposed[index + 2]!;
    if (state !== null && state !== undefined && !trie.has(state, crossingOf[read]!))
      found.push([exposed[index + 1]!, idOf[read]!]);
  }
  for (let index = 0; index < unset.length; index += 2) {
    const at = unset[index]!;
    const state = states[runOf[at]!];
    if (state !== null && state !== undefined) found.push([at, unset[index + 1]!]);
  }
  recordValidationTestWork("temporaryInitializationRuns", runCount);
  recordValidationTestWork("temporaryInitializationCrossing", crossing);
  recordValidationTestWork("temporaryInitializationReads", readsChecked);
  recordValidationTestWork("temporaryInitializationVisits", visits);
  recordValidationTestWork("temporaryInitializationTrieNodes", trie.made);
  if (found.length === 0) return [];

  const callResults = new Set<number>();
  for (const instruction of instructions)
    if (callsFunction(instruction)) callResults.add(instruction.destinationTemporary);
  found.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  return found.map(([at, temporaryId]) => {
    const instruction = instructions[at]!;
    const fact =
      "loopKind" in instruction && instruction.loopKind !== "while"
        ? "loopEntry"
        : callResults.has(temporaryId)
          ? "callResult"
          : "store";
    return { instruction: at, temporaryId, fact };
  });
}

/** The temporaries an instruction stores, from the plan's one list of producers. */
function storedBy(instruction: Instruction): readonly number[] {
  // The list reads unvalidated records; a shallow copy is one without a type assertion.
  return producedTemporaryIds({ ...instruction });
}

import { type FlowEdge, PlanControlFlow } from "./control-flow.js";
import type { InstructionPlan } from "./model.js";
import type { PlanNames, Variable } from "./names.js";

// Where a frame slot's lifetime ends, for generated code, which clears its slots where this file says and nowhere
// else, except on a `goto` of a label, whose slots the driver clears (`rt.gotoLabel`).

/** The slots that become unset on one way: variables by id, and the loops whose state (rounds left, source, position) ends. */
export interface EndedSlots {
  readonly variables: readonly number[];
  readonly loops: readonly number[];
}

/** Where each frame slot of a plan lives, and so where its lifetime ends on each way out of an instruction. */
export interface SlotLifetimes {
  /** Whether the slot of variable `id`, a local or a loop variable, may hold a value at instruction `index`. */
  lives(id: number, index: number): boolean;
  /**
   * The slots that become unset on the way from instruction `index` to `target`: a local's at its scope's end on every way out of the scope (falling off its end, a `break`, a `continue` or a
   * `goto` of a label that leaves it); a loop variable's at its round's end and at the loop's exit; the loop's own state
   * at the loop's exit. A way that leaves the frame (a call into its callee, a transfer, also of the running file) ends
   * nothing here: the frame goes, or comes back as it was. Nothing ends earlier, not at a last use.
   */
  endedOnWay(index: number, target: number): EndedSlots;
}

const NO_END: EndedSlots = { variables: [], loops: [] };

/** Whether `variable` is one this file follows: a local, a loop variable or a file's top-level variable. */
function tracked(variable: Variable): boolean {
  return variable.kind === "local" || variable.kind === "loop" || variable.kind === "root";
}

/**
 * The slot lifetimes of `plan`: a loop round's variables live between the loop's start and its target, exclusive; a
 * scope block's from its `enterScope` to its `leaveScope`, the `leaveScope` included; a region's throughout; a loop's
 * state from its `loopStart` to its target, exclusive. A file's top-level variable is no slot: it is never unset within
 * its activation, whose record only gains fields.
 */
export function slotLifetimes(
  plan: InstructionPlan,
  names: PlanNames,
  flow: PlanControlFlow = new PlanControlFlow(plan),
): SlotLifetimes {
  const instructions = plan.instructions;
  const closing = closingScopes(plan);
  const extent = new Map<number, { readonly from: number; readonly to: number }>();
  for (const variable of names.variables) {
    if (!tracked(variable) || variable.kind === "root" || variable.scope.kind === "region")
      continue;
    const at = variable.scope.at;
    const opener = instructions[at]!;
    extent.set(
      variable.id,
      variable.scope.kind === "loop" && opener.kind === "loopStart"
        ? { from: at, to: opener.target - 1 }
        : { from: at, to: closingScope(closing, at) },
    );
  }
  const loops: { readonly id: number; readonly from: number; readonly to: number }[] = [];
  instructions.forEach((instruction, index) => {
    if (instruction.kind === "loopStart")
      loops.push({ id: instruction.loopId, from: index, to: instruction.target - 1 });
  });
  const lives = (id: number, index: number): boolean => {
    const range = extent.get(id);
    return range === undefined || (index > range.from && index <= range.to);
  };
  const scoped = [...extent.keys()];
  // On the way to the next instruction, the slots whose extent ends at `index`; the analysis takes this way most.
  const endsAt = new Map<number, { readonly variables: number[]; readonly loops: number[] }>();
  const ending = (index: number): { readonly variables: number[]; readonly loops: number[] } => {
    let ends = endsAt.get(index);
    if (ends === undefined) endsAt.set(index, (ends = { variables: [], loops: [] }));
    return ends;
  };
  for (const [id, range] of extent) ending(range.to).variables.push(id);
  for (const loop of loops) ending(loop.to).loops.push(loop.id);
  const ranges = openerRanges(instructions.length, extent, loops);
  const order = new Map(scoped.map((id, position) => [id, position]));
  return {
    lives,
    endedOnWay: (index, target) => {
      if (!flow.successors(index).some((way) => way.target === target && !leavesFrame(way.edge)))
        return NO_END;
      if (target === index + 1) return endsAt.get(index) ?? NO_END;
      let variables: number[];
      let ended: number[];
      if (ranges === null) {
        variables = scoped.filter((id) => lives(id, index) && !lives(id, target));
        ended = loops
          .filter((loop) => within(loop, index) && !within(loop, target))
          .map((loop) => loop.id);
      } else {
        // The ranges holding `index`, innermost first, that the way leaves: a range holding `target` past its opener
        // ends nothing, nor does any around it; one whose opener is `target` ends its variables, not its loop.
        variables = [];
        ended = [];
        for (let at = ranges.innermost[index]!; at >= 0; at = ranges.list[at]!.parent) {
          const range = ranges.list[at]!;
          if (target > range.from && target <= range.to) break;
          for (const id of range.variables)
            if (lives(id, index) && !lives(id, target)) variables.push(id);
          for (const loop of range.loops)
            if (within(loop, index) && !within(loop, target)) ended.push(loop.id);
          if (target === range.from) break;
        }
        variables.sort((a, b) => order.get(a)! - order.get(b)!);
        ended.reverse();
      }
      return variables.length === 0 && ended.length === 0 ? NO_END : { variables, loops: ended };
    },
  };
}

/** Whether a way along `edge` leaves its frame: a call into its callee, a transfer to a file's entry. */
function leavesFrame(edge: FlowEdge): boolean {
  return edge.kind === "call" || edge.kind === "transfer";
}

function within(loop: { readonly from: number; readonly to: number }, index: number): boolean {
  return index >= loop.from && index <= loop.to;
}

/** The `leaveScope` that closes the scope block `enterScope` at `at` opens. */
function closingScope(closing: ReadonlyMap<number, number>, at: number): number {
  const index = closing.get(at);
  if (index === undefined)
    throw new Error(`The scope block at instruction ${at} has no leaveScope.`);
  return index;
}

/** Each `enterScope`'s matching `leaveScope`, by the `enterScope`'s index, in one pass. */
function closingScopes(plan: InstructionPlan): ReadonlyMap<number, number> {
  const closing = new Map<number, number>();
  const open: number[] = [];
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind === "enterScope") open.push(index);
    else if (instruction.kind === "leaveScope" && open.length > 0) closing.set(open.pop()!, index);
  });
  return closing;
}

/** A scope block's or loop's range, by its opener: the variables and loops it ends, and the range around it. */
interface OpenerRange {
  readonly from: number;
  readonly to: number;
  readonly variables: number[];
  readonly loops: { readonly id: number; readonly from: number; readonly to: number }[];
  parent: number;
}

/**
 * The ranges of the openers that end something, nested, and the innermost one holding each instruction, so a way's ends
 * are read from the ranges it leaves, not from every slot; `null` where the ranges do not nest.
 */
function openerRanges(
  count: number,
  extent: ReadonlyMap<number, { readonly from: number; readonly to: number }>,
  loops: readonly { readonly id: number; readonly from: number; readonly to: number }[],
): { readonly list: readonly OpenerRange[]; readonly innermost: Int32Array } | null {
  const byOpener = new Map<number, OpenerRange>();
  // Two items of one opener with different ends make no one range: the old scan answers then.
  let oneEnd = true;
  const range = (from: number, to: number): OpenerRange => {
    let known = byOpener.get(from);
    if (known === undefined)
      byOpener.set(from, (known = { from, to, variables: [], loops: [], parent: -1 }));
    else if (known.to !== to) oneEnd = false;
    return known;
  };
  for (const [id, { from, to }] of extent) range(from, to).variables.push(id);
  for (const loop of loops) range(loop.from, loop.to).loops.push(loop);
  if (!oneEnd) return null;
  const list = [...byOpener.values()].sort((a, b) => a.from - b.from);
  for (const each of list) if (each.to < each.from) return null;
  const innermost = new Int32Array(count).fill(-1);
  const open: number[] = [];
  let next = 0;
  for (let index = 0; index < count; index += 1) {
    while (open.length > 0 && list[open.at(-1)!]!.to < index) open.pop();
    if (next < list.length && list[next]!.from === index) {
      const outer = open.at(-1);
      if (outer !== undefined && list[outer]!.to < list[next]!.to) return null;
      list[next]!.parent = outer ?? -1;
      open.push(next);
      next += 1;
    }
    innermost[index] = open.at(-1) ?? -1;
  }
  return { list, innermost };
}

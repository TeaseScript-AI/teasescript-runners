import { PlanControlFlow } from "./control-flow.js";
import { heldRootWrites } from "./held-roots.js";
import { instructionDraws } from "./instruction-draws.js";
import type { InstructionPlan } from "./model.js";
import { type PlanNames, planNames, type Variable } from "./names.js";
import type { ProgramDraw } from "./program-facts.js";
import {
  enteredPlaces,
  planLayout,
  type PlanRegion,
  regionNumber,
  type ResumeLayout,
  type ResumeRows,
  rowsOf,
} from "./resume-rows.js";
import { type RegionSlot, regionSlots } from "./slot-order.js";
import { type PlanWaits, planWaits } from "./waits.js";

/** The variables a block shares, in its creator's `captures` order, and each one's index there by variable ID. */
export interface SharedRow {
  /** The instruction that makes the block's handler. */
  readonly creator: number;
  readonly variables: readonly Variable[];
  readonly at: ReadonlyMap<number, number>;
}

/** The analyses of a plan that its code, in every form, and its table's facts are written from, each worked out once. */
export interface PlanAnalyses {
  readonly flow: PlanControlFlow;
  readonly names: PlanNames;
  readonly waits: PlanWaits;
  readonly layout: ResumeLayout;
  /** The rows of the layout's places. No table is written from them: its reader works out its own. */
  readonly rows: ResumeRows;
  /** `regionSlots` of a region. */
  readonly slotsOf: (region: PlanRegion) => readonly RegionSlot[];
  /** `enteredPlaces` of the layout and its rows. */
  readonly entered: ReturnType<typeof enteredPlaces>;
  /** The draws of each instruction (`instructionDraws`), in the plan's order. */
  readonly draws: readonly ProgramDraw[];
  /** The writes of a variable a prepared reference still to be read is rooted at (`heldRootWrites`). */
  readonly held: ReadonlySet<number>;
  /** Each block, by its ID, with the variables it shares: one row for all blocks of a play (V30 §22). */
  readonly shares: ReadonlyMap<number, SharedRow>;
  /** Each function's parameters by name, by the function's ID: their number among its parameters. */
  readonly parameterAt: ReadonlyMap<number, ReadonlyMap<string, number>>;
}

/** The analyses of `plan`, a validated plan. */
export function planAnalyses(plan: InstructionPlan): PlanAnalyses {
  const flow = new PlanControlFlow(plan);
  const names = planNames(plan, flow);
  const waits = planWaits(plan);
  const layout = planLayout(plan, waits);
  const rows = rowsOf(layout);
  const regions = new Map<number, readonly RegionSlot[]>();
  return {
    flow,
    names,
    waits,
    layout,
    rows,
    slotsOf: (region) => {
      const key = regionNumber(region);
      let slots = regions.get(key);
      if (slots === undefined) regions.set(key, (slots = regionSlots(plan, names, region)));
      return slots;
    },
    entered: enteredPlaces(layout, rows),
    draws: plan.instructions.flatMap((each, instruction) =>
      instructionDraws(each).map(({ kind, span }) => ({ instruction, kind, span })),
    ),
    held: new Set(heldRootWrites(plan, flow, names)),
    shares: sharedRows(plan, flow, names),
    parameterAt: new Map(
      plan.functions.map(({ id, parameters }) => [
        id,
        new Map(parameters.map(({ name, index }) => [name, index])),
      ]),
    ),
  };
}

function sharedRows(
  plan: InstructionPlan,
  flow: PlanControlFlow,
  names: PlanNames,
): ReadonlyMap<number, SharedRow> {
  const shares = new Map<number, SharedRow>();
  for (const [index, instruction] of plan.instructions.entries()) {
    const blocks = flow.handlersOf(index);
    if (blocks.length === 0 || !("captures" in instruction)) continue;
    // (`planNames` gives a play's blocks one map)
    const block = names.sharedBy(blocks[0]!);
    const variables = instruction.captures.map((name) => {
      const variable = block.get(name);
      if (variable === undefined)
        throw new Error(`planNames lists no variable '${name}' a block shares.`);
      return variable;
    });
    const at = new Map(variables.map(({ id }, nth) => [id, nth]));
    const row = { creator: index, variables, at };
    for (const id of blocks) shares.set(id, row);
  }
  return shares;
}

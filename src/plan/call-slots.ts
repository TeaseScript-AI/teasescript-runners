import type { ResumePlace } from "./instruction-places.js";
import type { InstructionPlan } from "./model.js";
import type { PlanRegion, ResumeRows } from "./resume-rows.js";
import type { RegionSlot } from "./slot-order.js";

/** An author call at its call place `2i`, `place`: the callee, the parameters it supplies, and its destination's slot. */
export interface CallSlot {
  readonly place: ResumePlace;
  readonly functionId: number;
  /** The indexes of the parameters the call supplies, ascending, as its resume row gives them. */
  readonly supplied: readonly number[];
  /** The slot of the call's destination in its caller's region. */
  readonly destination: number;
}

/**
 * Where an author call's values stand in the frames' slot lists, numbered by `regionSlots` alone: each call place's
 * callee, supplied parameters and destination slot, and each author function's parameter slots in parameter order,
 * `null` for a parameter a block shares (a field of a record, no slot of its own). Any other parameter or destination
 * without a slot is a defect, and throws.
 */
export interface CallSlots {
  readonly calls: ReadonlyMap<ResumePlace, CallSlot>;
  readonly parameters: ReadonlyMap<number, readonly (number | null)[]>;
}

/** The call slots of `plan`, from its resume rows and `slotsOf`, which gives a region's `regionSlots`. */
export function callSlots(
  plan: InstructionPlan,
  rows: ResumeRows,
  slotsOf: (region: PlanRegion) => readonly RegionSlot[],
): CallSlots {
  // Each region's temporaries and parameters by their slot, indexed once per slot list. A parameter a block shares is
  // a field of a record slot, the names analysis's shared variables (`planNames`' `sharedBy`, read by `regionSlots`).
  const indexes = new Map<readonly RegionSlot[], SlotIndex>();
  const indexOf = (region: PlanRegion): SlotIndex => {
    const slots = slotsOf(region);
    let index = indexes.get(slots);
    if (index === undefined) {
      index = { temporaries: new Map(), parameters: new Map(), shared: new Set() };
      for (const [at, slot] of slots.entries())
        if (slot.kind === "temporary") index.temporaries.set(slot.id, at);
        else if (slot.kind === "variable" && slot.variable.kind === "parameter")
          index.parameters.set(slot.variable.name, at);
        else if (slot.kind === "record")
          for (const field of slot.fields)
            if (field.kind === "parameter") index.shared.add(field.name);
      indexes.set(slots, index);
    }
    return index;
  };
  const calls = new Map<ResumePlace, CallSlot>();
  for (const [place, list] of rows.places)
    // At most one row of a place has a call: `resumePlaces` gives a place each role once, and only the `call` role's
    // row carries `call`.
    for (const row of list) {
      if (row.call === undefined) continue;
      const { functionId, supplied, destination: temporary } = row.call;
      const destination = indexOf(row.region).temporaries.get(temporary);
      if (destination === undefined)
        throw new Error(`regionSlots lists no slot for the destination of the call at ${place}.`);
      calls.set(place, { place, functionId, supplied, destination });
    }
  const parameters = new Map<number, readonly (number | null)[]>();
  for (const definition of plan.functions) {
    if (definition.handler !== null) continue;
    const index = indexOf({ kind: "function", functionId: definition.id });
    parameters.set(
      definition.id,
      definition.parameters.map((parameter) => {
        const slot = index.parameters.get(parameter.name);
        if (slot !== undefined) return slot;
        if (index.shared.has(parameter.name)) return null;
        throw new Error(
          `regionSlots lists no slot or record for parameter '${parameter.name}' of function ${definition.id}.`,
        );
      }),
    );
  }
  return { calls, parameters };
}

/** A region's temporaries and parameters by the index of their slot, and the parameters a block shares. */
interface SlotIndex {
  readonly temporaries: Map<number, number>;
  readonly parameters: Map<string, number>;
  readonly shared: Set<string>;
}

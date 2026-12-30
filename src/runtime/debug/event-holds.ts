import type { DebugPlace, ResumePlace } from "../../plan/instruction-places.js";
import type { ChainFrame, SlotValue } from "../chain/chain.js";

declare const eventHold: unique symbol;

/** What a region returns at an event hold: the session's own value, recognized by identity. */
export type EventHold = { readonly [eventHold]: true };

/**
 * What a row of the debug form's table gives (`debug.events`): a place where "Step to event" can hold (#3027, #4382). `resume` is
 * the ordinary resume place the session goes on at in `role` once released; `place` the negative address a save at the
 * hold names, apart from every mark's and every resume place. A row with `trigger` is the driver's only: it holds at a
 * transfer's destination when that transfer's cleanup committed an event (#4476).
 */
export interface DebugEventRow {
  readonly role: "boundary" | "await" | "entry" | "label" | "completedCall";
  readonly resume: ResumePlace;
  readonly place: DebugPlace;
  readonly trigger?: "transferCleanup";
}

/** The event holds of a session of the debug form, beside its statement stops in `d` (`program(rt, d)`). */
export interface EventHolds {
  /** Whether to hold at event row `row`; it changes no state of the session that the play observes. */
  event(row: number): boolean;
  /**
   * Writes each index present in `values` into `frame.slots`, as `rt.save` does, sets `frame.place` to the row's
   * `place`, and returns the session's hold; released, the chain sets the frame to `resume`, starts what is due there,
   * and enters the region.
   */
  hold(frame: ChainFrame, row: number, values: readonly SlotValue[]): EventHold;
}

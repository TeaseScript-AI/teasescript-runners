import { type ResumePlace, startedPlace } from "../../../plan/instruction-places.js";
import { awaitCode, releaseHandoffCode, releaseWithoutBoundaryCode, holdCode } from "../entries.js";
import type { Generation } from "../generation-state.js";

/**
 * The release at `boundary` of what instruction `step` handed off: a boundary, or the release alone where the blocks
 * the step held back start after a later instruction (`PlanWaits.takerOfHeldResult`).
 */
export function released(generation: Generation, step: number, boundary: ResumePlace): string[] {
  return generation.waits.takerOfHeldResult(step) === null
    ? [...releaseHandoffCode(boundary), ...resumeCase(generation, boundary)]
    : [releaseWithoutBoundaryCode(boundary)];
}

/**
 * The await of instruction `index`: its resume case `R = 2i + 1` and `awaitCode`, then in the debug form its event hold
 * (`eventEdges`), before any consumer's `rt.take(R)`.
 */
export function awaitOf(generation: Generation, index: number): string[] {
  return [
    ...resumeCase(generation, startedPlace(index)),
    ...awaitCode(startedPlace(index)),
    ...heldAt(generation, generation.events?.awaits.get(index)),
  ];
}

/** The hold of event row `row`, recorded as written once, or nothing without one. */
export function heldAt(generation: Generation, row: number | undefined): string[] {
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
export function resumeCase(generation: Generation, place: ResumePlace): string[] {
  const label = `case ${String(generation.positions.of(place))}:`;
  return generation.dispatches ? [label, "p = -1;"] : [label];
}

import { beforePlace, heldAt, instructionOfPlace, placeIn } from "../../plan/instruction-places.js";
import type { PlanDestination } from "../../plan/model.js";
import { blockMayStart } from "../operations/timer-lifecycle.js";
import { type GeneratedBuild, inRegion, regionOf, instructionRegionOf } from "../chain/build.js";
import { waitsForStore } from "../chain/blocks.js";
import { tablePlace } from "../chain/places.js";
import type { ChainFrame, GeneratedState, SlotValue } from "../chain/chain.js";
import { RuntimeFault } from "../errors.js";
import type { PendingReference } from "../native/operations/prepared-references.js";
import type { NativeValue } from "../native/values/native-value.js";
import { callTooDeep } from "../operations/support.js";
import { heldFamily } from "../chain/waiting-kinds.js";
import type { PlaceId, SessionState } from "./library.js";
import { type Yield, YIELD } from "./yield.js";

/** What a region returns to the driver when it saved itself at a call (`rt.call`): one frozen object. */
export type Call = typeof CALL;

export const CALL: { readonly call: true } = Object.freeze({ call: true });

/** What a function's region returns for a return without a value: one frozen object; its caller's destination gets `null`. */
export type Void = typeof VOID;

export const VOID: { readonly void: true } = Object.freeze({ void: true });

/** The call a region asked for (`rt.call`), which the driver takes when the region returns `rt.CALL`. */
export interface CallRequest {
  readonly args: readonly NativeValue[];
}

/**
 * Whether a transfer's own cleanup committed an event (`leaveActivations` grew the operation's event list), which Step
 * to event holds at its destination by (#4476): the driver reads it in the turn that takes the request, and nothing
 * keeps it.
 */
interface TransferCleanup {
  readonly cleanupCommitted: boolean;
}

/** A `goto` of a file a region asked for (`rt.gotoFile`), which the driver takes when the region returns `rt.GOTO`. */
export interface GotoRequest extends TransferCleanup {
  readonly goto: PlanDestination;
}

/** A file `call` a region asked for (`rt.callFile`), which the driver takes when the region returns `rt.CALL`. */
export interface CallFileRequest {
  readonly callFile: PlanDestination;
}

/** The end of a called file's activation a region asked for (`rt.end`), taken when the region returns `rt.GOTO`. */
export interface EndRequest extends TransferCleanup {
  readonly end: true;
}

/** A `goto` of a label a region asked for (`rt.gotoLabel`): its label's instruction, taken with `rt.GOTO`. */
export interface LabelRequest extends TransferCleanup {
  readonly label: number;
}

/**
 * The chain an author call is checked against and what a region asks the driver for, an author call or a transfer,
 * shared by the entries that record it and the driver, which takes it with the region's result.
 */
export interface ChainCalls {
  readonly chain: readonly ChainFrame[];
  /** The running region's number (`frameRegion`), which the driver sets as it calls the region; `0` between regions. */
  region: number;
  request: CallRequest | GotoRequest | CallFileRequest | EndRequest | LabelRequest | null;
}

/**
 * The entries of a region in the waiting form (`../chain/README.md`), which a session of generated code composes with
 * the library's: its frame saved at a resume place and loaded, whether its await still waits, and an author call. None
 * takes a constant: `await`, `due` and `save` take resume places (`2i`, `2i + 1`), not a `PlaceId`; `call` takes a
 * table place, and `fault` reads one from the error; `save`, `load` and `fault` take a frame.
 */
export interface AwaitEntries {
  readonly YIELD: Yield;
  readonly CALL: Call;
  readonly VOID: Void;
  /**
   * Whether the frame still waits at `place`, its defects a place no await `2i + 1` of the plan, then one not of the
   * running region (`inRegion`): with no foreground action, or once it settled, the frame goes on; else, an unadmitted
   * foreground kind a defect (`heldFamily`), whether the action's owner is that place, which a file conversion or lock,
   * owned by its re-entry, never is.
   */
  await(place: number): boolean;
  /**
   * `if (rt.due(Q)) { SAVE(Q); return rt.YIELD; }` at a boundary `Q` after an instruction that may start a block
   * without waiting, where `blockStartAfter` puts it, or at the way a head chose (`wayPlaces`); its defects a
   * place no boundary row of the plan, then one not of the running region (`inRegion`): it gives `blockMayStart`'s
   * answer at that instruction boundary, and changes nothing.
   */
  due(place: number): boolean;
  /**
   * `SAVE(place)`, its defects another frame than the running one, a place neither a resume row's nor an `exit`'s `2i`,
   * then one not of its region (`inRegion`): each entry of `values`, every non-promoted slot of the region at its
   * index, its value or `undefined` when unset or out of scope, written into the frame's slot list, the array kept, a
   * promoted slot, an elision or past the end, left alone; then the frame stands at `place`.
   */
  save(frame: ChainFrame, place: number, values: readonly SlotValue[]): void;
  /**
   * The running frame's slots as the region reloads them on entry, its slot list itself; another frame or no region
   * running is a defect.
   */
  load(frame: ChainFrame): SlotValue[];
  /**
   * An author call, `SAVE(2i); return rt.call(P, args);`, `P` the call's place, `args` the supplied arguments in
   * parameter order: an absent or foreign `P` a defect (`state.here`), then `TSR047` from `callTooDeep`, given the
   * count of frames above the chain's bottom root and `P`'s span, placed at `P`, then a pending request a defect; else
   * it records `args`, as given, for the driver's `push` and gives `rt.CALL`.
   */
  call(place: PlaceId, args: readonly NativeValue[]): Call;
  /**
   * A region's catch, `catch (e) { rt.fault(e, fr, [r0, , r2]); throw e; }`: anything but a `RuntimeFault` with a
   * place, not yet recorded, it leaves unwritten; else, its defects a place the table lacks (`tablePlace`), another
   * frame than the running one and a place not of its region (`inRegion`), it writes `values` as `save` does, unsets a
   * prepared reference's slot whose path has not ended, puts the frame at the place's `2i`, then records the fault.
   */
  fault(error: unknown, frame: ChainFrame, values: readonly SlotValue[]): void;
}

/**
 * The waiting entries of the session `state` is: `build` gives its await places and its table's places, `calls` is its
 * chain's.
 */
export function awaitEntries(
  state: SessionState<GeneratedState>,
  build: Pick<
    GeneratedBuild<unknown>,
    | "awaits"
    | "places"
    | "plan"
    | "regionSlots"
    | "rows"
    | "instructionRegions"
    | "placeRegions"
    | "unstoredHandles"
  >,
  calls: ChainCalls,
): AwaitEntries {
  const { awaits, places } = build;
  // The faults a catch has written its frame for, so that no later catch writes it again.
  const recorded = new WeakSet<RuntimeFault>();
  /** Throws unless the resume place `place` is the running frame's region's. */
  const ownResume = (place: number) =>
    inRegion(calls.region, instructionRegionOf(build, place), place, "resume place");
  /** Throws unless `frame`, which `save`, `fault` or `load` takes, is the running frame: the top one, while its region runs. */
  const running = (frame: ChainFrame) => {
    if (calls.region === 0 || frame !== calls.chain.at(-1))
      throw new Error("Generated code wrote a frame other than the running one.");
  };
  return {
    YIELD,
    CALL,
    VOID,
    await: (place) => {
      if (placeIn(awaits, place) === undefined)
        throw new Error(`The place ${place} is no await of the plan.`);
      ownResume(place);
      const action = state.snapshot.foregroundAction;
      if (action === null) return false;
      heldFamily(action.kind);
      return action.place === place;
    },
    due: (place) => {
      if (heldAt(build.rows.places, place)?.some((row) => row.role === "boundary") !== true)
        throw new Error(`The place ${place} is no boundary of the plan.`);
      ownResume(place);
      return (
        blockMayStart(state.snapshot, state.execution.blockRunning) &&
        !waitsForStore(build, state.snapshot, calls.chain.at(-1), place)
      );
    },
    save: (frame, place, values) => {
      running(frame);
      // An `exit` outside a root region can lack a resume row: its even place is admitted too.
      let saved = placeIn(build.rows.places, place);
      if (saved === undefined && place % 2 === 0) {
        const index = instructionOfPlace(place);
        if (build.plan.instructions[index]?.kind === "exit") saved = beforePlace(index);
      }
      if (saved === undefined)
        throw new Error(`Generated code saved its frame at ${place}, which no resume row holds.`);
      ownResume(place);
      writeSlots(frame, values);
      frame.place = saved;
    },
    load: (frame) => {
      running(frame);
      return frame.slots;
    },
    call: (place, args) => {
      state.here(place);
      const tooDeep = callTooDeep(
        calls.chain.length - 1,
        state.snapshot.maxCallDepth,
        "Function calls",
        state.span(place),
      );
      if (tooDeep !== null) throw tooDeep.at(place);
      if (calls.request !== null)
        throw new Error("A region called again before it returned rt.CALL for its call.");
      // An author call's arguments are each evaluated and copied by the caller unless the value is its own (`copy`),
      // then, once all are, type-checked by the caller in argument order where the plan gives the argument a type check
      // (`typeCheck`), all before `call`: `args` are kept as given.
      calls.request = { args };
      return CALL;
    },
    fault: (error, frame, values) => {
      if (!(error instanceof RuntimeFault) || error.place === null || recorded.has(error)) return;
      const place = tablePlace(places, error.place);
      running(frame);
      inRegion(calls.region, build.placeRegions[error.place], error.place, "place");
      writeSlots(frame, values);
      const slots = frame.slots;
      build.regionSlots(regionOf(frame)).forEach((slot, index) => {
        if (slot.kind !== "temporary" || slot.holds.kind !== "preparedReference") return;
        // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's.
        const reference = slots[index] as PendingReference | undefined;
        if (reference?.preparing !== null) slots[index] = undefined;
      });
      frame.place = beforePlace(place.instruction);
      recorded.add(error);
    },
  };
}

/**
 * Writes `values`, a region's slot map as `save` takes it, into `frame`'s slot list: each index present, the array
 * kept; a promoted slot, an elision or an index past the end of `values` left as it is.
 */
export function writeSlots(frame: ChainFrame, values: readonly SlotValue[]): void {
  const slots = frame.slots;
  for (let index = 0; index < values.length; index += 1)
    if (index in values) slots[index] = values[index];
}

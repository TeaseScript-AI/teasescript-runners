import type { EntryTrace } from "./trace-hooks.js";
import { beforePlace, heldAt } from "../../plan/instruction-places.js";
import { instructionSourcePath } from "../../plan/model.js";
import { interruptibleAction, resumedAction } from "../actions/interrupts.js";
import type { SessionState } from "../entries/library.js";
import { RuntimeFault } from "../errors.js";
import type { MediaHooks } from "../operations/media-lifecycle.js";
import { failSession } from "../operations/session-end.js";
import { checkResumed, resumeParkedAction, startBlock } from "../operations/timer-handlers.js";
import { createScopeRecord, type ScopeRecord } from "../snapshot/save-records.js";
import type { NativeValue } from "../native/values/native-value.js";
import { blockMayStart, reportBlockOverrun } from "../operations/timer-lifecycle.js";
import { type GeneratedBuild, regionRecordSlot } from "./build.js";
import {
  type BlockFrame,
  type ChainFrame,
  type GeneratedState,
  type PlaceOwner,
  runningBlock,
  type SlotValue,
} from "./chain.js";
import { type Creators, pruneCreators } from "./creators.js";
import { PARKED_KINDS } from "./waiting-kinds.js";

// A timer's, a button's or media's block on the chain: the start and return of `../operations/timer-handlers.ts`
// share the queue's and the interruption's part; the frame's part is here.

/**
 * Whether the first queued block starts at the resume place `place` of the top frame `frame`: a block may start in the
 * state (`blockMayStart`), and it is none of a play whose handle that frame has still to store. Such a one, due while
 * another block ran over the play's wait, starts at the boundary after the store (V30, Cues; #8388).
 */
export function blockStartsAt(
  build: Pick<GeneratedBuild<unknown>, "unstoredHandles">,
  state: GeneratedState,
  blockRunning: (state: GeneratedState) => boolean,
  frame: ChainFrame,
  place: number = frame.place,
): boolean {
  if (!blockMayStart(state, blockRunning)) return false;
  const slot = heldAt(build.unstoredHandles, place);
  const queued = state.pendingTimerHandlers[0]!;
  if (slot === undefined || !("mediaId" in queued)) return true;
  const handle = frame.slots[slot];
  return !(
    typeof handle === "object" &&
    handle !== null &&
    "mediaId" in handle &&
    handle.mediaId === queued.mediaId
  );
}

/**
 * Starts the first queued block: its expiry, cue or click is taken, the foreground action parked and the session
 * runs. Its frame stands on `chain` at its region's entry, every slot unset but its region
 * record, opened now, and a media block's own handle (`BlockRegion.self`), in its creator's activation, with the
 * records that creator shares.
 */
export function startChainBlock(
  state: GeneratedState,
  chain: ChainFrame[],
  build: Pick<GeneratedBuild<unknown>, "blocks">,
  creators: Creators,
  trace: EntryTrace | null,
): void {
  const queued = state.pendingTimerHandlers[0]!;
  const { handlerFunctionId } = queued;
  const creator =
    "timerId" in queued
      ? creators.timers.get(queued.timerId)
      : "buttonId" in queued
        ? creators.buttons.get(queued.buttonId)
        : creators.media.get(queued.mediaId);
  const mediaId = "mediaId" in queued ? queued.mediaId : null;
  const activation = creator?.activation;
  const region = build.blocks.get(handlerFunctionId);
  if (activation === undefined || activation === null || region === undefined)
    throw new Error(`The queued block of function ${handlerFunctionId} has no creator or region.`);
  const interruption = startBlock(state, (action) =>
    PARKED_KINDS.includes(action.kind) ? interruptibleAction(action) : null,
  );
  const slots = new Array<SlotValue>(region.slots.size).fill(undefined);
  const record = regionRecordSlot(region.slots);
  if (record !== null) slots[record] = createScopeRecord();
  const { self } = region;
  if (self !== null && mediaId !== null) {
    const handle: NativeValue = Object.freeze({ kind: "mediaHandle", mediaId });
    if ("slot" in self) slots[self.slot] = handle;
    else {
      // EVIDENCE: invariant: `BlockRegion.self` names the region's record, opened above, where a block shares it.
      const record = slots[self.record] as ScopeRecord;
      record.bindings.set(self.name, handle);
    }
  }
  chain.push({
    kind: "block",
    functionId: handlerFunctionId,
    place: region.entry,
    slots,
    activation,
    interruption,
    captures: creator!.captures.map(({ record }) => record),
  });
  // A media block's own handle is its declaration at the block's entry (#3027 step 7).
  if (self !== null && mediaId !== null)
    trace?.blockHandle(Object.freeze({ kind: "mediaHandle", mediaId }), self);
}

/**
 * Returns from the block on top of `chain`: its frame goes, and every block's
 * creator that nothing needs any longer goes (`pruneCreators`). A fault of the resumed action (`checkResumed`) fails the
 * session instead, at that action's await or re-entry instruction.
 */
export function returnFromChainBlock(
  state: SessionState<GeneratedState>,
  chain: ChainFrame[],
  build: Pick<GeneratedBuild<unknown>, "awaits" | "reentries" | "plan">,
  creators: Creators,
): boolean {
  // EVIDENCE: invariant: the driver returns from a block only when its frame is the top one.
  const frame = chain.pop() as BlockFrame;
  const snapshot = state.snapshot;
  const { awaits, reentries, plan } = build;
  const instructionOf = ({ place }: PlaceOwner): number => {
    const known = awaits.get(place) ?? reentries.get(place);
    if (known === undefined)
      throw new Error(`The place ${place} is neither an await nor a re-entry of the plan.`);
    return known.instruction;
  };
  try {
    resumeParkedAction(
      snapshot,
      frame.interruption,
      (action, stoodStillMs) => resumedAction(action, stoodStillMs),
      (resumed) =>
        checkResumed(resumed, snapshot.currentSessionTimeMs, plan, instructionOf(resumed)),
    );
  } catch (error) {
    if (!(error instanceof RuntimeFault)) throw error;
    // The frame below waited at the action's await or re-entry, its slots saved there; it stands at its instruction.
    const instruction = instructionOf(frame.interruption.suspendedAction!);
    chain.at(-1)!.place = beforePlace(instruction);
    pruneCreators(creators, snapshot, chain);
    const path = error.path ?? instructionSourcePath(plan, instruction);
    failSession(snapshot, error.toInfo(), path, state.events, null);
    return false;
  }
  reportBlockOverrun(plan, snapshot, frame.interruption, state.events);
  pruneCreators(creators, snapshot, chain);
  return true;
}

/**
 * The release of the media wait the running block on `chain` parked: `settle`'s settlement, the wait then gone from the
 * block's interruption, so the block's return continues after the play; `null`,
 * the interruption kept, while no block runs, its parked action is no media wait, or `settle` does not release it.
 */
export function releaseParkedMedia(
  chain: readonly ChainFrame[],
): MediaHooks<GeneratedState>["releaseParked"] {
  return (_state, settle) => {
    const block = runningBlock(chain);
    const parked = block?.interruption.suspendedAction;
    if (block === undefined || parked?.kind !== "mediaPlayback") return null;
    const settlement = settle(parked);
    if (settlement !== null) block.interruption = { ...block.interruption, suspendedAction: null };
    return settlement;
  };
}

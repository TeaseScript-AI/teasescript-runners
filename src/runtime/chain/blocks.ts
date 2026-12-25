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
import { noteBlockAbove, reportBlockOverrun } from "../operations/timer-lifecycle.js";
import { type GeneratedBuild, regionRecordSlot } from "./build.js";
import {
  type BlockFrame,
  type ChainFrame,
  type GeneratedState,
  innermostBlock,
  parkedActions,
  type PlaceOwner,
  runningBlocks,
  type SlotValue,
} from "./chain.js";
import { type Creators, pruneCreators } from "./creators.js";
import { PARKED_KINDS } from "./waiting-kinds.js";

// A timer's, a button's or media's block on the chain: the start and return of `../operations/timer-handlers.ts`
// share the queue's and the interruption's part; the frame's part is here.

/** A queued block of a session of generated code. */
type Queued = GeneratedState["pendingTimerHandlers"][number];

/**
 * The queued block that may start now (#8508): while no block runs, the oldest of the higher level, else the oldest;
 * while a basic one runs, the oldest of the higher level; `null` for none, and for every other state no block starts
 * in: an ended session, an answer its consumer has still to take, a foreground step that cannot be interrupted.
 */
export function nextBlock(
  state: GeneratedState,
  chain: readonly ChainFrame[],
  { higherBlocks }: Pick<GeneratedBuild<unknown>, "higherBlocks">,
): Queued | null {
  const queue = state.pendingTimerHandlers;
  const foreground = state.foregroundAction;
  if (
    queue.length === 0 ||
    (state.status !== "ready" && state.status !== "running" && state.status !== "waiting") ||
    state.interactionResultHandoff !== null ||
    (foreground !== null && interruptibleAction(foreground) === null)
  )
    return null;
  const running = innermostBlock(chain);
  if (running !== undefined && (higherBlocks.size === 0 || higherBlocks.has(running.functionId)))
    return null;
  const higher = queue.find((queued) => higherBlocks.has(queued.handlerFunctionId));
  return higher ?? (running === undefined ? queue[0]! : null);
}

/**
 * Whether `queued`, which may start now (`nextBlock`), starts at the resume place `place` of the top frame `frame`:
 * not where it is of a play whose handle that frame has still to store. Such a one, due while another block ran over
 * the play's wait, starts at the boundary after the store (V30, Cues; #8388).
 */
export function blockStartsAt(
  build: Pick<GeneratedBuild<unknown>, "unstoredHandles">,
  queued: Queued,
  frame: ChainFrame,
  place: number = frame.place,
): boolean {
  const slot = heldAt(build.unstoredHandles, place);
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
 * Starts the queued block `queued`: its expiry, cue or click is taken, the foreground action parked and the session
 * runs. Its frame stands on `chain` at its region's entry, every slot unset but its region
 * record, opened now, its creator's call's kind, and a media block's own handle (`BlockRegion.self`), in its creator's
 * activation, with the records that creator shares.
 */
export function startChainBlock(
  state: GeneratedState,
  queued: Queued,
  chain: ChainFrame[],
  build: Pick<GeneratedBuild<unknown>, "blocks">,
  creators: Creators,
  trace: EntryTrace | null,
): void {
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
  const interruption = startBlock(state, queued, (action) =>
    PARKED_KINDS.includes(action.kind) ? interruptibleAction(action) : null,
  );
  const slots = new Array<SlotValue>(region.slots.size).fill(undefined);
  if (region.slots.callKind !== null) slots[region.slots.callKind] = creator!.callKind;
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
 * Notes on the block `left` ran over, if it still runs, that `left` is gone from `chain`: returned, or removed by a
 * transfer (`noteBlockAbove`).
 */
export function noteBlockGone(chain: readonly ChainFrame[], left: BlockFrame, nowMs: number): void {
  const below = innermostBlock(chain);
  if (below !== undefined) noteBlockAbove(below.interruption, left.interruption.startedAtMs, nowMs);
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
  noteBlockGone(chain, frame, snapshot.currentSessionTimeMs);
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
    failSession(snapshot, error.toInfo(), path, state.events, parkedActions(chain));
    return false;
  }
  reportBlockOverrun(plan, snapshot, frame.interruption, state.events, parkedActions(chain));
  pruneCreators(creators, snapshot, chain);
  return true;
}

/**
 * The release of a media wait a running block on `chain` parked: `settle`'s settlement, the wait then gone from that
 * block's interruption, so its return continues after the play; `null`, the interruptions kept, where no block parked a
 * media wait that `settle` releases.
 */
export function releaseParkedMedia(
  chain: readonly ChainFrame[],
): MediaHooks<GeneratedState>["releaseParked"] {
  return (_state, settle) => {
    for (const block of runningBlocks(chain)) {
      const parked = block.interruption.suspendedAction;
      const settlement = parked?.kind === "mediaPlayback" ? settle(parked) : null;
      if (settlement === null) continue;
      block.interruption = { ...block.interruption, suspendedAction: null };
      return settlement;
    }
    return null;
  };
}

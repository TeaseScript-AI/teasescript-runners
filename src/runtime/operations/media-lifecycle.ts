import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { SourceSpan } from "../../source.js";
import type {
  SessionMediaAction,
  MediaPlaybackActionOf,
  MediaPlaybackSettlementOf,
  RuntimeMediaPlaybackSettlementSnapshot,
  RuntimeMediaSettlementSnapshot,
} from "../actions/model.js";
import type { ActionCompletedEvent, DeveloperWarningEvent } from "../events.js";
import {
  commitMediaEvent,
  isActiveMedia,
  mediaCuePointMs,
  mediaEndMs,
  nextMediaEvent,
  settledMediaRecord,
  stopMedia,
  type MediaHandleRecord,
  type MediaTimelineEvent,
} from "../background/media.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  type ParkedActions,
  assertEventSequenceCapacity,
  owedCompletionEvents,
  settlementSequence,
  takeSequenceOwing,
} from "./support.js";
import { copySpan } from "../../plan/source-location.js";
import type { CatchUpState, CompletionSink, SettlementOwnerOf } from "./catch-up-state.js";
import { queueDueBlock } from "./due-blocks.js";

// Media's lifecycle over a session's state: the rules the session calls, giving its own `MediaHooks`.

export type MediaWaitOutcome = RuntimeMediaPlaybackSettlementSnapshot["outcome"];

/** The session fields media's rules read and write, of a session whose waits carry `Owner`'s fields. */
export type MediaState<Owner extends object> = CatchUpState<Owner> &
  Pick<RuntimeSnapshot, "settledMedia">;

/** A media wait of a session of state `S`, and its settlement. */
type MediaWaitIn<S> = MediaPlaybackActionOf<SettlementOwnerOf<S>>;
type MediaWaitSettlementIn<S> = MediaPlaybackSettlementOf<SettlementOwnerOf<S>>;

/** Where media's lifecycle puts the completions it publishes in a session of state `S`: catch-up's sink. */
export type MediaEvents<S> = CompletionSink<SettlementOwnerOf<S>>;

/** Where media's rules put a developer warning. */
export interface MediaWarnings {
  push(event: DeveloperWarningEvent): void;
}

/** What media's rules leave to a session of state `S`: where code stands, and what its blocks keep. */
export interface MediaHooks<in out S extends MediaState<SettlementOwnerOf<S>>> {
  /** The actions the running blocks parked, whose completion events stay reserved. */
  parked(state: S): ParkedActions;
  /** The owner fields a settled media wait records. */
  waitOwner(action: MediaWaitIn<S>): SettlementOwnerOf<S>;
  /** Where the script goes on once its foreground media wait settled. */
  continueAfter(state: S, settlement: MediaWaitSettlementIn<S>): void;
  /**
   * The settlement of a media wait a running block parked, made by `settle` (`null`: it does not release that wait),
   * with that block's return then continuing after the play; `null` when it releases none.
   */
  releaseParked(
    state: S,
    settle: (action: MediaWaitIn<S>) => MediaWaitSettlementIn<S> | null,
  ): MediaWaitSettlementIn<S> | null;
  /** Drops what only media's blocks kept, once media settled or lost its queued blocks. */
  sweep(state: S): void;
  /** Queues `media`'s cue or finish block `functionId`, due now. */
  queueCue(state: S, media: SessionMediaAction["media"], functionId: number): void;
}

/** Whether `action` is background media. */
function isMediaAction(action: { readonly kind: string }): action is SessionMediaAction {
  return action.kind === "media";
}

/** The active background action of a media handle, if the media is still running or paused. */
export function activeMediaAction<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
  mediaId: number,
): SessionMediaAction | undefined {
  return snapshot.backgroundActions.find(
    (action): action is SessionMediaAction =>
      isMediaAction(action) && action.media.mediaId === mediaId,
  );
}

export function mediaRecord<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
  mediaId: number,
): MediaHandleRecord | undefined {
  return (
    activeMediaAction(snapshot, mediaId)?.media ??
    snapshot.settledMedia.find((media) => media.mediaId === mediaId)
  );
}

/** The video that occupies the Stage, if any. */
function activeStageVideo<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
): SessionMediaAction | undefined {
  return snapshot.backgroundActions.find(
    (action): action is SessionMediaAction =>
      isMediaAction(action) && action.media.media === "video" && isActiveMedia(action.media),
  );
}

export function mediaSpan(facts: ProgramFacts, owningInstruction: number): SourceSpan {
  return copySpan(facts.sites[owningInstruction]?.span ?? facts.mainSpan);
}

/** A developer warning event on a session's state, its sequence leaving room for its owed completions. */
export function warnMedia<S extends MediaState<SettlementOwnerOf<S>>>(
  state: S,
  events: MediaWarnings,
  code: DeveloperWarningCode,
  message: string,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  const sequence = takeSequenceOwing(state, owedCompletionEvents(state, hooks.parked(state)));
  events.push(developerWarning(sequence, code, message, span));
}

function developerWarning(
  sequence: number,
  code: DeveloperWarningCode,
  message: string,
  span: SourceSpan | PlanSourceLocation,
): DeveloperWarningEvent {
  return Object.freeze({
    kind: "developerWarning",
    sequence,
    severity: "warning",
    code,
    message,
    span: copySpan(span),
  } satisfies DeveloperWarningEvent);
}

/**
 * Commits one timeline event at the current scene time: the cue blocks it reaches are queued in source order, and a
 * natural finish queues the `finish` block and settles the media and any wait on it.
 */
export function applyMediaEvent<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts | null,
  snapshot: S,
  action: SessionMediaAction,
  event: MediaTimelineEvent,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  const media = action.media;
  const outcome = commitMediaEvent(media, event);
  for (const functionId of outcome.cueFunctionIds) {
    hooks.queueCue(snapshot, media, functionId);
  }
  if (outcome.finished) {
    if (media.finishFunctionId !== null) {
      hooks.queueCue(snapshot, media, media.finishFunctionId);
    }
    settleMediaAction(facts, snapshot, action, events, span, hooks);
  }
}

/**
 * Commits this media's events due before the current scene time, or, with `includeNow`, also its arrivals due exactly
 * now. A script operation commits the earlier events before changing the media, so playback that already reached a
 * boundary is never lost; events due exactly now belong to catch-up order, where they may follow other work due now.
 */
export function drainMediaEvents<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts | null,
  snapshot: S,
  action: SessionMediaAction,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
  includeNow = false,
): void {
  const now = snapshot.currentSessionTimeMs;
  while (snapshot.backgroundActions.includes(action)) {
    const event = nextMediaEvent(action.media);
    if (
      event === null ||
      event.dueAtMs === null ||
      event.dueAtMs > now ||
      (event.dueAtMs === now && (!includeNow || event.kind === "departure"))
    )
      return;
    applyMediaEvent(facts, snapshot, action, event, events, span, hooks);
  }
}

/**
 * Ends media: its media events due before now first (`drainMediaEvents`), which may finish it; then, if it is still
 * active, a stop that drops its queued, not yet started cue blocks, `finish` not run.
 */
export function stopMediaAction<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts | null,
  snapshot: S,
  action: SessionMediaAction,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  drainMediaEvents(facts, snapshot, action, events, span, hooks);
  if (!snapshot.backgroundActions.includes(action)) return;
  stopMedia(action.media, snapshot.currentSessionTimeMs);
  dropQueuedCues(snapshot, action.media.mediaId);
  settleMediaAction(facts, snapshot, action, events, span, hooks);
}

/**
 * `stop()` on a media handle; its outcomes by state: `../expression-rules/README.md`, "Handle methods and writes by state".
 */
export function stopMediaHandle<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
  mediaId: number,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  const action = activeMediaAction(snapshot, mediaId);
  if (action !== undefined) stopMediaAction(null, snapshot, action, events, span, hooks);
  if (mediaRecord(snapshot, mediaId)?.state === "finished") {
    dropQueuedCues(snapshot, mediaId);
    hooks.sweep(snapshot);
  }
}

/**
 * `stopAudio`: each running or paused audio, in start order, ended as `stopMediaAction` ends it; video plays on.
 * Returns the IDs of the audio it found running or paused.
 */
export function stopAllAudio<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts,
  snapshot: S,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): number[] {
  const audio = snapshot.backgroundActions
    .filter(
      (action): action is SessionMediaAction =>
        isMediaAction(action) && action.media.media === "audio",
    )
    .sort((left, right) => left.media.mediaId - right.media.mediaId);
  for (const action of audio) stopMediaAction(facts, snapshot, action, events, span, hooks);
  return audio.map((action) => action.media.mediaId);
}

/** Ends the active Stage video, if any, as `stopMediaAction` ends media, for `showImage`, `hideImage` or a video. */
export function stopStageVideo<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts | null,
  snapshot: S,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  const video = activeStageVideo(snapshot);
  if (video !== undefined) stopMediaAction(facts, snapshot, video, events, span, hooks);
}

function dropQueuedCues(
  snapshot: { readonly pendingTimerHandlers: object[] },
  mediaId: number,
): void {
  for (let index = snapshot.pendingTimerHandlers.length - 1; index >= 0; index -= 1) {
    const invocation = snapshot.pendingTimerHandlers[index]!;
    if ("mediaId" in invocation && invocation.mediaId === mediaId) {
      snapshot.pendingTimerHandlers.splice(index, 1);
    }
  }
}

/**
 * Removes finished or stopped media from background work, keeps what its handle reads, publishes its `actionCompleted`,
 * and releases a script waiting on it. Media settlements are not retained as `lastSettlement`.
 */
function settleMediaAction<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts | null,
  snapshot: S,
  action: SessionMediaAction,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  const settlementKind = action.media.state;
  if (settlementKind !== "finished" && settlementKind !== "stopped") {
    throw new Error("Only finished or stopped media can settle.");
  }
  assertEventSequenceCapacity(snapshot, 1);
  const completionEventSequence = settlementSequence(snapshot, action, hooks.parked(snapshot));
  snapshot.backgroundActions.splice(snapshot.backgroundActions.indexOf(action), 1);
  snapshot.settledMedia.push(settledMediaRecord(action.media));
  hooks.sweep(snapshot);
  const settlement: RuntimeMediaSettlementSnapshot = Object.freeze({
    actionId: action.actionId,
    actionKind: "media",
    settlementKind,
    mediaId: action.media.mediaId,
    owningInstruction: action.owningInstruction,
    requestEventSequence: action.requestEventSequence,
    completionEventSequence,
    completedAtMs: snapshot.currentSessionTimeMs,
  });
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: completionEventSequence,
      settlement,
      span: copySpan(span),
    } satisfies ActionCompletedEvent<SettlementOwnerOf<S>>),
  );
  releaseMediaWait(
    facts,
    snapshot,
    action.media.mediaId,
    action.media.loaded ? settlementKind : "failed",
    events,
    span,
    hooks,
  );
}

/**
 * Settles a script wait on `mediaId`, in the foreground or suspended under an interrupt block. `loaded` releases only
 * a wait for the load result; an ending media releases any wait.
 */
export function releaseMediaWait<S extends MediaState<SettlementOwnerOf<S>>>(
  facts: ProgramFacts | null,
  snapshot: S,
  mediaId: number,
  outcome: MediaWaitOutcome,
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  hooks: MediaHooks<S>,
): void {
  // An async play waits only for a usable load: anything else ends its wait as a failed load.
  const outcomeFor = (action: MediaWaitIn<S>): MediaWaitOutcome =>
    action.until === "loaded" && outcome !== "loaded" ? "failed" : outcome;
  const releases = (
    action: { readonly kind: string } | null | undefined,
  ): action is MediaWaitIn<S> => {
    if (action?.kind !== "mediaPlayback") return false;
    // EVIDENCE: invariant: a session's action of kind `mediaPlayback` is its media wait.
    const wait = action as MediaWaitIn<S>;
    return wait.mediaId === mediaId && (outcome !== "loaded" || wait.until === "loaded");
  };
  const foreground = snapshot.foregroundAction;
  if (releases(foreground)) {
    // A foreground wait settles only through Playroom reports and due work, which always supply the play's facts.
    if (facts === null)
      throw new Error("A foreground media wait settled without its play's facts.");
    const settlement = mediaWaitSettlement(snapshot, foreground, outcomeFor(foreground), hooks);
    snapshot.foregroundAction = null;
    snapshot.lastSettlement = settlement;
    snapshot.status = "running";
    hooks.continueAfter(snapshot, settlement);
    pushWaitCompletion(events, span, settlement);
    return;
  }
  // A media wait keeps watching its media while a block runs: the continuation runs once the block returns normally,
  // and the settlement is not retained.
  const parked = hooks.releaseParked(snapshot, (suspended) =>
    releases(suspended)
      ? mediaWaitSettlement(snapshot, suspended, outcomeFor(suspended), hooks)
      : null,
  );
  if (parked !== null) pushWaitCompletion(events, span, parked);
}

function mediaWaitSettlement<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
  action: MediaWaitIn<S>,
  outcome: MediaWaitOutcome,
  hooks: MediaHooks<S>,
): MediaWaitSettlementIn<S> {
  assertEventSequenceCapacity(snapshot, 1);
  // EVIDENCE: invariant: these are every field of a settled media wait but its owner's, which `waitOwner` gives.
  return Object.freeze({
    actionId: action.actionId,
    actionKind: "mediaPlayback",
    settlementKind: "completed",
    outcome,
    mediaId: action.mediaId,
    ...hooks.waitOwner(action),
    requestEventSequence: action.requestEventSequence,
    completionEventSequence: settlementSequence(snapshot, action, hooks.parked(snapshot)),
    completedAtMs: snapshot.currentSessionTimeMs,
  }) as MediaWaitSettlementIn<S>;
}

function pushWaitCompletion<S>(
  events: MediaEvents<S>,
  span: SourceSpan | PlanSourceLocation,
  settlement: MediaWaitSettlementIn<S>,
): void {
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: settlement.completionEventSequence,
      settlement,
      span: copySpan(span),
    } satisfies ActionCompletedEvent<SettlementOwnerOf<S>>),
  );
}

/**
 * Queues `entry()`, media `mediaId`'s block `handlerFunctionId` due at `dueAtMs`, in due order; consecutive invocations
 * of the same block for the same media share one entry, `entry` made only for a new one.
 */
export function queueMediaCue<
  I extends { readonly dueAtMs: number; readonly handlerFunctionId: number; count: number },
>(queue: I[], mediaId: number, handlerFunctionId: number, dueAtMs: number, entry: () => I): void {
  queueDueBlock(
    queue,
    dueAtMs,
    (previous) =>
      "mediaId" in previous &&
      previous.mediaId === mediaId &&
      previous.handlerFunctionId === handlerFunctionId,
    entry,
  );
}

/** Cue points outside the active range never fire; tell the developer once the range is known. */
export function warnUnreachableCues<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
  action: SessionMediaAction,
  span: SourceSpan,
  events: MediaWarnings,
  hooks: MediaHooks<S>,
): void {
  const media = action.media;
  const end = mediaEndMs(media);
  for (const cue of media.cues) {
    const point = mediaCuePointMs(media, cue);
    if (point < media.startAtMs || point > end) {
      warnMedia(
        snapshot,
        events,
        "TSW012",
        `Media cue '${cue.kind} ${cue.offsetMs} ms' lies outside the playback range of "${media.source}" and never runs.`,
        span,
        hooks,
      );
    }
  }
}

/**
 * Script end and `exit` stop all media; `stopAllTimersForSessionEnd`, which runs first, drops the queued blocks. Like
 * timers, this is cleanup of the ended session rather than individual settlements, so no events are emitted. The last
 * Stage image stays.
 */
export function stopAllMediaForSessionEnd<S extends MediaState<SettlementOwnerOf<S>>>(
  snapshot: S,
): void {
  for (let index = snapshot.backgroundActions.length - 1; index >= 0; index -= 1) {
    const action = snapshot.backgroundActions[index]!;
    if (!isMediaAction(action)) continue;
    stopMedia(action.media, snapshot.currentSessionTimeMs);
    snapshot.backgroundActions.splice(index, 1);
    snapshot.settledMedia.push(settledMediaRecord(action.media));
  }
}

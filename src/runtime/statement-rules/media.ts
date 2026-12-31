import { exactDurationMilliseconds } from "../values/temporal-operations.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import {
  blockingRepeatMessage,
  FINISH_NEVER_RUNS_MESSAGE,
  fileReferenceRule,
  isMediaPosition,
  isMediaRange,
  isMediaRepeatCount,
  isMediaVolume,
  isRepeatBudget,
  MEDIA_REPEAT_COUNT_RULE,
  MEDIA_REPEAT_RULE,
  mediaPositionMessage,
  mediaRangeMessage,
  mediaVolumeMessage,
} from "../../handle-rules.js";
import { fault, ownFault } from "../errors.js";
import {
  assertCounterCanAdvance,
  assertEventSequenceCapacity,
  owedCompletionEvents,
  takeSequenceOwing,
} from "../operations/support.js";
import type { ActionRequestedEvent } from "../events.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  ACTION_COMPLETION_EVENTS,
  type ActionOwnerField,
  type RuntimeMediaActionSnapshot,
  type RuntimeMediaPlaybackActionSnapshot,
  type SessionMediaAction,
} from "../actions/model.js";
import type { RequestOwnerOf, SettlementOwnerOf } from "../operations/catch-up-state.js";
import {
  type MediaEvents,
  type MediaHooks,
  type MediaState,
  type MediaWarnings,
  stopMediaAction,
  stopStageVideo,
  warnMedia,
} from "../operations/media-lifecycle.js";
import {
  cloneMedia,
  type MediaCore,
  type RuntimeMediaRepeatSnapshot,
} from "../background/media.js";
import { describeShownValue } from "../values/value-types.js";
import { isAnyDuration } from "../../values/value-predicates.js";
import { formatDuration } from "../../duration.js";
import { durationFix } from "./support.js";
import { type SourceSpan } from "../expression-rules/support.js";
import { copySpan } from "../../plan/source-location.js";

// Stage images, audio, and video.

/** `TSW011`'s text: a `showImage` whose value is `null`, as a `tagged` pick's is where no image matches. */
export const NO_STAGE_IMAGE =
  "showImage got no image, so the Stage shows none: its value is null, or no image matches its tags.";

/** The image `showImage` shows: text, or `null`, which clears the Stage; anything else fails `TSR050` at `span`. */
export function stageImageOf(image: SerializableRuntimeValue, span: SourceSpan): string | null {
  if (image !== null && typeof image !== "string")
    throw fault(
      "TSR050",
      `${fileReferenceRule("showImage")}, but this is ${describeShownValue(image)}.`,
      span,
    );
  return image;
}

/** A media position or duration: a duration value, finite and not negative. */
function mediaMilliseconds(
  value: SerializableRuntimeValue,
  subject: string,
  span: SourceSpan,
): number {
  const milliseconds = isAnyDuration(value)
    ? exactDurationMilliseconds(value, subject, span)
    : Number.NaN;
  if (!isMediaPosition(milliseconds)) {
    throw fault(
      "TSR050",
      typeof value === "number"
        ? `A media position is a duration, but this is ${describeShownValue(value)}. ${durationFix(value, "30 s")}`
        : mediaPositionMessage(subject, describeShownValue(value)),
      span,
    );
  }
  return milliseconds;
}

/** A play's repeat as its instruction gives it: a fixed form, or the span of the operand it evaluates. */
export type MediaRepeatForm =
  | { readonly kind: "once" }
  | { readonly kind: "indefinite" }
  | { readonly kind: "times"; readonly span: SourceSpan }
  | { readonly kind: "value"; readonly span: SourceSpan };

function mediaRepeat(
  repeat: MediaRepeatForm,
  value: SerializableRuntimeValue,
): RuntimeMediaRepeatSnapshot {
  if (repeat.kind === "once" || repeat.kind === "indefinite") return { kind: repeat.kind };
  if (repeat.kind === "times") {
    if (typeof value !== "number" || !isMediaRepeatCount(value)) {
      throw fault(
        "TSR050",
        `${MEDIA_REPEAT_COUNT_RULE}, but this is ${describeShownValue(value)}.`,
        repeat.span,
      );
    }
    return { kind: "count", passes: value };
  }
  if (value === true) return { kind: "indefinite" };
  if (value === false) return { kind: "once" };
  if (isAnyDuration(value)) {
    // A calendar duration has no fixed length (ADR 0026), whatever its parts.
    const milliseconds = exactDurationMilliseconds(value, "A repeat budget", repeat.span);
    if (isRepeatBudget(milliseconds)) return { kind: "budget", milliseconds };
  }
  throw fault(
    "TSR050",
    `${MEDIA_REPEAT_RULE}, but this is ${describeShownValue(value)}.`,
    repeat.span,
  );
}

/** What a play's checks and records read of its instruction: its form, its options' presence, and their spans. */
export interface MediaPlay {
  readonly media: "audio" | "video";
  readonly async: boolean;
  readonly repeat: MediaRepeatForm;
  readonly file: SourceSpan;
  /** An option's span, or `null` when it is omitted: a supplied option that evaluates to `null` is still checked. */
  readonly startAt: SourceSpan | null;
  readonly endAt: SourceSpan | null;
  readonly volume: SourceSpan | null;
  /** In block order, each with its position's span. */
  readonly cues: readonly {
    readonly kind: "at" | "beforeEnd";
    readonly functionId: number;
    readonly span: SourceSpan;
  }[];
  readonly finishFunctionId: number | null;
  /** The instruction's own span. */
  readonly span: SourceSpan;
}

/** A play's evaluated operands, in the plan's order; an omitted one is `null`, its `MediaPlay` span saying so. */
export interface MediaOperands {
  readonly file: SerializableRuntimeValue;
  /** A `times` or `value` repeat's value; `null` for a fixed form. */
  readonly repeat: SerializableRuntimeValue;
  readonly startAt: SerializableRuntimeValue;
  readonly endAt: SerializableRuntimeValue;
  readonly volume: SerializableRuntimeValue;
  /** One per cue, in block order. */
  readonly offsets: readonly SerializableRuntimeValue[];
}

/** What a session gives a play of its own: where it stands, who plays it, and where its records and the script go. */
export interface MediaRequest<S, Creator extends object> {
  /** The play's instruction, which its background media names for provenance. */
  readonly owningInstruction: number;
  /** The fields its media record holds between `mediaId` and `media`, once the checks passed. */
  creator(): Creator;
  /**
   * Puts background media `action` in the session's background actions, gives the script its handle, then publishes its
   * `actionRequested` event; gives the record as the session's.
   */
  place(action: RequestedMedia<Creator>): SessionMediaAction;
  /** The owner fields of its wait, which a session's wait records after its action ID. */
  waitOwner(): RequestOwnerOf<S>;
  /** Makes `wait` the session's foreground action, the session waiting, then publishes its `actionRequested` event. */
  wait(wait: RequestedMediaWait<RequestOwnerOf<S>>): void;
  /** Moves the script past a play that waits for nothing. */
  advance(): void;
}

/** Background media a play records: `Creator`'s fields stand between its ID and its form, in a snapshot's order. */
export type RequestedMedia<Creator extends object> = Omit<RuntimeMediaActionSnapshot, "media"> & {
  readonly media: MediaCore & Creator;
};

/** A media wait a play records: `Owner`'s fields stand after its action ID, as a snapshot's record orders them. */
export type RequestedMediaWait<Owner extends object> = Omit<
  RuntimeMediaPlaybackActionSnapshot,
  ActionOwnerField
> &
  Owner;

/** The `actionRequested` event of a play's media or wait, any session's, holding a copy of it. */
export function mediaRequested<Action extends RequestedMedia<object> | RequestedMediaWait<object>>(
  action: Action,
  span: SourceSpan,
): Omit<ActionRequestedEvent<object>, "action"> & { readonly action: Action } {
  return Object.freeze({
    kind: "actionRequested",
    sequence: action.requestEventSequence,
    action: "media" in action ? { ...action, media: cloneMedia(action.media) } : { ...action },
    span: copySpan(span),
  });
}

/**
 * A play's wait in any session's state, its request's sequence taken: `owner()`'s fields after its action ID, as
 * a snapshot's record orders them. Takes the action's number.
 */
function requestedMediaWait<Owner extends object>(
  state: Pick<RuntimeSnapshot, "nextActionId" | "currentSessionTimeMs">,
  fields: Pick<RuntimeMediaPlaybackActionSnapshot, "mediaId" | "until" | "requestEventSequence">,
  owner: () => Owner,
): RequestedMediaWait<Owner> {
  const head: Pick<RuntimeMediaPlaybackActionSnapshot, "kind" | "actionId"> = {
    kind: "mediaPlayback",
    actionId: state.nextActionId,
  };
  const tail: Omit<RuntimeMediaPlaybackActionSnapshot, ActionOwnerField | keyof typeof head> = {
    createdAtMs: state.currentSessionTimeMs,
    mediaId: fields.mediaId,
    until: fields.until,
    requestEventSequence: fields.requestEventSequence,
  };
  const wait: RequestedMediaWait<Owner> = Object.freeze(Object.assign({}, head, owner(), tail));
  state.nextActionId += 1;
  return wait;
}

/** A session state a play can request media in. */
export type MediaRequestState<S> = MediaState<SettlementOwnerOf<S>> &
  Pick<RuntimeSnapshot, "nextActionId" | "nextMediaId">;

/**
 * A play of any session, its operands evaluated in plan order: they are validated before any state changes. Then the
 * background media, its handle, and its event; a `null` file stops it at once with a developer warning; otherwise the
 * script waits on it, an async play until the load result, a blocking play until the media ends. A new video first
 * replaces an active Stage video. Gives the media's ID.
 */
export function mediaRequest<S extends MediaRequestState<S>, Creator extends object>(
  facts: ProgramFacts,
  snapshot: S,
  play: MediaPlay,
  operands: MediaOperands,
  events: MediaEvents<S> & MediaWarnings,
  hooks: MediaHooks<S>,
  request: MediaRequest<S, Creator>,
): number {
  const { file, startAt, endAt, volume } = operands;
  if (file !== null && typeof file !== "string") {
    throw fault(
      "TSR050",
      `${fileReferenceRule(play.media === "audio" ? "playAudio" : "playVideo")}, but this is ${describeShownValue(file)}.`,
      play.file,
    );
  }
  const repeat = mediaRepeat(play.repeat, operands.repeat);
  if (!play.async && repeat.kind === "indefinite") {
    throw fault(
      "TSR050",
      blockingRepeatMessage(play.media === "audio" ? "playAudio" : "playVideo"),
      play.span,
    );
  }
  if (repeat.kind === "indefinite" && play.finishFunctionId !== null) {
    throw fault("TSR050", FINISH_NEVER_RUNS_MESSAGE, play.span);
  }
  // A supplied option is validated even when it evaluates to null; only an omitted option takes its default.
  const startAtMs = play.startAt === null ? 0 : mediaMilliseconds(startAt, "startAt", play.startAt);
  const endAtMs = play.endAt === null ? null : mediaMilliseconds(endAt, "endAt", play.endAt);
  if (play.endAt !== null && endAtMs !== null && !isMediaRange(startAtMs, endAtMs)) {
    throw fault(
      "TSR050",
      mediaRangeMessage(
        describeShownValue(endAt),
        play.startAt === null ? formatDuration(0) : describeShownValue(startAt),
      ),
      play.endAt,
    );
  }
  if (play.volume !== null && !isMediaVolume(volume)) {
    throw fault("TSR050", mediaVolumeMessage(describeShownValue(volume)), play.volume);
  }
  const cues = play.cues.map((cue, index) => ({
    kind: cue.kind,
    offsetMs: mediaMilliseconds(operands.offsets[index]!, `${cue.kind} position`, cue.span),
    functionId: cue.functionId,
  }));
  if (
    !Number.isSafeInteger(snapshot.nextActionId) ||
    snapshot.nextActionId >= Number.MAX_SAFE_INTEGER - 1
  ) {
    throw ownFault("TSR051", "The session has used up its action numbers.", play.span);
  }
  assertCounterCanAdvance(snapshot.nextMediaId, "nextMediaId");
  // Two requests, their eventual completions, a possible warning, and the other active actions' completions.
  assertEventSequenceCapacity(
    snapshot,
    2 +
      ACTION_COMPLETION_EVENTS.media +
      ACTION_COMPLETION_EVENTS.mediaPlayback +
      1 +
      owedCompletionEvents(snapshot, hooks.parked(snapshot)),
    play.span,
  );
  const creator = request.creator();
  if (play.media === "video") stopStageVideo(facts, snapshot, events, play.span, hooks);
  const mediaId = snapshot.nextMediaId;
  const sequence = (): number =>
    takeSequenceOwing(snapshot, owedCompletionEvents(snapshot, hooks.parked(snapshot)));
  const head: Omit<RuntimeMediaActionSnapshot, "media"> = {
    kind: "media",
    actionId: snapshot.nextActionId,
    owningInstruction: request.owningInstruction,
    createdAtMs: snapshot.currentSessionTimeMs,
    requestEventSequence: sequence(),
  };
  const form: Omit<MediaCore, "mediaId"> = {
    media: play.media,
    source: file ?? "",
    state: "running",
    loaded: false,
    durationMs: null,
    startAtMs,
    endAtMs,
    volume: typeof volume === "number" ? volume : 1,
    repeat,
    cues,
    finishFunctionId: play.finishFunctionId,
    segment: 0,
    committedProgressMs: 0,
    positionMs: startAtMs,
    elapsedMs: 0,
    passesCompleted: 0,
    segmentPositionMs: startAtMs,
    segmentPasses: 0,
    segmentElapsedMs: 0,
    startCuesPending: false,
    points: [],
  };
  snapshot.nextActionId += 1;
  snapshot.nextMediaId += 1;
  const action = request.place({
    ...head,
    // The creator's fields stand after the media's ID, as a snapshot's record orders them.
    media: Object.assign({}, { mediaId }, creator, form),
  });
  if (file === null) {
    warnMedia(
      snapshot,
      events,
      "TSW011",
      `${play.media === "audio" ? "playAudio" : "playVideo"} received null, so nothing plays.`,
      play.span,
      hooks,
    );
    stopMediaAction(facts, snapshot, action, events, play.span, hooks);
    request.advance();
    return mediaId;
  }
  const until = play.async ? "loaded" : "ended";
  const wait = requestedMediaWait(
    snapshot,
    { mediaId, until, requestEventSequence: sequence() },
    () => request.waitOwner(),
  );
  request.wait(wait);
  return mediaId;
}

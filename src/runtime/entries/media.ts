import type { ResumePlace } from "../../plan/instruction-places.js";
import { stateKey } from "../debug/debug-trace.js";
import type { PlanSourceLocation, PlayMediaInstruction } from "../../plan/model.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import { type GeneratedBuild, regionFacts } from "../chain/build.js";
import { creatorOf, type Creators } from "../chain/creators.js";
import type { GeneratedState } from "../chain/chain.js";
import type { WaitingFamily } from "../chain/waiting-kinds.js";
import { mediaProperty } from "../background/media.js";
import {
  controlMedia,
  handleMedia,
  type MediaSession,
  readHandleProperty,
  storeMediaProperty,
} from "../expression-rules/handles.js";
import { mediaNotation } from "../expression-rules/speakers.js";
import { type MediaPlay, mediaRequest, mediaRequested } from "../statement-rules/media.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import {
  type MediaHooks,
  queueMediaCue,
  stopAllAudio,
  stopStageVideo,
} from "../operations/media-lifecycle.js";
import type { ScopeRecord } from "../snapshot/save-records.js";
import type {
  SerializableMediaHandle,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import type { ChainCalls } from "./await.js";
import { warn } from "./calls.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace, sameSpan } from "./support.js";
import { sharedCaptures } from "./timers.js";

// Audio and video in a session of generated code, by the rules of `../statement-rules/media.ts`,
// `../operations/media-lifecycle.ts` and `../expression-rules/handles.ts`; their warnings are
// numbered as `warn`'s.

/**
 * The entries of media, for a region in the waiting form: a play, and `stopAudio`. A media wait takes no answer: the
 * host's load report (`reportMediaLoad`) and observed progress (`observeTime`) settle it (`../chain/README.md`).
 */
export interface MediaEntries {
  /**
   * long-comment -- A play's defects, operand checks in their order, requests and wait are this entry's alone.
   * `playAudio`/`playVideo` (`mediaRequest`), with its operands as evaluated, `null` for an
   * omitted one, `offsets` in `K.cues`' order: `K` decides omission, so a supplied `null` is checked; and `captures`,
   * one record per name of the play's `captures`, which all its blocks share (`sharedCaptures`), `[]` for none. Defects
   * first: `P` no `playMedia` whose media, `async`, repeat form, operand places, cues (kind,
   * block and position place, in order) and finish `K` gives, an `offsets` count not `K.cues`', `captures` not a
   * list or one `sharedCaptures` refuses, a `K.resume` that is not `P`'s own await, `2i + 1` of `P`'s
   * instruction `i` (condition 2 of `README.md`'s `P`). Then the file, text or
   * `null` (`TSR050` at `K.file`'s span); the repeat (`TSR050` at its operand's span, a calendar duration its
   * exact-duration fault); a blocking indefinite repeat (`TSR050` at `P`'s instruction's span); `startAt`, then
   * `endAt`, each an exact duration of at least 0 (`mediaMilliseconds`, its rule's fault or `TSR050`, at its span);
   * `endAt` after `startAt` (`TSR050` at `K.endAt`'s span); the volume from 0 through 1 (`TSR050` at `K.volume`'s
   * span). Then `mediaRequest`: its capacity preflight (`TSR051` at `P`'s instruction's span, the media counter's
   * `TSR101` without a span), a video's Stage replacement, the background media and its `actionRequested` event; with
   * a `null` file a `TSW011` at that span, the media stopped and no wait; else the wait, owned by
   * `state.execution.requestOwner` for `K.resume`'s await, as the foreground action, the session waiting, and its
   * `actionRequested` event, a failed load settling a wait of either kind. It gives the frozen
   * `{ kind: "mediaHandle", mediaId }`. Media with blocks belongs to the activation of the frame that runs, with the
   * records its blocks share (`../chain/creators.ts`). A fault creates no media; operand effects before it stay.
   */
  playMedia(
    constant: MediaConstant,
    place: PlaceId,
    file: NativeValue,
    repeat: NativeValue,
    startAt: NativeValue,
    endAt: NativeValue,
    volume: NativeValue,
    offsets: readonly NativeValue[],
    captures: readonly ScopeRecord[],
  ): NativeValue;
  /** `stopAudio` at `P`'s instruction's span (`stopAllAudio`). */
  stopAudio(constant: null, place: PlaceId): void;
}

/**
 * A play's constant: its media, `async` the plan's flag, the await `2i + 1` of its instruction, the file's and a
 * `times` or `value` repeat's operand places, `startAt`, `endAt` and `volume` an option's place or `null` when it is
 * omitted, its cues in block order with their positions' places, and its finish block's function ID or `null`.
 */
export interface MediaConstant {
  readonly media: "audio" | "video";
  readonly async: boolean;
  readonly resume: ResumePlace;
  readonly file: PlaceId;
  readonly repeat:
    | { readonly kind: "once" }
    | { readonly kind: "indefinite" }
    | { readonly kind: "times"; readonly count: PlaceId }
    | { readonly kind: "value"; readonly value: PlaceId };
  readonly startAt: PlaceId | null;
  readonly endAt: PlaceId | null;
  readonly volume: PlaceId | null;
  readonly cues: readonly {
    readonly kind: "at" | "beforeEnd";
    readonly functionId: number;
    readonly offset: PlaceId;
  }[];
  readonly finish: number | null;
}

/** The foreground wait of a play: its await's place owns it, and only its media's load or end settles it. */
export const MEDIA_PLAYBACK: WaitingFamily<"mediaPlayback", MediaEntries> = {
  kind: "mediaPlayback",
  admitted: true,
  names: { plural: "media waits", singular: "a media wait" },
  entries: ({ state, build, calls, creators }) => mediaEntries(state, build, calls, creators),
  complete: null,
  fields: [],
  handoff: false,
};

/**
 * The media hooks of a session of state `S`: its parked actions and its media waits' owner and release are the session's
 * (`state.execution`, `state.mediaWaits`). Generated code goes on from a settled wait's await itself, so the
 * settlement moves nothing. A block is queued without who played its media, which the session keeps beside its state.
 */
export function entryMediaHooks<S extends EntryState<S>>(
  state: Pick<SessionState<S>, "execution" | "mediaWaits">,
): MediaHooks<S> {
  return {
    parked: (snapshot) => state.execution.parkedActions(snapshot),
    waitOwner: state.mediaWaits.waitOwner,
    continueAfter: () => undefined,
    releaseParked: state.mediaWaits.releaseParked,
    // Who played media goes by `pruneCreators` on the state an operation kept: a `say` may roll back what it released.
    sweep: () => undefined,
    queueCue: (snapshot, { mediaId }, handlerFunctionId) => {
      const dueAtMs = snapshot.currentSessionTimeMs;
      queueMediaCue(snapshot.pendingTimerHandlers, mediaId, handlerFunctionId, dueAtMs, () => ({
        mediaId,
        handlerFunctionId,
        dueAtMs,
        count: 1,
      }));
    },
  };
}

/**
 * The media entries of the session `state` is, `build` its plan and places, `calls` its chain, whose top frame runs,
 * and `creators` who played each of its media with blocks.
 */
function mediaEntries(
  state: SessionState<GeneratedState>,
  build: Pick<
    GeneratedBuild<unknown>,
    "plan" | "places" | "captured" | "roots" | "functions" | "blocks"
  >,
  calls: ChainCalls,
  creators: Creators,
): MediaEntries {
  const hooks = entryMediaHooks(state);
  return {
    playMedia: (constant, place, file, repeat, startAt, endAt, volume, offsets, captures) =>
      atPlace(state, place, () => {
        const span = (at: PlaceId): PlanSourceLocation => state.span(at);
        const at = build.places[place];
        const instruction = at === undefined ? undefined : build.plan.instructions[at.instruction];
        /** Whether `operand` is a place of this play's instruction whose span is `expected`. */
        const names = (operand: PlaceId, expected: PlanSourceLocation) =>
          build.places[operand]?.instruction === at!.instruction &&
          sameSpan(span(operand), expected);
        if (instruction?.kind !== "playMedia" || !playFits(instruction, constant, names))
          throw new Error(
            `The place ${place} is no playMedia of the media, operands and blocks its constant gives.`,
          );
        if (offsets.length !== constant.cues.length)
          throw new Error(
            `A play with ${constant.cues.length} cues was given ${offsets.length} positions.`,
          );
        const blocks = instruction.cues.map((cue) => cue.functionId);
        if (instruction.finishFunctionId !== null) blocks.push(instruction.finishFunctionId);
        if (!Array.isArray(captures))
          throw new Error(
            `The play at place ${place} gives no list of the records its blocks share.`,
          );
        const frame = calls.chain.at(-1);
        if (frame === undefined) throw new Error(`A play at place ${place} with no frame.`);
        const shared = sharedCaptures(
          build,
          frame,
          blocks.length === 0 ? [] : (build.captured.get(blocks[0]!) ?? []),
          captures,
          place,
          "media",
        );
        state.ownAwait(place, constant.resume);
        const option = (at: PlaceId | null) => (at === null ? null : span(at));
        const form = constant.repeat;
        const play: MediaPlay = {
          media: constant.media,
          async: constant.async,
          repeat:
            form.kind === "times"
              ? { kind: "times", span: span(form.count) }
              : form.kind === "value"
                ? { kind: "value", span: span(form.value) }
                : form,
          file: span(constant.file),
          startAt: option(constant.startAt),
          endAt: option(constant.endAt),
          volume: option(constant.volume),
          cues: constant.cues.map((cue) => ({
            kind: cue.kind,
            functionId: cue.functionId,
            span: span(cue.offset),
          })),
          finishFunctionId: constant.finish,
          span: copySpan(state.instructionSpan(place)),
        };
        const snapshot = state.snapshot;
        const mediaId = mediaRequest(
          build.plan,
          snapshot,
          play,
          {
            file: toCanonical(file),
            repeat: toCanonical(repeat),
            startAt: toCanonical(startAt),
            endAt: toCanonical(endAt),
            volume: toCanonical(volume),
            offsets: offsets.map((offset) => toCanonical(offset)),
          },
          state.events,
          hooks,
          {
            owningInstruction: at!.instruction,
            creator: () => ({}),
            place: (action) => {
              snapshot.backgroundActions.push(action);
              if (blocks.length > 0)
                creators.media.set(
                  action.media.mediaId,
                  creatorOf(frame, regionFacts(build, frame), shared),
                );
              state.events.push(mediaRequested(action, play.span));
              return action;
            },
            waitOwner: () =>
              state.execution.requestOwner(snapshot, awaitResumePlace(constant.resume)),
            wait: (wait) => {
              snapshot.foregroundAction = wait;
              snapshot.status = "waiting";
              state.events.push(mediaRequested(wait, play.span));
            },
            advance: () => undefined,
          },
        );
        return Object.freeze({ kind: "mediaHandle", mediaId });
      }),
    stopAudio: (_constant, place) =>
      atPlace(state, place, () => {
        const span = state.instructionSpan(place);
        // Each stopped medium's timed state (#3027 step 7).
        for (const mediaId of stopAllAudio(
          build.plan,
          state.snapshot,
          state.events,
          copySpan(span),
          hooks,
        ))
          state.trace?.stateChanged(
            "mutation",
            stateKey("media", mediaId),
            "timed",
            "media.stop()",
            null,
            span,
          );
      }),
  };
}

/** `showImage`'s and `hideImage`'s `stopStageVideo`, at `place`'s instruction's span. */
export function stopVideoForStage<S extends EntryState<S>>(
  state: SessionState<S>,
  place: PlaceId,
): void {
  // No foreground wait is pending while code runs, so the plan a foreground wait's settlement reads is not needed.
  stopStageVideo(
    null,
    state.snapshot,
    state.events,
    copySpan(state.instructionSpan(place)),
    entryMediaHooks(state),
  );
}

/** Whether a native value is a media handle's frozen record. */
export function isMediaHandleValue(value: NativeValue): value is SerializableMediaHandle {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "mediaHandle"
  );
}

/**
 * `property`'s read of `handle`'s `name` at `span`: its record (`handleMedia`, `TSR053`), then the
 * property, one of `position`, `elapsed`, `remaining`, `duration`, `volume` and `state` (`readHandleProperty`,
 * `TSR017`); it gives a native copy of the value (`mediaProperty`).
 */
export function readMedia<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableMediaHandle,
  name: string,
  span: PlanSourceLocation,
): NativeValue {
  const media = handleMedia(state.snapshot, handle, span);
  return fromCanonical(
    mediaProperty(
      media,
      readHandleProperty("media", name, span),
      state.snapshot.currentSessionTimeMs,
    ),
  );
}

/**
 * `method`'s call of `handle`'s `name`, its arguments canonical (`controlMedia`), at `span`; it gives `null`. Its
 * outcomes by state: `../expression-rules/README.md`, "Handle methods and writes by state".
 */
export function callMedia<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableMediaHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: PlanSourceLocation,
): null {
  return controlMedia(session(state), handle, name, positional, named, span);
}

/**
 * `storeProperty`'s write of a canonical copy of `value` into `handle`'s `name` (`storeMediaProperty`), at `span`,
 * `label` the reference's label, if any. Its outcomes by state: `../expression-rules/README.md`, "Handle methods and writes
 * by state".
 */
export function storeMedia<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableMediaHandle,
  name: string,
  value: NativeValue,
  span: PlanSourceLocation,
  label: () => string | null,
): void {
  storeMediaProperty(session(state), handle, name, toCanonical(value), span, label);
}

/**
 * `handle` as a say shows it, at `span`: its record (`handleMedia`, `TSR053`), then its notation (`mediaNotation`:
 * `<media "file", playing at 1.5 s>`).
 */
export function mediaSayText<S extends EntryState<S>>(
  state: Pick<SessionState<S>, "snapshot">,
  handle: SerializableMediaHandle,
  span: SourceSpan,
): string {
  const snapshot = state.snapshot;
  return mediaNotation(handleMedia(snapshot, handle, span), snapshot.currentSessionTimeMs, span);
}

/** The session's media session: its state, events, hooks, and warnings numbered as `warn` numbers them. */
function session<S extends EntryState<S>>(state: SessionState<S>): MediaSession<S> {
  return {
    state: state.snapshot,
    events: state.events,
    hooks: entryMediaHooks(state),
    warn: (warning, span) => {
      // EVIDENCE: invariant: the entries give the handle rules their places' spans, which are plan locations.
      warn(state, warning.code, warning.message, span as PlanSourceLocation);
    },
  };
}

/**
 * Whether `constant` is `play`'s: its media, `async`, repeat form, each operand's place (`names` whether a place is one
 * of the play's instruction with that span), each cue's kind, block and position place in order, and its finish.
 */
function playFits(
  play: PlayMediaInstruction,
  constant: MediaConstant,
  names: (at: PlaceId, expected: PlanSourceLocation) => boolean,
): boolean {
  const option = (at: PlaceId | null, expression: { readonly span: PlanSourceLocation } | null) =>
    at === null ? expression === null : expression !== null && names(at, expression.span);
  const { repeat } = constant;
  return (
    play.media === constant.media &&
    play.async === constant.async &&
    play.repeat.kind === repeat.kind &&
    (repeat.kind === "times"
      ? play.repeat.kind === "times" && option(repeat.count, play.repeat.count)
      : repeat.kind !== "value" ||
        (play.repeat.kind === "value" && option(repeat.value, play.repeat.value))) &&
    option(constant.file, play.file) &&
    option(constant.startAt, play.startAt) &&
    option(constant.endAt, play.endAt) &&
    option(constant.volume, play.volume) &&
    play.cues.length === constant.cues.length &&
    play.cues.every((cue, index) => {
      const given = constant.cues[index]!;
      return (
        cue.kind === given.kind &&
        cue.functionId === given.functionId &&
        option(given.offset, cue.offset)
      );
    }) &&
    play.finishFunctionId === constant.finish
  );
}

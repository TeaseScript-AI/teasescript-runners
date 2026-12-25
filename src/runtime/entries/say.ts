import type { ResumePlace } from "../../plan/instruction-places.js";
import { copySpan } from "../../plan/source-location.js";
import {
  parseMessageMarkupWithRejections,
  type MessageMarkup,
  type RejectedColorTag,
} from "../../message-markup.js";
import type { SourceSpan } from "../../source.js";
import { currentTemporalContext } from "../snapshot/state.js";
import { cameraNotation } from "../expression-rules/handles.js";
import { buttonNotation, timerNotation } from "../expression-rules/speakers.js";
import { isCameraView } from "../../values/value-predicates.js";
import { fieldText } from "../values/value-text.js";
import {
  literalMarkup,
  outputSpeakerOf,
  sayTextOf,
  speakerNamed,
  speakerWithId,
  type HandleNotation,
} from "../expression-rules/speakers.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import type { ActionRequestedEvent, OutputSpeaker } from "../events.js";
import {
  effectiveSaySkippable,
  emitSay,
  preparedSayTextOf,
  preparedSpeakerOf,
  readingTimeRequest,
  sayDurationMs,
  validatePacingCreation,
} from "../statement-rules/say.js";
import { rejectedColorTagWarnings, resolveMessagePresentation } from "../message-presentation.js";
import { toCanonical } from "../native/values/codec.js";
import { copySpeakers, putBackSpeakers, speakerView } from "../native/operations/speakers.js";
import type { PendingReference } from "../native/operations/prepared-references.js";
import { copyNativeValue } from "../native/values/copy.js";
import { isNativeComposite, type NativeValue } from "../native/values/native-value.js";
import type { EntryState, RequestOwnerOf } from "../operations/catch-up-state.js";
import { owedCompletionEvents, takeSequenceOwing } from "../operations/support.js";
import type { PlaceId, SessionEvent, SessionState } from "./library.js";
import type { EntryTrace, TextCauses } from "../chain/trace-hooks.js";
import { mediaSayText } from "./media.js";
import { shownMessageHandle } from "./messages.js";
import { atPlace, faultsAt, keepingContents, tracedStage } from "./support.js";

/**
 * The entries that show messages, by the rules of `../statement-rules/say.ts`, failing at `P`'s span unless a member
 * or `SayConstant` says otherwise. A say's text shows a speaker reference, a message handle, a camera view
 * (`cameraNotation`), a media, a timer and a button handle in its notation, in a collection too.
 */
export interface SayEntries {
  /**
   * long-comment -- A say's checks and eight ordered steps decide which fault, draw, warning or effect wins: its own.
   * A `say`; an operand `K` does not give is `undefined`. Defects, plain errors
   * before `faultsAt` and anything kept or staged, in this order: a `P` of no say, or `K.selective` other than
   * `state.saySelective(P)`, the plan's say at `P`; the text form (callback or prepared text) disagreeing with
   * `K.preparedText`; a prepared text unset, then one with `K.literal`; a `presentation`, a `speaker`, then a `pacing`
   * (given exactly where `K.pacing` is `"value"`), against `K`; an instant `K` with a `K.resume`; unless `K.pacing` is
   * `"instant"`, a `K.resume` that is not `P`'s own await, then a `P` outside the running region (conditions 2 and 1 of
   * `README.md`'s `P`). Then, in this order:
   * 1. Unless `K.selective`, a copy of each global's native value, of the speakers and of the pending prepared
   *    references, and from here on the contents of each value `method` changes in place, kept before its first change
   *    (`keepingContents`), all put back if the say fails. A stage of the state (`state.stage(K.selective)`) and a
   *    staged event list.
   * 2. On the stage: with `K.prepared`, what `speaker` (`prepareSaySpeaker`'s value), a
   *    canonical copy, shows and its ID (`preparedSpeakerOf`, `TSR052`); else the speaker `K.speaker` names by its
   *    global (`speakerNamed`), or the default one by ID (`speakerWithId`), or none (`TSR023`), which is the stage's
   *    contextual speaker, and what it shows, its properties canonical (`outputSpeakerOf`: `TSR022`, `TSR030`,
   *    `TSR084`, and `TSW001` once per speaker into the staged events). Then the speaker by ID (`speakerWithId`,
   *    `TSR023`) and the presentation from a canonical copy of `presentation`, or none, and the speaker's defaults
   *    (`resolveMessagePresentation`, `TSR050`).
   * 3. With the stage as the entries' state and events: `text()` and its shown text (`sayTextOf`),
   *    or with `K.preparedText` the prepared text (`prepareSayText`'s), checked by `preparedSayTextOf` (
   *    `TSR052`), no callback run; its markup, cached per place; for `K.pacing` `"value"`, `pacing()`, which the caller
   *    gives exactly then, a canonical copy; the reading time (`smart` from the shown text, `instant` 0, a value as
   *    the pacing rule reads it, `sayDurationMs`, `TSR050`). The state and events go back to the session's even
   *    when one of these fails.
   * 4. Whether it may be skipped: `K.skipPolicy`, else the speaker's `defaultSaySkippable`, the speaker read again by
   *    ID (`speakerWithId`) (`effectiveSaySkippable`, `TSR050`), for an instant say too.
   * 5. When the reading time is above 0, `validatePacingCreation` (`TSR051`, `TSR051`, `TSR050`).
   * 6. The say's event with the speaker shown (`emitSay`, with `state.execution.parkedActions(staged)`).
   * 7. When the reading time is above 0: `K.resume`, checked as the say's await at its entry (condition 2), its owner
   *    `state.execution.requestOwner(staged, …)`, then `readingTimeRequest`; the action
   *    frozen in a snapshot's key order as the foreground action, skippable as step 4 found, the status `"waiting"`,
   *    and an `actionRequested` event with a copy of the action.
   * 8. The stage's contextual speaker cleared; `state.commit(staged)`, then the staged events after the session's.
   * A fault anywhere leaves the session's state and events, each global's native value, the speakers, the pending
   * prepared references and each value the text or the pacing changed in place through `method`, whoever holds it, as
   * they were, a draw of the text or the pacing and a plain say's warning included. A fault inside a callback
   * keeps the place of the entry it came from. It gives nothing, or with `K.handle` its message's handle
   * (`shownMessageHandle`).
   */
  say(
    constant: SayConstant,
    place: PlaceId,
    text: (() => NativeValue) | NativeValue,
    pacing?: () => NativeValue,
    presentation?: NativeValue,
    speaker?: NativeValue,
  ): NativeValue | undefined;
  /**
   * A say's prepared text, `P` the instruction's at its value's span: `value`, shown with `K.field`
   * (the instruction's `field === true`) as an ask's field shows it (`fieldText`), else as a say shows it
   * (`sayTextOf`), and gives the text, saved and checked as the say's (`../chain/README.md`). Unstaged, it writes
   * nothing; a draw in `value` before it stays if the say fails.
   */
  prepareSayText(constant: { readonly field: boolean }, place: PlaceId, value: NativeValue): string;
}

/**
 * A `say`'s constant. `speaker`, `prepared` and `presentation` are the instruction's; the last two say which of the
 * operands `presentation` and `speaker` are given.
 */
export interface SayConstant {
  readonly selective: boolean;
  /** Whether the say is instant, smart, or paced by the value its `pacing` callback gives. */
  readonly pacing: "instant" | "smart" | "value";
  /** Present exactly when the pacing is not instant: the resume place of the say's await. */
  readonly resume?: ResumePlace;
  readonly skipPolicy: "skippable" | "unskippable" | null;
  /** Whether the text is a literal of the plan, the same at every call. */
  readonly literal: boolean;
  /** The place of the say's text value, where its conversion to text fails; not read with `preparedText`. */
  readonly text: PlaceId;
  /** The speaker the instruction names; `null`: the default one. */
  readonly speaker: string | null;
  /** Whether its speaker was prepared (`speakerTemporary`). */
  readonly prepared: boolean;
  /** Whether it has a presentation. */
  readonly presentation: boolean;
  /** Whether its text was prepared (`textTemporary`): the `text` operand is then that text, `literal` false. */
  readonly preparedText: boolean;
  /** The say is used as a value (`destinationTemporary`): `say` gives its message's handle. */
  readonly handle?: true;
}

/** The say entries for the session `state` is, with their own cache of each say's markup. */
export function sayEntries<S extends EntryState<S>>(state: SessionState<S>): SayEntries {
  // Each say's most recent text and its markup, by the say's place, so that a say showing the same text again parses it
  // once. It is not state: no checkpoint holds it, and a hit needs the most recent computed
  // text or the place's literal.
  const markups = new Map<
    PlaceId,
    {
      readonly text: string;
      readonly markup: MessageMarkup;
      readonly rejected: readonly RejectedColorTag[];
    }
  >();
  // A warning's sequence leaves room for the completions of the actions of the stage it is taken from.
  const owed = (snapshot: S) =>
    owedCompletionEvents(snapshot, state.execution.parkedActions(snapshot));
  return {
    say: (constant, place, text, pacing, presentation, speaker) => {
      const selective = state.saySelective(place);
      if (selective === undefined)
        throw new Error(
          `Place ${place} is no say's place: a say's constant cannot be checked there.`,
        );
      if (selective !== constant.selective)
        throw new Error(
          `The say at place ${place} has selective: ${constant.selective} in its constant, but its plan's say ${selective ? "stages selectively" : "stages the whole state"} (sayStagesSelectively).`,
        );
      if ((typeof text === "function") === constant.preparedText)
        throw new Error(
          constant.preparedText
            ? "A say with a prepared text was given a text callback."
            : "A say without a prepared text was given no text callback.",
        );
      // An unset slot, which no valid plan reaches.
      if (constant.preparedText && text === undefined)
        throw new Error("A say with a prepared text was given none: its slot is unset.");
      if (constant.preparedText && constant.literal)
        throw new Error("A say with a prepared text cannot have a literal text.");
      if ((presentation !== undefined) !== constant.presentation)
        throw new Error("A say's presentation operand does not match its constant.");
      if ((speaker !== undefined) !== constant.prepared)
        throw new Error("A say's speaker operand does not match its constant.");
      if ((pacing !== undefined) !== (constant.pacing === "value"))
        throw new Error("A say's pacing operand does not match its constant.");
      if (constant.pacing === "instant" && constant.resume !== undefined)
        throw new Error("An instant say's constant has a resume place.");
      // A say that is not instant may wait its reading time, owned by its own await.
      if (constant.pacing !== "instant") state.ownAwait(place, constant.resume!);
      // Its place is checked before anything is kept, so a refused place puts nothing back.
      state.here(place);
      // A whole-stage say keeps a copy of the globals' native values and the speakers, which are not in the snapshot,
      // to put back if it fails.
      const kept = constant.selective ? null : keptGlobals(state.globals);
      const keptSpeakers = constant.selective ? null : copySpeakers(state.speakers);
      // The prepared references too: a change the text or the pacing makes moves or freezes those of a caller's pending
      // store.
      const keptReferences = constant.selective ? null : keptPreparedReferences(state.references);
      // Staged in the trace as on the state: a say that fails or pauses at a draw leaves no record (#3027 step 7).
      const say = () =>
        tracedStage(state, () =>
          faultsAt(state, place, () => {
            const session = state.snapshot;
            const events = state.events;
            const staged = state.stage(constant.selective);
            const stagedEvents: SessionEvent<S>[] = [];
            const span = copySpan(state.span(place));
            // Colours that fall back warn (`TSW021`, #423) among the say's staged events: a batch counts the
            // completions owed once, as no action changes between its warnings.
            const warnColors = (messages: readonly string[]) => {
              if (messages.length === 0) return;
              const owing = owed(staged);
              for (const message of messages)
                stagedEvents.push(
                  Object.freeze({
                    kind: "developerWarning",
                    sequence: takeSequenceOwing(staged, owing),
                    severity: "warning",
                    code: "TSW021",
                    message,
                    span: copySpan(span),
                  }),
                );
            };
            // A prepared speaker, or the say's own found on the stage, where `speaker` reads it.
            let output: OutputSpeaker | null;
            let speakerId: number | null;
            if (constant.prepared) {
              ({ output, speakerId } = preparedSpeakerOf(toCanonical(speaker!), span));
            } else {
              const own =
                constant.speaker === null
                  ? staged.defaultSpeaker === null
                    ? null
                    : speakerWithId(state.speakers, staged.defaultSpeaker, span)
                  : speakerNamed(
                      state.speakers,
                      state.globals.get(constant.speaker),
                      constant.speaker,
                      span,
                    );
              staged.contextualSpeaker = own?.id ?? null;
              output =
                own === null
                  ? null
                  : outputSpeakerOf(staged, owed, speakerView(own), span, stagedEvents);
              speakerId = own?.id ?? null;
            }
            // What the speaker holds now; its `defaultSaySkippable` is read again after the text and pacing.
            const shownSpeaker = () =>
              speakerId === null
                ? null
                : speakerView(speakerWithId(state.speakers, speakerId, span));
            // The prepared presentation's read is the say's, at this step (#3027 step 7).
            if (constant.presentation) state.trace?.handed(place, "presentation", presentation!);
            const shownPresentation = resolveMessagePresentation(
              constant.presentation ? toCanonical(presentation!) : null,
              shownSpeaker(),
              span,
              (message) => warnColors([message]),
            );
            state.snapshot = staged;
            state.events = stagedEvents;
            let shown: string;
            let content: MessageMarkup;
            let durationMs: number;
            // A trace keeps the causes of the text apart for its output (#3027 step 7).
            const trace = state.trace;
            const outer = trace?.beginText() ?? null;
            let textCauses: TextCauses | null = null;
            // The text and the pacing evaluate on the same stage, so a draw of either and a fault of either stage alike.
            try {
              if (typeof text === "function") {
                const at = copySpan(state.span(constant.text));
                shown = sayTextOf(text(), at, staged, handleNotation(staged, at, trace));
              } else {
                // The prepared text's read is the say's, inside its text collector (#3027 step 7).
                trace?.handed(place, "text", text);
                shown = preparedSayTextOf(
                  typeof text === "string" ? text : toCanonical(text),
                  span,
                );
              }
              if (outer !== null) textCauses = trace!.endText(outer);
              const last = markups.get(place);
              let rejected: readonly RejectedColorTag[];
              if (last !== undefined && (constant.literal || last.text === shown))
                ({ markup: content, rejected } = last);
              else {
                ({ markup: content, rejected } = parseMessageMarkupWithRejections(shown));
                markups.set(place, { text: shown, markup: content, rejected });
              }
              warnColors(rejectedColorTagWarnings(rejected));
              durationMs =
                constant.pacing === "instant"
                  ? 0
                  : sayDurationMs(
                      content.visibleText,
                      constant.pacing === "smart" ? "smart" : { value: toCanonical(pacing!()) },
                      staged.chatPacingSettings,
                      span,
                    );
            } finally {
              state.snapshot = session;
              state.events = events;
            }
            const skippable = effectiveSaySkippable(
              constant.skipPolicy,
              constant.skipPolicy === null ? shownSpeaker() : null,
              span,
            );
            if (durationMs > 0) validatePacingCreation(staged, span, durationMs);
            const sequence = emitSay(
              staged,
              state.execution.parkedActions(staged),
              stagedEvents,
              span,
              output,
              content,
              content.visibleText,
              shownPresentation,
            );
            if (textCauses !== null) trace!.output(sequence, content.visibleText, textCauses);
            if (durationMs > 0) {
              const owner = state.execution.requestOwner(
                staged,
                awaitResumePlace(constant.resume!),
              );
              const request = readingTimeRequest(
                staged,
                state.execution.parkedActions(staged),
                span,
                durationMs,
                skippable,
              );
              // A snapshot's key order: the kind and number, the owner's fields, then the rest.
              const action = Object.freeze({
                kind: "chatPacingGate" as const,
                actionId: request.actionId,
                ...owner,
                createdAtMs: request.createdAtMs,
                deadlineMs: request.deadlineMs,
                skippable: request.skippable,
                requestEventSequence: request.requestEventSequence,
              });
              staged.foregroundAction = action;
              staged.status = "waiting";
              const requested: ActionRequestedEvent<RequestOwnerOf<S>> = Object.freeze({
                kind: "actionRequested",
                sequence: request.requestEventSequence,
                action: { ...action },
                span: copySpan(span),
              });
              stagedEvents.push(requested);
            }
            staged.contextualSpeaker = null;
            state.commit(staged);
            // One by one: a message can stage a warning per markup colour tag, more than a call takes as arguments.
            for (const event of stagedEvents) events.push(event);
            // After the commit, where nothing fails, so a say that fails leaves no record.
            return constant.handle === true
              ? shownMessageHandle(state, sequence, shown)
              : undefined;
          }),
        );
      try {
        return constant.selective ? say() : keepingContents(state, say);
      } catch (error) {
        if (kept !== null) for (const [name, value] of kept) state.globals.set(name, value);
        if (keptSpeakers !== null) putBackSpeakers(state.speakers, keptSpeakers);
        if (keptReferences !== null) putBackPreparedReferences(state.references, keptReferences);
        throw error;
      }
    },
    prepareSayText: (constant, place, value) =>
      atPlace(state, place, () => {
        const span = copySpan(state.span(place));
        if (!constant.field)
          return sayTextOf(
            value,
            span,
            state.snapshot,
            handleNotation(state.snapshot, span, state.trace),
          );
        const text = fieldText(
          isNativeComposite(value) ? toCanonical(value) : value,
          span,
          currentTemporalContext(state.snapshot),
        );
        return typeof value === "string" ? text : literalMarkup(text);
      }),
  };
}

/** A copy of each global's value, in the globals' order. */
function keptGlobals(globals: ReadonlyMap<string, NativeValue>): Map<string, NativeValue> {
  const kept = new Map<string, NativeValue>();
  for (const [name, value] of globals) kept.set(name, copyNativeValue(value));
  return kept;
}

/**
 * Each pending reference with a copy of its fields and of its own copy of its root: what a failed text or pacing may
 * change.
 */
function keptPreparedReferences(
  references: readonly PendingReference[],
): [PendingReference, PendingReference][] {
  return references.map((reference) => [
    reference,
    {
      ...reference,
      path: [...reference.path],
      capturedRoot:
        reference.capturedRoot === undefined ? undefined : copyNativeValue(reference.capturedRoot),
      preparing: reference.preparing === null ? null : { ...reference.preparing },
    },
  ]);
}

/** Makes `references` the ones `kept` lists again, each with the fields it had then. */
function putBackPreparedReferences(
  references: PendingReference[],
  kept: readonly [PendingReference, PendingReference][],
): void {
  for (const [reference, fields] of kept) Object.assign(reference, fields);
  references.splice(0, references.length, ...kept.map(([reference]) => reference));
}

/**
 * The handle notation of a say or a prepared say text in generated code, on the state `snapshot` it runs on at `span`,
 * a camera view's, media's, a timer's (`timerNotation`) and a button's (`buttonNotation`).
 */
function handleNotation<S extends EntryState<S>>(
  snapshot: S,
  span: SourceSpan,
  trace: EntryTrace | null,
): HandleNotation {
  return {
    notation(handle) {
      // The handle's state, read as a whole (#3027 step 7).
      trace?.stateRead(handle, null);
      if (isCameraView(handle)) return cameraNotation(snapshot.cameraView);
      if (handle.kind === "mediaHandle") return mediaSayText({ snapshot }, handle, span);
      if (handle.kind === "timerHandle") return timerNotation(snapshot, handle, span);
      return buttonNotation(snapshot, handle, span);
    },
  };
}

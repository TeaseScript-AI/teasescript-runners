import { exactDurationMilliseconds } from "../values/temporal-operations.js";
import type { MessagePresentation } from "../../message-presentation.js";
import { type MessageMarkup } from "../../message-markup.js";
import { isDelayLength, pacingMessage } from "../../delay-rules.js";
import { fault, internalFault, RuntimeFault } from "../errors.js";
import {
  type ParkedActions,
  assertCounterCanAdvance,
  assertEventSequenceCapacity,
  owedCompletionEvents,
  type OwingState,
  takeSequenceOwing,
} from "../operations/support.js";
import type { DeveloperWarningEvent, OutputSpeaker, SayEvent } from "../events.js";
import {
  createCapturedSerializableObject,
  getSerializableProperty,
} from "../values/serializable-values.js";
import type {
  SerializableMessageHandle,
  SerializableRuntimeValue,
  SerializableSpeakerReference,
} from "../../values/value-shapes.js";
import {
  type RuntimeLiveMessageSnapshot,
  type RuntimeSnapshot,
  type RuntimeSpeakerSnapshot,
} from "../snapshot/state.js";
import { ACTION_COMPLETION_EVENTS } from "../actions/model.js";
import {
  calculatePacingDeadlineMs,
  calculateSmartPacingDurationMs,
  exactPacingMilliseconds,
} from "../actions/pacing.js";
import { describeShownValue } from "../values/value-types.js";
import { isAnyDuration, isObject } from "../../values/value-predicates.js";
import { durationFix } from "./support.js";
import { type SourceSpan } from "../expression-rules/support.js";
import { copySpan } from "../../plan/source-location.js";
import { outputSpeakerOf, type SpeakerOutputState } from "../expression-rules/speakers.js";

/** `TSR001`: a second declaration of speaker `name`, which the compiler rejects. */
export function speakerSetUpTwice(name: string, span: SourceSpan): RuntimeFault {
  return fault("TSR001", internalFault(`The plan sets up speaker '${name}' twice.`), span);
}

/** A speaker's ID and identifier, which no store changes. */
export interface SpeakerIdentity {
  readonly id: number;
  readonly identifier: string;
}

/**
 * The start of speaker `name`'s declaration on `state`, a stage of the session's: the speaker `make` gives, with the
 * next ID and no properties yet, added to `speakers`, its global's reference given to `bind`, and the speaker as the
 * contextual one while its properties are set up (`setUpSpeakerProperty`), which may read it.
 */
export function setUpSpeaker<T extends SpeakerIdentity>(
  state: Pick<RuntimeSnapshot, "nextSpeakerId" | "contextualSpeaker">,
  speakers: T[],
  name: string,
  bind: (reference: SerializableSpeakerReference) => void,
  make: (identity: SpeakerIdentity) => T,
): T {
  assertCounterCanAdvance(state.nextSpeakerId, "nextSpeakerId");
  const speaker = make({ id: state.nextSpeakerId, identifier: name });
  state.nextSpeakerId += 1;
  speakers.push(speaker);
  bind({ kind: "speakerReference", speakerId: speaker.id, identifier: name });
  state.contextualSpeaker = speaker.id;
  return speaker;
}

/** `TSR007`: a second start value of the property `name` of speaker `identifier`, which the plan never gives. */
export function speakerPropertyTwice(
  identifier: string,
  name: string,
  span: SourceSpan,
): RuntimeFault {
  return fault(
    "TSR007",
    internalFault(`The plan gives speaker '${identifier}' the property '${name}' twice.`),
    span,
  );
}

/**
 * A prepared say's speaker, `speaker` as `state` shows it now (`outputSpeakerOf`, its warning appended to `events`),
 * with its ID: what a say with the speaker prepared shows (`preparedSpeakerOf`).
 */
export function preparedSaySpeaker<S extends SpeakerOutputState>(
  state: S,
  owed: (state: S) => number,
  speaker: RuntimeSpeakerSnapshot,
  span: SourceSpan,
  events: { push(event: DeveloperWarningEvent): number },
): SerializableRuntimeValue {
  const output = outputSpeakerOf(state, owed, speaker, span, events);
  return createCapturedSerializableObject([
    { name: "identifier", value: output.identifier },
    { name: "displayName", value: output.displayName },
    { name: "color", value: output.color },
    { name: "font", value: output.font },
    { name: "avatar", value: output.avatar },
    { name: "speakerId", value: speaker.id },
  ]);
}

/**
 * The handle of the message a say used as a value showed, its ID `messageId`, the say event's sequence, which is the
 * newest, and its live record with `sourceText`, the markup source of its text, appended to `liveMessages`.
 */
export function shownMessage(
  liveMessages: RuntimeLiveMessageSnapshot[],
  messageId: number,
  sourceText: string,
): SerializableMessageHandle {
  liveMessages.push({ messageId, sourceText });
  return { kind: "messageHandle", messageId };
}

/** What a say shows of its prepared speaker `value` (`preparedSaySpeaker`), and the speaker's ID: `TSR052` for another value. */
export function preparedSpeakerOf(
  value: SerializableRuntimeValue,
  span: SourceSpan,
): { readonly output: OutputSpeaker | null; readonly speakerId: number | null } {
  if (value === null) return { output: null, speakerId: null };
  if (!isObject(value))
    throw fault("TSR052", internalFault("The prepared speaker of a say is invalid."), span);
  const identifier = getSerializableProperty(value, "identifier");
  const displayName = getSerializableProperty(value, "displayName");
  const color = getSerializableProperty(value, "color");
  const font = getSerializableProperty(value, "font");
  const avatar = getSerializableProperty(value, "avatar");
  const speakerId = getSerializableProperty(value, "speakerId");
  if (
    typeof identifier !== "string" ||
    typeof displayName !== "string" ||
    (typeof color !== "string" && color !== null) ||
    (typeof font !== "string" && font !== null) ||
    (typeof avatar !== "string" && avatar !== null) ||
    typeof speakerId !== "number" ||
    !Number.isSafeInteger(speakerId)
  )
    throw fault("TSR052", internalFault("The prepared speaker of a say is invalid."), span);
  return { output: Object.freeze({ identifier, displayName, color, font, avatar }), speakerId };
}

/** A say's prepared text `value` (`prepareSayText`'s): `TSR052` at `span` for a value that is no text. */
export function preparedSayTextOf(value: SerializableRuntimeValue, span: SourceSpan): string {
  if (typeof value !== "string")
    throw fault("TSR052", internalFault("The prepared text of a say is invalid."), span);
  return value;
}

/**
 * A say's reading time in milliseconds, of its shown `text` and its pacing: 0 for the plan's word `instant`, the smart
 * time for its `smart`, else the evaluated pacing `value`'s, which must be a delay's length, so a text never paces as a
 * word (ADR 0018, `say`); invalid pacing faults at `span` (calendar: `TSR065`; otherwise `TSR050`).
 */
export function sayDurationMs(
  text: string,
  pacing: "smart" | "instant" | { readonly value: SerializableRuntimeValue },
  chatPacingSettings: RuntimeSnapshot["chatPacingSettings"],
  span: SourceSpan,
): number {
  try {
    if (pacing === "instant") return 0;
    if (pacing === "smart") {
      return calculateSmartPacingDurationMs(text, chatPacingSettings);
    }
    const pacingValue = pacing.value;
    if (!isAnyDuration(pacingValue))
      throw fault(
        "TSR050",
        `Say pacing is a duration or instant, but this is ${describeShownValue(pacingValue)}. ${durationFix(pacingValue, "3 s")}`,
        span,
      );
    const milliseconds = exactDurationMilliseconds(pacingValue, "Say pacing", span);
    if (!isDelayLength(milliseconds))
      throw fault("TSR050", pacingMessage(describeShownValue(pacingValue)), span);
    return exactPacingMilliseconds(milliseconds);
  } catch (error) {
    if (error instanceof RuntimeFault) throw error;
    throw fault("TSR050", error instanceof Error ? error.message : "Say pacing is invalid.", span);
  }
}

/** Whether a say may be skipped: its own policy, else its speaker's `defaultSaySkippable`, else yes. */
export function effectiveSaySkippable(
  explicit: "skippable" | "unskippable" | null,
  speaker: RuntimeSpeakerSnapshot | null,
  span: SourceSpan,
): boolean {
  if (explicit === "skippable") return true;
  if (explicit === "unskippable") return false;
  const configured = speaker?.properties.find(
    (property) => property.name === "defaultSaySkippable",
  );
  if (configured === undefined) return true;
  if (typeof configured.value !== "boolean") {
    throw fault("TSR050", notSkippableFlag(configured.value), span);
  }
  return configured.value;
}

/**
 * Appends a say's event to `events`, its sequence taken from `state` while the completions of its actions and of
 * `parked`, the actions the running blocks interrupted, stay reserved.
 */
export function emitSay(
  state: OwingState & Pick<RuntimeSnapshot, "nextEventSequence">,
  parked: ParkedActions,
  events: { push(event: SayEvent): number },
  span: SourceSpan,
  speaker: OutputSpeaker | null,
  content: MessageMarkup,
  text: string,
  presentation: MessagePresentation,
): number {
  const sequence = takeSequenceOwing(state, owedCompletionEvents(state, parked));
  events.push(
    Object.freeze({
      kind: "say",
      presentation,
      sequence,
      speaker,
      content,
      text,
      span: copySpan(span),
    } satisfies SayEvent),
  );
  return sequence;
}

/**
 * What a reading time's request takes of a state, its owner apart: the deadline checked again (`TSR050`), the request's
 * event number while the completions of the state's actions and of `parked` stay reserved, and the action's number,
 * in that order. The caller builds the action from these and its owner.
 */
export function readingTimeRequest(
  state: OwingState &
    Pick<RuntimeSnapshot, "nextEventSequence" | "nextActionId" | "currentSessionTimeMs">,
  parked: ParkedActions,
  span: SourceSpan,
  durationMs: number,
  skippable: boolean,
): ReadingTimeRequest {
  const deadlineMs = pacingDeadlineMs(state.currentSessionTimeMs, durationMs, span);
  const requestEventSequence = takeSequenceOwing(state, owedCompletionEvents(state, parked));
  const actionId = state.nextActionId;
  state.nextActionId += 1;
  return {
    actionId,
    createdAtMs: state.currentSessionTimeMs,
    deadlineMs,
    skippable,
    requestEventSequence,
  };
}

/** A reading time's fields that do not name its owner, as `readingTimeRequest` takes them. */
export interface ReadingTimeRequest {
  readonly actionId: number;
  readonly createdAtMs: number;
  readonly deadlineMs: number;
  readonly skippable: boolean;
  readonly requestEventSequence: number;
}

/**
 * Whether a positive reading time can be requested in `state` at `span`: an action number (`TSR051`), room for the
 * say, its request and its completion (`TSR051`), and the deadline (`TSR050`), in that order; it consumes neither
 * counter. The caller runs it before the say is emitted.
 */
export function validatePacingCreation(
  snapshot: Pick<RuntimeSnapshot, "nextActionId" | "nextEventSequence" | "currentSessionTimeMs">,
  span: SourceSpan,
  durationMs: number,
): void {
  if (
    !Number.isSafeInteger(snapshot.nextActionId) ||
    snapshot.nextActionId >= Number.MAX_SAFE_INTEGER
  ) {
    throw fault("TSR051", internalFault("The session has used up its action numbers."), span);
  }
  assertEventSequenceCapacity(snapshot, requiredEventSequencesForNewPacingGate(), span);
  pacingDeadlineMs(snapshot.currentSessionTimeMs, durationMs, span);
}

/**
 * A reading time's deadline, `durationMs` from `currentSessionTimeMs` or a resumed one's own `deadlineMs`: `TSR050`
 * where `calculatePacingDeadlineMs` refuses it.
 */
export function pacingDeadlineMs(
  currentSessionTimeMs: number,
  durationMs: number,
  span: SourceSpan,
  deadlineMs?: number,
): number {
  try {
    return calculatePacingDeadlineMs(currentSessionTimeMs, durationMs, deadlineMs);
  } catch (error) {
    throw fault(
      "TSR050",
      error instanceof Error ? error.message : "Say pacing deadline is invalid.",
      span,
    );
  }
}

/** A positive say emits output, requests its gate, and reserves its completion. */
function requiredEventSequencesForNewPacingGate(): number {
  const sayOutput = 1;
  const pacingRequest = 1;
  return sayOutput + pacingRequest + ACTION_COMPLETION_EVENTS.chatPacingGate;
}

/** `defaultSaySkippable` holds `value`, which is not true or false. */
function notSkippableFlag(value: SerializableRuntimeValue): string {
  return `Speaker property 'defaultSaySkippable' must be true or false (boolean), but this is ${describeShownValue(value)}.`;
}

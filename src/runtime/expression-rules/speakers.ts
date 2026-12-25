import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import type { StartValueOwner } from "../../start-value-rules.js";
import { normalizeColor } from "../../color.js";
import { escapedMarkupLength, escapeMarkup, parseMessageMarkup } from "../../message-markup.js";
import {
  PERSON_FIELDS,
  PLAYER,
  SPEAKER_NAME_LISTS,
  SPEAKER_FIELD_TAKES,
  SPEAKER_TEXT_PROPERTIES,
  speakerFieldMismatch,
} from "../../speaker-terms.js";
import { listInTextMessage, unshownInTextMessage } from "../../shown-text-rules.js";
import { fault, internalFault, RuntimeFault } from "../errors.js";
import type { DeveloperWarningEvent, OutputSpeaker } from "../events.js";
import { takeSequenceOwing } from "../operations/support.js";
import {
  isVisibleScalar,
  quotedTextWithin,
  valueNotation,
  visibleText,
} from "../values/value-text.js";
import { checkTextLength, MAX_TEXT_LENGTH } from "../values/text-length.js";
import { derivedDisplayName, optionalSpeakerString, speakerText } from "../values/speaker-text.js";
import { formatDuration } from "../../duration.js";
import type {
  SerializableRuntimeList,
  SerializableRuntimeValue,
  SerializableTimerHandle,
  SerializablePermanentButtonHandle,
} from "../../values/value-shapes.js";
import {
  currentTemporalContext,
  type RuntimeSnapshot,
  type RuntimeSpeakerSnapshot,
} from "../snapshot/state.js";
import { isDuration } from "../../values/value-predicates.js";
import { assertValueType, describeShownValue } from "../values/value-types.js";
import { type MediaHandleRecord, mediaProperty } from "../background/media.js";
import { timerProperty } from "../background/timers.js";
import type { TimerState } from "../operations/timer-lifecycle.js";
import {
  type PermanentButtonState,
  shownPermanentButton,
} from "../background/permanent-buttons.js";
import type { TypePlan } from "../../plan/model.js";
import { VALUE_KINDS, type ValueKind, valueKindOf } from "../../values/value-kinds.js";
import { timerOf } from "./handles.js";
import { type SourceSpan } from "./support.js";
import { copySpan } from "../../plan/source-location.js";
import { notPresentationMode } from "../message-presentation.js";
import {
  isNativeComposite,
  type NativeView,
  type NativeValue,
} from "../native/values/native-value.js";
import type { RuntimePlayerProfileFieldSnapshot } from "../host-data/player-profile.js";

/** The speaker of `speakers` that `value`, the value of the name `name`, refers to: `TSR023` when it is none. */
export function speakerNamed<T extends { readonly id: number }>(
  speakers: readonly T[],
  value: SerializableRuntimeValue | NativeValue | undefined,
  name: string,
  span: SourceSpan,
): T {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    value.kind !== "speakerReference"
  )
    throw fault("TSR023", internalFault(`'${name}' is not a declared speaker.`), span);
  return speakerWithId(speakers, value.speakerId, span);
}

/** The speaker of `speakers` with ID `id`: `TSR023` when there is none. */
export function speakerWithId<T extends { readonly id: number }>(
  speakers: readonly T[],
  id: number,
  span: SourceSpan,
): T {
  const speaker = speakers.find((item) => item.id === id);
  if (speaker === undefined)
    throw fault("TSR023", internalFault(`The session has no speaker with ID ${id}.`), span);
  return speaker;
}

/**
 * The copy of `player.copyFrom(playerProfile)`, once its references are frozen: in `PERSON_FIELDS`' order, each field
 * the profile has set on the player (`player.set`), each one it lacks removed (`player.remove`), the others left in
 * place.
 */
export function copyPlayerProfileFields(
  playerProfile: readonly RuntimePlayerProfileFieldSnapshot[],
  player: {
    set(name: string, value: string | SerializableRuntimeList): void;
    remove(name: string): void;
  },
): void {
  for (const name of PERSON_FIELDS) {
    const value = playerProfile.find((field) => field.name === name)?.value;
    if (value === undefined) player.remove(name);
    else player.set(name, value);
  }
}

/** What a message's speaker is shown from: the clock, the speakers warned of, and the event counter. */
export type SpeakerOutputState = Pick<
  RuntimeSnapshot,
  "temporalCaptures" | "currentSessionTimeMs" | "warnedSpeakerIds" | "nextEventSequence"
>;

/**
 * The speaker of a message as `state` shows it. A speaker without a name of its own shows its identifier and warns once
 * (`TSW001`), the warning's event appended to `events`, its sequence leaving room for the completions `owed` counts.
 */
export function outputSpeakerOf<S extends SpeakerOutputState>(
  state: S,
  owed: (state: S) => number,
  speaker: RuntimeSpeakerSnapshot,
  span: SourceSpan,
  events: { push(event: DeveloperWarningEvent): number },
): OutputSpeaker {
  // The player's own message shows no name and no avatar (V30 §37).
  if (speaker.identifier === PLAYER)
    return Object.freeze({
      identifier: PLAYER,
      displayName: "",
      color: normalizeColor(
        speaker.properties.find((property) => property.name === "color")?.value,
      ),
      font: optionalSpeakerString(speaker.properties, "font", span),
      avatar: null,
    });
  const context = currentTemporalContext(state);
  const explicit = speakerText(speaker.properties, "displayName", span, context);
  let displayName: string;
  let fallback = false;
  if (explicit !== null) {
    if (explicit.length === 0) {
      throw fault(
        "TSR022",
        `Speaker '${speaker.identifier}' has an empty displayName. Give it a name, or leave displayName out to show '${speaker.identifier}'.`,
        span,
      );
    }
    displayName = explicit;
  } else {
    const derived = derivedDisplayName(speaker.properties, span, context, "say") ?? "";
    displayName = derived.length === 0 ? speaker.identifier : derived;
    fallback = derived.length === 0;
  }
  if (fallback && !state.warnedSpeakerIds.includes(speaker.id)) {
    const warningSequence = takeSequenceOwing(state, owed(state));
    state.warnedSpeakerIds.push(speaker.id);
    events.push(
      Object.freeze({
        kind: "developerWarning",
        sequence: warningSequence,
        severity: "warning",
        code: "TSW001" satisfies DeveloperWarningCode,
        message: `Speaker '${speaker.identifier}' uses its identifier as the display name.`,
        span: copySpan(span),
      } satisfies DeveloperWarningEvent),
    );
  }
  return Object.freeze({
    identifier: speaker.identifier,
    displayName,
    color: normalizeColor(speaker.properties.find((property) => property.name === "color")?.value),
    font: optionalSpeakerString(speaker.properties, "font", span),
    avatar: optionalSpeakerString(speaker.properties, "avatar", span),
  });
}

/** A handle's text as a say shows it, `handle` one of those `valueNotation` asks its caller for. */
export interface HandleNotation {
  notation(handle: Parameters<Parameters<typeof valueNotation>[2]>[0]): string;
}

/**
 * The markup that shows `text`, a value's that is no text, as it stands. It is escaped only where the parse would read
 * markup in it, as in a date's local form `14. 10. 2026`, which begins like a list item (#7859): a script reads it back
 * as its message's `text`.
 */
export function literalMarkup(text: string): string {
  const { blocks, visibleText: shown } = parseMessageMarkup(text);
  const plain =
    shown === text &&
    blocks.every(
      (block) => block.kind === "paragraph" && block.lines.every((line) => line.spans.length === 0),
    );
  return plain ? text : escapeMarkup(text);
}

/** `sayText` over the state `snapshot` holds, with `handles` giving a handle's text. */
export function sayTextOf(
  value: NativeView,
  span: SourceSpan,
  snapshot: Pick<RuntimeSnapshot, "temporalCaptures" | "currentSessionTimeMs">,
  handles: HandleNotation,
): string {
  if (
    !isNativeComposite(value) &&
    isVisibleScalar(value) &&
    VALUE_KINDS[valueKindOf(value)].shown === "text"
  ) {
    const text = visibleText(value, span, currentTemporalContext(snapshot));
    return typeof value === "string" ? text : literalMarkup(text);
  }
  const shown = valueNotation(value, span, (handle) => handles.notation(handle), "say");
  // Escaping puts a backslash before some characters, so only a notation that could get too long is measured first.
  if (shown.length * 2 > MAX_TEXT_LENGTH) checkTextLength(escapedMarkupLength(shown), "say", span);
  return escapeMarkup(shown);
}

/** A button as a say shows it in any session's `state`: `<permanent button "Stop">`, `<permanent button, removed>`. */
export function buttonNotation(
  state: PermanentButtonState,
  handle: SerializablePermanentButtonHandle,
  span: SourceSpan,
): string {
  const shown = shownPermanentButton(state, handle.buttonId);
  return shown === undefined
    ? "<permanent button, removed>"
    : quotedTextWithin("<permanent button ", shown.button.text, ">", "say", span);
}

/**
 * A timer as a say shows it in any session's `state` at its scene time: `<timer "Beat", 7 s left>`,
 * `<timer, paused, 7 s left>` or a settled `<timer, finished>`.
 */
export function timerNotation(
  state: TimerState,
  handle: SerializableTimerHandle,
  span: SourceSpan,
): string {
  const timer = timerOf(state, handle, span);
  const remaining = timerProperty(timer, "remaining", state.currentSessionTimeMs);
  const left = `${isDuration(remaining) ? formatDuration(remaining.milliseconds) : ""} left`;
  const rest =
    timer.state === "running"
      ? `, ${left}>`
      : timer.state === "paused"
        ? `, paused, ${left}>`
        : `, ${timer.state}>`;
  return timer.label === null
    ? `<timer${rest}`
    : quotedTextWithin("<timer ", timer.label, rest, "say", span);
}

/** Media as a say shows it at scene time `now`: `<media "music.mp3", playing at 12 s>`, or a settled `<media "…", finished>`. */
export function mediaNotation(media: MediaHandleRecord, now: number, span: SourceSpan): string {
  const position = mediaProperty(media, "position", now);
  const at = `at ${isDuration(position) ? formatDuration(position.milliseconds) : ""}`;
  const state =
    media.state === "running"
      ? `playing ${at}`
      : media.state === "paused"
        ? `paused ${at}`
        : media.state;
  return quotedTextWithin("<media ", media.source, `, ${state}>`, "say", span);
}

/**
 * What a speaker's property may hold, checked where it is set up (`start`, whose start value it is) or stored: a
 * built-in field's value (`speakerFieldMismatch`). A mismatch is `TSR050` for `defaultSaySkippable` and unrecognized
 * presentation text, as a message words it, else `TSR058`, as the compile check words a name or title and a typed
 * place's check the rest. A value that is no scalar is read by its canonical form.
 */
export function checkSpeakerProperty<V>(
  speaker: string,
  name: string,
  value: V,
  span: SourceSpan,
  canonical: (value: V) => SerializableRuntimeValue,
  start: StartValueOwner | null,
): void {
  const kinds = SPEAKER_FIELD_TAKES.get(name);
  if (kinds === undefined) return;
  const shape: SerializableRuntimeValue = isPlainScalar(value) ? value : canonical(value);
  const mismatch = speakerFieldMismatch(name, shape);
  if (mismatch === null) return;
  if (mismatch === "mode") throw fault("TSR050", notPresentationMode(shape), span);
  const kind = valueKindOf(shape);
  if (name === "defaultSaySkippable")
    throw fault(
      "TSR050",
      `Speaker property 'defaultSaySkippable' must be true or false (boolean), but this is ${describeShownValue(shape)}.`,
      span,
    );
  if (SPEAKER_TEXT_PROPERTIES.has(name)) {
    const field = `the speaker's ${name}`;
    throw fault(
      "TSR058",
      kind === "list"
        ? listInTextMessage(field)
        : unshownInTextMessage(field, VALUE_KINDS[kind].description),
      span,
    );
  }
  const type: TypePlan = SPEAKER_NAME_LISTS.has(name)
    ? { kind: "list", element: { kind: "string" } }
    : kindsType(kinds);
  assertValueType(shape, { type, place: `property '${speaker}.${name}'` }, span, start);
}

/** The type a check of the kinds `kinds` names: each kind's own, of any parts, and their union where there are several. */
function kindsType(kinds: readonly ValueKind[]): TypePlan {
  const members = kinds.map((kind): TypePlan =>
    kind === "object"
      ? { kind, properties: [] }
      : kind === "list" || kind === "set" || kind === "dict"
        ? { kind, element: null }
        : { kind },
  );
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

/** Whether `value` is text, a number, a boolean or null. */
function isPlainScalar(value: unknown): value is string | number | boolean | null {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  );
}

/** `speaker` in a message that names no speaker with `as` while no default speaker is set (V30 §37). */
export function noSpeaker(span: SourceSpan): RuntimeFault {
  return fault(
    "TSR071",
    "This message has no speaker, so 'speaker' has no value: it names none with 'as', and no default speaker is set. Give it one with 'as name', or set a default speaker with 'speaker name' before it.",
    span,
  );
}

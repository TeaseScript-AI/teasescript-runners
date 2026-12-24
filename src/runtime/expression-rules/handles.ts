import { argumentShapeProblem } from "../../argument-rules.js";
import { exactDurationMilliseconds } from "../values/temporal-operations.js";
import type { DelayDisplay } from "../../plan/model.js";
import { parseMessageMarkupWithRejections } from "../../message-markup.js";
import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import { rejectedColorTagWarnings } from "../message-presentation.js";
import { fault, internalFault } from "../errors.js";
import type { MessageRemovedEvent, MessageUpdatedEvent } from "../events.js";
import {
  assignedTypeCode,
  assignedTypeMessage,
  HANDLE_MEMBERS,
  handleMemberMessage,
  handleMethod,
  handleProperty,
  isAssignableHandleProperty,
  isHandleMethod,
  isHandleProperty,
  type AssignableHandleProperty,
  type HandleKind,
  type HandleMethodName,
  type HandlePropertyName,
} from "../../handle-members.js";
import { delayLengthProblem, unmeasurableLengthMessage } from "../../delay-rules.js";
import { formatDuration } from "../../duration.js";
import type {
  SerializableRuntimeCalendarDuration,
  SerializableRuntimeDuration,
  SerializableRuntimeValue,
  SerializableTimerHandle,
  SerializableMediaHandle,
  SerializableMessageHandle,
  SerializablePermanentButtonHandle,
} from "../../values/value-shapes.js";
import {
  type RuntimeLiveMessageSnapshot,
  type RuntimeSnapshot,
  MAX_RUNTIME_SESSION_TIME_MS,
  validSessionTime,
} from "../snapshot/state.js";
import { isAnyDuration } from "../../values/value-predicates.js";
import { describeShownValue, shownChoice } from "../values/value-types.js";
import { describeValue } from "../../values/value-kinds.js";
import {
  pauseMedia,
  resumeMedia,
  seekMedia,
  setMediaVolume,
  type MediaHandleRecord,
  type MediaWarning,
} from "../background/media.js";
import {
  activeMediaAction,
  drainMediaEvents,
  mediaRecord,
  type MediaEvents,
  type MediaHooks,
  type MediaState,
  stopMediaHandle,
} from "../operations/media-lifecycle.js";
import type { SettlementOwnerOf } from "../operations/catch-up-state.js";
import {
  pauseTimer,
  resumeTimer,
  setTimerDisplay,
  setTimerRemaining,
  setTimerRepeatDuration,
  type TimerHandleRecord,
  type TimerWarning,
} from "../background/timers.js";
import {
  activeTimerAction,
  expireTimerAction,
  stopTimerHandle,
  type TimerActionIn,
  type TimerEvents,
  type TimerHooks,
  timerRecord,
  type TimerState,
  RoundRecorder,
} from "../operations/timer-lifecycle.js";
import {
  type ButtonHooks,
  type ButtonRemovalState,
  type ButtonRemovedEvent,
  removePermanentButtons,
} from "../background/permanent-buttons.js";
import { futureDeadline } from "../actions/delay.js";
import { type SourceSpan } from "./support.js";
import { copySpan } from "../../plan/source-location.js";

/**
 * `button.remove()` removes a shown button and its queued click; removing it again does nothing (#836). Any session's
 * `state`, with its `hooks`, publishing to `events`.
 */
export function callPermanentButton<S extends ButtonRemovalState>(
  state: S,
  hooks: ButtonHooks<S>,
  events: { push(event: ButtonRemovedEvent): void },
  button: SerializablePermanentButtonHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): null {
  handleMethodName("permanentButton", name, positional, named, span);
  removePermanentButtons(
    state,
    (shown) => shown.button.buttonId === button.buttonId,
    span,
    events,
    hooks,
  );
  return null;
}

export function timerOf(
  state: TimerState,
  handle: SerializableTimerHandle,
  span: SourceSpan,
): TimerHandleRecord {
  const timer = timerRecord(state, handle.timerId);
  if (timer === undefined)
    throw fault(
      "TSR053",
      internalFault("A timer handle refers to a timer that the session does not have."),
      span,
    );
  return timer;
}

/**
 * What the timer handle rules read and change of a session: its state, the events of the operation that runs, its
 * timers' hooks and how it warns. A round a rule ends draws through the deciding branch's own `RoundRecorder`.
 */
export interface TimerSession<S extends TimerState> {
  readonly state: S;
  readonly events: TimerEvents;
  readonly hooks: TimerHooks<S, TimerActionIn<S>>;
  warn(warning: TimerWarning, span: SourceSpan): void;
}

/**
 * `pause()`, `resume()`, and `stop()` of a timer handle, by state as `pauseTimer`, `resumeTimer` and `stopTimerHandle`
 * decide, a warning at `span`. A paused timer's `resume()` first checks that its round can end at a supported time; a
 * pause that leaves a round already due, its expiry waiting behind a block, ends that round now.
 */
export function callTimer<S extends TimerState>(
  session: TimerSession<S>,
  handle: SerializableTimerHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
  pause: RoundRecorder<"method.pauseDueTimer">,
): null {
  const { state } = session;
  const method = handleMethodName("timer", name, positional, named, span);
  const timer = timerOf(state, handle, span);
  const action = activeTimerAction(state, handle.timerId);
  const now = state.currentSessionTimeMs;
  switch (method) {
    case "stop":
      stopTimerHandle(state, handle.timerId, span, session.events, session.hooks);
      return null;
    case "pause":
    case "resume": {
      if (method === "resume" && timer.state === "paused") {
        assertRepresentableRound(now, timer.remainingMs!, timer.repeat, span);
      }
      const warning = method === "pause" ? pauseTimer(timer, now) : resumeTimer(timer, now);
      if (warning !== null) session.warn(warning, span);
      // A round that is already due while its expiry work waits behind a block ends now, like `remaining = 0`.
      if (action !== undefined && timer.state === "paused" && timer.remainingMs === 0) {
        expireTimerAction(state, action, now, span, session.events, session.hooks, pause);
      }
      return null;
    }
    default: {
      const unhandled: never = method;
      throw new Error(`Timer method '${String(unhandled)}' has no implementation.`);
    }
  }
}

/**
 * Assignment to `remaining`, `display`, or `repeatDuration` of a timer handle. Every check of the record, the property
 * and the value comes before the setter, which decides by state: its warning at `span`, or for `expired` the round
 * ending at once (`expireTimerAction`).
 */
export function assignTimerProperty<S extends TimerState>(
  session: TimerSession<S>,
  handle: SerializableTimerHandle,
  name: string,
  value: SerializableRuntimeValue,
  span: SourceSpan,
  label: () => string | null,
  expiry: RoundRecorder<"storeProperty.timerExpiry">,
): void {
  const { state } = session;
  const timer = timerOf(state, handle, span);
  const property = checkedHandleProperty("timer", name, value, span, label);
  const now = state.currentSessionTimeMs;
  let warning: TimerWarning | "expired" | null;
  switch (property) {
    case "display":
      // EVIDENCE: validation: assignedValueProblem accepted it through the display's domain (isTimerDisplay).
      warning = setTimerDisplay(timer, value as DelayDisplay);
      break;
    case "remaining":
    case "repeatDuration": {
      // EVIDENCE: validation: assignedValueProblem accepted it as a duration (isAnyDuration).
      const duration = value as SerializableRuntimeDuration | SerializableRuntimeCalendarDuration;
      exactDurationMilliseconds(duration, `Timer ${property}`, span);
      if (property === "remaining") {
        if (timer.state === "running" || timer.state === "paused") {
          assertRepresentableRound(now, Math.max(0, duration.milliseconds), timer.repeat, span);
        }
        warning = setTimerRemaining(timer, duration.milliseconds, now);
      } else {
        const round = { milliseconds: duration.milliseconds, shown: describeShownValue(value) };
        const problem = delayLengthProblem("timer", true, round);
        if (problem !== undefined) throw fault("TSR050", problem, span);
        futureDeadline(state, duration.milliseconds, "timer", span, true);
        warning = setTimerRepeatDuration(timer, duration.milliseconds, now);
      }
      break;
    }
    default: {
      const unhandled: never = property;
      throw new Error(`Timer property '${String(unhandled)}' has no implementation.`);
    }
  }
  if (warning === "expired") {
    expireTimerAction(
      state,
      activeTimerAction(state, handle.timerId)!,
      now,
      span,
      session.events,
      session.hooks,
      expiry,
    );
  } else if (warning !== null) {
    session.warn(warning, span);
  }
}

/** The record a media handle refers to in any session's state, or `TSR053`. */
export function handleMedia<S extends MediaState<SettlementOwnerOf<S>>>(
  state: S,
  handle: SerializableMediaHandle,
  span: SourceSpan,
): MediaHandleRecord {
  const media = mediaRecord(state, handle.mediaId);
  if (media === undefined)
    throw fault(
      "TSR053",
      internalFault("A media handle refers to media that the session does not have."),
      span,
    );
  return media;
}

/**
 * What the media handle rules change of a session: its state, the events of the operation that runs, its media hooks,
 * and its developer warnings.
 */
export interface MediaSession<S extends MediaState<SettlementOwnerOf<S>>> {
  readonly state: S;
  readonly events: MediaEvents<S>;
  readonly hooks: MediaHooks<S>;
  warn(warning: MediaWarning, span: SourceSpan): void;
}

/** `callMedia` of any session; its outcomes by state: `README.md`, "Handle methods and writes by state". */
export function controlMedia<S extends MediaState<SettlementOwnerOf<S>>>(
  session: MediaSession<S>,
  handle: SerializableMediaHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): null {
  const { state, events, hooks } = session;
  const method = handleMethodName("media", name, positional, named, span);
  const media = handleMedia(state, handle, span);
  const action = activeMediaAction(state, handle.mediaId);
  switch (method) {
    case "stop":
      stopMediaHandle(state, handle.mediaId, events, span, hooks);
      return null;
    case "pause":
    case "resume": {
      if (action !== undefined) drainMediaEvents(null, state, action, events, span, hooks);
      const now = state.currentSessionTimeMs;
      const warning = method === "pause" ? pauseMedia(media, now) : resumeMedia(media, now);
      if (warning !== null) session.warn(warning, span);
      return null;
    }
    default: {
      const unhandled: never = method;
      throw new Error(`Media method '${String(unhandled)}' has no implementation.`);
    }
  }
}

/** A media property store of any session; its outcomes by state: `README.md`, "Handle methods and writes by state". */
export function storeMediaProperty<S extends MediaState<SettlementOwnerOf<S>>>(
  session: MediaSession<S>,
  handle: SerializableMediaHandle,
  name: string,
  value: SerializableRuntimeValue,
  span: SourceSpan,
  label: () => string | null,
): void {
  const { state, events, hooks } = session;
  const media = handleMedia(state, handle, span);
  const property = checkedHandleProperty("media", name, value, span, label);
  switch (property) {
    case "volume": {
      // EVIDENCE: validation: assignedValueProblem accepted it through the volume's domain (isMediaVolume).
      const warning = setMediaVolume(media, value as number);
      if (warning !== null) session.warn(warning, span);
      return;
    }
    case "position":
    case "remaining": {
      // EVIDENCE: validation: assignedValueProblem accepted it as a duration (isAnyDuration).
      const duration = value as SerializableRuntimeDuration | SerializableRuntimeCalendarDuration;
      if (!Number.isFinite(duration.milliseconds))
        throw fault(
          "TSR050",
          assignedTypeMessage("media", property, describeShownValue(value), null),
          span,
        );
      exactDurationMilliseconds(duration, `Media ${property}`, span);
      const action = activeMediaAction(state, handle.mediaId);
      if (action !== undefined) drainMediaEvents(null, state, action, events, span, hooks);
      const warning = seekMedia(media, duration.milliseconds, state.currentSessionTimeMs, property);
      if (warning !== null) session.warn(warning, span);
      // Again, the arrivals due now included (`README.md`, "Handle methods and writes by state", Seeks).
      if (action !== undefined) drainMediaEvents(null, state, action, events, span, hooks, true);
      return;
    }
    default: {
      const unhandled: never = property;
      throw new Error(`Media property '${String(unhandled)}' has no implementation.`);
    }
  }
}

/** `view`, the default camera's view, which the state's checks guarantee once a camera view handle exists. */
function liveCameraView(
  view: RuntimeSnapshot["cameraView"],
): NonNullable<RuntimeSnapshot["cameraView"]> {
  if (view === null) throw new TypeError("A camera view handle outlived its camera view.");
  return view;
}

/** A camera view handle's property `name`, read from the session's camera view `view`. */
export function cameraProperty(
  view: RuntimeSnapshot["cameraView"],
  name: string,
  span: SourceSpan,
): string {
  const property = readHandleProperty("camera", name, span);
  switch (property) {
    case "placement":
      return liveCameraView(view).placement;
    default: {
      const unhandled: never = property;
      throw new Error(`Camera view property '${String(unhandled)}' has no implementation.`);
    }
  }
}

/** How `say` shows a camera view handle: where the session's view `view` is shown, or that it is hidden. */
export function cameraNotation(view: RuntimeSnapshot["cameraView"]): string {
  const live = liveCameraView(view);
  return live.shown ? `<camera ${live.placement}>` : "<camera, hidden>";
}

/**
 * A store of `value` into the property `name` of a camera view handle, on the session's view `view`, its warning
 * through `warn`; its outcomes by state: `README.md`, "Handle methods and writes by state".
 */
export function writeCameraProperty(
  view: RuntimeSnapshot["cameraView"],
  name: string,
  value: SerializableRuntimeValue,
  span: SourceSpan,
  label: () => string | null,
  warn: (message: string) => void,
): void {
  const property = checkedHandleProperty("camera", name, value, span, label);
  const live = liveCameraView(view);
  if (!live.shown) {
    warn(
      "This camera view is hidden, so its placement does not change. Show it with showCamera first.",
    );
    return;
  }
  switch (property) {
    case "placement":
      // EVIDENCE: validation: assignedValueProblem accepted it through the placement's domain (isCameraPlacement).
      live.placement = value as "window" | "stage";
      return;
    default: {
      const unhandled: never = property;
      throw new Error(`Camera view property '${String(unhandled)}' has no implementation.`);
    }
  }
}

/**
 * What the message rules change of a session: its live records, the events of the operation that runs, and the next
 * event's number, which leaves room for the completions the session owes.
 */
export interface MessageSession {
  readonly liveMessages: RuntimeLiveMessageSnapshot[];
  readonly events: { push(event: MessageUpdatedEvent | MessageRemovedEvent): void };
  takeSequence(): number;
}

/**
 * The index of a message handle's live record in `messages`, in ascending order of ID; the state's checks keep one
 * for every handle the state holds.
 */
function liveMessage(
  messages: readonly RuntimeLiveMessageSnapshot[],
  handle: SerializableMessageHandle,
  span: SourceSpan,
): number {
  let low = 0;
  let high = messages.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const id = messages[middle]!.messageId;
    if (id === handle.messageId) return middle;
    if (id < handle.messageId) low = middle + 1;
    else high = middle - 1;
  }
  throw fault(
    "TSR053",
    internalFault("A message handle refers to a message that the session does not have."),
    span,
  );
}

/** A message handle's property `name`: `text` gives the markup source its record holds, a removed message's too. */
export function messageProperty(
  messages: readonly RuntimeLiveMessageSnapshot[],
  handle: SerializableMessageHandle,
  name: string,
  span: SourceSpan,
): string {
  const property = readHandleProperty("messageHandle", name, span);
  if (property !== "text") {
    const unhandled: never = property;
    throw new Error(`Message property '${String(unhandled)}' has no implementation.`);
  }
  return messages[liveMessage(messages, handle, span)]!.sourceText;
}

/**
 * `message.remove()` (#836): gives the event's number and the message's text, or `null` when nothing changed; its
 * outcomes by state: `README.md`, "Handle methods and writes by state".
 */
export function removeMessage(
  session: MessageSession,
  handle: SerializableMessageHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): { readonly sequence: number; readonly sourceText: string } | null {
  handleMethodName("messageHandle", name, positional, named, span);
  const messages = session.liveMessages;
  const index = liveMessage(messages, handle, span);
  const record = messages[index]!;
  if (record.removed === true) return null;
  const sequence = session.takeSequence();
  session.events.push(
    Object.freeze({
      kind: "messageRemoved",
      sequence,
      messageId: handle.messageId,
      span: copySpan(span),
    } satisfies MessageRemovedEvent),
  );
  messages[index] = { ...record, removed: true };
  return { sequence, sourceText: record.sourceText };
}

/**
 * `message.text = …`, its warnings through `warn`, by code (`TSW010` for a removed message, `TSW021` for each colour tag
 * that falls back), `label` for its advice: gives the event's number, or `null` when nothing changed; its outcomes by
 * state: `README.md`, "Handle methods and writes by state".
 */
export function writeMessageText(
  session: MessageSession,
  handle: SerializableMessageHandle,
  name: string,
  value: SerializableRuntimeValue,
  span: SourceSpan,
  label: () => string | null,
  warn: (code: DeveloperWarningCode, warnings: readonly string[]) => void,
): number | null {
  const property = checkedHandleProperty("messageHandle", name, value, span, label);
  if (property !== "text") {
    const unhandled: never = property;
    throw new Error(`Message property '${String(unhandled)}' has no implementation.`);
  }
  // EVIDENCE: validation: assignedValueProblem accepted it as text, the type the text property takes.
  const text = value as string;
  const messages = session.liveMessages;
  const index = liveMessage(messages, handle, span);
  const record = messages[index]!;
  if (record.removed === true) {
    warn("TSW010", [
      `This message was removed, so its text does not change. Show a new message with say instead. To keep a message you want to change later, empty it with '${label() ?? "line"}.text = ""' instead of removing it.`,
    ]);
    return null;
  }
  if (record.sourceText === text) return null;
  const { markup: content, rejected } = parseMessageMarkupWithRejections(text);
  warn("TSW021", rejectedColorTagWarnings(rejected));
  const sequence = session.takeSequence();
  session.events.push(
    Object.freeze({
      kind: "messageUpdated",
      sequence,
      messageId: handle.messageId,
      content,
      text: content.visibleText,
      span: copySpan(span),
    } satisfies MessageUpdatedEvent),
  );
  messages[index] = { messageId: handle.messageId, sourceText: text };
  return sequence;
}

/** The property `name` of a handle of `kind` that a read finds (see `HANDLE_MEMBERS`), or `TSR017`. */
export function readHandleProperty<Kind extends HandleKind>(
  kind: Kind,
  name: string,
  span: SourceSpan,
): HandlePropertyName<Kind> {
  if (!isHandleProperty(kind, name))
    throw fault("TSR017", handleMemberMessage(kind, name, "read"), span);
  return name;
}

/**
 * The property `name` of a handle of `kind` that `value` may be assigned to (see `HANDLE_MEMBERS`), with the compiler's
 * code and text for the same problem: the handle's code (`HandleContract.code`) for one that cannot be assigned and for
 * a value outside its domain, and `assignedTypeCode` for a value of another type than it takes. Only that failure calls
 * `label`; where its message names the receiver, it is that name, or "this object" for `null`.
 */
function checkedHandleProperty<Kind extends HandleKind>(
  kind: Kind,
  name: string,
  value: SerializableRuntimeValue,
  span: SourceSpan,
  label: () => string | null,
): AssignableHandleProperty<Kind> {
  const code = HANDLE_MEMBERS[kind].code;
  if (!isAssignableHandleProperty(kind, name))
    throw fault(code, handleMemberMessage(kind, name, "assign"), span);
  const { type, domain } = handleProperty(kind, name)!.assign!;
  // The type first, then the domain, as the compiler checks them.
  if (
    type === "duration"
      ? !isAnyDuration(value)
      : type === "string"
        ? typeof value !== "string"
        : typeof value !== "number"
  )
    throw fault(
      assignedTypeCode(kind, name),
      assignedTypeMessage(kind, name, describeValue(value), label()),
      span,
    );
  if (domain !== undefined && !domain.accepts(value))
    throw fault(
      code,
      domain.message(domain.shows === "choice" ? shownChoice(value) : describeShownValue(value)),
      span,
    );
  return name;
}

/**
 * The method `name` of a handle of `kind` (see `HANDLE_MEMBERS`) for a call with these arguments: `TSR016` for a method
 * it does not have, and `TSR028` for arguments the method does not take.
 */
export function handleMethodName<Kind extends HandleKind>(
  kind: Kind,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): HandleMethodName<Kind> {
  if (!isHandleMethod(kind, name))
    throw fault("TSR016", handleMemberMessage(kind, name, "call"), span);
  const problem = argumentShapeProblem(
    name,
    handleMethod(kind, name)!.shape,
    positional.length,
    Object.keys(named),
  );
  if (problem !== undefined) throw fault("TSR028", problem.message, span);
  return name;
}

/** A running round must end at a supported session time strictly after a positive remaining time starts. */
function assertRepresentableRound(
  nowMs: number,
  remainingMs: number,
  repeat: boolean,
  span: SourceSpan,
): void {
  // A repeating timer whose remaining time becomes 0 s starts another positive round.
  if (remainingMs > 0 && nowMs === MAX_RUNTIME_SESSION_TIME_MS) {
    throw fault(
      "TSR050",
      `Scene time has reached its limit, so this timer cannot continue. ${repeat ? "Stop it." : "Stop it, or set its remaining time to 0 s."}`,
      span,
    );
  }
  const deadlineMs = nowMs + remainingMs;
  if (!validSessionTime(deadlineMs) || (remainingMs > 0 && deadlineMs <= nowMs)) {
    throw fault(
      "TSR050",
      validSessionTime(deadlineMs)
        ? unmeasurableLengthMessage("Timer remaining time", remainingMs, nowMs, "duration")
        : `Timer remaining time of ${formatDuration(remainingMs)} is too long for scene time to reach. Use a shorter duration.`,
      span,
    );
  }
}

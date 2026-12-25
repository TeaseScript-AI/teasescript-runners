import {
  INTERACTION_KINDS,
  type InteractionKind,
  type PlanSourceLocation,
} from "../../plan/model.js";
import { isOneOf, positiveSafeInteger } from "../../plan/validation-support.js";
import { wholeDuration } from "../../duration.js";
import { captureExternalData } from "../../external-data-capture.js";
import {
  currentTemporalContext,
  type RuntimeSnapshot,
  type RuntimeSpeakerSnapshot,
} from "../snapshot/state.js";
import { requiredActionCompletionEvents } from "../actions/model.js";
import {
  type CaptureActionOf,
  type FileStoreActionOf,
  type LockActionOf,
  type InteractionActionOf,
  type InteractionResultValue,
  type InteractionSettlementCore,
  type InteractionSettlementOf,
  interactionStartMs,
  type PendingActionOf,
  type SettlementOf,
  type StorageWriteActionOf,
  type TimedAction,
} from "../actions/model.js";
import type { CatchUpState, CompletionSink, HandoffCore, HandoffOf } from "./catch-up-state.js";
import { holdsCatchUp } from "../actions/interrupts.js";
import type {
  ActionCompletedEvent,
  DeveloperWarningEvent,
  PlayerTranscriptEvent,
} from "../events.js";
import type { CapturedMediaAdmission } from "../actions/capture.js";
import { resolveInteractionCompletion } from "../actions/interaction.js";
import { addStoredFile } from "../host-data/stored-files.js";
import { formShownOptions, timedOutFormResult } from "../actions/form/submission.js";
import type { ActionCompletionOutcomeOf, Completed } from "./model.js";
import { answerPresentation } from "../message-presentation.js";
import { type RuntimeDebugContext } from "../debug/debug-trace.js";
import {
  assertEventSequenceCapacity,
  type ParkedActions,
  owedCompletionEvents,
  settlementSequence,
  takeSequenceOwing,
} from "./support.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import { isPlainRecord } from "../values/plain-data.js";
import { randomDrawPending } from "./model.js";

export interface ActionCompletionOptions {
  /**
   * Required to accept a captured photo or an image answer; without it only an unavailable camera completes a capture,
   * and no image request completes.
   */
  readonly capturedMedia?: CapturedMediaAdmission;
  /** An opt-in debug trace that observes the operation (`docs/runtime/DEBUGGING.md#debug-trace`). */
  readonly debugTrace?: RuntimeDebugContext;
}

/** What finding an answer's action reads of a session whose actions carry `Owner`'s fields, besides its state. */
export interface CompletionPositions<Owner extends object> {
  /** The actions the running blocks parked, which an answer does not reach. */
  parkedActions(): readonly { readonly actionId: number }[];
  /** Whether a queued block may start now, which input then waits for. */
  blockMayStart(): boolean;
  /** What an `alreadySettled` outcome gives of the session's retained settlement. */
  settlementOutcome(settlement: SettlementOf<Owner>): SettlementOf<Owner>;
}

/** Why a completion request cannot settle an action of each other kind. */
const SETTLED_ELSEWHERE: Readonly<Record<string, string>> = {
  timer: "Waits and timers settle only through time observation and script operations.",
  delay: "Waits and timers settle only through time observation and script operations.",
  media: "Media settles only through media load and progress reports and script operations.",
  mediaPlayback:
    "Media settles only through media load and progress reports and script operations.",
  permanentButton:
    "A permanent button is clicked with pressPermanentButton and removed by the script.",
};

/** The actions of a session whose actions carry `Owner`'s fields that an answer may complete. */
export type Answerable<Owner extends object> =
  | InteractionActionOf<Owner>
  | (TimedAction<Owner> & { readonly kind: "chatPacingGate" })
  | StorageWriteActionOf<Owner>
  | CaptureActionOf<Owner>
  | FileStoreActionOf<Owner>
  | LockActionOf<Owner>;

function answerable<Owner extends object>(
  action: PendingActionOf<Owner>,
): action is Answerable<Owner> {
  return !Object.hasOwn(SETTLED_ELSEWHERE, action.kind);
}

/**
 * The action a completion request answers, found on the state of any session whose actions carry `Owner`'s fields; a
 * request it cannot answer gives its outcome instead, changing nothing.
 */
export function completionTarget<Owner extends object>(
  current: CatchUpState<Owner> & Pick<RuntimeSnapshot, "nextActionId">,
  request: unknown,
  positions: CompletionPositions<Owner>,
):
  | { readonly outcome: ActionCompletionOutcomeOf<SettlementOf<Owner>> }
  | { readonly active: Answerable<Owner>; readonly value: Record<string, unknown> } {
  const paused = randomDrawPending(current);
  if (paused !== null) return { outcome: paused };
  const external = captureExternalData(request);
  if (!external.ok || !isPlainRecord(external.value)) {
    return {
      outcome: {
        kind: "invalidPayload",
        message: "Action completion request must be bounded JSON-safe object data.",
      },
    };
  }
  const value = external.value;
  if (!positiveSafeInteger(value.actionId)) {
    return {
      outcome: {
        kind: "invalidPayload",
        message: "Action completion actionId must be a positive safe integer.",
      },
    };
  }
  const actionId = value.actionId;
  const active: PendingActionOf<Owner> | null =
    current.foregroundAction?.actionId === actionId
      ? current.foregroundAction
      : (current.backgroundActions.find((action) => action.actionId === actionId) ?? null);
  if (active === null) {
    if (positions.parkedActions().some((parked) => parked.actionId === actionId)) {
      // An interrupted action is inert while a timer expiry block runs; it is not settled.
      return { outcome: { kind: "suspendedAction", actionId } };
    }
    if (current.lastSettlement?.actionId === actionId) {
      return {
        outcome: {
          kind: "alreadySettled",
          settlement: positions.settlementOutcome(current.lastSettlement),
        },
      };
    }
    return {
      outcome:
        actionId < current.nextActionId
          ? { kind: "staleAction", actionId }
          : { kind: "unknownAction", actionId },
    };
  }
  if (!answerable(active))
    return { outcome: { kind: "invalidPayload", message: SETTLED_ELSEWHERE[active.kind]! } };
  if (value.actionKind !== active.kind) {
    const receivedActionKind = validRequestedActionKind(value.actionKind)
      ? value.actionKind
      : "<invalid>";
    return {
      outcome: {
        kind: "wrongActionKind",
        actionId,
        expectedActionKind: active.kind,
        receivedActionKind,
      },
    };
  }
  if (current.status === "failed") {
    return {
      outcome: {
        kind: "invalidPayload",
        message: "The session has failed and accepts no further input.",
      },
    };
  }
  // Host input happens at the observed time: scene time must have caught up, and a due expiry block runs first. An action
  // that holds catch-up for a queued block settles at the current scene time instead, before the block runs.
  if (
    !holdsCatchUp(active) &&
    (current.currentSessionTimeMs < current.observedSessionTimeMs || positions.blockMayStart())
  ) {
    return { outcome: { kind: "executionPending", actionId } };
  }
  return { active, value };
}

/**
 * A reading time skipped on any session's state: the payload must be a skip and the reading time skippable; then its
 * settlement `skipped`, with `position.owner`'s fields, its sequence leaving room for the completions of the state's
 * other actions and of `position.parked`, its event at `position.span`, and the session running on, where
 * `continueAfter` takes the script.
 */
export function completeReadingTime<Owner extends object>(
  current: CatchUpState<Owner>,
  action: TimedAction<Owner> & { readonly kind: "chatPacingGate" },
  request: Record<string, unknown>,
  position: {
    readonly owner: Owner;
    readonly span: SourceSpan | PlanSourceLocation;
    readonly parked: ParkedActions;
  },
  continueAfter: () => void,
): Completed<Owner> {
  if (!isPlainRecord(request.payload) || request.payload.kind !== "skip") {
    return {
      events: [],
      outcome: {
        kind: "invalidPayload",
        message: "Pacing completion payload must be a skip request.",
      },
    };
  }
  if (!action.skippable) {
    return {
      events: [],
      outcome: { kind: "invalidPayload", message: "This pacing gate is not skippable." },
    };
  }
  assertEventSequenceCapacity(current, 1);
  const completionEventSequence = settlementSequence(current, action, position.parked);
  const settlement: SettlementOf<Owner> = Object.freeze({
    actionId: action.actionId,
    actionKind: "chatPacingGate" as const,
    settlementKind: "skipped" as const,
    ...position.owner,
    requestEventSequence: action.requestEventSequence,
    completionEventSequence,
    deadlineMs: action.deadlineMs,
    completedAtMs: current.currentSessionTimeMs,
  });
  current.foregroundAction = null;
  current.lastSettlement = settlement;
  current.status = "running";
  continueAfter();
  const completionEvent: ActionCompletedEvent<Owner> = Object.freeze({
    kind: "actionCompleted",
    sequence: completionEventSequence,
    settlement,
    span: copySpan(position.span),
  });
  return { events: [completionEvent], outcome: { kind: "completed", settlement } };
}

function validRequestedActionKind(
  value: unknown,
): value is "interaction" | "chatPacingGate" | "storageWrite" | "capture" | "fileStore" | "lock" {
  return (
    value === "interaction" ||
    value === "chatPacingGate" ||
    value === "storageWrite" ||
    value === "capture" ||
    value === "fileStore" ||
    value === "lock"
  );
}

/**
 * How a session of generated code owns an interaction it settles: by its await's place, a result it hands on recorded
 * in the trace where one runs; the frame stays at the await (`continueAfter` does nothing).
 */
export interface InteractionOwnership<Owner extends object> {
  /** The actions the running blocks parked, whose completion events stay reserved. */
  readonly parked: ParkedActions;
  /** The span of the instruction the interaction belongs to, which its events name. */
  span(action: InteractionActionOf<Owner>): SourceSpan | PlanSourceLocation;
  /** The owner fields its settlement and its handoff carry. */
  owner(action: InteractionActionOf<Owner>): Owner;
  /** Whether its result is handed to the instruction after it. */
  handsOn(action: InteractionActionOf<Owner>): boolean;
  /** What the session does with a result it hands on, before the settlement is made. */
  deliver(
    action: InteractionActionOf<Owner>,
    result: InteractionResultValue,
    settlementKind: InteractionSettlementCore["settlementKind"],
  ): void;
  /** Where the script goes on once it settled. */
  continueAfter(action: InteractionActionOf<Owner>): void;
  /** The session's `player` speaker, whose presentation an answer takes, or `null` when it has none. */
  player(): RuntimeSpeakerSnapshot | null;
}

/** The state an interaction's completion reads and writes, of a session whose actions carry `Owner`'s fields. */
export type InteractionCompletionState<Owner extends object> = CatchUpState<Owner> &
  Pick<RuntimeSnapshot, "temporalCaptures" | "storedFiles">;

/**
 * An answer to an interaction: its kind and payload checked (`resolveInteractionCompletion`); its transcript's warnings
 * (`answerPresentation`: `TSW021`, `TSW022`), numbered only with room for all it publishes beside the other actions'
 * reservations (`TSR101` otherwise); its transcript and completion sequences; and its settlement, a button or popup
 * used as a value giving the time it waited.
 */
export function completeAnswer<Owner extends object>(
  current: InteractionCompletionState<Owner>,
  action: InteractionActionOf<Owner>,
  request: Record<string, unknown>,
  capturedMedia: CapturedMediaAdmission | undefined,
  ownership: InteractionOwnership<Owner>,
): Completed<Owner> {
  if (request.interactionKind !== action.interactionKind) {
    const receivedInteractionKind = request.interactionKind;
    const receivedActionKind =
      typeof receivedInteractionKind === "string" &&
      isOneOf(receivedInteractionKind, INTERACTION_KINDS)
        ? `interaction:${receivedInteractionKind}`
        : "<invalid>";
    return {
      events: [],
      outcome: {
        kind: "wrongActionKind",
        actionId: action.actionId,
        expectedActionKind: "interaction",
        receivedActionKind,
      },
    };
  }
  const resolved = resolveInteractionCompletion(
    action,
    request.payload,
    currentTemporalContext(current),
    capturedMedia,
  );
  if (!resolved.ok) {
    return { events: [], outcome: { kind: "invalidPayload", message: resolved.message } };
  }
  // An answer whose `transcriptText` is `null` adds nothing to the transcript and warns nothing: it publishes only its
  // completion.
  const transcriptText = resolved.transcriptText;
  const span = ownership.span(action);
  const warnings: { readonly code: "TSW021" | "TSW022"; readonly message: string }[] = [];
  const presentation =
    transcriptText === null
      ? null
      : answerPresentation(ownership.player(), copySpan(span), (code, message) =>
          warnings.push({ code, message }),
        );
  const owed = owedCompletionEvents(current, ownership.parked);
  // This action reserves room for a transcript and a completion; it publishes its warnings and what it has of those two.
  assertEventSequenceCapacity(
    current,
    warnings.length +
      (transcriptText === null ? 1 : 2) +
      owed -
      requiredActionCompletionEvents(action),
  );
  const warned = warnings.map(({ code, message }) =>
    Object.freeze({
      kind: "developerWarning",
      sequence: takeSequenceOwing(current, owed),
      severity: "warning",
      code,
      message,
      span: copySpan(span),
    } satisfies DeveloperWarningEvent),
  );
  const transcriptSequence =
    transcriptText === null ? null : settlementSequence(current, action, ownership.parked);
  const completionSequence = settlementSequence(current, action, ownership.parked);
  // A button or popup used as a value yields the scene time it waited; it never exceeds a button's timeout.
  const result =
    action.expectedResult === "duration"
      ? Object.freeze(
          wholeDuration(
            Math.min(
              current.currentSessionTimeMs - interactionStartMs(action),
              action.timeoutMs ?? Infinity,
            ),
          ),
        )
      : resolved.result;
  const settlement = settleInteraction(
    current,
    action,
    {
      settlementKind: "completed",
      transcriptEventSequence: transcriptSequence,
      completionEventSequence: completionSequence,
      result,
      transcriptText,
      ...(resolved.shownOptions === undefined ? {} : { shownOptions: resolved.shownOptions }),
      ...(resolved.temporalPresentation === undefined
        ? {}
        : { temporalPresentation: resolved.temporalPresentation }),
    },
    ownership,
  );
  const completed: ActionCompletedEvent<Owner> = Object.freeze({
    kind: "actionCompleted",
    sequence: completionSequence,
    settlement,
    span: copySpan(span),
  });
  const events =
    transcriptText === null || transcriptSequence === null || presentation === null
      ? [completed]
      : [
          ...warned,
          Object.freeze({
            kind: "playerTranscript",
            sequence: transcriptSequence,
            target: action.target,
            requestingSpeakerId: action.speakerId,
            text: transcriptText,
            presentation,
            span: copySpan(span),
          } satisfies PlayerTranscriptEvent),
          completed,
        ];
  return { events, outcome: { kind: "completed", settlement } };
}

/** A button's timeout on any session's state, its interaction owned as `ownership` says. */
export function timeOutInteraction<Owner extends object>(
  current: InteractionCompletionState<Owner>,
  action: InteractionActionOf<Owner>,
  events: CompletionSink<Owner>,
  ownership: InteractionOwnership<Owner>,
): void {
  if (action.timeoutMs === null) throw new Error("Only a button with a timeout can time out.");
  const completionSequence = settlementSequence(current, action, ownership.parked);
  // A form returns its answers as they stand, with the options its cycles show, or `null`.
  const form =
    action.ui.kind === "form" && action.form !== undefined
      ? { ui: action.ui, state: action.form }
      : null;
  const formResult = form === null ? undefined : timedOutFormResult(form.ui, form.state);
  const settlement = settleInteraction(
    current,
    action,
    {
      settlementKind: "timedOut",
      transcriptEventSequence: null,
      completionEventSequence: completionSequence,
      result:
        formResult !== undefined
          ? formResult
          : action.expectedResult === "duration"
            ? Object.freeze(wholeDuration(action.timeoutMs))
            : null,
      transcriptText: null,
      ...(form === null
        ? {}
        : {
            shownOptions: formResult === null ? null : formShownOptions(form.ui, form.state.values),
          }),
    },
    ownership,
  );
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: completionSequence,
      settlement,
      span: copySpan(ownership.span(action)),
    } satisfies ActionCompletedEvent<Owner>),
  );
}

/**
 * Settles the foreground interaction on any session's state: a result it hands on is delivered as the session says, the
 * settlement retained for replay, an image answer kept as a stored file, the single-use handoff written, and the
 * session running on where its ownership continues it, in a later runtime entry.
 */
function settleInteraction<Owner extends object>(
  current: InteractionCompletionState<Owner>,
  action: InteractionActionOf<Owner>,
  outcome: Pick<
    InteractionSettlementCore,
    | "settlementKind"
    | "transcriptEventSequence"
    | "completionEventSequence"
    | "result"
    | "transcriptText"
    | "shownOptions"
    | "temporalPresentation"
  >,
  ownership: InteractionOwnership<Owner>,
): InteractionSettlementOf<Owner> {
  const result = outcome.result;
  const handsOn = ownership.handsOn(action);
  if (handsOn) {
    resultBuiltByRuntime(action.interactionKind);
    ownership.deliver(action, result, outcome.settlementKind);
  }
  const owner = ownership.owner(action);
  const head: Pick<
    InteractionSettlementCore,
    "actionId" | "actionKind" | "interactionKind" | "settlementKind"
  > = {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
    settlementKind: outcome.settlementKind,
  };
  const tail: Omit<
    InteractionSettlementCore,
    "actionId" | "actionKind" | "interactionKind" | "settlementKind"
  > = {
    requestEventSequence: action.requestEventSequence,
    transcriptEventSequence: outcome.transcriptEventSequence,
    completionEventSequence: outcome.completionEventSequence,
    result,
    transcriptText: outcome.transcriptText,
    ui: action.ui,
    // A form records the options its cycles showed, which its result cannot always tell, and the presentation its
    // answers were shown in, which a later capture may replace.
    ...(action.ui.kind === "form"
      ? {
          shownOptions: outcome.shownOptions ?? null,
          temporalPresentation: outcome.temporalPresentation ?? null,
        }
      : {}),
  };
  // The owner's fields stand after the settlement's kind, as a snapshot's record orders them.
  // EVIDENCE: invariant: `head` and `tail` are every field of the core, which the owner's deferred type hides.
  const settlement = Object.assign({}, head, owner, tail) as InteractionSettlementOf<Owner>;
  Object.freeze(settlement);
  // An image answer is a stored file, which `toJson` writes as a data URL.
  if (action.ui.kind === "image" && typeof result === "string")
    addStoredFile(current.storedFiles, result);
  const handed: Pick<HandoffCore, "actionKind" | "actionId"> = {
    actionKind: "interaction",
    actionId: action.actionId,
  };
  // EVIDENCE: invariant: `handed` and `result` together are every field of `HandoffCore`, as for the settlement.
  const handoff = handsOn
    ? (Object.assign({}, handed, owner, { result }) as HandoffOf<Owner>)
    : null;
  if (handoff !== null) Object.freeze(handoff);
  current.foregroundAction = null;
  current.lastSettlement = settlement;
  current.interactionResultHandoff = handoff;
  current.status = "running";
  ownership.continueAfter(action);
  return settlement;
}

/**
 * Every interaction kind's result is built by the runtime from the captured request or the action's own validated
 * data, so a temporary copies it without capturing it again. A new kind fails here until its result is classified.
 */
function resultBuiltByRuntime(kind: InteractionKind): void {
  switch (kind) {
    case "button":
    case "text":
    case "number":
    case "choice":
    case "temporal":
    case "password":
    case "image":
    case "form":
    case "popup":
    case "url":
    case "export":
    case "import":
      return;
    default: {
      const unclassified: never = kind;
      throw new Error(
        `The result of an interaction of kind '${String(unclassified)}' is not classified.`,
      );
    }
  }
}

import {
  type ForegroundActionOf,
  type InteractionActionOf,
  interactionDeadlineMs,
  type PendingActionOf,
  type SessionMediaAction,
  type RuntimeForegroundActionSnapshot,
  type RuntimePendingActionSnapshot,
  type TimedAction,
  type SessionTimerAction,
} from "../actions/model.js";
import {
  type MediaBlockRead,
  type MediaCore,
  nextBlockMediaEvent,
  nextMediaEvent,
  type MediaTimelineEvent,
} from "../background/media.js";
import type { RuntimeStatus } from "../snapshot/state.js";

// The timed work of a session's state: which actions come due by scene time alone, and when. The engine settles it
// (`observe-time.ts`); a host reads it to know when to observe time next, without the engine.

/** Due work of a session whose delays and reading times carry `Owner`'s fields. */
export type DueWork<Owner extends object> =
  | {
      /** A `wait`, a blocking timer or a reading time. */
      readonly kind: "delay";
      readonly action: TimedAction<Owner>;
      readonly deadlineMs: number;
      readonly actionId: number;
    }
  | OtherDueWork<Owner>;

/** Due work other than a delay or reading time: of it, only an interaction carries the session's owner. */
export type OtherDueWork<Owner extends object> =
  | {
      /** A presented button's timeout or a form's time limit. */
      readonly kind: "interaction";
      readonly action: InteractionActionOf<Owner>;
      readonly deadlineMs: number;
      readonly actionId: number;
    }
  | {
      readonly kind: "timer";
      readonly action: SessionTimerAction;
      readonly deadlineMs: number;
      readonly actionId: number;
    }
  | {
      /** The next media timeline event that reported playback covers, due at its scene time. */
      readonly kind: "media";
      readonly action: SessionMediaAction;
      readonly event: MediaTimelineEvent;
      readonly deadlineMs: number;
      readonly actionId: number;
    };

/**
 * Work that comes due by scene time alone, at `deadlineMs`, for the pending action `actionId` of kind `kind`: a `wait`
 * or blocking timer (`delay`), a reading time (`chatPacingGate`), the timeout of a presented button (`interaction`), the
 * end of a timer round (`timer`), or the next timeline event of media whose reported progress reached it (`media`).
 */
export interface RuntimeTimedWork {
  readonly kind: "delay" | "chatPacingGate" | "interaction" | "timer" | "media";
  readonly actionId: number;
  readonly deadlineMs: number;
  /**
   * A round of a repeating timer without an expiry block. It runs nothing, so an observation past it gives the result
   * of observing it on time.
   */
  readonly silent: boolean;
  /** A timer round that draws the next round's length from a range; catch-up settles each such round on its own. */
  readonly drawsNextRound: boolean;
}

/** Where a session stands, as its timed work reads it, whatever its records carry. */
interface TimedFields {
  readonly status: RuntimeStatus;
  readonly queuedBlocks: number;
  readonly suspendedAtMs: number | null;
}

/** What the timed work of a session whose records carry `Owner`'s fields is read from. */
type TimedView<Owner extends object> = TimedFields & {
  readonly foregroundAction: ForegroundActionOf<Owner> | null;
  readonly backgroundActions: readonly PendingActionOf<Owner>[];
};

/**
 * The timed work of a session, which `observeTime` settles once scene time reaches its deadline: where a host observes
 * time next. A foreground wait, reading time, or button timeout stands still while a queued block goes first, and a
 * failed session settles nothing further. Its delays and reading times may carry either engine's `Owner` fields.
 */
export function runtimeTimedWork(
  view: TimedFields & {
    readonly foregroundAction: RuntimeForegroundActionSnapshot | null;
    readonly backgroundActions: readonly RuntimePendingActionSnapshot[];
  },
): readonly RuntimeTimedWork[];
export function runtimeTimedWork<Owner extends object>(
  view: TimedView<Owner>,
): readonly RuntimeTimedWork[];
export function runtimeTimedWork<Owner extends object>(
  view: TimedView<Owner>,
): readonly RuntimeTimedWork[] {
  if (view.status === "failed") return Object.freeze([]);
  // `suspendedAtMs` is when the running block started, so it is set exactly while a block runs.
  const blockRunning = view.suspendedAtMs !== null;
  return Object.freeze(
    timedWorkOf<Owner>(view, blockRunning || view.queuedBlocks === 0).map((work) => {
      const timer = work.kind === "timer" ? work.action.timer : null;
      return Object.freeze({
        kind: work.action.kind,
        actionId: work.actionId,
        deadlineMs: work.deadlineMs,
        silent: timer !== null && timer.repeat && timer.handlerFunctionId === null,
        drawsNextRound: timer !== null && timer.range !== null,
      });
    }),
  );
}

export function timedWorkOf<Owner extends object>(
  state: {
    readonly foregroundAction: ForegroundActionOf<Owner> | null;
    readonly backgroundActions: readonly PendingActionOf<Owner>[];
  },
  noQueuedBlockFirst: boolean,
): DueWork<Owner>[] {
  const candidates: DueWork<Owner>[] = [];
  const foreground =
    state.foregroundAction === null ? null : dueWorkOf(state.foregroundAction, noQueuedBlockFirst);
  if (foreground !== null) candidates.push(foreground);
  for (const action of state.backgroundActions) {
    const work = dueWorkOf(action, noQueuedBlockFirst);
    if (work !== null) candidates.push(work);
  }
  return candidates;
}

/**
 * The timed work of an active action, or `null` when no deadline settles it. A wait or reading time is due at its
 * deadline, an interaction at a button's timeout or a form's time limit, a timer at the end of its round, and media at
 * its next timeline event that reported playback covers. A media wait ends with its media, a permanent button waits for
 * clicks, and the host answers its steps. A foreground action stands still while a queued block goes first. Every kind
 * has its case, so a new kind must decide.
 */
function dueWorkOf<Owner extends object>(
  action: PendingActionOf<Owner>,
  noQueuedBlockFirst: boolean,
): DueWork<Owner> | null {
  switch (action.kind) {
    case "delay":
    case "chatPacingGate":
      if (!noQueuedBlockFirst) return null;
      return { kind: "delay", action, deadlineMs: action.deadlineMs, actionId: action.actionId };
    case "interaction": {
      const deadlineMs = interactionDeadlineMs(action);
      if (deadlineMs === null || !noQueuedBlockFirst) return null;
      return { kind: "interaction", action, deadlineMs, actionId: action.actionId };
    }
    case "timer":
      if (action.timer.deadlineMs === null) return null;
      return {
        kind: "timer",
        action,
        deadlineMs: action.timer.deadlineMs,
        actionId: action.actionId,
      };
    case "media": {
      const event = nextMediaEvent(action.media);
      if (event?.dueAtMs === null || event?.dueAtMs === undefined) return null;
      return { kind: "media", action, event, deadlineMs: event.dueAtMs, actionId: action.actionId };
    }
    case "mediaPlayback":
    case "permanentButton":
    case "storageWrite":
    case "capture":
    case "fileStore":
    case "lock":
      return null;
    default: {
      const unhandled: never = action;
      throw new Error("An active action has no timing.", { cause: unhandled });
    }
  }
}

/**
 * Background work that will queue a block: a running timer with an expiry block, at the end of its round, or running
 * media, with what a sample must meet to queue its next block (`nextBlockMediaEvent`).
 */
export type RuntimeBlockWork =
  | { readonly kind: "timer"; readonly actionId: number; readonly deadlineMs: number }
  | {
      readonly kind: "media";
      readonly actionId: number;
      readonly media: MediaCore;
      readonly read: MediaBlockRead;
    };

/**
 * The block-producing background work of a session whose records carry `Owner`'s fields, read without changing it; a
 * failed session has none.
 */
export function runtimeBlockWork<Owner extends object>(
  view: Pick<TimedView<Owner>, "status" | "backgroundActions">,
): readonly RuntimeBlockWork[] {
  if (view.status === "failed") return Object.freeze([]);
  const work: RuntimeBlockWork[] = [];
  for (const action of view.backgroundActions) {
    const item = blockWorkOf(action);
    if (item !== null) work.push(item);
  }
  return Object.freeze(work);
}

/** The block-producing work of an active action, or `null`; every kind has its case, so a new kind must decide. */
function blockWorkOf<Owner extends object>(
  action: PendingActionOf<Owner>,
): RuntimeBlockWork | null {
  switch (action.kind) {
    case "timer": {
      const { state, handlerFunctionId, deadlineMs } = action.timer;
      if (state !== "running" || handlerFunctionId === null || deadlineMs === null) return null;
      return { kind: "timer", actionId: action.actionId, deadlineMs };
    }
    case "media": {
      const read = nextBlockMediaEvent(action.media);
      if (read === null) return null;
      return { kind: "media", actionId: action.actionId, media: action.media, read };
    }
    case "delay":
    case "chatPacingGate":
    case "interaction":
    case "mediaPlayback":
    case "permanentButton":
    case "storageWrite":
    case "capture":
    case "fileStore":
    case "lock":
      return null;
    default: {
      const unhandled: never = action;
      throw new Error("An active action has no block work.", { cause: unhandled });
    }
  }
}

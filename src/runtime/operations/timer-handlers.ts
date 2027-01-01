import { ASK_NAMES } from "../../language-facts.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import { RuntimeFault } from "../errors.js";
import { sourcePathOf } from "../scopes/activation-validation.js";
import {
  type ForegroundActionKind,
  type InterruptibleActionOf,
  type RuntimeInterruptibleActionSnapshot,
} from "../actions/interrupts.js";
import { interactionDeadlineMs } from "../actions/model.js";
import { reachableTimeoutMs } from "../statement-rules/interaction.js";
import { pacingDeadlineMs } from "../statement-rules/say.js";
import { futureDeadline } from "../actions/delay.js";
import type { RuntimeSnapshot, TimerInterruptionOf } from "../snapshot/state.js";
import { timerSpan } from "./timer-lifecycle.js";

/** A queued block of any session, by its source: a snapshot's name who started them too. */
type QueuedBlock = { readonly dueAtMs: number; count: number } & (
  { readonly timerId: number } | { readonly mediaId: number } | { readonly buttonId: number }
);

/**
 * What starting the queued block `invocation` does to any session's state, whoever keeps its frames: one counted expiry
 * of the entry is taken (the entry itself at its last), the foreground action is parked as `interruptible` gives it and
 * the session runs. Gives the interruption the block runs under.
 */
export function startBlock<F extends ForegroundActionKind, P>(
  state: {
    readonly pendingTimerHandlers: QueuedBlock[];
    foregroundAction: F | null;
    status: RuntimeSnapshot["status"];
    readonly currentSessionTimeMs: number;
  },
  invocation: QueuedBlock,
  interruptible: (action: F) => P | null,
): TimerInterruptionOf<P> {
  if (invocation.count > 1) invocation.count -= 1;
  else state.pendingTimerHandlers.splice(state.pendingTimerHandlers.indexOf(invocation), 1);
  const foreground = state.foregroundAction;
  const suspendedAction = foreground === null ? null : interruptible(foreground);
  if (foreground !== null && suspendedAction === null) {
    throw new Error(`A block cannot interrupt the foreground ${foreground.kind} action.`);
  }
  const startedAtMs = state.currentSessionTimeMs;
  state.foregroundAction = null;
  state.status = "running";
  return "mediaId" in invocation
    ? { mediaId: invocation.mediaId, dueAtMs: invocation.dueAtMs, startedAtMs, suspendedAction }
    : "buttonId" in invocation
      ? { buttonId: invocation.buttonId, dueAtMs: invocation.dueAtMs, startedAtMs, suspendedAction }
      : {
          timerId: invocation.timerId,
          dueAtMs: invocation.dueAtMs,
          startedAtMs,
          suspendedAction,
          // The expiry that queued this block began its timer's current round, unless another block held it back.
          currentRoundInBlock: invocation.dueAtMs === startedAtMs,
          endedRoundMs: null,
        };
}

export function resumeParkedAction<P, F, R extends F>(
  state: {
    foregroundAction: F | null;
    status: RuntimeSnapshot["status"];
    readonly currentSessionTimeMs: number;
  },
  interruption: { readonly suspendedAction: P | null; readonly startedAtMs: number },
  resume: (action: P, stoodStillMs: number) => R,
  check: (resumed: R) => void,
): void {
  const { suspendedAction: suspended, startedAtMs } = interruption;
  if (suspended === null) return;
  const resumed = resume(suspended, state.currentSessionTimeMs - startedAtMs);
  check(resumed);
  state.foregroundAction = resumed;
  state.status = "waiting";
}

/**
 * A block's parked action as it resumes at `nowMs`, the block's return (`resumedAction`), checked by its request's own
 * rule before it is published (#3449): where its deadline is later than `nowMs`, that is the rule's deadline,
 * `deadline - nowMs` its length, and one scene time cannot hold fails with the request's code and message at the
 * action's `instruction`, in its file. A media wait and a lock's ask have no time.
 */
export function checkResumed(
  resumed: RuntimeInterruptibleActionSnapshot | InterruptibleActionOf<object>,
  nowMs: number,
  facts: ProgramFacts,
  instruction: number,
): void {
  const deadlineMs =
    resumed.kind === "delay" || resumed.kind === "chatPacingGate"
      ? resumed.deadlineMs
      : resumed.kind === "interaction"
        ? interactionDeadlineMs(resumed)
        : null;
  // A deadline at or before the return is not checked.
  if (deadlineMs === null || deadlineMs <= nowMs) return;
  const span = timerSpan(facts, instruction);
  const at = { currentSessionTimeMs: nowMs };
  const lengthMs = deadlineMs - nowMs;
  try {
    if (resumed.kind === "delay") {
      const request = facts.sites[instruction];
      // A blocking timer is a delay too, and its request names the timer.
      const command = request !== undefined && "command" in request ? request.command : "wait";
      futureDeadline(at, lengthMs, command, span, false, deadlineMs);
    } else if (resumed.kind === "chatPacingGate")
      pacingDeadlineMs(nowMs, lengthMs, span, deadlineMs);
    // Only a button and a form have a timeout.
    else
      reachableTimeoutMs(
        resumed.kind === "interaction" && resumed.interactionKind === "form"
          ? ASK_NAMES.form
          : "showButton",
        lengthMs,
        at,
        span,
        deadlineMs,
      );
  } catch (error) {
    if (!(error instanceof RuntimeFault)) throw error;
    const path = sourcePathOf(facts, instruction);
    throw new RuntimeFault(error.code, error.message, error.span, null, path);
  }
}

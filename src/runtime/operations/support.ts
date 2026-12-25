import type { RuntimeErrorCode } from "../../diagnostic-codes.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import { copySpan } from "../../plan/source-location.js";
import { internalFault, RuntimeFault } from "../errors.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  requiredActionCompletionEvents,
  type RuntimePendingActionSnapshot,
} from "../actions/model.js";

export class RuntimeDataError extends Error {
  public constructor(
    /** Taken from the registry, so a code that it does not give the runtime does not compile. */
    readonly code: Extract<RuntimeErrorCode, "TSR101">,
    message: string,
  ) {
    super(message);
    this.name = "RuntimeDataError";
  }

  public toInfo(): Readonly<{ code: string; message: string }> {
    return Object.freeze({ code: this.code, message: this.message });
  }
}

/**
 * `TSR047` at `span` when one more call would nest deeper than `maxCallDepth`, `depth` the calls running already, else
 * `null`: the one depth rule of author calls and file calls, `calls` naming which in its message.
 */
export function callTooDeep(
  depth: number,
  maxCallDepth: number,
  calls: "Function calls" | "Calls",
  span: PlanSourceLocation,
): RuntimeFault | null {
  return depth >= maxCallDepth
    ? new RuntimeFault(
        "TSR047",
        `${calls} are nested ${maxCallDepth} deep, the most this session allows. End the recursion sooner, or use a loop instead.`,
        copySpan(span),
      )
    : null;
}

export function assertCounterCanAdvance(value: number, field: string): void {
  if (value >= Number.MAX_SAFE_INTEGER) {
    throw new RuntimeDataError(
      "TSR101",
      `The runtime counter ${field} is at its largest value, so it cannot advance.`,
    );
  }
}

export function assertEventSequenceCapacity(
  snapshot: Pick<RuntimeSnapshot, "nextEventSequence">,
  count: number,
  span?: SourceSpan | PlanSourceLocation,
): void {
  if (snapshot.nextEventSequence <= Number.MAX_SAFE_INTEGER - count) return;
  if (span !== undefined)
    throw new RuntimeFault(
      "TSR051",
      internalFault("The session has used up its event numbers."),
      copySpan(span),
    );
  throw new RuntimeDataError(
    "TSR101",
    "Runtime nextEventSequence cannot satisfy the pending action atomically.",
  );
}

/** An action as its owed completion events count it: by its kind alone, whatever owner fields it carries. */
export type ActionKind = { readonly kind: RuntimePendingActionSnapshot["kind"] } | null;

/** The actions the running blocks interrupted, whose completion events stay reserved. */
export type ParkedActions = readonly NonNullable<ActionKind>[];

/** The actions of a state whose completion events stay reserved, by kind. */
export interface OwingState {
  readonly foregroundAction: ActionKind;
  readonly backgroundActions: readonly ActionKind[];
}

/**
 * The completion events a session's state owes: its foreground and background actions, and `parked`, the actions the
 * running blocks interrupted.
 */
export function owedCompletionEvents(state: OwingState, parked: ParkedActions): number {
  const actions = [state.foregroundAction, ...state.backgroundActions, ...parked];
  return actions.reduce((count, action) => count + requiredActionCompletionEvents(action), 0);
}

/** The sequence of one of `action`'s settlement events, which discharges the completion events it reserves. */
export function settlementSequence(
  current: OwingState & Pick<RuntimeSnapshot, "nextEventSequence">,
  action: NonNullable<ActionKind>,
  parked: ParkedActions,
): number {
  return takeSequenceOwing(
    current,
    owedCompletionEvents(current, parked) - requiredActionCompletionEvents(action),
  );
}

/** `takeSequence` of any session's state, which must still be able to publish `owed` completion events after it. */
export function takeSequenceOwing(
  state: Pick<RuntimeSnapshot, "nextEventSequence">,
  owed: number,
): number {
  assertCounterCanAdvance(state.nextEventSequence, "nextEventSequence");
  assertEventSequenceCapacity(state, 1 + Math.max(0, owed));
  const sequence = state.nextEventSequence;
  state.nextEventSequence += 1;
  return sequence;
}

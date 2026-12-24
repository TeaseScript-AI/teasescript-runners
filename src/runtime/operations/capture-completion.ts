import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import {
  captureUnavailableMessage,
  type CapturedMediaAdmission,
  resolveCaptureCompletion,
} from "../actions/capture.js";
import type { CaptureSettlementOf } from "../actions/model.js";
import type { ActionCompletedEvent, DeveloperWarningEvent } from "../events.js";
import { addStoredFile } from "../host-data/stored-files.js";
import type { CaptureActionCore } from "../statement-rules/camera.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import type { CatchUpState, HandoffOf } from "./catch-up-state.js";
import type { Completed } from "./model.js";
import { type ActionKind, assertEventSequenceCapacity, settlementSequence } from "./support.js";

/** The fields a capture's completion reads and writes of a session's state. */
export type CaptureCompletionState<Owner extends object> = CatchUpState<Owner> &
  Pick<RuntimeSnapshot, "capturedImages" | "storedFiles">;

/**
 * How a session of generated code owns a capture it settles: by its await's place, its delivery and catalog entry
 * recorded in the trace where one runs; the frame stays at the await (`continueAfter` does nothing).
 */
export interface CaptureOwnership<Owner extends object> {
  /** The owner fields its settlement and its handoff carry. */
  readonly owner: Owner;
  /** The span of the capture's instruction, which its events name. */
  readonly span: SourceSpan | PlanSourceLocation;
  /** The action a running block parked, whose completion events stay reserved; `null` when none. */
  readonly parked: ActionKind;
  /** What the session does with the result before anything else changes: a photo's reference, or `null`. */
  deliver(result: string | null): void;
  /** What the session records once the tagged photo `reference` joined the image catalog. */
  cataloged(reference: string): void;
  /** Where the script goes on once it settled. */
  continueAfter(): void;
}

/**
 * A capture's completion on any session's state: a captured image the admission holds or an unavailable
 * camera (`resolveCaptureCompletion`), else `invalidPayload`; a tagged photo already in the image catalog,
 * `invalidPayload`; then `deliver`, the photo stored once and, with tags, catalogued; an unavailable camera's `TSW015`;
 * the settlement and the handoff owned by `ownership.owner`, then `continueAfter()`.
 */
export function settleCapture<Owner extends object>(
  current: CaptureCompletionState<Owner>,
  action: CaptureActionCore,
  request: Record<string, unknown>,
  admission: CapturedMediaAdmission | undefined,
  ownership: CaptureOwnership<Owner>,
): Completed<Owner> {
  const resolved = resolveCaptureCompletion(request.payload, admission);
  if (!resolved.ok) {
    return { events: [], outcome: { kind: "invalidPayload", message: resolved.message } };
  }
  const reference = resolved.result;
  if (
    reference !== null &&
    action.tags !== null &&
    current.capturedImages.some((image) => image.reference === reference)
  ) {
    return {
      events: [],
      outcome: {
        kind: "invalidPayload",
        message: "The captured photo is already in the image catalog.",
      },
    };
  }
  assertEventSequenceCapacity(current, resolved.unavailableReason === null ? 1 : 2);
  ownership.deliver(reference);
  // A photo is a stored file, which `toJson` writes as a data URL.
  if (reference !== null) addStoredFile(current.storedFiles, reference);
  // A photo taken with tags joins the image catalog, keyed by its reference, so tag queries find it too.
  if (reference !== null && action.tags !== null) {
    current.capturedImages.push({ reference, tags: action.tags.map((tag) => ({ ...tag })) });
    ownership.cataloged(reference);
  }
  const events: (DeveloperWarningEvent | ActionCompletedEvent<Owner>)[] = [];
  let warningSequence: number | null = null;
  if (resolved.unavailableReason !== null) {
    warningSequence = settlementSequence(current, action, ownership.parked);
    events.push(
      Object.freeze({
        kind: "developerWarning",
        sequence: warningSequence,
        severity: "warning",
        code: "TSW015" satisfies DeveloperWarningCode,
        message: captureUnavailableMessage(resolved.unavailableReason),
        span: copySpan(ownership.span),
      } satisfies DeveloperWarningEvent),
    );
  }
  const completionSequence = settlementSequence(current, action, ownership.parked);
  // EVIDENCE: invariant: these are every field of a settled capture but its owner's, which the owner's deferred type hides.
  const settlement = Object.freeze({
    actionId: action.actionId,
    actionKind: "capture" as const,
    capture: action.capture,
    settlementKind: "completed" as const,
    ...ownership.owner,
    requestEventSequence: action.requestEventSequence,
    warningEventSequence: warningSequence,
    completionEventSequence: completionSequence,
    completedAtMs: current.currentSessionTimeMs,
    result: resolved.result,
    unavailableReason: resolved.unavailableReason,
  }) as CaptureSettlementOf<Owner>;
  current.foregroundAction = null;
  current.lastSettlement = settlement;
  // Like an interaction result, the canonical result is kept until its first consume.
  // EVIDENCE: invariant: a handoff's fields but its owner's, which the owner's deferred type hides.
  current.interactionResultHandoff = Object.freeze({
    actionKind: "capture" as const,
    actionId: action.actionId,
    ...ownership.owner,
    result: resolved.result,
  }) as HandoffOf<Owner>;
  current.status = "running";
  ownership.continueAfter();
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: completionSequence,
      settlement,
      span: copySpan(ownership.span),
    } satisfies ActionCompletedEvent<Owner>),
  );
  return { events, outcome: { kind: "completed", settlement } };
}

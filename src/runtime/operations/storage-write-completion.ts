import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import type { PlanSourceLocation, StorageKeyPlan } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import type { StorageWriteSettlementOf } from "../actions/model.js";
import type { ActionCompletedEvent, DeveloperWarningEvent } from "../events.js";
import { writeOwnedScriptStorage } from "../host-data/script-storage.js";
import { storageSlots } from "../../storage-slots.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { isPlainRecord } from "../values/plain-data.js";
import { messageText } from "../values/text-length.js";
import type { StorageWriteActionCore } from "../statement-rules/storage-write.js";
import type { CatchUpState } from "./catch-up-state.js";
import type { Completed } from "./model.js";
import { type ParkedActions, assertEventSequenceCapacity, settlementSequence } from "./support.js";

/** The fields a storage write's acknowledgement reads and writes of a session's state. */
export type StorageWriteCompletionState<Owner extends object> = CatchUpState<Owner> &
  Pick<RuntimeSnapshot, "scriptStorage">;

/**
 * A storage write's acknowledgement on any session's state: a payload of exactly `{ kind: "stored" }` or
 * `{ kind: "failed" }`, else `invalidPayload`; once it is valid, `settling(stored)` sees it before the write, or
 * `TSW014` at `span` for a failed one, which names the key as the release with `keys` does, and the settlement owned by
 * `owner`, then `continueAfter()`.
 */
export function settleStorageWrite<Owner extends object>(
  current: StorageWriteCompletionState<Owner>,
  action: StorageWriteActionCore,
  request: Record<string, unknown>,
  position: {
    readonly owner: Owner;
    readonly span: SourceSpan | PlanSourceLocation;
    readonly parked: ParkedActions;
    readonly keys: readonly StorageKeyPlan[];
  },
  continueAfter: () => void,
  settling: (stored: boolean) => void = () => undefined,
): Completed<Owner> {
  const payload = request.payload;
  if (
    !isPlainRecord(payload) ||
    Object.keys(payload).length !== 1 ||
    (payload.kind !== "stored" && payload.kind !== "failed")
  ) {
    return {
      events: [],
      outcome: {
        kind: "invalidPayload",
        message:
          "Storage write completion payload must be { kind: 'stored' } or { kind: 'failed' }.",
      },
    };
  }
  const outcome = payload.kind;
  assertEventSequenceCapacity(current, outcome === "failed" ? 2 : 1);
  const span = copySpan(position.span);
  const events: (DeveloperWarningEvent | ActionCompletedEvent<Owner>)[] = [];
  settling(outcome === "stored");
  if (outcome === "stored") {
    // The action holds the value copied when the save ran, and is dropped below, so storage takes that copy.
    writeOwnedScriptStorage(current, action.key, action.value);
  } else {
    events.push(
      Object.freeze({
        kind: "developerWarning",
        sequence: settlementSequence(current, action, position.parked),
        severity: "warning",
        code: "TSW014" satisfies DeveloperWarningCode,
        message: `${action.value === null ? "delete" : "save"} could not persist ${JSON.stringify(
          messageText(storageSlots(position.keys).nameOf(action.key) ?? action.key),
        )}, so the previous value is kept.`,
        span,
      } satisfies DeveloperWarningEvent),
    );
  }
  // EVIDENCE: invariant: these are every field of a settled write but its owner's, which the owner's deferred type hides.
  const settlement = Object.freeze({
    actionId: action.actionId,
    actionKind: "storageWrite" as const,
    settlementKind: "completed" as const,
    outcome,
    key: action.key,
    ...position.owner,
    requestEventSequence: action.requestEventSequence,
    completionEventSequence: settlementSequence(current, action, position.parked),
    completedAtMs: current.currentSessionTimeMs,
  }) as StorageWriteSettlementOf<Owner>;
  current.foregroundAction = null;
  current.lastSettlement = settlement;
  current.status = "running";
  continueAfter();
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: settlement.completionEventSequence,
      settlement,
      span,
    } satisfies ActionCompletedEvent<Owner>),
  );
  return { events, outcome: { kind: "completed", settlement } };
}

import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import type { CapturedMediaAdmission } from "../actions/capture.js";
import { type FileStoreActionCore, resolveFileStoreCompletion } from "../actions/file-store.js";
import type { FileStoreSettlementOf } from "../actions/model.js";
import type { ActionCompletedEvent } from "../events.js";
import { addStoredFiles } from "../host-data/stored-files.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { createCapturedSerializableList } from "../values/serializable-values.js";
import type { CatchUpState, HandoffOf } from "./catch-up-state.js";
import type { Completed } from "./model.js";
import { type ParkedActions, assertEventSequenceCapacity, settlementSequence } from "./support.js";

/** The fields a file store's completion reads and writes of a session's state. */
export type FileStoreCompletionState<Owner extends object> = CatchUpState<Owner> &
  Pick<RuntimeSnapshot, "storedFiles">;

/**
 * A file store's completion on any session's state: the payload resolved against its request
 * (`resolveFileStoreCompletion`, the stored files vouched for by `admission`), else `invalidPayload` with nothing
 * changed; once it is valid, the stored files known to the session, the settlement and the answer's handoff owned by
 * `owner`, which the instruction runs again with, the session running, then `continueAfter()`.
 */
export function settleFileStore<Owner extends object>(
  current: FileStoreCompletionState<Owner>,
  action: FileStoreActionCore,
  request: Record<string, unknown>,
  admission: CapturedMediaAdmission | undefined,
  position: {
    readonly owner: Owner;
    readonly span: SourceSpan | PlanSourceLocation;
    readonly parked: ParkedActions;
  },
  continueAfter: () => void,
): Completed<Owner> {
  const resolved = resolveFileStoreCompletion(request.payload, action, admission);
  if (!resolved.ok)
    return { events: [], outcome: { kind: "invalidPayload", message: resolved.message } };
  assertEventSequenceCapacity(current, 1);
  const stored = resolved.outcome === "stored" ? (resolved.answer ?? []) : [];
  addStoredFiles(current.storedFiles, stored);
  const completionEventSequence = settlementSequence(current, action, position.parked);
  // EVIDENCE: invariant: these are every field of a settled file store but its owner's, which the owner's type hides.
  const settlement = Object.freeze({
    actionId: action.actionId,
    actionKind: "fileStore" as const,
    settlementKind: "completed" as const,
    outcome: resolved.outcome,
    ...position.owner,
    requestEventSequence: action.requestEventSequence,
    completionEventSequence,
    completedAtMs: current.currentSessionTimeMs,
    references: [...stored],
  }) as FileStoreSettlementOf<Owner>;
  current.foregroundAction = null;
  current.lastSettlement = settlement;
  // The instruction runs again with the answer before anything else, as a result is consumed.
  // EVIDENCE: invariant: a handoff's fields but its owner's, which the owner's type hides.
  current.interactionResultHandoff = Object.freeze({
    actionKind: "fileStore" as const,
    actionId: action.actionId,
    ...position.owner,
    result: resolved.answer === null ? null : createCapturedSerializableList([...resolved.answer]),
  }) as HandoffOf<Owner>;
  current.status = "running";
  continueAfter();
  const event: ActionCompletedEvent<Owner> = Object.freeze({
    kind: "actionCompleted",
    sequence: completionEventSequence,
    settlement,
    span: copySpan(position.span),
  });
  return { events: [event], outcome: { kind: "completed", settlement } };
}

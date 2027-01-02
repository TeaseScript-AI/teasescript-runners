import type { RandomDrawPendingOutcome } from "../random/random-control.js";
import { captureExternalData } from "../../external-data-capture.js";
import type { ScriptStorageEditedEvent } from "../events.js";
import { admitScriptStorageEntries, writeOwnedScriptStorage } from "../host-data/script-storage.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { ScriptFiles } from "../values/script-files.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  type ActionKind,
  type OwingState,
  type ParkedActions,
  owedCompletionEvents,
  takeSequenceOwing,
} from "./support.js";
import { isPlainRecord } from "../values/plain-data.js";
import { randomDrawPending } from "./model.js";

export type ExternalStorageEditOutcome =
  | RandomDrawPendingOutcome
  | { readonly kind: "applied"; readonly key: string; readonly operation: "set" | "delete" }
  | { readonly kind: "invalidEdit"; readonly message: string }
  /** An ended or failed session accepts no edit. */
  | { readonly kind: "invalidState"; readonly status: RuntimeSnapshot["status"] }
  /** The script's own write waits for the host; acknowledge it first, then edit before the script continues. */
  | { readonly kind: "storageWritePending"; readonly actionId: number };

/** The fields an external storage edit reads and writes of a session's state. */
export type StorageEditState = OwingState & {
  readonly foregroundAction: (NonNullable<ActionKind> & { readonly actionId: number }) | null;
} & Pick<
    RuntimeSnapshot,
    | "randomControl"
    | "status"
    | "scriptStorage"
    | "nextEventSequence"
    | "currentSessionTimeMs"
    | "observedSessionTimeMs"
  >;

/**
 * An external storage edit on any session's state, its event's sequence leaving room for the completions of the state's
 * actions and of `parked`; `files` are those of the session's build; `applied(key, value)` sees a written edit.
 */
export function applyStorageEdit(
  current: StorageEditState,
  edit: unknown,
  files: ScriptFiles,
  parked: ParkedActions,
  applied: (key: string, value: SerializableRuntimeValue) => void = () => undefined,
): {
  readonly events: readonly ScriptStorageEditedEvent[];
  readonly outcome: ExternalStorageEditOutcome;
} {
  const refuse = (outcome: ExternalStorageEditOutcome) => ({ events: [], outcome });
  const paused = randomDrawPending(current);
  if (paused !== null) return refuse(paused);
  const input = captureExternalData(edit);
  if (
    !input.ok ||
    !isPlainRecord(input.value) ||
    Object.keys(input.value).length !== 2 ||
    !Object.hasOwn(input.value, "key") ||
    !Object.hasOwn(input.value, "value")
  )
    return refuse({ kind: "invalidEdit", message: "A storage edit must be { key, value }." });
  const { key, value } = input.value;
  if (typeof key !== "string")
    return refuse({ kind: "invalidEdit", message: "A storage edit's key must be a string." });
  if (value !== null) {
    const problem = admitScriptStorageEntries([{ key, value }], "edit", files);
    if (problem !== null) return refuse({ kind: "invalidEdit", message: problem });
  }
  if (current.status === "halted" || current.status === "failed")
    return refuse({ kind: "invalidState", status: current.status });
  if (current.foregroundAction?.kind === "storageWrite")
    return refuse({ kind: "storageWritePending", actionId: current.foregroundAction.actionId });

  const operation = value === null ? "delete" : "set";
  const event: ScriptStorageEditedEvent = Object.freeze({
    kind: "scriptStorageEdited",
    sequence: takeSequenceOwing(current, owedCompletionEvents(current, parked)),
    key,
    operation,
    currentSessionTimeMs: current.currentSessionTimeMs,
    observedSessionTimeMs: current.observedSessionTimeMs,
  });
  // EVIDENCE: validation: admitScriptStorageEntries accepted a non-null value above; null removes the key.
  const stored = value as SerializableRuntimeValue;
  // The edit was captured from the host's request, so storage takes the captured value.
  writeOwnedScriptStorage(current, key, stored);
  applied(key, stored);
  return { events: [event], outcome: { kind: "applied", key, operation } as const };
}

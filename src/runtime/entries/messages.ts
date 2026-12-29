import type { PlanSourceLocation } from "../../plan/model.js";
import {
  messageProperty,
  removeMessage,
  writeMessageText,
  type MessageSession,
} from "../expression-rules/handles.js";
import { shownMessage } from "../statement-rules/say.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import { owedCompletionEvents, takeSequenceOwing } from "../operations/support.js";
import type {
  SerializableMessageHandle,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import { warnEach } from "./calls.js";
import type { SessionState } from "./library.js";

// A message handle in generated code, by the rules of `../expression-rules/handles.ts`,
// each failure at `P`'s span. Its events leave room for the completions the session owes, as a warning's do. A save
// holds the records of the handles it holds (`../chain/README.md`), and each operation drops those no handle reaches.

/** Whether a native value is a message handle's frozen record. */
export function isMessageHandleValue(value: NativeValue): value is SerializableMessageHandle {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "messageHandle"
  );
}

/**
 * What `say` gives with `K.handle`: a frozen `{ kind: "messageHandle", messageId }`, `messageId` its event's sequence,
 * with `{ messageId, sourceText }` appended to `liveMessages` (`shownMessage`), `sourceText` its text before markup is
 * parsed; both after its stage is committed, where nothing fails, so a say that fails gives none and appends nothing.
 */
export function shownMessageHandle<S extends EntryState<S>>(
  state: SessionState<S>,
  messageId: number,
  sourceText: string,
): NativeValue {
  return fromCanonical(shownMessage(state.snapshot.liveMessages, messageId, sourceText));
}

/**
 * `property`'s read of `handle`'s `name` (`messageProperty`): `text` gives the record's text, a removed message's too;
 * another name `TSR017`, no record `TSR053`.
 */
export function readMessage<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableMessageHandle,
  name: string,
  span: PlanSourceLocation,
): string {
  return messageProperty(state.snapshot.liveMessages, handle, name, span);
}

/**
 * `storeProperty`'s write of a canonical copy of `value` into `handle`, its reference's receiver, once it froze what it
 * changes (`writeMessageText`), at `span`, `label` the reference's label, if any. Its outcomes by state:
 * `../expression-rules/README.md`, "Handle methods and writes by state".
 */
export function storeMessage<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableMessageHandle,
  name: string,
  value: NativeValue,
  span: PlanSourceLocation,
  label: () => string | null,
): void {
  const sequence = writeMessageText(
    session(state),
    handle,
    name,
    toCanonical(value),
    span,
    label,
    (code, warnings) => warnEach(state, code, warnings, span),
  );
  // The message's new text (#3027 step 7): `writeMessageText` changed it only to text.
  if (sequence !== null && typeof value === "string")
    state.trace?.messageWritten(handle.messageId, value, span, sequence);
}

/**
 * `method`'s call of `handle`'s `name`, its arguments canonical (`removeMessage`), at `span`; it gives `null`. Its
 * outcomes by state: `../expression-rules/README.md`, "Handle methods and writes by state".
 */
export function callMessage<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableMessageHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: PlanSourceLocation,
): null {
  const removed = removeMessage(session(state), handle, name, positional, named, span);
  if (removed !== null)
    state.trace?.messageRemoved(handle.messageId, removed.sourceText, span, removed.sequence);
  return null;
}

/** The session's records and events, its events numbered as `warn` numbers them. */
function session<S extends EntryState<S>>(state: SessionState<S>): MessageSession {
  const snapshot = state.snapshot;
  return {
    liveMessages: snapshot.liveMessages,
    events: state.events,
    takeSequence: () =>
      takeSequenceOwing(
        snapshot,
        owedCompletionEvents(snapshot, state.execution.parkedActions(snapshot)),
      ),
  };
}

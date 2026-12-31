import { parseHistoryMarks, type HistoryMarks } from "../../debug/debug-history-marks.js";
import {
  type CapturedMediaKind,
  isWellFormedCapturedMediaReference,
} from "../../media/captured-media.js";
import { recordingLink, type RecordingLink } from "../debug-recording/recording-link.js";

/*
 * The hosted Playroom's port to its parent page (docs/DATA-AND-API.md "The parent's port"): one closed table of
 * operations, each with an exact decoder of its payload and of its result. Both sides decode what they receive, so an
 * extra field, an unknown tag or a value of the wrong type is malformed wherever it arrives.
 */

/** The frame's first message to its parent, posted to the parent's exact origin. */
export const FRAME_READY = "teasescript-playroom-ready";
/** The parent's answer, with the port transferred, posted to the frame's exact origin. */
export const PARENT_WELCOME = "teasescript-parent-welcome";
/**
 * The version of the player data a parent keeps, which its welcome names: a Playroom reads and writes only its own. 3: a
 * saved value stands in the row of its key (`src/storage-slots.ts`), before it under the key's text; a store that
 * version 1 lacks is added in place.
 */
export const PLAYER_DATA_VERSION = 3;
/** The parent's last message on a port it retires; nothing more is answered on it. */
export const PARENT_CLOSED = "teasescript-parent-closed";
/**
 * The parent's grant of input to the document it welcomed, which holds its input until then (`decodeGrant`): sent only
 * on the current lifetime's port, where no request holds the page.
 */
export const PARENT_GRANT = "teasescript-parent-grant";
/** The frame's acknowledgment of a grant it took (`decodeGranted`). */
export const FRAME_GRANTED = "teasescript-frame-granted";
/**
 * The room's answer to its welcome once it prepared what the player chose (`decodePrepared`): `ready`, its shell shown
 * and nothing of the session begun; `changed`, the kept session no longer allows that choice; `refused`, the reader of
 * the kept record refused it, and the hallway shows Start while that revision and build stay (`BuildAuthority`);
 * `failed`, anything else that keeps the room from beginning.
 */
export const FRAME_PREPARED = "teasescript-frame-prepared";
/** The parent's acceptance of the room's `ready`: the room begins what the player chose (`isParentBegin`). */
export const PARENT_BEGIN = "teasescript-parent-begin";
/**
 * The parent's word whether a pinch magnifies its page, which the room cannot see (`decodeMagnified`): at the welcome
 * and at each change. A room without it counts as not magnified.
 */
export const PARENT_MAGNIFIED = "teasescript-parent-magnified";
/** The frame's request that the parent take the player back to the hallway: the Exit of its end or stop dialog. */
export const FRAME_EXIT = "teasescript-frame-exit";
/** The parent's request, as the player leaves the room, that it ask one last keep and end its session (`isParentLeave`). */
export const PARENT_LEAVE = "teasescript-parent-leave";
/** The frame's answer to `PARENT_LEAVE`, once that keep ended, stored or not. */
export const FRAME_LEFT = "teasescript-frame-left";
/** The frame's request, as Debug goes on in the Playroom, that its session go on in the Debug room as a copy. */
export const FRAME_DEBUG = "teasescript-frame-debug";

/**
 * What the player chose in the hallway, which the room begins with: Restart starts anew where a session is kept, which
 * that session's replacement removes only once its first keep commits.
 */
export type Entry = "start" | "continue" | "restart";
/** How the room prepared the player's choice (`FRAME_PREPARED`). */
export type RoomPrepared = "ready" | "changed" | "refused" | "failed";

/**
 * Why the parent refused an operation; `unknown` is no refusal but a transport outcome (`frame-port.ts`). `superseded`:
 * another tab claimed the Tease after this frame's lifetime did. `unfinished`: a session that may still play is kept,
 * whose own values a change of the saved ones would leave behind.
 */
const REFUSALS = [
  "malformed",
  "stale",
  "wrongBuild",
  "missingFile",
  "identityConflict",
  "unavailable",
  "aborted",
  "superseded",
  "declined",
  "unfinished",
] as const;
export type Refusal = (typeof REFUSALS)[number];

/** A photo or file record as it crosses the port: the captured-media entry with its bytes. */
export interface MediaRecord {
  readonly reference: string;
  readonly kind: CapturedMediaKind;
  readonly mimeType: string;
  readonly size: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly data: Blob;
}

/** What a mutation committed: its identity and kind, and the revisions its commit left. */
export interface Receipt {
  readonly operationId: string;
  readonly kind: ReceiptKind;
  readonly keptRevision: number;
  readonly savedRevision: number;
}

/** A receipt's kind: a frame's mutation, or an import or a copy into the Debug room the parent's own page commits. */
export type ReceiptKind = Mutation | "saved.import" | "room.copy";

/**
 * The scope's kept session: the build identity, the save, the events' JSON texts, the history marks, and its cut in
 * Debug's recording or `null`.
 */
export interface KeptSelection {
  readonly identity: string;
  readonly save: string;
  readonly events: readonly string[];
  readonly marks: HistoryMarks;
  readonly recording: RecordingLink | null;
}

/** Each operation's payload and result. */
export interface Operations {
  "session.read": {
    payload: Record<string, never>;
    /** With the kept revision it is of, which an append names as its base. */
    result: { selection: KeptSelection | null; keptRevision: number };
  };
  keep: {
    payload: {
      readonly operationId: string;
      /** `start` replaces the selection from event 0; `append` replaces the retained events from `from`. */
      readonly kind: "start" | "append";
      readonly from: number;
      /** An append's base: the highest kept revision its lifetime read or a receipt showed; `null` on a start. */
      readonly base: number | null;
      /**
       * The keys of the saved values the run changed since its last keep, or since it began: they alone are written, as
       * the save holds them, and one it does not hold is deleted.
       */
      readonly changed: readonly string[];
      /** The build identity text; `null` on an append keeps the stored one. */
      readonly identity: string | null;
      readonly save: string;
      readonly events: readonly string[];
      readonly marks: HistoryMarks;
      readonly recording: RecordingLink | null;
      /** The files this lifetime staged that the save or its new events name: each must still be stored. */
      readonly files: readonly string[];
    };
    result: Receipt;
  };
  "session.discard": { payload: { readonly operationId: string }; result: Receipt };
  "values.read": {
    payload: Record<string, never>;
    result: {
      /** Each key with its stored text, `{"v":1,"value":…}`. */
      readonly entries: readonly (readonly [string, string])[];
      readonly savedRevision: number;
      /** The references of the scope's selected files and of those this lifetime staged. */
      readonly files: readonly string[];
    };
  };
  /**
   * Debug's edit of one saved value while no run holds them, made where the stored value is still the one expected
   * (`stale`) and no unfinished session is kept (`unfinished`).
   */
  "values.edit": {
    payload: {
      readonly operationId: string;
      /**
       * The rows of one key in the order of `StorageSlots.rowsOf`: the last is `plainRow` of its text, or the one row
       * of a lasting ID that the release does not have. So none stands twice, and there are at most two more than the
       * last one has signs, one for each start of the text that names a family. That they are of one key only the page
       * knows, which has the release's IDs: the host checks their form and number.
       */
      readonly rows: readonly [string, ...string[]];
      /** The stored text that the first row then has, the others none, or `null` to delete the key. */
      readonly value: string | null;
      /** The stored text of the value the editor showed, or `null` for none. */
      readonly expected: string | null;
      /** The files this lifetime staged that the value names: each must still be stored. */
      readonly files: readonly string[];
    };
    result: Receipt;
  };
  "media.read": { payload: { readonly reference: string }; result: { record: MediaRecord | null } };
  "media.stage": {
    payload: { readonly operationId: string; readonly record: MediaRecord };
    result: Receipt;
  };
  "media.release": {
    payload: { readonly operationId: string; readonly reference: string };
    result: Receipt;
  };
  "operation.status": {
    payload: { readonly operationId: string };
    result:
      | { readonly status: "committed"; readonly receipt: Receipt }
      | { readonly status: "notCommitted" };
  };
  /**
   * Clear, which the parent confirms on its own page, its question naming the session the player can go on with where
   * `endsSession`; `declined` where the player keeps them, `stale` where a revision the frame read moved. `recordings`
   * is how many of the frame's recordings it owes the deletion of, each marked with its id beforehand
   * (`owed-deletion.ts`), and `listDigest` the digest of their names.
   */
  "saved.clear": {
    payload: {
      readonly operationId: string;
      readonly keptRevision: number;
      readonly savedRevision: number;
      readonly endsSession: boolean;
      readonly recordings: number;
      readonly listDigest: string;
    };
    result: Receipt;
  };
  /**
   * Opens the parent's export or import dialog over the frame, once every write the frame issued before it ended; what
   * the frame tells of its Tease is `view`. `opened` is whether the parent opened it.
   */
  "transfer.open": {
    payload: { readonly kind: "export" | "import"; readonly view: TransferView };
    result: { readonly opened: boolean };
  };
  /** The frame's theme now, which the parent's dialogs take: `dark`, or light. */
  "page.theme": { payload: { readonly dark: boolean }; result: Record<string, never> };
  /**
   * The revisions now, which a Clear is sent at (`saved.clear`): a Clear's first request, which reserves the
   * parent's page for it as it arrives. `clearId` names the Clear: its drop and its `saved.clear` (as `operationId`)
   * name it again.
   */
  "saved.revision": {
    payload: { readonly clearId: string };
    result: { readonly keptRevision: number; readonly savedRevision: number };
  };
  /** The Clear `clearId` the frame could not prepare (its recordings not marked): the page's reservation for it ends. */
  "saved.clearDropped": { payload: { readonly clearId: string }; result: Record<string, never> };
  /** Each Clear whose deletion of the frame's recordings is owed: its id and the saved revision its commit left. */
  "deletion.owed": {
    payload: Record<string, never>;
    result: { readonly owed: readonly { readonly clearId: string; readonly revision: number }[] };
  };
  /** Every recording Clear `clearId` at `revision` owes is gone. */
  "deletion.done": {
    payload: { readonly operationId: string; readonly clearId: string; readonly revision: number };
    result: Receipt;
  };
}

export type Operation = keyof Operations;
export type Payload<O extends Operation> = Operations[O]["payload"];
export type Result<O extends Operation> = Operations[O]["result"];
/** The operations that write and leave a receipt. */
export type Mutation =
  | "keep"
  | "session.discard"
  | "values.edit"
  | "media.stage"
  | "media.release"
  | "saved.clear"
  | "deletion.done";

/**
 * What the frame tells the parent's transfer dialog of its Tease: its title, whether a session of it is in progress
 * (an import ends it), why its session cannot be exported now (`null` where it can), and whether the frame shows its
 * debug room, into which no session is imported.
 */
export interface TransferView {
  readonly title: string | null;
  readonly sessionInProgress: boolean;
  readonly sessionExport: SessionExportUnavailable | null;
  readonly debugRoom: boolean;
}

/** Why a session cannot be exported now, each the Playroom's own sentence (`SESSION_EXPORT_UNAVAILABLE`). */
export type SessionExportUnavailable = "noSessions" | "debugRoom" | "changing" | "notRunning";

export interface Request<O extends Operation = Operation> {
  readonly requestId: number;
  readonly op: O;
  readonly payload: Payload<O>;
}

export type Reply<O extends Operation = Operation> =
  | { readonly requestId: number; readonly ok: true; readonly result: Result<O> }
  | { readonly requestId: number; readonly ok: false; readonly refusal: Refusal };

type Decoder<T> = (value: unknown) => T | null;

/** `value`'s own fields when it is a plain object with all `required` keys and no key but those and `optional`. */
function exact(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype) return null;
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value));
  if (!required.every((key) => Object.hasOwn(fields, key))) return null;
  return Object.keys(fields).every((key) => required.includes(key) || optional.includes(key))
    ? fields
    : null;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isText = (value: unknown): value is string => typeof value === "string";
/** A list of no holes whose every element passes `element`. */
const isListOf =
  <T>(element: (value: unknown) => value is T) =>
  (value: unknown): value is readonly T[] => {
    if (!Array.isArray(value)) return false;
    for (let index = 0; index < value.length; index += 1)
      if (!(index in value) || !element(value[index])) return false;
    return true;
  };
const isTexts = isListOf(isText);
/** Rows as `values.edit` bounds them; not whether one key has them all. */
const isRows = (value: unknown): value is readonly [string, ...string[]] =>
  isTexts(value) &&
  value.length > 0 &&
  value.length <= value.at(-1)!.length + 2 &&
  new Set(value).size === value.length;
/** An operation id: a short non-empty text. */
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128;
/** An owed deletion as `deletion.owed` answers it: a Clear's id and its saved revision, nothing else. */
const isOwed = (
  value: unknown,
): value is { readonly clearId: string; readonly revision: number } => {
  const found = exact(value, ["clearId", "revision"]);
  return found !== null && isId(found["clearId"]) && isCount(found["revision"]);
};
/** A captured-media reference, by the captured-media grammar. */
const isReference = (value: unknown): value is string =>
  typeof value === "string" && isWellFormedCapturedMediaReference(value);
const isReferences = isListOf(isReference);
const isMutation = (value: unknown): value is Mutation =>
  value === "keep" ||
  value === "session.discard" ||
  value === "values.edit" ||
  value === "media.stage" ||
  value === "media.release" ||
  value === "saved.clear" ||
  value === "deletion.done";
const isKind = (value: unknown): value is CapturedMediaKind =>
  value === "image" || value === "audio" || value === "video" || value === "file";
const isRefusal = (value: unknown): value is Refusal =>
  REFUSALS.some((refusal) => refusal === value);
const isSessionExportUnavailable = (value: unknown): value is SessionExportUnavailable =>
  value === "noSessions" || value === "debugRoom" || value === "changing" || value === "notRunning";
/** A positive whole number, or `undefined` for none. */
const isDimension = (value: unknown): value is number | undefined =>
  value === undefined || (isCount(value) && value > 0);

const empty: Decoder<Record<string, never>> = (value) => (exact(value, []) === null ? null : {});

/** History marks, read as checkpoint data reads them (`parseHistoryMarks`). */
const marks: Decoder<HistoryMarks> = (value) => {
  try {
    return parseHistoryMarks(value);
  } catch {
    return null;
  }
};

/** A keep's cut in Debug's recording with exactly its four fields, or `null` for none. */
const recording = (value: unknown): RecordingLink | null | undefined => {
  if (value === null) return null;
  return exact(value, ["uuid", "ordinal", "prefix", "units"]) === null
    ? undefined
    : (recordingLink(value) ?? undefined);
};

const media: Decoder<MediaRecord> = (value) => {
  const found = exact(
    value,
    ["reference", "kind", "mimeType", "size", "data"],
    ["width", "height", "durationMs"],
  );
  if (found === null) return null;
  const { reference, kind, mimeType, size, data, width, height, durationMs } = found;
  if (
    !isReference(reference) ||
    !isKind(kind) ||
    !isText(mimeType) ||
    !isCount(size) ||
    !(data instanceof Blob) ||
    !isDimension(width) ||
    !isDimension(height) ||
    !(
      durationMs === undefined ||
      (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0)
    )
  )
    return null;
  return {
    reference,
    kind,
    mimeType,
    size,
    data,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
};

const receipt: Decoder<Receipt> = (value) => {
  const found = exact(value, ["operationId", "kind", "keptRevision", "savedRevision"]);
  if (found === null) return null;
  const { operationId, kind, keptRevision, savedRevision } = found;
  return isId(operationId) &&
    (isMutation(kind) || kind === "saved.import") &&
    isCount(keptRevision) &&
    isCount(savedRevision)
    ? { operationId, kind, keptRevision, savedRevision }
    : null;
};

const selection: Decoder<KeptSelection> = (value) => {
  const found = exact(value, ["identity", "save", "events", "marks", "recording"]);
  if (found === null) return null;
  const { identity, save, events } = found;
  const decoded = marks(found["marks"]);
  const cut = recording(found["recording"]);
  return isText(identity) &&
    isText(save) &&
    isTexts(events) &&
    decoded !== null &&
    cut !== undefined
    ? { identity, save, events, marks: decoded, recording: cut }
    : null;
};

const operationOnly: Decoder<{ readonly operationId: string }> = (value) => {
  const found = exact(value, ["operationId"]);
  const operationId = found?.["operationId"];
  return isId(operationId) ? { operationId } : null;
};

const clearOnly: Decoder<{ readonly clearId: string }> = (value) => {
  const clearId = exact(value, ["clearId"])?.["clearId"];
  return isId(clearId) ? { clearId } : null;
};

/** The exact decoder of each operation's payload, as the parent receives it. */
const PAYLOADS: { readonly [O in Operation]: Decoder<Payload<O>> } = {
  "session.read": empty,
  keep: (value) => {
    const found = exact(value, [
      "operationId",
      "kind",
      "from",
      "base",
      "changed",
      "identity",
      "save",
      "events",
      "marks",
      "recording",
      "files",
    ]);
    if (found === null) return null;
    const { operationId, kind, from, changed, identity, save, events, files } = found;
    // A start names no base; an append names the kept revision it builds on.
    const base = kind === "start" ? null : found["base"];
    const decoded = marks(found["marks"]);
    const cut = recording(found["recording"]);
    if (
      !isId(operationId) ||
      (kind !== "start" && kind !== "append") ||
      !isCount(from) ||
      (kind === "start" && (from !== 0 || found["base"] !== null)) ||
      !(base === null || isCount(base)) ||
      (kind === "append" && base === null) ||
      !isTexts(changed) ||
      !(identity === null || isText(identity)) ||
      !isText(save) ||
      !isTexts(events) ||
      !isReferences(files) ||
      decoded === null ||
      cut === undefined
    )
      return null;
    return {
      operationId,
      kind,
      from,
      base,
      changed,
      identity,
      save,
      events,
      marks: decoded,
      recording: cut,
      files,
    };
  },
  "session.discard": operationOnly,
  "values.read": empty,
  "values.edit": (value) => {
    const found = exact(value, ["operationId", "rows", "value", "expected", "files"]);
    if (found === null) return null;
    const { operationId, rows, expected, files } = found;
    const stored = found["value"];
    return isId(operationId) &&
      isRows(rows) &&
      (stored === null || isText(stored)) &&
      (expected === null || isText(expected)) &&
      isReferences(files) &&
      (stored !== null || files.length === 0)
      ? { operationId, rows, value: stored, expected, files }
      : null;
  },
  "media.read": (value) => {
    const reference = exact(value, ["reference"])?.["reference"];
    return isReference(reference) ? { reference } : null;
  },
  "media.stage": (value) => {
    const found = exact(value, ["operationId", "record"]);
    const operationId = found?.["operationId"];
    const record = found === null ? null : media(found["record"]);
    return isId(operationId) && record !== null ? { operationId, record } : null;
  },
  "media.release": (value) => {
    const found = exact(value, ["operationId", "reference"]);
    const [operationId, reference] = [found?.["operationId"], found?.["reference"]];
    return isId(operationId) && isReference(reference) ? { operationId, reference } : null;
  },
  "operation.status": operationOnly,
  "saved.clear": (value) => {
    const found = exact(value, [
      "operationId",
      "keptRevision",
      "savedRevision",
      "endsSession",
      "recordings",
      "listDigest",
    ]);
    if (found === null) return null;
    const { operationId, keptRevision, savedRevision, endsSession, recordings, listDigest } = found;
    return isId(operationId) &&
      isCount(keptRevision) &&
      isCount(savedRevision) &&
      typeof endsSession === "boolean" &&
      isCount(recordings) &&
      isText(listDigest) &&
      /^[0-9a-f]{64}$/u.test(listDigest)
      ? { operationId, keptRevision, savedRevision, endsSession, recordings, listDigest }
      : null;
  },
  "transfer.open": (value) => {
    const found = exact(value, ["kind", "view"]);
    const kind = found?.["kind"];
    const view = exact(found?.["view"], [
      "title",
      "sessionInProgress",
      "sessionExport",
      "debugRoom",
    ]);
    if ((kind !== "export" && kind !== "import") || view === null) return null;
    const { title, sessionInProgress, sessionExport, debugRoom } = view;
    return (title === null || isText(title)) &&
      typeof sessionInProgress === "boolean" &&
      typeof debugRoom === "boolean" &&
      (sessionExport === null || isSessionExportUnavailable(sessionExport))
      ? { kind, view: { title, sessionInProgress, sessionExport, debugRoom } }
      : null;
  },
  "page.theme": (value) => {
    const dark = exact(value, ["dark"])?.["dark"];
    return typeof dark === "boolean" ? { dark } : null;
  },
  "saved.revision": clearOnly,
  "saved.clearDropped": clearOnly,
  "deletion.owed": empty,
  "deletion.done": (value) => {
    const found = exact(value, ["operationId", "clearId", "revision"]);
    if (found === null) return null;
    const { operationId, clearId, revision } = found;
    return isId(operationId) && isId(clearId) && isCount(revision)
      ? { operationId, clearId, revision }
      : null;
  },
};

/** Saved values as they cross the port, each its key and stored text. */
function valueTexts(value: unknown): (readonly [string, string])[] | null {
  if (!Array.isArray(value)) return null;
  const entries: (readonly [string, string])[] = [];
  for (const entry of value) {
    if (!isTexts(entry) || entry.length !== 2) return null;
    entries.push([entry[0]!, entry[1]!]);
  }
  return entries;
}

/** The exact decoder of each operation's result, as the frame receives it. */
const RESULTS: { readonly [O in Operation]: Decoder<Result<O>> } = {
  "session.read": (value) => {
    const found = exact(value, ["selection", "keptRevision"]);
    const keptRevision = found?.["keptRevision"];
    if (found === null || !isCount(keptRevision)) return null;
    if (found["selection"] === null) return { selection: null, keptRevision };
    const decoded = selection(found["selection"]);
    return decoded === null ? null : { selection: decoded, keptRevision };
  },
  keep: receipt,
  "session.discard": receipt,
  "values.read": (value) => {
    const found = exact(value, ["entries", "savedRevision", "files"]);
    if (found === null) return null;
    const { savedRevision, files } = found;
    const entries = valueTexts(found["entries"]);
    return entries !== null && isCount(savedRevision) && isReferences(files)
      ? { entries, savedRevision, files }
      : null;
  },
  "values.edit": receipt,
  "media.read": (value) => {
    const found = exact(value, ["record"]);
    if (found === null) return null;
    if (found["record"] === null) return { record: null };
    const record = media(found["record"]);
    return record === null ? null : { record };
  },
  "media.stage": receipt,
  "media.release": receipt,
  "operation.status": (value) => {
    const found = exact(value, ["status"], ["receipt"]);
    if (found?.["status"] === "notCommitted" && !Object.hasOwn(found, "receipt"))
      return { status: "notCommitted" };
    const decoded = found?.["status"] === "committed" ? receipt(found["receipt"]) : null;
    return decoded === null ? null : { status: "committed", receipt: decoded };
  },
  "saved.clear": receipt,
  "transfer.open": (value) => {
    const opened = exact(value, ["opened"])?.["opened"];
    return typeof opened === "boolean" ? { opened } : null;
  },
  "page.theme": empty,
  "saved.revision": (value) => {
    const found = exact(value, ["keptRevision", "savedRevision"]);
    const [keptRevision, savedRevision] = [found?.["keptRevision"], found?.["savedRevision"]];
    return isCount(keptRevision) && isCount(savedRevision) ? { keptRevision, savedRevision } : null;
  },
  "saved.clearDropped": empty,
  "deletion.owed": (value) => {
    const owed = exact(value, ["owed"])?.["owed"];
    return isListOf(isOwed)(owed)
      ? { owed: owed.map(({ clearId, revision }) => ({ clearId, revision })) }
      : null;
  },
  "deletion.done": receipt,
};

const isOperation = (value: unknown): value is Operation =>
  typeof value === "string" && Object.hasOwn(PAYLOADS, value);

/** A request as the parent receives it: its envelope and its operation's payload decoded, else `null`. */
export function decodeRequest(value: unknown): Request | null {
  const found = exact(value, ["requestId", "op", "payload"]);
  if (found === null) return null;
  const { requestId, op } = found;
  if (!isCount(requestId) || !isOperation(op)) return null;
  return requestOf(requestId, op, found["payload"]);
}

function requestOf<O extends Operation>(
  requestId: number,
  op: O,
  value: unknown,
): Request<O> | null {
  const payload = PAYLOADS[op](value);
  return payload === null ? null : { requestId, op, payload };
}

/** A request's id, where `value` has one: the parent answers a malformed request under it. */
export function requestIdOf(value: unknown): number | null {
  if (typeof value !== "object" || value === null || !("requestId" in value)) return null;
  return isCount(value.requestId) ? value.requestId : null;
}

/** A reply as the frame receives it for a request of `op`: decoded whole, else `null`. */
export function decodeReply<O extends Operation>(op: O, value: unknown): Reply<O> | null {
  const found = exact(value, ["requestId", "ok"], ["result", "refusal"]);
  if (found === null) return null;
  const { requestId, ok, refusal } = found;
  if (!isCount(requestId) || Object.keys(found).length !== 3) return null;
  if (ok === false) return isRefusal(refusal) ? { requestId, ok, refusal } : null;
  const result = ok === true ? RESULTS[op](found["result"]) : null;
  return result === null ? null : { requestId, ok: true, result };
}

/**
 * The parent's welcome, decoded exactly: the version of its data (`PLAYER_DATA_VERSION`), the port's scope, the bound
 * build identity, the player's choice in the hallway, which the room begins with, and whether the launch offers Debug.
 */
export function decodeWelcome(
  value: unknown,
): {
  readonly scope: string;
  readonly build: string;
  readonly entry: Entry;
  readonly debug: boolean;
} | null {
  const found = exact(value, ["kind", "data", "scope", "build", "entry", "debug"]);
  const [scope, build, entry, debug] = [
    found?.["scope"],
    found?.["build"],
    found?.["entry"],
    found?.["debug"],
  ];
  return found?.["kind"] === PARENT_WELCOME &&
    found["data"] === PLAYER_DATA_VERSION &&
    isText(scope) &&
    isText(build) &&
    (entry === "start" || entry === "continue" || entry === "restart") &&
    typeof debug === "boolean"
    ? { scope, build, entry, debug }
    : null;
}

/** Whether `value` is the frame's ready message, exactly. */
export function isFrameReady(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === FRAME_READY;
}

/** Whether `value` is the parent's closing notice, exactly. */
export function isParentClosed(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === PARENT_CLOSED;
}

export function isFrameExit(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === FRAME_EXIT;
}

export function isFrameDebug(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === FRAME_DEBUG;
}

export function isParentBegin(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === PARENT_BEGIN;
}

export function isParentLeave(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === PARENT_LEAVE;
}

export function isFrameLeft(value: unknown): boolean {
  return exact(value, ["kind"])?.["kind"] === FRAME_LEFT;
}

/** Whether a pinch magnifies the parent's page, by its message (`PARENT_MAGNIFIED`) decoded exactly, else `null`. */
export function decodeMagnified(value: unknown): boolean | null {
  const found = exact(value, ["kind", "magnified"]);
  const magnified = found?.["magnified"];
  return found?.["kind"] === PARENT_MAGNIFIED && typeof magnified === "boolean" ? magnified : null;
}

export function decodePrepared(value: unknown): RoomPrepared | null {
  const found = exact(value, ["kind", "outcome"]);
  const outcome = found?.["outcome"];
  if (found?.["kind"] !== FRAME_PREPARED) return null;
  switch (outcome) {
    case "ready":
    case "changed":
    case "refused":
    case "failed":
      return outcome;
    default:
      return null;
  }
}

/**
 * A grant (`PARENT_GRANT`) decoded exactly, else `null`: `after`, the last request id the parent had received on the port
 * when it sent it; `focus`, whether the frame's control is to take the focus the parent gave the frame; `handoff`, this
 * grant's own number on the port, which its acknowledgment names.
 */
export function decodeGrant(
  value: unknown,
): { readonly after: number; readonly focus: boolean; readonly handoff: number } | null {
  const found = exact(value, ["kind", "after", "focus", "handoff"]);
  if (found?.["kind"] !== PARENT_GRANT) return null;
  const { after, focus, handoff } = found;
  return isCount(after) && typeof focus === "boolean" && isCount(handoff)
    ? { after, focus, handoff }
    : null;
}

/** A grant's acknowledgment (`FRAME_GRANTED`) decoded exactly, else `null`: its `handoff`, and whether a control took focus. */
export function decodeGranted(
  value: unknown,
): { readonly handoff: number; readonly focused: boolean } | null {
  const found = exact(value, ["kind", "handoff", "focused"]);
  if (found?.["kind"] !== FRAME_GRANTED) return null;
  const { handoff, focused } = found;
  return isCount(handoff) && typeof focused === "boolean" ? { handoff, focused } : null;
}

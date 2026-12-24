import type { RuntimeScriptStorageEntrySnapshot } from "../../src/index.js";
import { isReleaseName } from "../../playground/package-catalog.js";
import type { CheckpointErrorInfo } from "../../src/playback.js";
import {
  admitScriptStorageEntries,
  CheckpointError,
  identifiesSave,
  saveEnvelopeRefusal,
} from "../../src/playback.js";
import {
  positiveSafeInteger,
  RUNTIME_ABI,
  SAVE_FORMAT,
  SAVE_VERSION,
} from "../../src/session-formats.js";
import {
  isWellFormedCapturedMediaReference,
  validCapturedMediaRecord,
} from "../media/captured-media.js";
import { capturedMediaReferences } from "../media/captured-media-persistence.js";
import { capturedMediaReferencesIn, sessionEvents } from "./kept-sessions.js";
import { changedKeys, storedTexts, type StoredValues } from "./script-storage.js";
import type { HeldBuild } from "../runtime/generated-runner.js";
import {
  playerRuntimeSavedValues,
  restoreGeneratedPlayerSession,
  type PlayerRuntimeSession,
} from "../runtime/runtime-adapter.js";
import {
  SESSION_TRANSFER_FORMAT,
  SESSION_TRANSFER_VERSION,
  otherVersion,
  type PlayerTransfer,
  type SessionTransfer,
  type SessionTransferMedium,
} from "./session-transfer.js";
import {
  parseTransferJson,
  playerRefusal,
  STORAGE_TRANSFER_FORMAT,
  storageBundle,
  StorageTransferError,
  transferFileJson,
  transferTextJson,
} from "./storage-transfer.js";
import { decodeBase64url } from "./transfer-encoding.js";

/*
 * The reading of an exported file or text of saved data or a session (`session-transfer.ts`), in the engine host
 * (`engine-bridge/ops/transfer.ts`): decompression, the whole document's parse and
 * validation, and a session's restore against the shown script. The Playroom's main realm imports none of it.
 */

const FIELDS = ["format", "version", "scope", "name", "checkpoint", "events", "entries", "media"];
const MEDIUM_FIELDS = [
  "reference",
  "kind",
  "type",
  "width",
  "height",
  "durationMs",
  "byteLength",
  "data",
];

/** Reads an exported file of saved data or of a session; its contents decide which, not its name or type. */
export async function readPlayerTransferFile(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<PlayerTransfer> {
  return playerTransfer(await transferFileJson(bytes));
}

/** Reads exported text of saved data or of a session, also its plain JSON. */
export async function readPlayerTransferText(text: string): Promise<PlayerTransfer> {
  return playerTransfer(await transferTextJson(text));
}

function playerTransfer(json: string): PlayerTransfer {
  const document = parseTransferJson(json);
  // What a player reads for a refusal of either reader is decided here (`playerRefusal`).
  if (document["format"] === SESSION_TRANSFER_FORMAT) {
    try {
      return { kind: "session", session: sessionTransfer(document, json) };
    } catch (error) {
      throw playerRefusal(error, "session");
    }
  }
  if (document["format"] === STORAGE_TRANSFER_FORMAT) {
    try {
      return { kind: "savedData", bundle: storageBundle(document) };
    } catch (error) {
      throw playerRefusal(error, "savedData");
    }
  }
  throw new StorageTransferError("This is not saved data or a session exported from a Playroom.");
}

/**
 * Validates the whole document, the checkpoint apart, before anything uses it, in the order below; the refusals:
 * docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session. The checkpoint is its text in `json`, unchanged, which
 * the save's reader checks against its checksum when the restore reads it.
 */
function sessionTransfer(
  document: Readonly<Record<string, unknown>>,
  json: string,
): SessionTransfer {
  const version = document["version"];
  const legacy = version === 1;
  if (!legacy && version !== SESSION_TRANSFER_VERSION) {
    if (positiveSafeInteger(version))
      throw new StorageTransferError(
        "This Playroom can't read this version of the exported session.",
      );
    throw damaged("This Playroom can't read this version of the exported session.");
  }
  if (!hasExactly(document, legacy ? FIELDS : [...FIELDS, "release"]))
    throw new Error("The session fields do not match its format.");
  const release = legacy ? null : document["release"];
  if (release !== null && (typeof release !== "string" || !isReleaseName(release)))
    throw damaged("Invalid session release.");
  const { scope, name, checkpoint, events, entries, media } = document;
  if (typeof scope !== "string") throw new Error("This session has no scope.");
  if (name !== null && typeof name !== "string")
    throw new Error("The name of this session's Tease is not text.");
  if (!isRecord(checkpoint)) throw new Error("This session has no checkpoint.");
  const checkpointJson = memberText(json, "checkpoint");
  if (!Array.isArray(events)) throw new Error("The events of this session are not a list.");
  if (!Array.isArray(entries)) throw new Error("The saved values of this session are not a list.");
  if (!Array.isArray(media))
    throw new Error("The photos and files of this session are not a list.");
  const label = (index: number) => `Photo or file ${index + 1}`;
  const seen = new Set<string>();
  const parsed = media.map((medium, index) => parseMedium(medium, label(index), seen));
  const valid = sessionEvents(events);
  if (valid === null)
    throw unestablished(checkpoint, "An event does not meet this Playroom's event checks.");
  const failure = admitScriptStorageEntries(entries, "entries");
  if (failure !== null) throw unestablished(checkpoint, `A saved value is invalid: ${failure}`);
  // EVIDENCE: validation: admitScriptStorageEntries accepted entries as storable script-storage entries.
  const values = entries as readonly RuntimeScriptStorageEntrySnapshot[];
  const used = capturedMediaReferencesIn(checkpointJson, valid);
  for (const entry of values)
    for (const reference of capturedMediaReferences(entry.value)) used.add(reference);
  const unused = parsed.findIndex((medium) => !used.has(medium.reference));
  if (unused !== -1)
    throw unestablished(
      checkpoint,
      `${label(unused)} is not used by the session or its saved values.`,
    );
  return {
    scope,
    release,
    name,
    session: { checkpointJson, events: valid },
    entries: values,
    media: parsed,
  };
}

/**
 * The refusal of a check (`detail`): damage with the envelope check's detail where the checkpoint, of the save's
 * format, fails the save's envelope check; else an `Error` of `detail`
 * (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
 */
function unestablished(checkpoint: Readonly<Record<string, unknown>>, detail: string): Error {
  const envelope = checkpoint["format"] === SAVE_FORMAT ? saveEnvelopeRefusal(checkpoint) : null;
  return envelope === null ? new Error(detail) : damaged(envelope.message);
}

/** JSON's structural characters, and the backslash and quote that bound a string. */
const STRUCTURE = /["{}[\]]/g;

/**
 * The source text of the last member `key` of the object `json`, which `JSON.parse` has read, as `JSON.parse` takes the
 * last of two equal keys. It scans without recursion, so a value nested as deep as the parse took is no limit here.
 */
function memberText(json: string, key: string): string {
  let found: string | null = null;
  let at = skipSpace(json, json.indexOf("{") + 1);
  while (json[at] === '"') {
    const keyEnd = stringEnd(json, at);
    const name: unknown = JSON.parse(json.slice(at, keyEnd));
    const start = skipSpace(json, skipSpace(json, keyEnd) + 1);
    const end = valueEnd(json, start);
    if (name === key) found = json.slice(start, end);
    at = skipSpace(json, end);
    if (json[at] === ",") at = skipSpace(json, at + 1);
  }
  // EVIDENCE: invariant: the caller found `key` among the parsed document's own keys.
  return found!;
}

function skipSpace(json: string, at: number): number {
  while (at < json.length && " \t\n\r".includes(json[at]!)) at += 1;
  return at;
}

/** The index after the string that opens at `at`. */
function stringEnd(json: string, at: number): number {
  for (let quote = json.indexOf('"', at + 1); ; quote = json.indexOf('"', quote + 1)) {
    let slashes = 0;
    while (json[quote - 1 - slashes] === "\\") slashes += 1;
    if (slashes % 2 === 0) return quote + 1;
  }
}

/** The index after the value that starts at `at`. */
function valueEnd(json: string, at: number): number {
  const first = json[at];
  if (first === '"') return stringEnd(json, at);
  if (first !== "{" && first !== "[") {
    let end = at;
    while (end < json.length && !",}] \t\n\r".includes(json[end]!)) end += 1;
    return end;
  }
  let depth = 0;
  STRUCTURE.lastIndex = at;
  for (let match = STRUCTURE.exec(json); match !== null; match = STRUCTURE.exec(json)) {
    const character = match[0];
    if (character === '"') STRUCTURE.lastIndex = stringEnd(json, match.index);
    else if (character === "{" || character === "[") depth += 1;
    else if ((depth -= 1) === 0) return match.index + 1;
  }
  throw new Error("The session's JSON ended inside its checkpoint.");
}

function parseMedium(medium: unknown, label: string, seen: Set<string>): SessionTransferMedium {
  if (!isRecord(medium) || !hasExactly(medium, MEDIUM_FIELDS))
    throw new Error(
      `${label} must have exactly reference, kind, type, width, height, durationMs, byteLength, and data.`,
    );
  const { reference, kind, type, width, height, durationMs, byteLength, data } = medium;
  if (typeof reference !== "string" || !isWellFormedCapturedMediaReference(reference))
    throw new Error(`${label} has no valid reference.`);
  if (seen.has(reference)) throw new StorageTransferError(`${label} is listed twice.`);
  seen.add(reference);
  if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength < 0)
    throw new Error(`${label} has no valid byteLength.`);
  const bytes = typeof data === "string" ? decodeBase64url(data) : null;
  if (bytes === null) throw new Error(`${label} is damaged: its data is not base64url.`);
  if (bytes.length !== byteLength)
    throw new StorageTransferError(
      `${label} is damaged or incomplete: it has ${bytes.length} bytes instead of ${byteLength}.`,
    );
  // Checked as a photo or file a kept session keeps (`validCapturedMediaRecord`): its kind, type, and size agree, and
  // its dimensions and duration, if any, are valid.
  const record = validCapturedMediaRecord(
    {
      namespace: "",
      reference,
      kind,
      mimeType: type,
      size: bytes.length,
      ...(width !== null && { width }),
      ...(height !== null && { height }),
      ...(durationMs !== null && { durationMs }),
      data: new Blob([bytes], { type: typeof type === "string" ? type : "" }),
    },
    "",
    reference,
  );
  if (record === null)
    throw new Error(`${label} is damaged: its kind, type, size, or dimensions are not valid.`);
  return {
    reference,
    kind: record.kind,
    type: record.mimeType,
    width: record.width ?? null,
    height: record.height ?? null,
    durationMs: record.durationMs ?? null,
    bytes,
  };
}

/**
 * The session of an import restored for the script of storage scope `scope` by the reader of the build `buildOf` gives
 * for its save, which runs the script, as Continue would find it after a reload: at the point it was exported, the
 * script not going on. `buildOf`'s refusal comes after the scope's and as it is. The refusals:
 * docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session.
 */
export async function restoreSessionTransfer(
  transfer: SessionTransfer,
  scope: string,
  buildOf: (text: string) => Promise<HeldBuild>,
): Promise<PlayerRuntimeSession> {
  if (transfer.scope !== scope)
    throw new StorageTransferError(
      `This session belongs to another Tease, ${transfer.name ?? transfer.scope}. Open that Tease and import it there.`,
    );
  const { checkpointJson, events } = transfer.session;
  const build = await buildOf(checkpointJson);
  let restored: PlayerRuntimeSession;
  try {
    // As `restoreKept` restores a kept session.
    restored = restoreGeneratedPlayerSession(build.restore(checkpointJson), events);
  } catch (error) {
    throw restoreRefusal(error, checkpointJson);
  }
  if (restored.state.status === "halted" || restored.state.status === "failed")
    throw new StorageTransferError("This session has ended, so there is nothing to continue.");
  refuseOtherValues(transfer.entries, storedTexts(playerRuntimeSavedValues(restored)));
  return restored;
}

/**
 * Refuses an exported session whose saved values, `entries`, are not those its save holds, `held`: the review would show
 * values its Continue does not play with (155917 on #8059).
 */
export function refuseOtherValues(
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
  held: StoredValues,
): void {
  if (changedKeys(storedTexts(entries), held).length > 0)
    throw damaged("The saved values of this session are not the ones its save holds.");
}

/**
 * The refusal of a save at a debug stop whose build's debug form, which alone reads it, is unavailable now (#4669): none,
 * of other code, or its load failed; the message says why, for developers.
 */
export class DebugUnavailable extends Error {
  override readonly name = "DebugUnavailable";
}

/**
 * What a player reads, on both mounts (84933), where a build refuses the save `checkpointJson` of a session import with
 * `error`: in this order, `DebugUnavailable` is Debug's; `revisionRefused`, and `TSK006` with `identifiesSave` are
 * another version; else damage. The error stays the cause, never the player's words
 * (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
 */
export function restoreRefusal(error: unknown, checkpointJson: string): StorageTransferError {
  if (error instanceof DebugUnavailable)
    return new StorageTransferError(
      "This session needs Debug, which isn't available right now. Try again later.",
      { cause: error },
    );
  const checkpoint: unknown = JSON.parse(checkpointJson);
  const refusal = error instanceof CheckpointError ? error.info : null;
  if (refusal !== null && revisionRefused(refusal, checkpoint)) return otherVersion(error);
  if (refusal?.code === "TSK006" && identifiesSave(checkpoint)) return otherVersion(error);
  return damaged(error);
}

/**
 * Whether the target's reader's refusal `code` at `path` of `checkpoint` is one of the signatures below
 * (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
 */
function revisionRefused({ code, path }: CheckpointErrorInfo, checkpoint: unknown): boolean {
  if (!isRecord(checkpoint)) return false;
  const other = (value: unknown, own: number) => positiveSafeInteger(value) && value !== own;
  // A checkpoint naming another format as text is taken as another version's, whatever renamed it.
  if (code === "TSK001" && path === "$.format") return typeof checkpoint["format"] === "string";
  if (code === "TSK001" && path === "$.version") return other(checkpoint["version"], SAVE_VERSION);
  const saved = checkpoint["code"];
  return (
    code === "TSK005" &&
    path === "$.code.runtimeAbi" &&
    checkpoint["version"] === SAVE_VERSION &&
    isRecord(saved) &&
    other(saved["runtimeAbi"], RUNTIME_ABI)
  );
}

/** Damage, in its one sentence; `cause`, the reader's error or its words, stays for developers and tests (84933). */
const damaged = (cause: unknown) =>
  new StorageTransferError(
    "This session is damaged, so it can't continue. Export it again in the browser where it was played.",
    { cause: typeof cause === "string" ? new Error(cause) : cause },
  );

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactly(value: Readonly<Record<string, unknown>>, fields: readonly string[]): boolean {
  return (
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
